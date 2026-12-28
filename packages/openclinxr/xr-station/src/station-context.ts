/**
 * Station EHR / doorway context for the selected scenario
 * (#115 vitals honesty + #127 chart-row honesty).
 *
 * Title/subtitle/aria prefer an aligned runtime bundle. Vitals always go through
 * resolveInitialVitalsForScenario. Chief concern + interruption always go through
 * resolveChartFieldsForScenario — never scoring objectives or event-schedule tags.
 */

import type { ApprovedClinicalCaseInput } from "@openclinxr/scenario-fixtures/scenario-bank";
import {
  type ChartFieldAuthorshipStatus,
  resolveChartFieldsForScenario,
} from "./station-chart.js";
import {
  type InitialVitalsAuthorshipStatus,
  resolveInitialVitalsForScenario,
} from "./station-vitals.js";

/** U7: shown on the room's own panel when the loaded bundle does not belong to the case. */
export const BUNDLE_PLACEHOLDER_NOTE = "Room and people are placeholders for this case";

/** U7b: the factory sentence a student was shown instead of a plain setting line. */
const SCENARIO_BANK_SUBTITLE =
  "Scenario-bank generated encounter with actor, room prop, equipment, and dialogue evidence selected by runtime bundle.";
/** U7b: plain replacement wherever the scenario-bank sentence would have been shown. */
const PLAIN_GENERATED_ROOM_SUBTITLE = "This encounter uses a generated room.";

function plainSubtitleForRuntime(runtimeSubtitle: string): string {
  return runtimeSubtitle === SCENARIO_BANK_SUBTITLE ? PLAIN_GENERATED_ROOM_SUBTITLE : runtimeSubtitle;
}

function subtitleForResolvedCase(scenario: ApprovedClinicalCaseInput | null | undefined): string {
  const name = scenario?.environment?.name?.trim() ?? "";
  if (name.length === 0) {
    return "";
  }
  const description = scenario?.environment?.description?.trim() ?? "";
  return description.length > 0 && description !== name ? `${name} — ${description}` : name;
}

export type StationContextView = {
  title: string;
  subtitle: string;
  /** Set only when `bundleMismatch` is true: the room/bodies are another case's placeholders. */
  bundlePlaceholderNote?: string | undefined;
  /** Shown to the learner when this case is played without a required review. */
  caseReviewNote?: string | undefined;
  chiefConcern: string;
  chiefConcernAuthorship: ChartFieldAuthorshipStatus;
  chiefConcernEhrRowLabel: string;
  initialVitals: string;
  initialVitalsAuthorship: InitialVitalsAuthorshipStatus;
  presentedAsChartedVitals: boolean;
  vitalsEhrRowLabel: string;
  interruption: string;
  interruptionAuthorship: ChartFieldAuthorshipStatus;
  interruptionEhrRowLabel: string;
  stageAriaLabel: string;
  canvasAriaLabel: string;
};

export type RuntimeStationContextInput = {
  title: string;
  subtitle: string;
  chiefConcern: string;
  initialVitals?: string;
  initialVitalsAuthorship?: string;
  interruption: string;
  stageAriaLabel: string;
  canvasAriaLabel: string;
};

function titleFromScenarioId(scenarioId: string): string {
  return scenarioId
    .replace(/_v\d+$/u, "")
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Build the learner-facing station context.
 * Vitals + chart rows are SSOT from resolve helpers even when the shipped bundle
 * still carries stale objectives / schedule tags / prose.
 */
export function stationContextForScenario(input: {
  scenarioId: string;
  runtimeContext?: RuntimeStationContextInput | null | undefined;
  bundleMismatch?: boolean | undefined;
  /** The resolved case when the caller holds it; an approved case's authored first vitals chart from it (U6). */
  scenario?: ApprovedClinicalCaseInput | null | undefined;
}): StationContextView {
  const vitals = resolveInitialVitalsForScenario(input.scenarioId, input.scenario);
  // U7: chief concern reads the passed resolved case when the caller holds
  // one; no case passed keeps the bank lookup exactly as before.
  const chart = resolveChartFieldsForScenario(input.scenarioId, input.scenario);
  const runtime = input.runtimeContext;
  if (!input.bundleMismatch && runtime) {
    return {
      title: runtime.title,
      subtitle: plainSubtitleForRuntime(runtime.subtitle),
      // #127: never pass through shipped chiefConcern / interruption — they may print the test.
      chiefConcern: chart.chiefConcern,
      chiefConcernAuthorship: chart.chiefConcernAuthorship,
      chiefConcernEhrRowLabel: chart.chiefConcernEhrRowLabel,
      initialVitals: vitals.rawValue,
      initialVitalsAuthorship: vitals.authorshipStatus,
      presentedAsChartedVitals: vitals.presentedAsChartedVitals,
      vitalsEhrRowLabel: vitals.ehrRowLabel,
      interruption: chart.interruption,
      interruptionAuthorship: chart.interruptionAuthorship,
      interruptionEhrRowLabel: chart.interruptionEhrRowLabel,
      stageAriaLabel: runtime.stageAriaLabel,
      canvasAriaLabel: runtime.canvasAriaLabel,
    };
  }
  // U7: a resolved case's own title beats the id-derived one; with no case
  // (or no title on it) the id-derived title is exactly as before.
  const title = input.scenario?.title?.trim() ? input.scenario.title.trim() : titleFromScenarioId(input.scenarioId);
  return {
    title,
    ...(input.bundleMismatch ? { bundlePlaceholderNote: BUNDLE_PLACEHOLDER_NOTE } : {}),
    // U7b: a resolved case shows its own room in plain words (nothing when it
    // has none); with no case held, built-ins get the plain generated-room line.
    subtitle: input.scenario ? subtitleForResolvedCase(input.scenario) : PLAIN_GENERATED_ROOM_SUBTITLE,
    chiefConcern: chart.chiefConcern,
    chiefConcernAuthorship: chart.chiefConcernAuthorship,
    chiefConcernEhrRowLabel: chart.chiefConcernEhrRowLabel,
    initialVitals: vitals.rawValue,
    initialVitalsAuthorship: vitals.authorshipStatus,
    presentedAsChartedVitals: vitals.presentedAsChartedVitals,
    vitalsEhrRowLabel: vitals.ehrRowLabel,
    interruption: chart.interruption,
    interruptionAuthorship: chart.interruptionAuthorship,
    interruptionEhrRowLabel: chart.interruptionEhrRowLabel,
    stageAriaLabel: `${title} station scene`,
    canvasAriaLabel: `3D ${title} preview`,
  };
}
