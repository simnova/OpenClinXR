/** Public interface of @xr-asset-loading-lib/body-lod, a part of @openclinxr/xr-asset-loading. */
export type { BodyLodInitialLoad, BodyLodReadback, BodyLodTierIndex } from "./body-lod-runtime.js";
export { createHumanoidBodyLodRuntime, prefetchBodyLodCatalogIndex, readBodyLodQueryConfig, resolveBodyLodInitialLoad, spawnDistanceToSlotHeadM, tryResolveBodyLodInitialLoadSync } from "./body-lod-runtime.js";
