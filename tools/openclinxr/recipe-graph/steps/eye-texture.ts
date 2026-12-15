import type { RecipeStepDef } from "../types.js";

/**
 * Eye texture: rewrites the eye bytes IN PLACE (the tool asserts the new eye
 * bytes land in the same file), so the glb input is the artifact edge from the
 * previous GLB and the glb output resolves to that same file. --colour is the
 * case's authored eye_color pack id; unset when the case declares none.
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
  outputs: [
    { name: "glb", kind: "glb", path: "{in}" },
  ],
};
