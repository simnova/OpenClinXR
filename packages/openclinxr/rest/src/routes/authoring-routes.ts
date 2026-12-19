import { routeById } from "@openclinxr/rest/route-catalog";
import { type Scenario, validateScenario } from "@openclinxr/shared-schemas";
import type { Context, Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import type { ApiAppVariables } from "../api-types.js";
import { readJsonBody } from "../json-body.js";
import { coerceAuthoredScenarioWrite } from "../scenario-review-promotion.js";
import { registerScenarioProposalRoutes } from "./scenario-proposal/index.js";

/**
 * Legacy authored-scenario paths. The admin SPA now calls the catalog paths
 * (/admin/authored-scenarios) because /scenarios is also an SPA page route;
 * these mounts keep existing API consumers working unchanged.
 */
const legacySaveAuthoredScenarioPath = "/scenarios";
const legacyGetAuthoredScenarioPath = "/scenarios/:scenarioId";

/** Authoring domain routes (composition-root migration). */
export function registerAuthoringRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { persistence } = ctx;
  registerScenarioProposalRoutes(app, ctx);

  const saveAuthoredScenario = async (context: Context<{ Variables: ApiAppVariables }>) => {
    const body = (await readJsonBody(context)) as { scenario?: unknown };
    const validation = validateScenario(body.scenario);
    if (!validation.ok) {
      return context.json({ error: "invalid_scenario", details: validation.errors }, 400);
    }
    // #39: client cannot self-assert exam-pool approval; review submit path alone promotes.
    const scenario = coerceAuthoredScenarioWrite(body.scenario as Scenario);
    if (!persistence.saveAuthoredScenario) {
      return context.json({ error: "authored_scenario_persistence_unavailable" }, 503);
    }
    await persistence.saveAuthoredScenario(scenario);
    // An edit supersedes any in-memory review override for this version: the
    // listing must derive from the edited document (plus recorded decisions,
    // which the panel then shows as stale by content identity) instead of
    // the pre-edit scenario the submit path left behind.
    ctx.adminScenarioOverrides?.delete(`${scenario.scenarioId}:${scenario.version}`);
    return context.json({ saved: true, scenarioId: scenario.scenarioId, version: scenario.version }, 201);
  };

  const listAuthoredScenarios = async (context: Context<{ Variables: ApiAppVariables }>) => {
    const scenarios = (await persistence.listAuthoredScenarios?.()) ?? [];
    return context.json({ scenarios });
  };

  const getAuthoredScenario = async (context: Context<{ Variables: ApiAppVariables }>) => {
    const scenarioId = context.req.param("scenarioId") ?? "";
    const scenario = await persistence.getAuthoredScenario?.(scenarioId);
    if (!scenario) {
      return context.json({ error: "authored_scenario_not_found" }, 404);
    }
    return context.json({ scenario });
  };

  app.post(routeById("save-authored-scenario").path, saveAuthoredScenario);
  app.post(legacySaveAuthoredScenarioPath, saveAuthoredScenario);
  app.get(routeById("list-authored-scenarios").path, listAuthoredScenarios);
  app.get(legacySaveAuthoredScenarioPath, listAuthoredScenarios);
  app.get(routeById("get-authored-scenario").path, getAuthoredScenario);
  app.get(legacyGetAuthoredScenarioPath, getAuthoredScenario);
}
