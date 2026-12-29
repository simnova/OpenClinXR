export const attemptManifestClaimBoundary =
  "sealed_replayable_attempt_manifest_not_exam_equivalence" as const;

export const attemptManifestNotEvidenceFor = [
  "exam_equivalence",
  "clinical_validity",
  "scoring_validity",
  "quest_readiness",
  "learner_readiness",
  "production_deployment",
] as const;

export const sourceExamRunNotEvidenceFor = [
  "exam_equivalence",
  "clinical_validity",
  "scoring_validity",
  "quest_readiness",
  "learner_readiness",
] as const;

export const ATTEMPT_MANIFEST_STATION_PHASE_TYPES = [
  "encounter.started",
  "encounter.ended",
  "note.started",
  "note.submitted",
  "station.advanced",
] as const;

export type AttemptManifestStationPhaseType =
  (typeof ATTEMPT_MANIFEST_STATION_PHASE_TYPES)[number];

export type ReplayableAttemptManifestStationPhaseRef = {
  eventType: AttemptManifestStationPhaseType;
  stationRunId: string;
  sequence: number;
  formAtSecond: number;
  /** Absent when the run aggregate holds no admission timestamp for the event. */
  occurredAtIso?: string;
  durableEventRef: string;
};

export type ReplayableAttemptManifestStationOutcome = {
  stationOrder: number;
  slotId: string;
  scenarioId: string | null;
  scenarioVersion: number | null;
  phase: "doorway" | "encounter" | "note" | "complete" | "skipped";
  noteSubmitted: boolean;
  startedAtFormSecond: number;
  endedAtFormSecond: number | null;
  advanceReason: string | null;
  /** Absent when the run aggregate holds no terminal admission timestamp. */
  recordedAtIso?: string;
};

export type ReplayableAttemptManifestStation = {
  stationOrder: number;
  slotId: string;
  stationRunId: string;
  scenarioId: string;
  scenarioVersion: number;
  admittedPhaseRefs: readonly ReplayableAttemptManifestStationPhaseRef[];
  /** Absent when the sealing run holds no per-station trace reference. */
  learnerEventTraceRef?: string;
  /** Absent when the sealing run holds no per-station review-packet reference. */
  reviewPacketRef?: string;
  outcome: ReplayableAttemptManifestStationOutcome;
};

export type ReplayableAttemptManifestBreakTransitionRef = {
  eventType: "break.started" | "break.ended";
  examRunId: string;
  sequence: number;
  formAtSecond: number;
  recordedAtIso: string;
  durableEventRef: string;
};

export type ReplayableAttemptManifestBreak = {
  afterStationOrder: number;
  startsAtFormSecond: number;
  endsAtFormSecond: number;
  durationSeconds: number;
  started: ReplayableAttemptManifestBreakTransitionRef;
  ended: ReplayableAttemptManifestBreakTransitionRef;
};

export type ReplayableAttemptManifest = {
  schemaVersion: "openclinxr.attempt-manifest.v1";
  manifestId: string;
  examRunId: string;
  examFormId: string;
  blueprintId: string;
  learnerId: string | null;
  status: "sealed";
  /** Absent when the terminal outcome holds no recorded timestamp. */
  completedAtIso?: string;
  sealedAtIso: string;
  stations: readonly ReplayableAttemptManifestStation[];
  breaks: readonly ReplayableAttemptManifestBreak[];
  /** Absent when no faculty final disposition exists at seal time. */
  finalDisposition?: {
    kind: "completed";
    dispositionRef: string;
    recordedAtIso: string;
  };
  /** Absent when the sealing run is not an exam-form-run machine state. */
  sourceRunClaimBoundary?: string;
  sourceRunNotEvidenceFor?: readonly string[];
  claimBoundary: typeof attemptManifestClaimBoundary;
  notEvidenceFor: typeof attemptManifestNotEvidenceFor;
  examEquivalenceGate: false;
  clinicalValidityClaimed: false;
  scoringValidityClaimed: false;
  questReadinessClaimed: false;
};

