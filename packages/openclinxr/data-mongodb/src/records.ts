import type { ExamForm, ExamStationRunQueue, ExamTimingPlan } from "@openclinxr/exam-assembly";
import type {
  AssembledExamPhase,
  AssembledExamPhaseTransitionType,
  COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE,
  COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR,
  FACULTY_SCORE_DRAFT_CLAIM_SCOPE,
  FacultyScoreDraft,
  ReviewedAlternative,
  ReviewDecisionDraft,
} from "@openclinxr/review-workflow";
import type { ReplayableAttemptManifest } from "@openclinxr/session-state";
import type { ReviewerSpecialty } from "@openclinxr/shared-schemas";

/** Mirrors apps/api ApiFacultyScoreDraftRecord without importing apps/api. */
export type FacultyScoreDraftRecord = {
  stationRunId: string;
  scenarioId: string;
  draftId: string;
  savedAt: string;
  facultyScoreDraft: FacultyScoreDraft;
  scoringValidityClaimed: false;
  notEvidenceFor: readonly string[];
  claimScope: typeof FACULTY_SCORE_DRAFT_CLAIM_SCOPE;
};

/** Mirrors apps/api ApiFacultyReviewDecisionRecord without importing apps/api. */
export type FacultyReviewDecisionRecord = {
  stationRunId: string;
  scenarioId: string;
  decisionId: string;
  savedAt: string;
  localDecision: "hold" | "local_promote_candidate";
  decisionDraft: ReviewDecisionDraft;
  facultyScoreDraft: FacultyScoreDraft;
  runtimePromotionAllowed: false;
  productionManifestPromotionAllowed: false;
  scoringValidityClaimed: false;
  notEvidenceFor: readonly string[];
  claimScope: "faculty_local_review_decision_gated_not_score_use";
};

/** Mirrors the rest ApiCounterfactualAlternativeRecord without importing apps/api or rest. */
export type CounterfactualAlternativeRecord = {
  stationRunId: string;
  scenarioId: string;
  alternativeId: string;
  version: number;
  status: "active" | "withdrawn";
  authorId: string;
  savedAt: string;
  sourceEventSequence: number;
  alternative: ReviewedAlternative;
  claimScope: typeof COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE;
  notEvidenceFor: typeof COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR;
};

/** Mirrors the rest ApiExamCodeRecord without importing rest. Only the keyed hash is stored, never a plain code. */
export type ExamCodeRecord = {
  codeId: string;
  codeHash: string;
  examFormId: string;
  learnerId: string;
  learnerLabel: string;
  createdBy: string;
  createdAt: string;
  validFrom: string;
  validUntil: string;
  firstUsedAt?: string;
  lastUsedAt?: string;
  withdrawnAt?: string;
};

export type ExamStationRunQueueSnapshot = {
  snapshotId: string;
  createdAt: string;
  reviewerId?: string;
  queue: ExamStationRunQueue;
};

/** Mirrors the rest ApiAssembledExamRunRecord without importing rest. One whole exam run, sealed record included. */
export type AssembledExamRunRecord = {
  examRunId: string; learnerId: string; examFormId: string; blueprintId: string;
  form: ExamForm; timingPlan: ExamTimingPlan;
  orderedStations: Array<{ stationOrder: number; slotId: string; stationRunId: string; scenarioId: string; scenarioVersion: number }>;
  admittedPhaseEvents: Array<{
    examRunId: string; stationRunId: string; sequence: number; eventType: AssembledExamPhaseTransitionType;
    atSecond: number; formAtSecond: number; scenarioId: string; stationOrder: number; durableEventRef: string;
    phase: AssembledExamPhase; source: string; recordedAtIso?: string; advanceReason?: string;
  }>;
  claimBoundary: "assembled_exam_run_not_exam_equivalence";
  notEvidenceFor: readonly ["exam_equivalence", "clinical_validity", "scoring_validity", "quest_readiness", "learner_readiness", "production_deployment"];
  examEquivalenceGate: false;
  sealedRecord?: ReplayableAttemptManifest;
};

export type ScenarioReviewDecisionRecord = {
  scenarioId: string;
  version: number;
  reviewerRole: "clinical" | "psychometric" | "legal" | "simulationQa";
  reviewerId: string;
  /** RV1: specialty the reviewer states when signing; absent on older stored decisions. */
  reviewerSpecialty?: ReviewerSpecialty;
  decision: "approved" | "changes_requested";
  comments: string;
  evidenceRefs: string[];
  reviewedAt: string;
};

export const durableActorTurnPersistenceScope = {
  approvedProposal: "proposals/approved/proposal-durable-actor-turn-persistence-promotion.md",
  actorTurnScope: "conversation_turns_and_emotional_state_timeline_only",
  clinicalActionsIncluded: false,
  redisRedkaIncluded: false,
  databaseOnly: true,
  notEvidenceFor: [
    "api_runtime_wiring",
    "redis_redka_cache_layer",
    "realtime_synchronization",
    "clinical_record_retention_policy",
  ],
} as const;

export const durableClinicalEventPersistenceScope = {
  approvedProposal: "proposals/approved/proposal-durable-clinical-event-persistence.md",
  eventScope: "clinical_actions_orders_findings_checklists_rubric_and_case_progress",
  idempotencyBehavior: "clinical_event_id_is_insert_once_status_history_uses_distinct_event_ids",
  actorTurnScopeChanged: false,
  redisRedkaIncluded: false,
  databaseOnly: true,
  notEvidenceFor: [
    "api_runtime_wiring",
    "redis_redka_cache_layer",
    "realtime_synchronization",
    "clinical_record_retention_policy",
    "clinical_assessment_validity",
  ],
} as const;
