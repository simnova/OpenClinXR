/** Public interface of @xr-scene-lib/infinigen-room, a part of @openclinxr/xr-scene. */
export type { MeasuredWallPlane } from "./infinigen-measure.js";
export { measureRoomInteriorPlanes, reanchorWallFixturesToRoom } from "./infinigen-measure.js";
export { hideProceduralShellMeshes, positionInfinigenRoom } from "./infinigen-place.js";
export { resolveInfinigenEnvironmentAsset } from "./infinigen-resolve.js";
export type { InteriorPreviewCamera, Vec3Tuple, WorldBoxTuple } from "./interior-preview-camera.js";
export { collectActorWorldBoxes, collectDoorLeafWorldBoxes, deriveInteriorPreviewCamera, isDoorLeafOccluderName, lookRayHitsAabb } from "./interior-preview-camera.js";
