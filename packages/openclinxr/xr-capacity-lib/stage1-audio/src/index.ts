/** Public interface of @xr-capacity-lib/stage1-audio, a part of @openclinxr/xr-capacity. */
export { DUPLEX_AUDIO_CONFIG, sha256AudioBytes } from "./stage1/audio/config.js";
export { prepareDuplexAudio } from "./stage1/audio/engine.js";
export { AUDIO_ROW_WIDTH, AudioWindowRecorder, readAudioCounters } from "./stage1/audio/recorder.js";
export type { AudioCounters, AudioHealthWindow, AudioMarkAck, AudioMarkLabel, AudioNodeLatch, AudioNodeRecord, DuplexAudioConfiguration, DuplexAudioHandle, DuplexAudioOwnership, DuplexAudioRecord, DuplexAudioResources, PrepareDuplexAudioOptions } from "./stage1/audio/types.js";
export { DUPLEX_WORKLET_PROCESSOR, DUPLEX_WORKLET_SOURCE } from "./stage1/audio/worklet.js";
export { normalizeAudioSettings } from "./stage1/grading/audio.js";
export { STAGE1_ORDER, gradeStage1Run } from "./stage1/grading/run.js";
export type { Stage1Distribution, Stage1Mode, Stage1PairedDescription, Stage1Record, Stage1Release, Stage1ScheduledSlot, Stage1Slot } from "./stage1/grading/types.js";
