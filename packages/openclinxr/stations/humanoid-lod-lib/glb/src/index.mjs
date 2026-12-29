// GLB container helpers for the humanoid LOD builders: parse/serialize a
// GLB, decode (meshopt) views, prune unreachable resources and verify a
// repack. Moved from the owner station's room/glb.mjs unchanged; the
// entry publishes only the names non-test production code outside this
// package consumes (the room/textures parts and the owner's asset builder).
export {
  MESHOPT,
  MeshoptSimplifier,
  arrayBytes,
  decodedView,
  glbFromBytes,
  loadSharp,
  pruneUnusedResources,
  serialize,
  verifyRepack,
} from "./glb.mjs";
