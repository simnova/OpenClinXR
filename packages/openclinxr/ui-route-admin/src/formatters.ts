/**
 * Formatter-only module: every export is a formatter. No validators.
 *
 * Six of these already existed in @openclinxr/ui-shared under *Workbench* names
 * (admin-workbench-format.ts). The composition-root migration re-created them here
 * byte-for-byte before that was noticed, so they are re-exported rather than
 * redefined: one implementation, the name the workbenches call it by.
 */

import { safeUserFacingClaimLanguage, scoreUseCopy, validationStageCopy } from "@openclinxr/domain/claim-language";
import {
  capabilityTagColor,
  countActorCommunicationProfiles,
  formatActorCommunicationProfileCoverage,
  formatDuration,
  pluralizeWorkbenchCount,
  uniqueWorkbenchValues,
} from "@openclinxr/ui-shared";

export { capabilityTagColor, countActorCommunicationProfiles, formatActorCommunicationProfileCoverage, formatDuration };

export const pluralize = pluralizeWorkbenchCount;
export const uniqueValues = uniqueWorkbenchValues;

const PLAIN_LABELS: Record<string, string> = {
  clinical: "Clinical",
  psychometric: "Psychometric",
  legal: "Legal",
  simulationQa: "Simulation QA",
  simulation_qa: "Simulation QA",
  abdomen_ruq: "abdomen, upper right",
  abdomen_rlq: "abdomen, lower right",
  abdomen_luq: "abdomen, upper left",
  abdomen_llq: "abdomen, lower left",
  abdomen_epigastric: "abdomen, upper middle",
  abdomen_suprapubic: "abdomen, lower middle",
  chest_r: "chest, right",
  chest_l: "chest, left",
  neck_anterior: "neck, front",
  neck_posterior: "neck, back",
};

/**
 * One shared plain-word label for the tokens that reach the review page:
 * gate dimensions, scheduled-event tags and touch body regions. Known
 * tokens keep the exact plain wording above; any other snake_case token
 * reads as words with a capital first letter ("vitals_review" →
 * "Vitals review").
 */
export function formatPlainLabel(token: string): string {
  const known = PLAIN_LABELS[token] ?? PLAIN_LABELS[token.toLowerCase()];
  if (known !== undefined) return known;
  const words = token.replaceAll("_", " ").trim();
  if (words.length === 0) return words;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export function formatScenarioGovernanceNotice(scenario: { governance: { scoreUseLabel: string; validationStage: string } }): string {
  const scoreUseNotice = (scoreUseCopy as Record<string, string>)[scenario.governance.scoreUseLabel]
    ?? safeUserFacingClaimLanguage.formativeAssessment;
  const validationNotice = (validationStageCopy as Record<string, string>)[scenario.governance.validationStage]
    ?? safeUserFacingClaimLanguage.humanReview;

  return `${scoreUseNotice} ${validationNotice} ${safeUserFacingClaimLanguage.syntheticScenario}`;
}
