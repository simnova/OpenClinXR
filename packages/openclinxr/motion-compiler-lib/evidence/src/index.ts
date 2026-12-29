/** Public interface of @motion-compiler-lib/evidence, a part of @openclinxr/motion-compiler. */
export { deriveSkeletonProfileFromRigAsset } from "./derive-skeleton-profile.js";
export type { MotionEvidenceReport } from "./evidence/motion-evidence.js";
export { combineMotionVerdict, runMotionEvidenceGates } from "./evidence/motion-evidence.js";
export type { JointLimitEvidence } from "./skeleton/joint-limits.js";
export { CONSERVATIVE_ENGINEERING_LIMITS_RAD, evaluateJointLimits, validateJointLimitEvidence } from "./skeleton/joint-limits.js";
