import type { ExamBlueprint, ExamStationRunQueue } from "@ui-route-admin-lib/review-promotion";
import type {
  BuildSamplingPlanInput,
  SamplingPlanCoverage,
  SamplingPlanCoverageRequirement,
  SamplingPlanScenarioRevision,
} from "@ui-route-admin-lib/sampling-plan";

/**
 * Build the sampling-plan input for the seed form already loaded on the
 * /exam-forms page: the blueprint and the picked case per station come from
 * `getStep2CsSeedBlueprint` / `getStep2CsSeedStationRunQueue`, so no extra
 * fetch is made. The loaded queue carries no per-case construct tags, so
 * each picked case contributes empty coverage: the panel then reports every
 * configured blueprint requirement as a gap instead of claiming coverage
 * the page data cannot verify. Requirements are the blueprint's own topics:
 * each slot environment (minimumStations = slots requiring it) and each
 * required safety-critical trace tag. The other dimensions stay
 * unconfigured, which the panel reports as activation blockers.
 * Returns undefined when no station has a picked case.
 */
export function buildSeedBlueprintCoverageInput(
  blueprint: ExamBlueprint,
  stationRunQueue: ExamStationRunQueue,
): BuildSamplingPlanInput | undefined {
  const selections = stationRunQueue.stationQueue.flatMap((station) => {
    if (!station.scenarioId) {
      return [];
    }
    const scenario: SamplingPlanScenarioRevision = {
      scenarioId: station.scenarioId,
      scenarioVersion: station.scenarioVersion ?? 1,
      title: station.label,
      // governance_blocked cases are approved scenarios whose governance
      // gate fails elsewhere on the page; draft_blocked are not approved.
      status: station.status === "draft_blocked" ? "draft" : "approved",
      coverage: emptyCoverage(),
    };
    return [{ slotId: station.slotId, scenario }];
  });
  if (selections.length === 0) {
    return undefined;
  }
  const requirements: SamplingPlanCoverageRequirement[] = [
    ...environmentRequirements(blueprint),
    ...blueprint.requiredSafetyCriticalTraceTags.map(
      (value): SamplingPlanCoverageRequirement => ({
        requirementId: `safety_critical_event_${value}`,
        dimension: "safety_critical_event",
        value,
        minimumStations: 1,
      }),
    ),
  ];
  return {
    // The seed blueprint carries no separate form id or version numbers;
    // its id pins the form and version 1 pins the seed revision.
    examFormId: blueprint.blueprintId,
    planVersion: 1,
    blueprintRevision: { blueprint, blueprintVersion: 1, requirements },
    selections,
  };
}

function environmentRequirements(blueprint: ExamBlueprint): SamplingPlanCoverageRequirement[] {
  const slotsByEnvironment = new Map<string, number>();
  for (const slot of blueprint.stationSlots) {
    for (const environmentId of new Set(slot.requiredEnvironmentIds)) {
      slotsByEnvironment.set(environmentId, (slotsByEnvironment.get(environmentId) ?? 0) + 1);
    }
  }
  return [...slotsByEnvironment.entries()].map(
    ([value, minimumStations]): SamplingPlanCoverageRequirement => ({
      requirementId: `environment_${value}`,
      dimension: "environment",
      value,
      minimumStations,
    }),
  );
}

function emptyCoverage(): SamplingPlanCoverage {
  return {
    specialty: [],
    environment: [],
    actor_role: [],
    safety_critical_event: [],
    communication: [],
    reasoning: [],
    synthesis: [],
    pressure_profile: [],
  };
}
