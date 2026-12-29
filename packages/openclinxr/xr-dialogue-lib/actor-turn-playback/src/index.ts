/** Public interface of @xr-dialogue-lib/actor-turn-playback, a part of @openclinxr/xr-dialogue. */
export type { LiveActorTurnConsumption, UiXrExpressionEmotion, UiXrExpressionWeights } from "./actor-turn-plan-consumption.js";
export { consumeLiveActorTurn, expressionWeightsForEmotion, liveActorTurnFromPayload, registerLiveActorTurn, registerOwnedLiveActorTurn, resolveLiveActorTurnForTrace, unregisterOwnedLiveActorTurn } from "./actor-turn-plan-consumption.js";
export type { ActorTurnLiveSlot, ActorTurnPlayback, ActorTurnPlaybackAdapters } from "./actor-turn-playback.js";
export { ACTOR_TURN_PLAYBACK_CLOCK_KIND, ACTOR_TURN_PLAYBACK_DRIFT_TOLERANCE_MS, cleanupActorTurnLiveSlot, playFrozenActorTurn, playFrozenActorTurnOnSlot } from "./actor-turn-playback.js";
export type { ActorTurnExecutionArtifacts, ActorTurnPlayerAdapters, ActorTurnPlayerBlockReason, ActorTurnPlayerResult, GazeTargetKind } from "./actor-turn-player.js";
export { digestActorTurnPlan, playIdentityBoundActorTurn } from "./actor-turn-player.js";
export { DIALOGUE_PRONUNCIATIONS } from "./dialogue-pronunciations.js";
export { phonemesForText, visemesForText } from "./dialogue-visemes.js";
export type { InitialDialogueScenarioInput } from "./initial-dialogue-text.js";
export { initialDialogueTextForScenario } from "./initial-dialogue-text.js";
