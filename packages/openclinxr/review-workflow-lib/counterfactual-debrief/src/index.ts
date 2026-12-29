/** Public interface of @review-workflow-lib/counterfactual-debrief, a part of @openclinxr/review-workflow. */
export type {
  CounterfactualCheckpoint,
  CounterfactualReleaseGate,
  LearnerAttemptRecord,
  ReviewedAlternative,
} from "./counterfactual-debrief.js";
export {
  buildCounterfactualCheckpoint,
  buildCounterfactualDebrief,
  COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE,
  COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR,
} from "./counterfactual-debrief.js";
