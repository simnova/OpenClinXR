import type { RecipeStepDef } from "../types.js";

/**
 * Equipment generate: TRELLIS bake of one registered equipment subject via
 * trellis-bake-cli. Params are the equipment_generate catalog input fields;
 * values come from the scenario (the equipment string, exact-matched to a
 * known subject — the same rule the factory's own
 * equipmentGeneratePayloadFromSpec applies) and the station's own default
 * payload builder. Only --subject/--seed/--remesh/--decimation-target are
 * emitted, and only when overridden: the CLI defaults match the station
 * defaults, so omitting them bakes identically.
 */
export const equipmentGenerateStep: RecipeStepDef = {
  stepId: "equipment_generate",
  title: "Equipment generate (TRELLIS bake)",
  family: "equipment",
  tool: "tools/openclinxr/asset-pipeline/trellis/trellis-bake-cli.ts",
  runKind: "node",
  bind: {
    // Rewritten per node to $/equipment/<index> for the matched string.
    subjectId: { from: "case", pointer: "$/equipment" },
  },
  outputs: [
    { name: "glb", kind: "glb", path: "{equipmentGlb}" },
    { name: "freeze", kind: "json", path: "{equipmentFreeze}" },
  ],
  catalog: {
    stationId: "equipment_generate",
    flags: {
      subjectId: "--subject",
      seed: "--seed",
      remesh: "--remesh",
      decimationTarget: "--decimation-target",
    },
  },
};
