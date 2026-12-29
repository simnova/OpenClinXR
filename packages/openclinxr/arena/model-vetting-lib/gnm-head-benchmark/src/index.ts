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
  GNM_HEAD_MEASURED_SAMPLES,
  GNM_HEAD_V4_REFERENCE,
  OPENXR_FACIAL_EXPRESSION_COUNT,
  QUEST3_WEBXR_RUNTIME_BUDGET,
  SHIPPED_MPFB_MEASURED_SAMPLES,
  evaluateMeshAgainstRuntimeBudget,
  estimateMorphEvaluationMs,
  estimateMorphPositionBufferBytes,
} from "./gnm-head-benchmark.js";
