// Room/approach tier building for humanoid LOD: geometry preparation and
// the per-tier build. The production caller outside this package is the
// owner station's room/build.mjs script (makeRoomTier, triangleCount for
// its receipt) and room/cloth-cover.mjs (readRows).
export { readRows } from "./geometry.mjs";
export { makeRoomTier, triangleCount } from "./room-tier.mjs";
