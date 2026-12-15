import type { RecipeStepDef } from "../types.js";

/**
 * Eye texture: rewrites the eye bytes IN PLACE (the tool reads --glb with
 * read_glb and writes the new bytes back to the same path with write_glb —
 * no output flag names a second file), so the node owns a copy under its
 * own stage dir: copyBefore seeds it from teeth_swap, the flag points at
 * the copy, and downstream stages read the copy. --colour is the case's
 * authored eye_color pack id; unset when the case declares none.
 */
export const eyeTextureStep: RecipeStepDef = {
  stepId: "eye_texture",
  title: "Eye texture (vitruvian iris swap)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "teeth_swap.glb" },
    colour: { from: "case", pointer: "/phenotype/eye_color" },
  },
  inPlace: { dest: "glb" },
  outputs: [
    { name: "glb", kind: "glb", path: "{in}" },
  ],
};
