/**
 * Public interface of @exam-assembly-lib/exam-form-types, a part of @openclinxr/exam-assembly.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/exam-assembly` (RI16):
 * the shared exam-form types moved here first, so the breaks/run part and the
 * owner's assembly/run modules can all consume them by package name; the owner
 * entrypoint re-exports the subset other packages use. This package is strict
 * under the recursive public-interface rules.
 */
export type { AdvanceExamFormRunBreakInput, AdvanceExamFormRunStationInput, AssembleExamFormInput, BlueprintScenarioReadiness, CreateExamFormRunInput, CreateExamStationRunQueueSnapshotInput, ExamAssemblyPersistenceSink, ExamBlueprint, ExamBlueprintTiming, ExamBreakWindow, ExamCoverage, ExamForm, ExamFormBreakPhaseTransition, ExamFormBreakPhaseTransitionType, ExamFormRunActivePhase, ExamFormRunClock, ExamFormRunState, ExamFormRunStatus, ExamFormStatus, ExamFormTimingOptions, ExamRunStationOutcome, ExamRunStationPhase, ExamStationRef, ExamStationRunQueue, ExamStationRunQueueItem, ExamStationRunQueueScenarioSource, ExamStationRunQueueSnapshot, ExamStationRunQueueStationBodySource, ExamStationRunQueueStatus, ExamStationSlot, ExamStationTimingWindow, ExamTimingPlan, ExamTimingWindow, ScenarioVersionDrift } from "./types.js";
export { examFormRunNotEvidenceFor } from "./types.js";
