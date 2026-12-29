/** Public interface of @motion-compiler-lib/program, a part of @openclinxr/motion-compiler. */
export type { MotionBodyRegion } from "./motion-body-region.js";
export { COMPLIANCE_TO_MOTION_REGION, isMotionBodyRegion, motionBodyRegionForComplianceRegion } from "./motion-body-region.js";
export type { MotionAction, MotionEffector, MotionProgram, MotionTargetKind } from "./motion-program.js";
export { MOTION_PLAN_CLAIM_BOUNDARY, MOTION_PROGRAM_SCHEMA_VERSION, validateMotionProgram } from "./motion-program.js";
export type { AuthoredSourceFacts, VisibleAuthoredSource } from "./program/authored-source-binding.js";
export { validateAuthoredSourceBinding } from "./program/authored-source-binding.js";
export { validateLLMScenarioMotionProgram } from "./program/llm-scenario-motion-planner.js";
export { RESPONSE_KIND_TO_BASE_DURATION_MS, RESPONSE_KIND_TO_PRIMITIVE } from "./program/response-kind-to-primitive.js";
export {
  canonicalMotionProgramHash,
  deterministicCompileIdentity,
  MOTION_COMPILER_VERSION,
  PRIMITIVE_LIBRARY_VERSION,
} from "./program/seed-identity.js";
export { deriveDeterministicVariationSeed, HASH_DIGEST } from "./trajectory/deterministic-variation.js";
