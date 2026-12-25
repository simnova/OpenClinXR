import type { RecipeStepDef } from "../types.js";

/**
 * Garment refit: fit the actor's garments to its own body in every app pose.
 *
 * Required-arg sources (Aisha):
 * - glb: artifact case_skin.glb (step wiring), shipped-GLB seeded when missing.
 * - out: own output (step wiring).
 * - poses: param default from the actor's own recorded invocation — the
 *   provenance sidecar byteLineage.derivationArgv for the shipped bytes
 *   (apps/ui-xr/public/generated-humanoids/mpfb-ob-patient-aisha.provenance.json):
 *   `--poses /Volumes/files/openclinxr-assets/store/cloth-fit-2026-12-14/work/cast-poses.npz`
 *   (verified present on disk; key "mpfb-ob-patient-aisha" inside). The tool's
 *   own docstring usage line shows the same filename (`--poses cast-poses.npz`).
 *   --library/--actor keep the tool's own parser defaults (empty: every other
 *   garment keeps its shape) unless an override supplies them.
 */
export const garmentRefitStep: RecipeStepDef = {
  stepId: "garment_refit",
  title: "Garment refit (clothes to own body)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/makeclothes/garment_refit.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "case_skin.glb" },
    out: { from: "output", name: "glb" },
    poses: { from: "param" },
    provenance: { from: "const", value: null },
    output_provenance: { from: "const", value: null },
    // G1 supplied route (F3b-6): stem-independent neutral rest/check poses
    // composed onto this body's own rest; --actor is the person's own stem.
    // Null on the cast route, which keeps its recorded --poses file.
    neutral_poses: {
      from: "suppliedConst",
      value: "{repo}/tools/openclinxr/asset-pipeline/makeclothes/neutral-poses.json",
    },
    actor: { from: "stem" },
  },
  paramDefaults: {
    poses: "/Volumes/files/openclinxr-assets/store/cloth-fit-2026-12-14/work/cast-poses.npz",
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/garment_refit/{stem}.glb" },
  ],
};
