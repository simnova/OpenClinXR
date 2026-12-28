import { buildDynamicEncounterFactoryPlanningProjection, edChestPainScenarioV3 } from "@openclinxr/scenario-fixtures";
import { edChestPainScenario, edChestPainScenarioV2 } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { DynamicEncounterFactoryProjectionArtifact, Scenario } from "@openclinxr/shared-schemas";

export const variantScenarioBank = [
  edChestPainScenario,
  edChestPainScenarioV2,
  edChestPainScenarioV3,
  ...scenarioBank.slice(1),
] as const satisfies readonly Scenario[];

export function buildDynamicEncounterFactoryProjectionArtifact(
  scenarios: readonly Scenario[] = scenarioBank,
  anchorScenarioId = edChestPainScenario.scenarioId,
): DynamicEncounterFactoryProjectionArtifact {
  const projection = buildDynamicEncounterFactoryPlanningProjection(scenarios, anchorScenarioId);
  const anchorIndex = scenarios.findIndex((scenario) => scenario.scenarioId === anchorScenarioId);
  const normalizedAnchorIndex = Math.max(anchorIndex, 0);
  const scenarioBankSlice = scenarios.slice(normalizedAnchorIndex, normalizedAnchorIndex + 3);

  return {
    schemaVersion: "openclinxr.dynamic-encounter-factory-projection-artifact.v1",
    source: "scenario_bank_dynamic_encounter_factory_projection_artifact",
    claimBoundary: "review_gated_factory_metadata_only",
    anchorScenarioId,
    nextFactoryPlanningScenarioId: projection.nextFactoryPlanningScenarioId,
    nextFactoryPlanningScenarioSelectionMode: projection.nextFactoryPlanningScenarioSelectionMode,
    learnerUseBoundary: projection.learnerUseBoundary,
    scenarioBankSlice,
  };
}
