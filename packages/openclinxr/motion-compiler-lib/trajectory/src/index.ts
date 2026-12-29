/** Public interface of @motion-compiler-lib/trajectory, a part of @openclinxr/motion-compiler. */
export { violationsInTracks } from "./canonical-motion-contract.js";
export type { CompiledMotionFragment, CompiledMotionTrack, PrimitiveRequest, QuatTuple } from "./motion-wire-format.js";
export { CLIP_SCHEMA_VERSION } from "./motion-wire-format.js";
export { approachHoldRelease, axisAngleQuaternion, minimumJerkSample, seededScale } from "./trajectory.js";
export { minimumJerkFall } from "./trajectory/minimum-jerk-fall.js";
