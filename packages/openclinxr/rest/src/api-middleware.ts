import { parseBearerAuthorization } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import type { Hono } from "hono";
import type { ApiAppContext } from "./api-app-context.js";
import { recordApiRouteSpan } from "@rest-lib/telemetry-spans";
import type { ApiAppVariables } from "./api-types.js";
import { getExamCodeById } from "./exam-code-store.js";

/**
 * Core middleware phase: CORS preflight, bearer/dev-identity auth, and per-route telemetry spans.
 *
 * Ordering matters — CORS answers OPTIONS before auth can reject it, and the telemetry span wraps
 * the handler so failures are still recorded.
 */
export function registerCoreMiddleware(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { telemetry } = ctx;
  const { allowDevDefaultIdentity, hosted, bearerVerifier, defaultIdentity } = ctx.auth;
  const healthPath = routeById("health").path;
  const examCodeSignInPath = routeById("sign-in-exam-code").path;

  app.use("*", async (context, next) => {
    context.header("access-control-allow-origin", "*");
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
      const verified = await bearerVerifier.verify(bearer);
      if (!verified.ok) {
        // A valid Entra token without the Faculty or Admin app role is the
        // one refusal answered in plain words; every other refusal keeps
        // the JSON shape. Neither answer carries the token.
        if (verified.error === "entra_role_required") {
          return context.text("This account does not have the Faculty or Admin role.", 403);
        }
        return context.json({ error: "unauthorized", reason: verified.error }, 401);
      }
      // A token issued by an exam code stays valid only while its code does:
      // withdrawal (or the end of the window) stops an already-signed-in
      // learner here, where the token is used, not only at sign-in. The
      // refusal is the plain invalid-token answer.
      if (verified.identity.examCodeId !== undefined) {
        const codeRecord = await getExamCodeById(ctx, verified.identity.examCodeId);
        if (
          codeRecord === undefined
          || codeRecord.withdrawnAt !== undefined
          || Date.now() >= Date.parse(codeRecord.validUntil)
        ) {
          return context.json({ error: "unauthorized", reason: "invalid_token" }, 401);
        }
      }
      context.set("identity", verified.identity);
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
}
