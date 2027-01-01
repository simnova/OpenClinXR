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
 *
 * MVP8B: a retired stored version retires its case for new exams unless a NEWER version is
 * approved. A built-in fixture whose stored documents carry a retired version at or above the
 * fixture's version must not come back through the fixture fallback, and an approved version
 * at or below a retired version of the same case is not offered either.
 */
type ExamAssemblyPoolPersistence = {
  listAuthoredScenarios?: () => Promise<Scenario[]> | Scenario[];
  listScenarioReviewDecisions?:
    | (() => Promise<Parameters<typeof pediatricianClinicalApprovalCounts>[1]> | Parameters<typeof pediatricianClinicalApprovalCounts>[1]);
};

/** True when the stored documents retire this version: a retired document for the same
 * case at the same or a higher version number, whichever way it was approved. */
export function retiredAtOrAbove(stored: readonly Scenario[], candidate: Pick<Scenario, "scenarioId" | "version">): boolean {
  return stored.some(
    (scenario) =>
      scenario.scenarioId === candidate.scenarioId
      && scenario.status === "retired"
      && scenario.version >= candidate.version,
  );
}

export async function buildExamAssemblyScenarioPool(
  persistence: ExamAssemblyPoolPersistence,
): Promise<Scenario[]> {
  const authored = (await Promise.resolve(persistence.listAuthoredScenarios?.() ?? [])) as Scenario[];
  const reviewDecisions = await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []);
  // RV1: a child case approved before the specialty statement existed is
  // not playable as approved until its clinical step states pediatrician.
  const approvedAuthored = authored.filter(
    (scenario) =>
      scenario.status === "approved"
      && pediatricianClinicalApprovalCounts(scenario, reviewDecisions)
      && !retiredAtOrAbove(authored, scenario),
  );

  const fixtureIds = new Set(scenarioBank.map((scenario) => scenario.scenarioId));
  // Newest approved version wins per case id, so a newer approved version
  // replaces the fixture (and any older approved copy) in place.
  const authoredById = new Map<string, Scenario>();
  for (const scenario of approvedAuthored) {
    const current = authoredById.get(scenario.scenarioId);
    if (current === undefined || scenario.version > current.version) {
      authoredById.set(scenario.scenarioId, scenario);
    }
  }

  // Fixtures first (authored override in place), then authored-only ids appended in persistence order.
  // A fixture retired by a stored document is left out entirely; a newer approved
  // authored version above that retirement still enters through the override.
  const pool: Scenario[] = [];
  for (const fixture of scenarioBank) {
    const override = authoredById.get(fixture.scenarioId);
    if (override !== undefined) {
      pool.push(override);
    } else if (!retiredAtOrAbove(authored, fixture)) {
      pool.push(fixture);
    }
  }
  // The map keeps each id at its first place in persistence order, with its newest approved version.
  for (const scenario of authoredById.values()) {
    if (!fixtureIds.has(scenario.scenarioId)) {
      pool.push(scenario);
    }
  }
  return pool;
}
