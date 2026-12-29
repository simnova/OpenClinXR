/** Public interface of @xr-humanoid-animation-lib/footstep-amplitude, a part of @openclinxr/xr-humanoid-animation. */
export { footBaseStepIsActive } from "./foot-base-route-gate-mod.js";
export type { FootstepPlanState } from "./footstep-plan-amplitude-mod.js";
export { applyFootstepCorrection, applyFootstepPlanStep, captureFootstepRest, extendFootstepRouteIntent, pushFootstepTapRecord, snapshotFootstepTapStage } from "./footstep-plan-amplitude-mod.js";
export { extendLocoGroundRoute } from "./loco-ground-route-mod.js";
export { footBaseActiveFor, footstepPlanActiveFor } from "./rig-capability-gate-mod.js";
