import type { RecipeStepDef } from "../types.js";

/**
 * Teeth swap: append-only transplant of fitted CC0 teeth and tongue into the
 * shipped MPFB GLB. All flags are optional in the tool's own parser; the
 * recipe wires input/output/report and leaves the tool's work dirs unset
 * unless an override supplies them.
 */
export const teethSwapStep: RecipeStepDef = {
  stepId: "teeth_swap",
  title: "Teeth swap (fitted CC0 teeth transplant)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/makeclothes/teeth-swap/swap_teeth.py",
  runKind: "python",
  bind: {
    input: { from: "artifact", ref: "garment_refit.glb" },
    output: { from: "output", name: "glb" },
    report: { from: "output", name: "report" },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/teeth_swap/{stem}.glb" },
    { name: "report", kind: "json", path: "{runDir}/{stem}/teeth_swap/report.json" },
    { name: "scratch", kind: "dir", path: "{runDir}/{stem}/teeth_swap/work" },
  ],
};
