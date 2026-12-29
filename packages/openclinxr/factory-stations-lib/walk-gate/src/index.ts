/** Public interface of @factory-stations-lib/walk-gate, a part of @openclinxr/factory-stations. */
export { footBaseRowsFor, walkContactPhases } from "./motion_retarget/walk_contact_phases.js";
export type { Quat, WalkSample } from "./motion_retarget/walk_gait_sample.js";
export { slerpUnit } from "./motion_retarget/walk_gait_sample.js";
export type { WalkGateJoints, WalkGateReport } from "./motion_retarget/walk_symmetry_gate.js";
export { GATE_BARS, MESHMOTION_WALK_JOINTS, MPFB_WALK_JOINTS, evaluateWalkSymmetry, gateWalkClip, sampleWalkClip } from "./motion_retarget/walk_symmetry_gate.js";
