/** Public interface of @model-vetting-lib/gnm-head-benchmark, a part of @openclinxr/model-vetting. */
export type {
  MeasuredMeshBaseline,
  MeshRuntimeBudget,
  MeshRuntimeEvaluation,
  MeshRuntimeInput,
} from "./gnm-head-benchmark.js";
export {
  ALL_MEASURED_MESH_BASELINES,
  CLOUDXR_RUNTIME_BUDGET,
  QUEST3_WEBXR_RUNTIME_BUDGET,
  evaluateMeshAgainstRuntimeBudget,
} from "./gnm-head-benchmark.js";
