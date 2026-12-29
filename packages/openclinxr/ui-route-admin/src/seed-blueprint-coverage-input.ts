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
 * fetch is made. Each picked case contributes the coverage facts its queue
 * item carries — its setting, safety-critical trace tags and actor roles,
 * copied by the queue producer from the case record. A queue item without
 * facts (an older payload, or a station with no case record behind it)
 * contributes empty coverage, so the panel can only report those dimensions
 * as not known rather than missing. Requirements are the blueprint's own
 * topics: each slot environment (minimumStations = slots requiring it) and
 * each required safety-critical trace tag. The other dimensions stay
 * unconfigured; the panel names them instead of treating them as gaps.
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
      coverage: coverageFromFacts(station.coverageFacts),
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

function coverageFromFacts(
  facts: ExamStationRunQueue["stationQueue"][number]["coverageFacts"],
): SamplingPlanCoverage {
  return {
    specialty: [],
    environment: facts?.environmentId ? [facts.environmentId] : [],
    actor_role: facts?.actorRoles ?? [],
    safety_critical_event: facts?.safetyCriticalTraceTags ?? [],
    communication: [],
    reasoning: [],
    synthesis: [],
    pressure_profile: [],
  };
}
