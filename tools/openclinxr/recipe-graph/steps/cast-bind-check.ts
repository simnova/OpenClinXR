import type { RecipeStepDef } from "../types.js";

/**
 * Cast bind check: read-only rig/binding audit over the finished GLB. Reads
 * the same file the strand-hair stage read (eye_texture's GLB); writes only
 * its JSON report into its own stage dir.
 */
export const castBindCheckStep: RecipeStepDef = {
  stepId: "cast_bind_check",
  title: "Cast bind check (rig audit)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/makeclothes/cast_bind_check.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "eye_texture.glb" },
    json: { from: "output", name: "report" },
  },
  outputs: [
    { name: "report", kind: "json", path: "{runDir}/{stem}/cast_bind_check/report.json" },
  ],
};
