/** Public interface of @xr-humanoid-animation-lib/stance-lock, a part of @openclinxr/xr-humanoid-animation. */
export { resolveRigFootGeometry } from "./foot-rig-geometry-mod.js";
export { applySettledPostureCorrection } from "./settled-posture-correction.js";
export { applyStanceLockedGroundAdvance, createStanceLockState } from "./stance-lock-mod.js";
export type { HingeQuat, SteppingLegChain, SteppingLegNormWrite } from "./stepping-turn-leg-ik-mod.js";
export { findSteppingLegChain, heelTargetForToeTargetStable, solveSteppingLegHinge } from "./stepping-turn-leg-ik-mod.js";
