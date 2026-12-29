/** Public stage1-witnessed contracts consumed by Quest capacity tooling. */
export { WITNESSED_AUDIO_CONFIG } from "@xr-capacity-lib/witnessed-audio";
export { prepareWitnessedDuplexAudio } from "../stage1-witnessed/audio/index.js";
export type { WitnessedAudioHandle } from "@xr-capacity-lib/witnessed-audio";
export { WITNESS_WORKLET_SOURCE } from "@xr-capacity-lib/witnessed-audio";
export { createWitnessedStage1 } from "../stage1-witnessed/shell/controller.js";
export type { WitnessedStage1Metadata } from "../stage1-witnessed/shell/types.js";
export { WitnessedAudioPreparationError } from "@xr-capacity-lib/witnessed-audio";
export type { WitnessedAudioRecord, PrepareWitnessedAudioOptions, WitnessCounters, AudioCounters } from "@xr-capacity-lib/witnessed-audio";
export { WitnessRecorder } from "@xr-capacity-lib/witnessed-audio";
