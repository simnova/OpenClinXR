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
export type {
  GnmHeadCandidate,
} from "./gnm-head-candidate.js";
export {
  buildGnmHeadCandidate,
  buildGnmHeadPipelineCandidate,
  validateGnmHeadCandidate,
} from "./gnm-head-candidate.js";
export {
  GNM_MAX_OPENING_CAP_MM,
  blendGnmSpeechEmotion,
  estimateGnmLipGapMm,
  gnmExpressionCoverage,
} from "@model-vetting-lib/gnm-expression-map";
export type {
  GnmClinicalExpressionSafetyCandidate,
  GnmClinicalExpressionSafetyReport,
  GnmCompactWebXrMorphBudget,
} from "@model-vetting-lib/gnm-clinical-expression";
export {
  GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM,
  buildCompactWebXrMorphBudget,
  buildGnmClinicalExpressionCatalog,
  estimateGnmTongueClearanceMm,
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
  QUEST3_WEBXR_RUNTIME_BUDGET,
  evaluateMeshAgainstRuntimeBudget,
} from "@model-vetting-lib/gnm-head-benchmark";
