import type { RecipeStepDef } from "../types.js";

/**
 * Case-skin: case phenotype -> CC0 skin maps embedded in a copy of the actor GLB.
 * Flags come from build.py's own parser; this only wires them.
 */
export const caseSkinStep: RecipeStepDef = {
  stepId: "case_skin",
  title: "Case skin (CC0 maps from phenotype)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/skin/case-skin/build.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "mpfb_bake.glb" },
    out: { from: "output", name: "glb" },
    provenance: { from: "const", value: null },
    output_provenance: { from: "const", value: null },
    work: { from: "output", name: "work" },
    // G1 supplied route: build.py --phenotype (cast.json membership is not
    // consulted) with --actor = the person's own stem. Null on cast route.
    phenotype: { from: "phenotypeFile" },
    actor: { from: "stem" },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/case_skin/{stem}.glb" },
    { name: "work", kind: "dir", path: "{runDir}/{stem}/case_skin/work" },
    // Preview only: the composite control albedo. The final skin is the last
    // numbered redit step (embedded in the GLB), whose dir name varies by chain.
    { name: "albedo", kind: "image", path: "{runDir}/{stem}/case_skin/work/run/control/albedo.png", optional: true },
  ],
};
