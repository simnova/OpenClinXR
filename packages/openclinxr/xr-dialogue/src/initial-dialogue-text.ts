/**
 * Mock Dialogue line for the selected station (#107 + #113).
 *
 * SSOT is the patient actor's `openingUtterance` on the scenario bank — not a hardcoded
 * runtime table, and never `demeanor` (stage direction for emotion, not speech).
 *
 * Prefer the bank-authored line when present so a regenerated bundle that still carries
 * stale demeanor-as-speech cannot win. Bundle text is only used when the bank has no
 * opening utterance (loud absence still preferred over inventing speech).
 */

import { findScenarioFixtureById } from "@openclinxr/scenario-fixtures/scenario-bank";

const MISSING_OPENING = "[missing patient opening utterance]";

/** U7: the resolved case a caller already holds; its patient speaks first. */
export type InitialDialogueScenarioInput = {
  actors?:
    | ReadonlyArray<{
        actorId?: string | null | undefined;
        role?: string | null | undefined;
        displayName?: string | null | undefined;
        openingUtterance?: string | null | undefined;
        demeanor?: string | null | undefined;
      }>
    | null
    | undefined;
};

function patientOf(source: InitialDialogueScenarioInput | undefined | null) {
  return source?.actors?.find((actor) => actor.role === "patient") ?? source?.actors?.[0];
}

/**
 * Resolve the Mock Dialogue panel text for a station.
 * Bank patient openingUtterance is authoritative when present.
 * U7: a passed resolved case is authoritative instead — its patient
 * opening (or a loud missing-opening line) never falls back to bank or
 * runtime-bundle speech, so no built-in case's sentence can be spoken
 * for an authored case.
 */
export function initialDialogueTextForScenario(input: {
  scenarioId: string;
  scenario?: InitialDialogueScenarioInput | null | undefined;
  runtimeInitialDialogueText?: string | null | undefined;
  bundleMismatch?: boolean | undefined;
  /** U7b: text shown while the caller's explicit case is still arriving (no speech from any other case). */
  loadingText?: string | null | undefined;
}): string {
  if (!input.scenario && input.loadingText) {
    return input.loadingText;
  }
  if (input.scenario) {
    const resolvedPatient = patientOf(input.scenario);
    const resolvedOpening = resolvedPatient?.openingUtterance?.trim() ?? "";
    if (resolvedPatient?.displayName && resolvedOpening.length > 0) {
      return `${resolvedPatient.displayName}: ${resolvedOpening}`;
    }
    if (resolvedPatient?.displayName) {
      return `${resolvedPatient.displayName}: ${MISSING_OPENING}`;
    }
    return `Patient: ${MISSING_OPENING}`;
  }
  const scenario = findScenarioFixtureById(input.scenarioId);
  const patient =
    scenario?.actors.find((actor) => actor.role === "patient") ?? scenario?.actors[0];
  const opening = patient?.openingUtterance?.trim() ?? "";
  if (patient?.displayName && opening.length > 0) {
    return `${patient.displayName}: ${opening}`;
  }

  // No bank-authored opening: never speak demeanor. Prefer aligned bundle only if it
  // does not look like demeanor-as-speech; otherwise loud absence.
  if (
    !input.bundleMismatch &&
    input.runtimeInitialDialogueText &&
    patient?.demeanor &&
    !input.runtimeInitialDialogueText.includes(patient.demeanor)
  ) {
    return input.runtimeInitialDialogueText;
  }
  if (patient?.displayName) {
    return `${patient.displayName}: ${MISSING_OPENING}`;
  }
  return `Patient: ${MISSING_OPENING}`;
}

/** Bank patient displayName for a station (empty when unknown); a passed resolved case wins (U7). */
export function bankPatientDisplayNameForScenario(
  scenarioId: string,
  scenario?: InitialDialogueScenarioInput | null | undefined,
): string {
  const patient = scenario ? patientOf(scenario) : patientOf(findScenarioFixtureById(scenarioId));
  return patient?.displayName ?? "";
}
