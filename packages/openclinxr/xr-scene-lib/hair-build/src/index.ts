/** Public interface of @xr-scene-lib/hair-build, a part of @openclinxr/xr-scene. */
export { distanceForProjectedPx, selectLodTier } from "./lod/select-lod-tier.js";
export type { TransportMode } from "./strand-hair/hair-multiple-scattering.js";
export { binDirectionalSamplesToAxes, coarsenKappaField, DEFAULT_TRANSPORT_ORDERS, MULTIPLE_SCATTERING_GLSL, parseTransportMode, solveMultipleScattering, TRANSPORT_CELL_M, transportModeId } from "./strand-hair/hair-multiple-scattering.js";
export { singleScatteringAlbedo } from "./strand-hair/single-scattering-albedo.js";
export type { AdvancedEnvData, StrandHair } from "./strand-hair/strand-hair.js";
export { createStrandHair } from "./strand-hair/strand-hair.js";
