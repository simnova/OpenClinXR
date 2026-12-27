import type { RecipeStepDef } from "../types.js";

/**
 * PHY9 resting pose: settle.py (MuJoCo, offline) posed this person on the
 * support the room layout chose, baked to JSON (+ a posed preview GLB for
 * the recipe picture). One node per lying/seated actor on a saved case,
 * built by compile.ts after the clothed person (eye_texture GLB) and the
 * room_layout plan exist; the wrapper (resting-pose.py) refuses the step
 * when settle's own HARD checks fail (PHY6: head gap included), and records
 * the known gown-cloth faults as warnings in the pose JSON.
 */
export const restingPoseStep: RecipeStepDef = {
  stepId: "resting_pose",
  title: "Resting pose (settled on the support)",
  family: "actor",
  tool: "tools/openclinxr/recipe-graph/resting-pose.py",
  runKind: "python",
  bind: {
    person: { from: "artifact", ref: "eye_texture.glb" },
    support: { from: "const", value: "" },
    support_kind: { from: "const", value: "" },
    posture: { from: "const", value: "" },
    out: { from: "output", name: "pose" },
    posed_out: { from: "output", name: "posedGlb" },
  },
  outputs: [
    { name: "pose", kind: "json", path: "{runDir}/{stem}/resting_pose/{stem}.resting-pose.json" },
    { name: "posedGlb", kind: "glb", path: "{runDir}/{stem}/resting_pose/{stem}.resting-pose.glb" },
  ],
};
