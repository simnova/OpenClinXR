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
    // Seated-rest stems (Aisha, partner, parent) replay a motion bind after the
    // bake; without this it lands in the repo's runtime candidates dir.
    motion_bind_out_dir: { from: "output", name: "motion_bind" },
    actor_role: { from: "case", pointer: "/role" },
    pregnancy_weeks: { from: "case", pointer: "/phenotype/gestational_weeks" },
    skin_tone: { from: "case", pointer: "/phenotype/skin_tone" },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/mpfb_bake/{stem}.glb" },
    { name: "motion_bind", kind: "dir", path: "{runDir}/{stem}/mpfb_bake/motion-bind", optional: true },
  ],
  tableDefaults: {
    lower_mhclo: [
      { table: "LOWER_GARMENT_BY_OUTPUT_STEM", key: "outputStem" },
      { table: "LOWER_GARMENT_BY_REFERENCE", key: "reference" },
    ],
    shoe_mhclo: [{ table: "SHOE_BY_REFERENCE", key: "reference" }],
    hair_style: [
      { table: "HAIR_STYLE_BY_OUTPUT_STEM", key: "outputStem" },
      { table: "HAIR_STYLE_BY_REFERENCE", key: "reference" },
    ],
  },
  // The tool refuses --pregnancy-weight with --pregnancy-weeks ("pick one
  // morph source"). An explicit belly weight (Aisha's recorded 1.48, the
  // operator's pick) wins over the case's gestational weeks.
  exclusive: [["pregnancy_weight", "pregnancy_weeks"]],
  // The shipped GLB's own recorded bake argv (e.g. Aisha: --reference,
  // --pregnancy-weight 1.48, bootcut --lower-mhclo); a re-run reproduces it.
  recordedArgv: { sidecar: "{repo}/apps/ui-xr/public/generated-humanoids/{stem}.provenance.json" },
  // Every named style dir under the tool's HAIR_STYLE_SEARCH_ROOTS. A style
  // whose .mhclo header refuses its licence is still listed; the bake refuses it.
  choicesFrom: {
    hair_style: {
      glob: ".openclinxr-local/provider-cache/hair/sources/{makehuman-hair01/extracted/hair,makehuman-community-male}/*/*.mhclo",
      capture: "/([^/]+)/\\1\\.mhclo$",
    },
    // F2b clothes: plain garment names (the .mhclo basename) the repo really
    // has in its provider cache. Picks store the plain name; compile
    // resolves it back to the garment file for the bake argv. The AI draft
    // filters these by licence, sex, age and role before offering them.
    upper_mhclo: {
      glob: ".openclinxr-local/provider-cache/garments/sources/{makehuman-shirts01,makehuman-community-scrub-shirt,makehuman-community-crude-gown,makehuman-community-crude-labcoat-female,makehuman-community-crude-labcoat-male}/**/*.mhclo",
      capture: "/([^/]+)\\.mhclo$",
    },
    lower_mhclo: {
      glob: ".openclinxr-local/provider-cache/garments/sources/{makehuman-pants01,makehuman-pants02,makehuman-community-scrub-pants,makehuman-community-crude-gown}/**/*.mhclo",
      capture: "/([^/]+)\\.mhclo$",
    },
    shoe_mhclo: {
      glob: ".openclinxr-local/provider-cache/garments/sources/makehuman-shoes01/**/*.mhclo",
      capture: "/([^/]+)\\.mhclo$",
    },
  },
  // --print-bake-device only prints which bake device would be used.
  hide: ["print_bake_device"],
};
