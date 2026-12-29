/** Public interface of @xr-capacity-lib/stage0, a part of @openclinxr/xr-capacity. */
export { createSessionLoop } from "./stage0/loop.js";
export type { selectTarget } from "./stage0/profile.js";
export { initializeSession, layerFacts, profileFacts, sameProfile } from "./stage0/profile.js";
export { xrPixelProof } from "./stage0/proof.js";
export { createRecord } from "./stage0/record.js";
export { clockResolution, createFrameStore } from "./stage0/recorder.js";
export { gradeCohort, gradeRun, median, pacing, quantile, validPose } from "./stage0/reducer.js";
export { RENDER_OPTIONS, counts, createRoom, previewCamera } from "./stage0/scene.js";
export type { Admission } from "./stage0/shell.js";
export { createStage0 } from "./stage0/shell.js";
export type { ResourceCounts, Stage0Frame, Stage0Metadata, Stage0Phase, Stage0Profile, Stage0Proof, Stage0Record, Stage0Release } from "./stage0/types.js";
