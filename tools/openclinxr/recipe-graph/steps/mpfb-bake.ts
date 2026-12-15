import type { RecipeStepDef } from "../types.js";

/**
 * MPFB bake: the headless Blender materializer. On the default-macro path
 * (e.g. Aisha) --reference is omitted — the bake keys garments off the output
 * stem and the subject off --eye-colour-reference — so `reference` stays a
 * plain param the operator (or a recipe override) sets only for the
 * measured-reference path. Garment effective defaults come from the tool's own
 * tables: lower keys off the output stem first, then the reference table;
 * shoes key off the reference (None = the default-macro path).
 */
export const mpfbBakeStep: RecipeStepDef = {
  stepId: "mpfb_bake",
  title: "MPFB bake (Blender materializer)",
  family: "actor",
  tool: "tools/openclinxr/evidence/blender/materialize_mpfb_humanoid_candidate.py",
  runKind: "blender",
  bind: {
    output: { from: "output", name: "glb" },
    actor_role: { from: "case", pointer: "/role" },
    pregnancy_weeks: { from: "case", pointer: "/phenotype/gestational_weeks" },
    skin_tone: { from: "case", pointer: "/phenotype/skin_tone" },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/mpfb_bake/{stem}.glb" },
  ],
  tableDefaults: {
    lower_mhclo: [
      { table: "LOWER_GARMENT_BY_OUTPUT_STEM", key: "outputStem" },
      { table: "LOWER_GARMENT_BY_REFERENCE", key: "reference" },
    ],
    shoe_mhclo: [{ table: "SHOE_BY_REFERENCE", key: "reference" }],
  },
  // --print-bake-device only prints which bake device would be used.
  hide: ["print_bake_device"],
};
