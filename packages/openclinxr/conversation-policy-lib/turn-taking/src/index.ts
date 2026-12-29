/** Public interface of @conversation-policy-lib/turn-taking, a part of @openclinxr/conversation-policy. */
export { resolveLearnerBargeIn } from "./barge-in.js";
export type { LearnerSttBargeInRecord } from "./learner-stt-barge-in.js";
export { resolveLearnerBargeInFromStt } from "./learner-stt-barge-in.js";
export type { ArbitrateTurnTakingInput } from "./turn-taking.js";
export { arbitrateTurnTaking } from "./turn-taking.js";
export type { ActorTurnInProgress, BargeInContext, BargeInOutcome, BargeInResolution, HistoryTakingCoverageSpec, HistoryTakingCoverageState, HistoryTakingCoverageUpdateInput, HistoryTakingCoverageUpdateResult, HistoryTakingDomain, LearnerBargeInInput, TurnCancellationDirective, TurnTakingDecision } from "./types.js";
export { CONVERSATION_CLAIM_SCOPE, CONVERSATION_NOT_EVIDENCE_FOR } from "./types.js";
