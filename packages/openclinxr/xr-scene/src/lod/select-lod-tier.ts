/**
 * Owner subpath shim: the LOD tier implementation lives in
 * @xr-scene-lib/lod; this file keeps the published
 * `@openclinxr/xr-scene/lod` subpath working for existing consumers.
 */
export { distanceForProjectedPx, selectLodTier } from "@xr-scene-lib/lod";
