import type { RecipeStepDef } from "../types.js";

/**
 * Strand hair: finishes one hairbox groom onto the actor. The GLB is only
 * read (the tool never writes it), but the two outputs are derived beside
 * the input — `<actor>.cxrhair` and the `strand-hair.json` index land in
 * the GLB's own directory — so the node still owns a copy under its own
 * stage dir (same copy-first mechanism as in-place tools): copyBefore
 * seeds it from eye_texture, the flag points at the copy, and the sidecars
 * land beside the copy. The groom directory (a hairbox output) and the
 * colour come from recipe overrides unless a case authors hair fields;
 * frizz/smooth/clearance keep the tool's own parser defaults.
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
  inPlace: { dest: "glb" },
  outputs: [
    { name: "groom", kind: "other", path: "{inDir}/{inStem}.cxrhair" },
    { name: "index", kind: "json", path: "{inDir}/strand-hair.json" },
  ],
};
