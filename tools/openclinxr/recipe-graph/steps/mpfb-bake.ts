import type { RecipeStepDef } from "../types.js";

/**
 * MPFB bake: the headless Blender materializer. On the default-macro path
 * (e.g. Aisha) --reference is omitted — the bake keys garments off the output
 * stem and the subject off --eye-colour-reference — so `reference` stays a
 * plain param the operator (or a recipe override) sets only for the
 * measured-reference path. Garment effective defaults come from the tool's own
 * tables: lower keys off the output stem first, then the reference table;
 * shoes key off the reference (None = the default-macro path).
 *
 * G1 supplied route (saved case person, in no cast list): every explicit
 * input of F3a/F3b is bound here — phenotype_json (compile writes the
 * person's phenotype file from the resolved case plus picks),
 * eye_colour_reference = the person's own stem, eye_diameter_mm = the
 * tool's adult value (24, adultOnly), eyebrow/lash styles as params, and
 * hair_style = "none" so the body bakes no second hair (the strand-hair
 * station owns hair). Missing values stay missing: the materializer
 * refuses plainly instead of substituting a shipped person's row.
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
    // G1 supplied route (null on the cast route, so legacy argv is unchanged).
    phenotype_json: { from: "phenotypeFile" },
    eye_colour_reference: { from: "stem" },
    eye_diameter_mm: { from: "suppliedConst", value: 24, adultOnly: true },
  },
  paramCaseRead: {
    eyebrow_style: "/phenotype/eyebrow_style",
    lash_style: "/phenotype/lash_style",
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
  // G1: the old MakeHuman hair style list is deleted (it offered baked-mesh
  // hair the strand station replaces). Clothes choices are the plain garment
  // names the repo really has in its provider cache; compile keeps only
  // garments that passed the F3b fit test (garment-table.ts) and labels them
  // from GARMENTS_BY_FILE. Picks store the plain name; compile resolves it
  // back to the garment file for the bake argv.
  choicesFrom: {
    eyebrow_style: {
      glob: ".openclinxr-local/provider-cache/facial/sources/makehuman-eyebrows01/extracted/eyebrows/*/*.mhclo",
      capture: "/([^/]+)/\\1\\.mhclo$",
    },
    lash_style: {
      glob: ".openclinxr-local/provider-cache/facial/sources/makehuman-eyelashes01/extracted/eyelashes/*/*.mhclo",
      capture: "/([^/]+)/\\1\\.mhclo$",
    },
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
