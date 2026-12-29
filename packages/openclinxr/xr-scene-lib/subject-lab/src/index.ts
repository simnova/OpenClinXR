/** Public interface of @xr-scene-lib/subject-lab, a part of @openclinxr/xr-scene. */
export type { HeadBoxGeometry, Vec3 } from "./head-box-from-geometry.js";
export { deriveHeadBoxFromPoints, isFittedHairMeshName } from "./head-box-from-geometry.js";
export { resolveHumanoidGlbUrl } from "./humanoid-glb-url.js";
export type { HeadBodyFrame } from "./isolated-subject-head-focus.js";
export { deriveHeadFocusBounds } from "./isolated-subject-head-focus.js";
export type { MaterialInventoryEntry, SkinOverride, SkinOverrideApplied } from "./subject-skin-override.js";
export { applySkinOverride, collectMaterialInventory, SKIN_F0, SKIN_IOR } from "./subject-skin-override.js";
