import type { RecipeStepDef } from "../types.js";

/**
 * Strand hair: finishes one hairbox groom onto the actor. The GLB is only
 * read; the tool writes `<actor>.cxrhair` and the strand-hair.json index next
 * to the GLB it read, so both outputs resolve beside the artifact input. The
 * groom directory (a hairbox output) and the colour come from recipe overrides
 * unless a case authors hair fields; frizz/smooth/clearance keep the tool's
 * own parser defaults.
 */
export const strandHairStep: RecipeStepDef = {
  stepId: "strand_hair",
  title: "Strand hair (groom finish)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/hair/strand-hair/ship_strand_hair.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "eye_texture.glb" },
    colour: { from: "case", pointer: "/phenotype/hair_color" },
  },
  outputs: [
    { name: "groom", kind: "other", path: "{inDir}/{inStem}.cxrhair" },
    { name: "index", kind: "json", path: "{inDir}/strand-hair.json" },
  ],
};
