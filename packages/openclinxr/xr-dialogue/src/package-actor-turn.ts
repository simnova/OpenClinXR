/**
 * Public package-actor-turn subpath: actor-turn playback and dialogue speech
 * for package consumers (consumer-driven contracts, class "package").
 *
 * Narrow re-export — only the symbols real package consumers bind.
 * Apps/ui-xr keeps "."; tools and evidence use their own entrypoints.
 */

export type { LiveActorTurnConsumption } from "@xr-dialogue-lib/actor-turn-playback";
export { resolveLiveActorTurnForTrace } from "@xr-dialogue-lib/actor-turn-playback";
export type { ActorTurnPlayback } from "@xr-dialogue-lib/actor-turn-playback";
export { playFrozenActorTurnOnSlot } from "@xr-dialogue-lib/actor-turn-playback";
export { phonemesForText, visemesForText } from "@xr-dialogue-lib/actor-turn-playback";
export type { InitialDialogueScenarioInput } from "@xr-dialogue-lib/actor-turn-playback";
export { initialDialogueTextForScenario } from "@xr-dialogue-lib/actor-turn-playback";
export type { SttWord } from "@xr-dialogue-lib/live-stt";
export { buildPhonePlan } from "@xr-dialogue-lib/live-stt";
export { requestUnscriptedLiveTurn } from "./live-voice-turn-client.js";
export { attachBakedCuesToSpeech } from "@xr-dialogue-lib/cue-prep";
