/**
 * A26 S1: parity shim. The shared fibre-material implementation now lives in
 * the runtime-owned strand-hair/fibre-material.ts and is consumed by both
 * the production advanced branch and this parity harness. Re-exported here
 * so existing parity imports and hashes are unchanged.
 */
export type { FibreMaterialRecord, HairPigmentRecord } from "../strand-hair/fibre-material.js";
export {
  FIBRE_BETA_AZIMUTHAL,
  FIBRE_BETA_LONGITUDINAL,
  FIBRE_CUTICLE_TILT_DEG,
  FIBRE_IOR,
  FIBRE_MATERIAL_MELANIN_VERSION,
  FIBRE_MATERIAL_VERSION,
  FIBRE_REFLECTANCE_EPSILON,
  azimuthalScaleFromBeta,
  fibreExtinctionPerCrossing,
  fibreMaterialCanonicalString,
  fibreMaterialHash,
  fibreMaterialMelaninCanonicalString,
  longitudinalVarianceFromBeta,
  melaninConcentrations,
  parseAuthoredSrgbHex,
  reflectanceDenominator,
  resolveFibreMaterial,
  resolveFibreMaterialFromPigment,
  selectSeededPigment,
  sha256Hex,
  sigmaAFromLinearReflectance,
  sigmaAFromMelanin,
  srgbChannelToLinear,
  validateFibreMaterialRecord,
  validateHairPigment,
} from "../strand-hair/fibre-material.js";
