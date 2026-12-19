import { initialDialogueTextForScenario } from "@openclinxr/xr-dialogue/package-actor-turn";
import type { ActorDialogueDeps } from "./types.js";

export function initialDialogueTextForSelectedScenario(deps: Pick<
  ActorDialogueDeps,
  "encounterBundle" | "selectedScenarioId" | "isSelectedScenarioRuntimeBundleMismatch" | "resolvedScenario" | "explicitCaseLoadingText"
>): string {
  return initialDialogueTextForScenario({
    scenarioId: deps.selectedScenarioId(),
    scenario: deps.resolvedScenario?.(),
    runtimeInitialDialogueText:
      deps.encounterBundle().sceneManifest.stationContext?.initialDialogueText,
    bundleMismatch: deps.isSelectedScenarioRuntimeBundleMismatch(),
    loadingText: deps.explicitCaseLoadingText?.(),
  });
}
