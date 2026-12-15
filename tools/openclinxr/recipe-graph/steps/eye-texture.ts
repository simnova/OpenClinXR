import type { RecipeStepDef } from "../types.js";

/**
 * Eye texture: rewrites the eye bytes IN PLACE (the tool reads --glb with
 * read_glb and writes the new bytes back to the same path with write_glb —
 * no output flag names a second file), so the node owns a copy under its
 * own stage dir: copyBefore seeds it from teeth_swap, the flag points at
 * the copy, and downstream stages read the copy. Re-running on a finished
 * GLB is valid and idempotent: only the eye image segment is replaced (the
 * tool asserts every other image byte-identical) and a same-colour re-swap
 * is a verified no-op.
 *
 * Required-arg sources (Aisha):
 * - glb: artifact teeth_swap.glb (step wiring), shipped-GLB seeded when missing.
 * - colour: param (override-routed so PUT lands in the recipe JSON, never
 *   the case source). Resolution: explicit override, then the case phenotype
 *   eye_color for scenarios that author it (paramCaseRead; the OB phenotype
 *   deliberately carries none — descriptor-phenotype-lookup refuses to
 *   invent identity fields), then the recorded default "brown": the actor's
 *   own recorded invocation in the provenance sidecar
 *   (mpfb-ob-patient-aisha.provenance.json vitruvianEyeSwapR2.colour, texture
 *   vitruvian-iris-brown.png), matching the tool's own docstring usage
 *   (`--colour brown`) and iris_palette's patient role fallback. The tool
 *   resolves the pack id through iris_diffuse_override and refuses any other
 *   id (no silent fallback).
 * Dropdown: the tool declares no choices; compile reads them from disk —
 * the vitruvian-iris-<colour>.png files (excluding the -r120m render
 * variants via the capture group), a superset of the tool's accepted pack
 * ids (brown/green/blue/hazel; dark_brown resolves through the shade
 * override path, not iris_diffuse_override).
 */
export const eyeTextureStep: RecipeStepDef = {
  stepId: "eye_texture",
  title: "Eye texture (vitruvian iris swap)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "teeth_swap.glb" },
    colour: { from: "param" },
  },
  paramCaseRead: {
    colour: "/phenotype/eye_color",
  },
  paramDefaults: {
    colour: "brown",
  },
  choicesFrom: {
    colour: {
      glob: "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-*.png",
      capture: "vitruvian-iris-([A-Za-z_]+?)(?:-r\\d+m)?\\.png",
    },
  },
  inPlace: { dest: "glb" },
  outputs: [
    { name: "glb", kind: "glb", path: "{in}" },
  ],
};
