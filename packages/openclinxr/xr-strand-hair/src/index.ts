/**
 * Public interface of @openclinxr/xr-strand-hair.
 *
 * Named lists, not `export *`. A star republishes a module wholesale, so a symbol added inside
 * becomes public with nobody deciding it should be. Extracted from
 * `@openclinxr/xr-scene` (SP2, 2026-12-28): the strand-hair drawing code that stayed in
 * xr-scene and the asset-pipeline hair measurement scripts consume these symbols in
 * production, and this package is strict under the recursive public-interface rules
 * (absent from the existing-packages manifest, so automatically new) — every name
 * below must keep a non-test consumer outside this package, and tests import this
 * package only through this public entry. Internal helpers (capsule projection, raw mat3/frame derivations, segment deposit
 * and density sampling primitives, skin-binding thresholds) stay in their
 * implementation modules unpublished.
 */
export type { StrandHairData, StrandHairSkull } from "./strand-hair-file.js";
export {
  bakeHairOcclusion,
  childPoint,
  childPointDrawn,
  HAIR_BODY_PROJECTION_FREE_WIDTH,
  hasTiedFlatSection,
  parseStrandHair,
} from "./strand-hair-file.js";
export { createStrandHairMotion } from "./strand-hair-motion.js";
export { StrandHairSim } from "./strand-hair-sim.js";
export type { StrandHairSimOptions } from "./strand-hair-sim.js";
export {
  STRAND_HAIR_SIM_TOPOLOGY,
  strandHairSimLod,
  strandHairSimTopology,
} from "./strand-hair-sim-lod.js";
export { deriveStrandHairLodProjection } from "./strand-hair-lod.js";
export {
  createStrandHairCapsuleProvider,
  fitStrandHairBodyCapsules,
  STRAND_HAIR_CAPSULE_STRIDE,
} from "./strand-hair-colliders.js";
export type { StrandHairCapsuleProvider } from "./strand-hair-colliders.js";
export { createStrandHairSkinBinding } from "./strand-hair-skin-binding.js";
export type { StrandHairSkinBinding } from "./strand-hair-skin-binding.js";
export {
  buildConservativeDensity,
  computePointOpticalDepth,
  DEFAULT_OPTICAL_DEPTH,
  integrateOpticalDepth,
  SHARED_OD_GLSL,
  SHARED_OD_STEP_FRACTION,
} from "./hair-optical-depth.js";
export type {
  DensityGridSpec,
  OpticalDepthSettings,
  PointOpticalDepthResult,
} from "./hair-optical-depth.js";
export {
  identityTransportFrame,
  transposeMat3RowMajor,
  transportFrameFromMatrix4,
  transformWorldDirToFrame,
  transformWorldPointToFrame,
} from "./hair-transport-frame.js";
export type { TransportFrame } from "./hair-transport-frame.js";
