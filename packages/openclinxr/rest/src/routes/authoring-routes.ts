import { hasFacultyAccess } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import { createLearnerScenarioView } from "@openclinxr/scenario-fixtures";
import { childSafetyProblems, type Scenario, validateScenario } from "@openclinxr/shared-schemas";
import type { Context, Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import type { ApiAppVariables } from "../api-types.js";
import { readJsonBody } from "../json-body.js";
import { coerceAuthoredScenarioWriteAgainstStore, pediatricianClinicalApprovalCounts } from "../scenario-review-promotion.js";
import { registerBuiltBundleRoutes } from "./built-bundle-routes.js";
import { registerScenarioProposalRoutes } from "./scenario-proposal/index.js";

/**
 * Learner-address paths (U6c). `/scenarios` is also an SPA page route in the
 * admin app, and the XR learner fetch reads authored cases here, so these
 * GET mounts ALWAYS serve the learner view (see below). The admin SPA calls
 * the catalog paths (/admin/authored-scenarios) for the full case. POST save
 * keeps both mounts, as before.
 */
const legacySaveAuthoredScenarioPath = "/scenarios";
const legacyGetAuthoredScenarioPath = "/scenarios/:scenarioId";

/** Authoring domain routes (composition-root migration). */
export function registerAuthoringRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { persistence } = ctx;
  registerScenarioProposalRoutes(app, ctx);
  // P1: built-bundle play routes ride the authoring registration so the
  // composition root gains no new export for them.
  registerBuiltBundleRoutes(app, ctx);

  const saveAuthoredScenario = async (context: Context<{ Variables: ApiAppVariables }>) => {
    // Writing a case is author work on both addresses: a learner token may not.
    if (!hasFacultyAccess(context.get("identity"))) {
      return forbidden(context);
    }
    const body = (await readJsonBody(context)) as { scenario?: unknown };
    const validation = validateScenario(body.scenario);
    if (!validation.ok) {
      return context.json({ error: "invalid_scenario", details: validation.errors }, 400);
    }
    // #39: client cannot self-assert exam-pool approval; review submit path alone promotes.
    // U8: the validation-stage basis is server-owned — a client-sent basis or
    // above-stage_0 stage saves without the basis, at the stage the store
    // already holds for exactly this content, else stage_0.
    const scenario = await coerceAuthoredScenarioWriteAgainstStore(persistence, body.scenario as Scenario);
    if (!persistence.saveAuthoredScenario) {
      return context.json({ error: "authored_scenario_persistence_unavailable" }, 503);
    }
    await persistence.saveAuthoredScenario(scenario);
    // An edit supersedes any in-memory review override for this version: the
    // listing must derive from the edited document (plus recorded decisions,
    // which the panel then shows as stale by content identity) instead of
    // the pre-edit scenario the submit path left behind.
    ctx.adminScenarioOverrides?.delete(`${scenario.scenarioId}:${scenario.version}`);
    // CH1: child-safety problems are shown as warnings on save. Saving a
    // draft is allowed so authors can fix them; approval blocks instead.
    return context.json(
      {
        saved: true,
        scenarioId: scenario.scenarioId,
        version: scenario.version,
        warnings: childSafetyProblems(scenario),
      },
      201,
    );
  };

  // U6c secrecy by ADDRESS, not by token presence. The full case (clinical
  // block and hidden facts included) is faculty/author content:
  // - LEARNER address (/scenarios, /scenarios/:id): ALWAYS the shared learner
  //   view (`createLearnerScenarioView`: no clinical block, no hidden facts,
  //   no manual rubric rows, plus the approved chart vitals text), for every
  //   role — a faculty token here still gets the learner view. U7: the
  //   learner SINGLE address serves only the newest APPROVED version (a
  //   newer draft must not shadow the approval a learner opens); when no
  //   version is approved it refuses with 404 reason "not_approved", which
  //   is distinct from a missing id ("authored_scenario_not_found"). The
  //   learner LIST still carries every version's learner view, as before.
  // - ADMIN address (/admin/authored-scenarios, /:id): the full case when
  //   `hasFacultyAccess(identity)`. The local default identity counts, as on
  //   every other admin route, so a tokenless caller in the default
  //   configuration gets the full case; a learner token gets 403. (No token
  //   is baked into any website — U6b's shipped dev admin token is gone.)
  // With the dev default identity disabled, tokenless requests are refused
  // by the middleware (401) before reaching either address.
  const forbidden = (context: Context<{ Variables: ApiAppVariables }>) =>
    context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);

  const listAuthoredScenarios =
    (address: "learner" | "admin") => async (context: Context<{ Variables: ApiAppVariables }>) => {
      if (address === "admin" && !hasFacultyAccess(context.get("identity"))) {
        return forbidden(context);
      }
      const scenarios = (await persistence.listAuthoredScenarios?.()) ?? [];
      return context.json({
        scenarios: address === "admin" ? scenarios : scenarios.map(createLearnerScenarioView),
      });
    };

  const getAuthoredScenario =
    (address: "learner" | "admin") => async (context: Context<{ Variables: ApiAppVariables }>) => {
      if (address === "admin" && !hasFacultyAccess(context.get("identity"))) {
        return forbidden(context);
      }
      const scenarioId = context.req.param("scenarioId") ?? "";
      if (address === "learner") {
        // U7: newest APPROVED version only (see the address rule above).
        // The list is the version-aware read; sinks without one fall back to
        // their latest-only read, which can only ever serve that latest
        // version when it happens to be the approved one.
        const listed = (await persistence.listAuthoredScenarios?.()) ?? [];
        const versions = listed.filter((candidate) => candidate.scenarioId === scenarioId);
        const pool = versions.length > 0
          ? versions
          : [(await persistence.getAuthoredScenario?.(scenarioId))].filter((candidate) => candidate !== undefined);
        if (pool.length === 0) {
          return context.json({ error: "authored_scenario_not_found" }, 404);
        }
        // RV1: a child case approved before the specialty statement existed
        // is not served as approved until its clinical step states
        // pediatrician again.
        const reviewDecisions = await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []);
        const approved = pool
          .filter((candidate) => candidate.status === "approved" && pediatricianClinicalApprovalCounts(candidate, reviewDecisions))
          .sort((a, b) => b.version - a.version)[0];
        if (!approved) {
          return context.json({ error: "authored_scenario_not_approved", reason: "not_approved" }, 404);
        }
        return context.json({ scenario: createLearnerScenarioView(approved) });
      }
      const scenario = await persistence.getAuthoredScenario?.(scenarioId);
      if (!scenario) {
        return context.json({ error: "authored_scenario_not_found" }, 404);
      }
      return context.json({ scenario });
    };

  app.post(routeById("save-authored-scenario").path, saveAuthoredScenario);
  app.post(legacySaveAuthoredScenarioPath, saveAuthoredScenario);
  app.get(routeById("list-authored-scenarios").path, listAuthoredScenarios("admin"));
  app.get(legacySaveAuthoredScenarioPath, listAuthoredScenarios("learner"));
  app.get(routeById("get-authored-scenario").path, getAuthoredScenario("admin"));
  app.get(legacyGetAuthoredScenarioPath, getAuthoredScenario("learner"));
}
