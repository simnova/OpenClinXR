/**
 * Public interface of @openclinxr/model-vetting.
 *
 * Named lists, not `export *`. A star republishes a module wholesale, so a symbol added inside
 * becomes public with nobody deciding it should be.
 */

export type {
  CagematchFeasibilityCriterion,
  CagematchReportPage,
  CagematchReportRegistry,
  VisemeTimeline,
} from "./logic.js";
export {
  applyMorphTargetEmotionCue,
  applyMorphTargetVisemeCue,
  batchScorePipelineIndex,
  buildModelVettingReportFromAnnyPreflight,
  buildPedsAsthmaPatientEmotionTransitionTimeline,
  buildPromotionRecord,
  buildVisemeTimelineFromDialogue,
  diffPipelineCandidates,
  emotionWeightsAtTimelineProgress,
  PEDS_ASTHMA_PATIENT_VISeme_DIALOGUE_UTTERANCE,
  validateCagematchReportPage,
  validateCagematchReportRegistry,
  validateModelVettingReport,
  validatePipelineCandidateIndex,
  visemeAtTimelineProgress,
} from "./logic.js";
export type {
  PipelineCandidate,
  PipelineCandidateDiff,
  PipelineCandidateIndex,
  PromotionRecord,
} from "./pipeline-candidate.js";
export {
  buildCandidateId,
  buildPipelineCandidateIndex,
  deriveCandidateRole,
  deriveManifestId,
  joinPromotionStatus,
  joinVisionScore,
  PIPELINE_CANDIDATE_NOT_EVIDENCE_FOR,
  summarizeRigging,
} from "./pipeline-candidate.js";
export type {
  AnnyLikePreflightReport,
  ModelVettingCandidate,
  ModelVettingCaptureArtifacts,
  ModelVettingReport,
} from "./types.js";
export {
  CANONICAL_EMOTIONS,
  CANONICAL_VISEMES,
  GNM_HEAD_PCA_REGION_DIMS,
  GNM_LIP_GAP_MM,
  GNM_LIP_PARTING_SEMANTIC_LABELS,
  GNM_SEMANTIC_LABELS,
  OPENXR_CHANNELS,
  blendGnmSpeechEmotion,
  estimateGnmLipGapMm,
  gnmExpressionCoverage,
  interpolateGnmEmotionExpression,
} from "@model-vetting-lib/gnm-expression-map";
export type {
  GnmClinicalExpressionPreset,
  GnmClinicalExpressionPresetInput,
  GnmClinicalExpressionSafetyCandidate,
  GnmClinicalExpressionSafetyReport,
  GnmCompactWebXrMorphBudget,
  GnmCompactWebXrMorphBudgetInput,
} from "@model-vetting-lib/gnm-clinical-expression";
export {
  GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM,
  GNM_CLINICAL_EXPRESSION_PRESETS,
  GNM_CLINICAL_EXPRESSION_STATE_IDS,
  GNM_CLINICAL_FACIAL_REGIONS,
  GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM,
  GNM_COMPACT_WEBXR_BYTES_PER_MORPH_DELTA,
  GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS,
  GNM_COMPACT_WEBXR_MORPH_TARGETS,
  GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB,
  GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB,
  GNM_PREVIOUSLY_REQUIRES_REGIONAL_PCA_FIT_IDS,
  GNM_TONGUE_FRONT_AT_TONGUE_CENTER_1_MM,
  GNM_TONGUE_FRONT_NEUTRAL_MM,
  buildCompactWebXrMorphBudget,
  buildGnmClinicalExpressionCatalog,
  buildGnmClinicalExpressionPreset,
  estimateGnmTongueClearanceMm,
  estimateGnmTongueFrontMm,
  estimateGnmTongueProtrusionMm,
  validateClinicalExpressionSafety,
} from "@model-vetting-lib/gnm-clinical-expression";
export type {
  MeasuredMeshBaseline,
  MeshRuntimeBudget,
  MeshRuntimeEvaluation,
  MeshRuntimeInput,
} from "@model-vetting-lib/gnm-head-benchmark";
export {
  ALL_MEASURED_MESH_BASELINES,
  CLOUDXR_RUNTIME_BUDGET,
  GNM_HEAD_MEASURED_SAMPLES,
  GNM_HEAD_V4_REFERENCE,
  OPENXR_FACIAL_EXPRESSION_COUNT,
  QUEST3_WEBXR_RUNTIME_BUDGET,
  SHIPPED_MPFB_MEASURED_SAMPLES,
  estimateMorphEvaluationMs,
  estimateMorphPositionBufferBytes,
  evaluateMeshAgainstRuntimeBudget,
} from "@model-vetting-lib/gnm-head-benchmark";
