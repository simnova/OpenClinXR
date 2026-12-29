/**
 * Public motion compiler subpath: canonical compile entry and skeleton profile.
 *
 * Narrow re-export — only the symbols real consumers bind. `compileScenarioMotion`
 * is the deterministic planner's core (consumed by deterministic-scenario-motion-planner
 * in this package); the seed/identity derivations live in @motion-compiler-lib/program.
 */
export type { CompiledMotionClipV1 } from "./compile-motion-program.js";
export { compileMotionProgram } from "./compile-motion-program.js";
export { deriveSkeletonProfileFromRigAsset } from "@motion-compiler-lib/evidence";
export { deriveSkeletonProfile } from "@motion-compiler-lib/region-anchors";
export { compileScenarioMotion } from "./program/compile-scenario-motion.js";
export type { ScenarioMotionCompileInput } from "./program/compile-scenario-motion.js";
