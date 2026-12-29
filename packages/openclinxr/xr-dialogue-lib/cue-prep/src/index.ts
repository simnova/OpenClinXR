/** Public interface of @xr-dialogue-lib/cue-prep, a part of @openclinxr/xr-dialogue. */
export type { DiagnosticMouthCue, PlaybackBuffer, PlaybackContext, PlaybackIdentity, PlaybackSource } from "./actor-audio-prepared-data.js";
export { convertRhubarb, cuesAdmissible, decodePcm16MonoWav, hasPreparedEntry } from "./actor-audio-prepared-data.js";
export type { BakedMouthCuesLoad, MouthCuesDocument } from "./viseme-baked-cues.js";
export { attachBakedCuesToSpeech, bakedCuesDurationMs, loadBakedMouthCuesForUtterance, mouthCuesToPhonemeCues } from "./viseme-baked-cues.js";
export type { VisemeCue } from "./viseme-cue-track.js";
export { mapRhubarbTrack } from "./viseme-cue-track.js";
export { createJawDynamicsSampler, jawDynamicsConstants, type JawDynamicsSample } from "./viseme-jaw-dynamics.js";
