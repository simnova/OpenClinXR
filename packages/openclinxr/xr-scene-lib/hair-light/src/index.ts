/** Public interface of @xr-scene-lib/hair-light, a part of @openclinxr/xr-scene. */
export { FIBRE_GLSL_COMMON } from "./strand-hair/fibre-glsl.js";
export type { FibreMaterialRecord, HairPigmentRecord } from "./strand-hair/fibre-material.js";
export { fibreExtinctionPerCrossing, resolveFibreMaterial, resolveFibreMaterialFromPigment, sha256Hex, validateFibreMaterialRecord, validateHairPigment } from "./strand-hair/fibre-material.js";
export { fibreKernel } from "./strand-hair/fibre-scattering.js";
export { isScalpBoundShortHair } from "./strand-hair/hair-max-arc.js";
export { encodeHairOcclusionGrid, HAIR_OCCLUSION_TEXEL_TYPE } from "./strand-hair/hair-occlusion-grid.js";
export { childRoot, hairlineDensity, rootCoverage } from "./strand-hair/hair-root-coverage.js";
export { sha1HexSync } from "./strand-hair/hair-sha1.js";
export type { StrandHairShading } from "./strand-hair/hair-shading-request.js";
export { requestedHairShading } from "./strand-hair/hair-shading-request.js";
export { BODY_OCCLUSION_FLOOR, BODY_OCCLUSION_RANGE_M, HAIR_TRANSMITTANCE_CAP, hemisphereRadianceForDirection, PROXIMAL_TRANSMITTANCE_CAP, ROOT_AO_FLOOR, SKULL_AMBIENT_COMPENSATION, SKULL_SHADOW_PENUMBRA_M } from "./strand-hair/hair-visibility.js";
export type { EnvDirectionSamples, EnvSampleOptions, HdriBrightest } from "./strand-hair/hdri-scan.js";
export { brightestDirection, brightestFromLuminance, buildEnvDirectionSamples, halton, hdrLuminanceHalfRgba, hdrRgbHalfRgba, keyLightFromLuminance } from "./strand-hair/hdri-scan.js";
export type { ResolvedHairFrameInfo } from "./strand-hair/resolved-hair-pass.js";
export { acquireResolvedHairPass, releaseResolvedHairPass, resolvedHairPassInfo } from "./strand-hair/resolved-hair-pass.js";
export { strandHairDtSeconds } from "./strand-hair/strand-hair-frame-dt.js";
