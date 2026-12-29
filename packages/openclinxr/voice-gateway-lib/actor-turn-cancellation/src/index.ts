/** Public interface of @voice-gateway-lib/actor-turn-cancellation, a part of @openclinxr/voice-gateway. */
export { ACTOR_TURN_EXECUTION_SEAM, ACTOR_TURN_TIMELINE_ORIGIN_MS, applyTurnCancellationDirective } from "./actor-turn-cancellation.js";
export type {
  ActorTurnCancelModality,
  ActorTurnCancellationAdapters,
  ActorTurnCancellationDirective,
  ActorTurnExecutionEnvelope,
  ActorTurnExecutionStartContext,
  ActorTurnModality,
  BoundedActorTurnExecution,
  CancellationApplication,
  PartialExecutionProvenance,
} from "./actor-turn-cancellation.js";
