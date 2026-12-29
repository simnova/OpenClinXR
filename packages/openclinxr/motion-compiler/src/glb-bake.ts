/**
 * Public motion GLB bake subpath: deterministic GLB with exact clip identity.
 *
 * Narrow re-export — only the symbols real consumers bind. readMotionGlb
 * and its auxiliary types stay internal to the bake module.
 */
export { bakeMotionProgramToGlb, readMotionGlb, readMotionGlbClipId } from "./motion-glb-bake.js";
export type { MotionGlbBakeChecks, MotionGlbBakeClip } from "./motion-glb-bake.js";
