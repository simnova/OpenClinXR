import type { RecipeStepDef } from "../types.js";

/**
 * DR1 hospital-gown fit: the picked "Hospital gown" is built here, between
 * the bake and case_skin. This node exists only when the gown is picked
 * (compile.ts); without a gown pick the compiled graph is byte-identical
 * to the chain without it.
 *
 * The tool stays hospital_gown.py because the gown PATTERN construction
 * is gown-specific (the fitted Scrub_Shirt top outer shell + knee-cut
 * crudegown skirt, inflated roomy and stitched into one surface). The
 * DRAPE itself -- posing with the product's lying pose numbers, body +
 * mattress colliders, the Blender 5.3 cloth solve, weight transfer and
 * inverse pose, and the refusal checks -- is the generic
 * drape_garment.py step, which hospital_gown.py calls with the inputs
 * bound below (fabric, support GLB + mattress mesh token). A drape
 * refusal fails this node with the plain DRAPE_REFUSED sentence, which
 * the recipe page shows on the Clothes row.
 *
 * The bake under this step carries crudegown (the Long dress) as its host
 * upper: a passing dress row, worn with no trousers, whose mesh slot the
 * gown tool replaces fully. The bake command therefore never carries the
 * gown token (compile.ts records the substitution); the gown pattern
 * itself is made from the two fixed library garments below, resolved to
 * their cached .mhclo files at compile time:
 * - top: Scrub_Shirt (WojackOWL, "Medical Scrubs Kit", CC-BY)
 * - skirt: crudegown (Joel Palmius, CC0 by its own .mhclo header)
 */
export const GOWN_HOST_TOP_TOKEN = "crudegown";
export const GOWN_TOP_TOKEN = "Scrub_Shirt";
export const GOWN_SKIRT_TOKEN = "crudegown";
export const GOWN_FABRIC = "cotton_gown";
export const GOWN_SUPPORT_GLB = "apps/ui-xr/public/xr-assets/medical-equipment/hospital-bed-sketchfab-ccby.glb";
export const GOWN_SUPPORT_TOKEN = "mattress";
// DR1: the drape tool file and the product pose source ride in the
// compiled command so the recipe runner's input hashes (command tokens
// containing "/") cover them -- a drape or pose change must invalidate
// the gown_fit stamp, not silently reuse the old settled gown.
export const GOWN_DRAPE_TOOL = "tools/openclinxr/asset-pipeline/makeclothes/drape_garment.py";
export const GOWN_POSE_SOURCE = "packages/openclinxr/xr-pose/src/supine-pose.ts";

export const gownFitStep: RecipeStepDef = {
  stepId: "gown_fit",
  title: "Hospital gown (library cloth, draped lying)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "mpfb_bake.glb" },
    out: { from: "output", name: "glb" },
    top_mhclo: { from: "const", value: GOWN_TOP_TOKEN },
    skirt_mhclo: { from: "const", value: GOWN_SKIRT_TOKEN },
    top_library: { from: "const", value: "openclinxr_real_garment_hospital_gown" },
    fabric: { from: "const", value: GOWN_FABRIC },
    support_glb: { from: "const", value: GOWN_SUPPORT_GLB },
    support_token: { from: "const", value: GOWN_SUPPORT_TOKEN },
    drape_tool: { from: "const", value: GOWN_DRAPE_TOOL },
    pose_source: { from: "const", value: GOWN_POSE_SOURCE },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/gown_fit/{stem}.glb" },
  ],
};
