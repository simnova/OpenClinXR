/** Public stage1-witnessed contracts consumed by Quest capacity tooling. */
export { WITNESSED_AUDIO_CONFIG } from "@xr-capacity-lib/witnessed-audio";
export { prepareWitnessedDuplexAudio } from "../stage1-witnessed/audio/index.js";
export type { WitnessedAudioHandle } from "@xr-capacity-lib/witnessed-audio";
export { WITNESS_WORKLET_SOURCE } from "@xr-capacity-lib/witnessed-audio";
export { createWitnessedStage1 } from "@xr-capacity-lib/witnessed-shell";
export type { WitnessedStage1Metadata } from "@xr-capacity-lib/witnessed-shell";
export { WitnessedAudioPreparationError } from "@xr-capacity-lib/witnessed-audio";
export type { WitnessedAudioRecord, PrepareWitnessedAudioOptions, WitnessCounters, AudioCounters } from "@xr-capacity-lib/witnessed-audio";
export { WitnessRecorder } from "@xr-capacity-lib/witnessed-audio";
export { IMMUTABLE_TARGET_WORKLET_SHA256, WITNESSED_PROTOCOL_SHA256, gradeWitnessedCohort, gradeWitnessedRun, parseWitnessedStage1Record } from "@xr-capacity-lib/witnessed-shell";
export type { WitnessedStage1Record, WitnessedStage1Release } from "@xr-capacity-lib/witnessed-shell";
