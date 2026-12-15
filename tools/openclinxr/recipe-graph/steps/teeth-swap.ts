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
    scratch: { from: "output", name: "scratch" },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{runDir}/{stem}/teeth_swap/{stem}.glb" },
    { name: "report", kind: "json", path: "{runDir}/{stem}/teeth_swap/report.json" },
    // Swap mode requires --scratch (a GLB path the tool writes mid-transplant).
    { name: "scratch", kind: "glb", path: "{runDir}/{stem}/teeth_swap/scratch.glb", optional: true },
  ],
  // A body that already carries the fitted teeth pair (Aisha's Anny rebuild)
  // takes the tool's skip branch: exit 0, TEETH_SWAP_SKIP, report status
  // "already-fitted", no --output (test_already_fitted_pair_skips_without_writing_output).
  // The transplant is identity there, so the input passes through.
  identityWhen: { report: "report", pointer: "/status", equals: "already-fitted", input: "input", output: "glb" },
};
