/** Public interface of @xr-scene-lib/phase-trace-loader, a part of @openclinxr/xr-scene. */
export {
  applyLearnerExamResumeBlockedPresentation,
  BlockedLearnerExamResumeError,
  fetchLearnerAssembledExamRunAggregate,
  type LearnerAssembledExamRunAggregate,
} from "./learner-assembled-exam-run-source.js";
export {
  applyLearnerPhaseTracePresentation,
  applyLearnerPhaseTraceRefusePresentation,
  hydrateLearnerCanonicalPhaseTraceFromApi,
  type LearnerDurableResumeIdentity,
} from "./learner-phase-trace-source.js";
