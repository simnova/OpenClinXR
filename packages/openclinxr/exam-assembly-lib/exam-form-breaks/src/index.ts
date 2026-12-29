/**
 * Public interface of @exam-assembly-lib/exam-form-breaks, a part of @openclinxr/exam-assembly.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/exam-assembly` (RI16):
 * the occupied-break timing plan, run clock, break-phase transitions and the
 * break advance/resume/parse state machine moved here (on
 * `@exam-assembly-lib/exam-form-types`); the owner's assembly and exam-run
 * modules consume the timing/clock/transition names in production and its
 * entrypoint re-exports the state-machine names. This package is strict under
 * the recursive public-interface rules.
 */
export { advanceExamFormRunBreak, appendBreakPhaseTransition, buildExamTimingPlan, createExamFormRunClockFromQueue, defaultExamFormRunPhase, occupiedBreakAfterStation, parseExamFormRunState, resumeExamFormRun, tickExamFormRunClock } from "./exam-form-breaks.js";
