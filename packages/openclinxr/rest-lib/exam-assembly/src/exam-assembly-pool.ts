import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";
import { pediatricianClinicalApprovalCounts } from "@openclinxr/case-approval";

/**
 * Assembly pool = fixture bank UNION persisted authored scenarios.
 *
 * The case bank is a LIBRARY (station-selection.ts): fixtures stay so seed blueprints and pilot
 * demos do not break when authored work appears. Authored wins on scenarioId clash (reversible
 * default). Only approved authored scenarios enter the pool — draft authored work can be listed
 * and started individually, but must not become exam stations until approved.
 */
type ExamAssemblyPoolPersistence = {
  listAuthoredScenarios?: () => Promise<Scenario[]> | Scenario[];
  listScenarioReviewDecisions?:
    | (() => Promise<Parameters<typeof pediatricianClinicalApprovalCounts>[1]> | Parameters<typeof pediatricianClinicalApprovalCounts>[1]);
};

export async function buildExamAssemblyScenarioPool(
  persistence: ExamAssemblyPoolPersistence,
): Promise<Scenario[]> {
  const authored = (await Promise.resolve(persistence.listAuthoredScenarios?.() ?? [])) as Scenario[];
  const reviewDecisions = await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []);
  // RV1: a child case approved before the specialty statement existed is
  // not playable as approved until its clinical step states pediatrician.
  const approvedAuthored = authored.filter(
    (scenario) => scenario.status === "approved" && pediatricianClinicalApprovalCounts(scenario, reviewDecisions),
  );

  const fixtureIds = new Set(scenarioBank.map((scenario) => scenario.scenarioId));
  const authoredById = new Map(approvedAuthored.map((scenario) => [scenario.scenarioId, scenario]));

  // Fixtures first (authored override in place), then authored-only ids appended in persistence order.
  const pool: Scenario[] = scenarioBank.map((fixture) => authoredById.get(fixture.scenarioId) ?? fixture);
  for (const scenario of approvedAuthored) {
    if (!fixtureIds.has(scenario.scenarioId)) {
      pool.push(scenario);
    }
  }
  return pool;
}
