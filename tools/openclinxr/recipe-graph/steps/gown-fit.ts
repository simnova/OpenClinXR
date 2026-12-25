import type { RecipeStepDef } from "../types.js";

/**
 * K5 hospital-gown fit: the picked "Hospital gown" is built here, between
 * the bake and case_skin, by the hospital_gown.py tool (one closed draped
 * surface: the fitted scrub-shirt top's outer shell stitched to the
 * knee-cut crudegown skirt on one shared outline). This node exists only
 * when the gown is picked (compile.ts); without a gown pick the compiled
 * graph is byte-identical to the chain without it.
 *
 * The bake under this step carries crudegown (the Long dress) as its host
 * upper: a passing dress row, worn with no trousers, whose mesh slot the
 * gown tool replaces fully. The bake command therefore never carries the
 * gown token (compile.ts records the substitution); the gown itself is
 * made from the two fixed library garments below, resolved to their
 * cached .mhclo files at compile time:
 * - top: Scrub_Shirt (WojackOWL, "Medical Scrubs Kit", CC-BY)
 * - skirt: crudegown (Joel Palmius, CC0 by its own .mhclo header)
 */
export const GOWN_HOST_TOP_TOKEN = "crudegown";
export const GOWN_TOP_TOKEN = "Scrub_Shirt";
export const GOWN_SKIRT_TOKEN = "crudegown";

export const gownFitStep: RecipeStepDef = {
  stepId: "gown_fit",
  title: "Hospital gown (fitted library cloth)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "mpfb_bake.glb" },
    out: { from: "output", name: "glb" },
    top_mhclo: { from: "const", value: GOWN_TOP_TOKEN },
    skirt_mhclo: { from: "const", value: GOWN_SKIRT_TOKEN },
    top_library: { from: "const", value: "openclinxr_real_garment_hospital_gown" },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/gown_fit/{stem}.glb" },
  ],
};
