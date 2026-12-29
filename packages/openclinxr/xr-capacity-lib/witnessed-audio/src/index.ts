/** Public interface of @xr-capacity-lib/witnessed-audio, a part of @openclinxr/xr-capacity. */
export { WITNESSED_AUDIO_CONFIG, WITNESSED_AUDIO_MEMORY, WITNESSED_TARGET_WORKLET_SHA256, witnessedAudioConfigHash } from "./stage1-witnessed/audio/config.js";
export { WitnessedAudioPreparationError, prepareWitnessedDuplexAudio } from "./stage1-witnessed/audio/engine.js";
export type { AudioCounters, DuplexAudioOwnership, PrepareWitnessedAudioOptions, WitnessCounters, WitnessRecord, WitnessedAudioConfiguration, WitnessedAudioHandle, WitnessedAudioRecord } from "./stage1-witnessed/audio/types.js";
export { WitnessRecorder } from "./stage1-witnessed/audio/witness-recorder.js";
export { WITNESS_WORKLET_PROCESSOR, WITNESS_WORKLET_SOURCE } from "./stage1-witnessed/audio/witness-worklet.js";
