import type { RecipeStepDef } from "../types.js";

/**
 * Anny guide: the case phenotype compiles to Anny --params JSON plus the
 * top-level fields generate_mesh.parse_params reads (age, body_profile, pose,
 * actor_role). Outputs the base .obj and its source manifest; the manifest's
 * solved fields (pregnancySolve/breastSolve/weightSolve/ageSolve) are exposed
 * as node outputs by compile.ts when a previous run's manifest is present.
 */
export const annyGuideStep: RecipeStepDef = {
  stepId: "anny_guide",
  title: "Anny guide mesh (case phenotype -> base OBJ)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/anny/generate_mesh.py",
  runKind: "python",
  bind: {
    params: { from: "case", pointer: "/phenotype" },
    output: { from: "output", name: "obj" },
    manifest: { from: "output", name: "manifest" },
  },
  outputs: [
    { name: "obj", kind: "obj", path: "{runDir}/{stem}/anny_guide/{stem}.anny_base.obj" },
    { name: "manifest", kind: "json", path: "{runDir}/{stem}/anny_guide/{stem}.anny_manifest.json" },
  ],
  // D13 seeded ancestry picks: the same blueprint must bake the same human every
  // run. None are authored on current fixtures (pointers resolve empty); when a
  // case authors them they flow into the anny params value.
  seededPicks: [
    { pointer: "/phenotype/african", seedPointer: "/phenotype/ancestry_selection_seed", note: "D13 random-once African ancestry fraction" },
    { pointer: "/phenotype/asian", seedPointer: "/phenotype/ancestry_selection_seed", note: "D13 random-once Asian ancestry fraction" },
    { pointer: "/phenotype/caucasian", seedPointer: "/phenotype/ancestry_selection_seed", note: "D13 random-once Caucasian ancestry fraction" },
  ],
  // --gltf is a deprecated compatibility option ignored by the tool.
  hide: ["gltf"],
};
