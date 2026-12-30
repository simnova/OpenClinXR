import { hasFacultyAccess } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import type { Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import type { ApiAppVariables, ApiFacultyCompileLockRecord } from "../api-types.js";
import { currentCaseSnapshot } from "../current-case-identity.js";
import {
  FACULTY_COMPILE_LOCK_OVERRIDE_PATHS,
  readFacultyCompileLocksRecord,
  resolveCompileLocksRepoRoot,
  writeFacultyCompileLock,
} from "../faculty-compile-lock-store.js";
import { readJsonBody } from "../json-body.js";

/** Workspace-root default for direct callers; the composition root passes its own. */
function defaultLockRepoRoot(): string {
  return resolveCompileLocksRepoRoot();
}

/**
 * Faculty compile-lock persistence routes (WCG persist hole).
 *
 * The admin UI POSTs each lock/override toggle and GETs the stored locks back
 * after a reload; both write and read the per-scenario
 * `.openclinxr/compile-locks/<scenarioId>.json` the World Compile Graph compile
 * runner reads. The case identity and version a lock is saved against are
 * worked out here from the saved case — never taken from the request body.
 * Review metadata only — no packet promote, no compileVersion bump.
 */
export function registerFacultyCompileLockRoutes(
  app: Hono<{ Variables: ApiAppVariables }>,
  ctx: ApiAppContext,
  repoRoot: () => string = defaultLockRepoRoot,
): void {
  app.post(routeById("save-faculty-compile-lock").path, async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const body = (await readJsonBody(context)) as {
      scenarioId?: unknown;
      nodeId?: unknown;
      locked?: unknown;
      reviewed?: unknown;
      seenCaseIdentity?: unknown;
      overridePath?: unknown;
      overrideValue?: unknown;
    };

    const scenarioId = typeof body.scenarioId === "string" && body.scenarioId.trim().length > 0 ? body.scenarioId : undefined;
    const nodeId = typeof body.nodeId === "string" && body.nodeId.trim().length > 0 ? body.nodeId : undefined;
    if (!scenarioId) {
      return context.json({ error: "invalid_body", reason: "scenarioId_required" }, 400);
    }
    if (!nodeId) {
      return context.json({ error: "invalid_body", reason: "nodeId_required" }, 400);
    }
    if (typeof body.locked !== "boolean") {
      return context.json({ error: "invalid_body", reason: "locked_boolean_required" }, 400);
    }
    const overridePath = typeof body.overridePath === "string" ? body.overridePath : undefined;
    if (overridePath !== undefined && !(FACULTY_COMPILE_LOCK_OVERRIDE_PATHS as readonly string[]).includes(overridePath)) {
      return context.json(
        { error: "invalid_override_path", reason: `overridePath must be one of ${FACULTY_COMPILE_LOCK_OVERRIDE_PATHS.join(", ")}` },
        400,
      );
    }

    try {
      const current = await currentCaseSnapshot(scenarioId, ctx.persistence);
      if (body.locked && typeof body.seenCaseIdentity === "string" && body.seenCaseIdentity !== current.authoredContentIdentity) {
        return context.json({ error: "case_changed", reason: "the case changed after the page showed it; look at it again, then lock" }, 409);
      }
      const lockedReview = body.locked
        ? {
            ...(current.authoredContentIdentity === undefined ? {} : { reviewedCaseIdentity: current.authoredContentIdentity }),
            ...(current.version === undefined ? {} : { reviewedVersion: current.version }),
          }
        : {};
      const record = await writeFacultyCompileLock(scenarioId, {
        nodeId,
        locked: body.locked,
        ...(overridePath === undefined ? {} : { overridePath }),
        ...(body.overrideValue === undefined ? {} : { overrideValue: body.overrideValue }),
        ...lockedReview,
      }, repoRoot(), body.reviewed === true);
      return context.json(withCurrentCase(record, current) satisfies ApiFacultyCompileLockRecord);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown_compile_lock_store_error";
      return context.json({ error: "compile_lock_persistence_failed", reason }, 400);
    }
  });

  app.get(routeById("list-faculty-compile-locks").path, async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }
    const scenarioId = context.req.query("scenarioId")?.trim();
    if (!scenarioId) {
      return context.json({ error: "invalid_body", reason: "scenarioId_required" }, 400);
    }
    try {
      const current = await currentCaseSnapshot(scenarioId, ctx.persistence);
      const record = await readFacultyCompileLocksRecord(scenarioId, repoRoot());
      return context.json(withCurrentCase(record, current) satisfies ApiFacultyCompileLockRecord);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown_compile_lock_store_error";
      return context.json({ error: "compile_lock_persistence_failed", reason }, 400);
    }
  });
}

function withCurrentCase(
  record: Awaited<ReturnType<typeof readFacultyCompileLocksRecord>>,
  current: Awaited<ReturnType<typeof currentCaseSnapshot>>,
): ApiFacultyCompileLockRecord {
  return {
    ...record,
    ...(current.authoredContentIdentity === undefined ? {} : { currentCaseIdentity: current.authoredContentIdentity }),
    ...(current.version === undefined ? {} : { currentCaseVersion: current.version }),
  };
}
