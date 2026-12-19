import type { Scenario } from "./schema-types.js";

/**
 * The one save rule for editing a case that may no longer be saved over in
 * place (F1; moved here from the admin new-case model so the recipe graph
 * and the case form share it instead of copying it).
 *
 * True when the loaded case may no longer be saved over: it is approved or
 * retired, or any review gate is approved or in review. Saving such a case
 * starts a new draft version instead; the sealed version stays exactly as
 * it was — approved versions stay playable.
 */
export function caseNeedsNewDraftVersion(scenario: Scenario): boolean {
  if (scenario.status !== "draft") {
    return true;
  }
  return Object.values(scenario.review).some((gate) => gate === "approved" || gate === "in_review");
}

/**
 * The fork itself: same case content, next version number, draft status,
 * every review gate back to draft, and the stage/basis the sealed version
 * earned dropped (a new draft is at stage_0 until review earns a stage).
 * The input is not mutated.
 */
export function forkScenarioAsNextDraft(scenario: Scenario): Scenario {
  const governance: Scenario["governance"] & { validationStageBasis?: unknown } = { ...scenario.governance };
  delete governance.validationStageBasis;
  governance.validationStage = "stage_0_synthetic_draft";
  return {
    ...scenario,
    version: scenario.version + 1,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    governance,
  };
}
