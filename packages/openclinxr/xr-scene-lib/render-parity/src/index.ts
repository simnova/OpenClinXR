/** Public interface of @xr-scene-lib/render-parity, a part of @openclinxr/xr-scene. */
export type { AdvancedHairReadback, AdvancedHairSpec } from "./parity/advanced-hair-material.js";
export { createAdvancedHairMaterial, keyLightFromHdr, resolveDrawSizePx } from "./parity/advanced-hair-material.js";
export type { CalibReadback } from "./parity/parity-calib.js";
export { installCalibSpheres } from "./parity/parity-calib.js";
export { parseCanonicalHair } from "./parity/parity-canonical.js";
export { applyParityEyeShade } from "./parity/parity-eye-shade.js";
export type { BrowLashReadback, HairRimReadback, MaskReadback } from "./parity/parity-hair-mask.js";
export { applyBrowLash, applyHairRim, applyMaskMaterials } from "./parity/parity-hair-mask.js";
export type { HdriReadback } from "./parity/parity-hdri.js";
export { loadParityHdri } from "./parity/parity-hdri.js";
export { applyClothPhysical, applyEyePhysical, applySkinPhysical, DEFAULT_SSS_WRAP } from "./parity/parity-materials.js";
export { buildParityPipeline } from "./parity/parity-pipeline.js";
export type { EntrySpec, LabBootTarget } from "./parity/parity-routing.js";
export { dispatchLabBoot, isParitySpec } from "./parity/parity-routing.js";
export { applyParityShadow } from "./parity/parity-shadow.js";
export { updateSssViewUniforms } from "./parity/parity-sss-uniforms.js";
export { attachParityStrandHair, installParitySwatchCard, settleParityStrandHair } from "./parity/parity-strand-hair.js";
export type { CameraOverride, EyeShadeReadback, ParityReadback, ParityRigOverride, ParitySkinParams, ParitySpecExtension } from "./parity/parity-types.js";
