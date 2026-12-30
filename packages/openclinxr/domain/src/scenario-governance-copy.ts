import type { ScenarioGovernance } from "@openclinxr/shared-schemas";
import {
  assertSafeClaimLanguage,
  safeUserFacingClaimLanguage,
  scoreUseCopy,
  validationStageCopy,
} from "./claim-language-mod.js";

export type ScenarioGovernanceCopy = {
  scoreUseNotice: string;
  validationNotice: string;
  syntheticCaseNotice: string;
  humanReviewNotice: string;
};

export function buildScenarioGovernanceCopy(governance: ScenarioGovernance): ScenarioGovernanceCopy {
  return {
    scoreUseNotice: assertSafeClaimLanguage(scoreUseCopy[governance.scoreUseLabel]),
    validationNotice: assertSafeClaimLanguage(validationStageCopy[governance.validationStage]),
    syntheticCaseNotice: safeUserFacingClaimLanguage.syntheticScenario,
    humanReviewNotice: safeUserFacingClaimLanguage.humanReview,
  };
}
