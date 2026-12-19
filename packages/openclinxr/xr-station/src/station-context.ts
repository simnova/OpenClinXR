/**
 * Station EHR / doorway context for the selected scenario
 * (#115 vitals honesty + #127 chart-row honesty).
 *
 * Title/subtitle/aria prefer an aligned runtime bundle. Vitals always go through
 * resolveInitialVitalsForScenario. Chief concern + interruption always go through
 * resolveChartFieldsForScenario — never scoring objectives or event-schedule tags.
 */

import {
  resolveChartFieldsForScenario,
  type ChartFieldAuthorshipStatus,
} from "./station-chart.js";
import type { ApprovedClinicalCaseInput } from "@openclinxr/scenario-fixtures/scenario-bank";
import {
  resolveInitialVitalsForScenario,
  type InitialVitalsAuthorshipStatus,
} from "./station-vitals.js";

/** U7: shown on the room's own panel when the loaded bundle does not belong to the case. */
export const BUNDLE_PLACEHOLDER_NOTE = "Room and people are placeholders for this case";

export type StationContextView = {
  title: string;
  subtitle: string;
  /** Set only when `bundleMismatch` is true: the room/bodies are another case's placeholders. */
  bundlePlaceholderNote?: string | undefined;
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
      subtitle: runtime.subtitle,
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
    subtitle:
      "Scenario-bank generated encounter with actor, room prop, equipment, and dialogue evidence selected by runtime bundle.",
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
