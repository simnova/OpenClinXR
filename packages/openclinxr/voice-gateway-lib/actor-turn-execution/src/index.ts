/** Public interface of @voice-gateway-lib/actor-turn-execution, a part of @openclinxr/voice-gateway. */
export type { ActorTurnExecutionEnvelope, FrozenActorTurnPlanForExecution } from "./actor-turn-execution.js";
export { executeFrozenActorTurn } from "./actor-turn-execution.js";
export type { CarryLearnerSttInterruptionResult } from "./carry-learner-stt-interruption.js";
export { carryLearnerSttInterruptionOntoActorTurn } from "./carry-learner-stt-interruption.js";
export type { LearnerSttInput, LearnerSttRecord } from "./learner-stt-adapter.js";
export { transcribeLearnerAudio } from "./learner-stt-adapter.js";
