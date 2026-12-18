/**
 * Public interface of @openclinxr/xr-humanoid-animation-evidence.
 *
 * The verification side-car of `@openclinxr/xr-humanoid-animation` (surface S6):
 * window speech/comparator evidence writers core used to call directly from its
 * animation loop. Core now exposes only the `HumanoidAnimationObserver` port;
 * this package implements it and depends on core, never the reverse.
 */
export { buildHumanoidSpeechEvidence } from "./gaze-evidence.js";
export { createHumanoidAnimationEvidenceObserver } from "./humanoid-animation-evidence-observer.js";
export type {
  MouthGazePoseComparatorEvidenceRecord,
  RuntimeHumanoidActingCueEvidenceRecord,
} from "./speech-evidence.js";
