import type { RecipeStepDef } from "../types.js";

/**
 * Garment refit: fit the actor's garments to its own body in every app pose.
 * --poses names the cast pose set (no canonical repo file; the operator or a
 * recipe override supplies it). --library re-fits named garments; empty keeps
 * every other garment's shape.
 */
export const garmentRefitStep: RecipeStepDef = {
  stepId: "garment_refit",
  title: "Garment refit (clothes to own body)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/makeclothes/garment_refit.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "case_skin.glb" },
    out: { from: "output", name: "glb" },
    provenance: { from: "const", value: null },
    output_provenance: { from: "const", value: null },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/garment_refit/{stem}.glb" },
  ],
};
