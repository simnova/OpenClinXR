import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";

export function approvedExam() {
  const scenarioIds = ["peds_asthma_parent_anxiety_v1", "ed_chest_pain_priority_v1"];
  const scenarios = new Map<string, Scenario>();
  for (const scenarioId of scenarioIds) {
    const fixture = scenarioBank.find((entry) => entry.scenarioId === scenarioId);
    if (!fixture) throw new Error(`Missing fixture: ${scenarioId}`);
    scenarios.set(scenarioId, {
      ...structuredClone(fixture),
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
      governance: {
        ...fixture.governance,
        validationStage: "stage_1_expert_reviewed",
        scoreUseLabel: "formative_local_only",
      },
    });
  }
  return {
    scenarioIds,
    catalog: {
      getAuthoredScenario(id: string) {
        const scenario = scenarios.get(id);
        if (!scenario) throw new Error(`Unexpected scenario: ${id}`);
        return scenario;
      },
    },
  };
}
