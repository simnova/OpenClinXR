import type { RecipeStepDef } from "../types.js";

/**
 * Humanoid LOD: builds the LOD catalog from the finished GLB. Reads the same
 * artifact the audit read (no GLB is rewritten downstream of eye_texture);
 * --profile stays a param (e.g. tara or a profile json) set by override.
 */
export const humanoidLodStep: RecipeStepDef = {
  stepId: "humanoid_lod",
  title: "Humanoid LOD catalog",
  family: "actor",
  tool: "packages/openclinxr/stations/humanoid-lod/build.mjs",
  runKind: "node",
  bind: {
    source: { from: "artifact", ref: "eye_texture.glb" },
    out: { from: "output", name: "catalog" },
  },
  outputs: [
    { name: "catalog", kind: "dir", path: "{runDir}/{stem}/humanoid_lod/catalog" },
  ],
  // --help only prints usage.
  hide: ["help"],
};
