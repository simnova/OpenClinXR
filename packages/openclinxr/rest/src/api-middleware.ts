import { hasFacultyAccess, parseBearerAuthorization } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import { openClinXrRestRoutes } from "@rest-lib/route-catalog";
import type { Hono } from "hono";
import { methodNotAllowed } from "hono/method-not-allowed";
import type { ApiAppContext } from "./api-app-context.js";
import { recordApiRouteSpan } from "@rest-lib/telemetry-spans";
import type { ApiAppVariables } from "./api-types.js";
import { authorizeBearerToken } from "./bearer-authorization.js";

/**
 * Core middleware phase: CORS preflight, bearer/dev-identity auth, and per-route telemetry spans.
 *
 * Ordering matters — CORS answers OPTIONS before auth can reject it, and the telemetry span wraps
 * the handler so failures are still recorded.
 */
export function registerCoreMiddleware(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { telemetry } = ctx;
  const { allowDevDefaultIdentity, hosted, corsAllowedOrigins, defaultIdentity } = ctx.auth;
  const healthPath = routeById("health").path;
  const examCodeSignInPath = routeById("sign-in-exam-code").path;

  app.use("*", async (context, next) => {
    // Local mode stays open; hosted mode answers only the configured
    // origins (start-up refuses an empty list there).
    if (hosted) {
      context.header("vary", "Origin");
      const origin = context.req.header("origin");
      if (origin !== undefined && corsAllowedOrigins.includes(origin)) {
        context.header("access-control-allow-origin", origin);
      }
    } else {
      context.header("access-control-allow-origin", "*");
    }
    context.header("access-control-allow-methods", "GET,POST,OPTIONS");
    context.header("access-control-allow-headers", "content-type, authorization");
    if (context.req.method === "OPTIONS") {
      return context.body(null, 204);
    }
    return next();
  });

  app.use("*", async (context, next) => {
    if (context.req.method === "OPTIONS") {
      return next();
    }

    // Exam-code sign-in is the one token-less door: the code itself is the
    // credential, checked (and failure-limited) by its own route.
    if (context.req.method === "POST" && context.req.path === examCodeSignInPath) {
      return next();
    }

    const bearer = parseBearerAuthorization(context.req.header("authorization"));
    if (bearer) {
      // One shared bearer decision (also the voice WebSocket upgrade gate):
      // verifier refusal, plus the exam-code rule that a withdrawn or ended
      // code stops its token here, where the token is used.
      const authorized = await authorizeBearerToken(ctx, bearer);
      if (!authorized.ok) {
        // A valid Entra token without the Faculty or Admin app role is the
        // one refusal answered in plain words; every other refusal keeps
        // the JSON shape. Neither answer carries the token.
        if (authorized.error === "entra_role_required") {
          return context.text("This account does not have the Faculty or Admin role.", 403);
        }
        return context.json({ error: "unauthorized", reason: authorized.error }, 401);
      }
      context.set("identity", authorized.identity);
      return next();
    }

    // Hosted mode refuses token-less requests everywhere except the health
    // route, so platform probes still work without becoming an identity.
    if (hosted && context.req.method === "GET" && context.req.path === healthPath) {
      return next();
    }

    if (!allowDevDefaultIdentity) {
      return context.json({ error: "unauthorized", reason: "missing_token" }, 401);
    }

    context.set("identity", defaultIdentity);
    return next();
  });

  app.use("*", async (context, next) => {
    const started = performance.now();
    let errorType: string | undefined;

    try {
      await next();
    } catch (error) {
      errorType = error instanceof Error ? error.name : "unknown";
      throw error;
    } finally {
      await recordApiRouteSpan(telemetry, {
        method: context.req.method,
        url: context.req.url,
        statusCode: context.res.status,
        durationMs: Number((performance.now() - started).toFixed(2)),
        ...(errorType ? { errorType } : {}),
      });
    }
  });

  // Every write on the faculty side of the route list, so a new route is
  // covered without remembering a check. Routes may still ask for more.
  for (const route of openClinXrRestRoutes) {
    if (route.surface !== "control-plane" || route.method !== "POST") continue;
    app.use(route.path, async (context, next) => {
      if (context.req.method === "POST" && !hasFacultyAccess(context.get("identity"))) {
        return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
      }
      return next();
    });
  }

  // Last, so a caller without a valid token still gets 401 and learns nothing about the routes.
  app.use(
    "*",
    methodNotAllowed({
      app,
      onMethodNotAllowed: (context, methods) =>
        context.json({ error: "method_not_allowed" }, 405, { allow: methods.join(", ") }),
    }),
  );
}
