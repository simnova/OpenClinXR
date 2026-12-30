/**
 * Public interface of @scenario-runtime-lib/branch-scheduler, a part of @openclinxr/scenario-runtime.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/scenario-runtime` (RI8):
 * the deterministic branch scheduler (frozen case seed + admitted learner
 * events -> next branch decision) moved here; the owner's ScenarioRuntime
 * (appendLearnerEvent seam) and runtime-types consume these names in
 * production. This package is strict under the recursive public-interface
 * rules (absent from the existing-packages manifest in architecture-rules, so
 * automatically new) — every name below must keep a non-test consumer outside
 * this package, and tests import this package only through this public entry.
 * The compose fold, prefix fingerprint and scheduler constant lists stay in
 * `branch-scheduler/index.ts` unpublished; tests reach the fold through
 * evaluateBranchScheduler + initialBranchState and the fingerprint through
 * the decision record.
 */
export type { AdmittedLearnerEvent, BranchDecisionRecord, BranchSchedulerResult, BranchState, FrozenCaseSeed } from "./branch-scheduler/index.js";
export { evaluateBranchScheduler, initialBranchState } from "./branch-scheduler/index.js";
