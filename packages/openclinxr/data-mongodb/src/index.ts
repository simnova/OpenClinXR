/** Re-export for tools composition roots (pnpm: bare `mongodb` is not resolvable from tools/). */
export { MongoClient } from "mongodb";
export {
  createMongoDurableMultiActorSessionStore,
  MongoDurableClinicalEventRepository,
  MongoDurableConversationTurnRepository,
  MongoDurableEmotionalStateTimelineRepository,
} from "./conversation-repositories.js";
export { MongoEncounterMaterializationEvidenceRepository } from "./encounter-materialization-evidence-repositories.js";
export {
  createMongoExamPersistence,
  MongoExamFormRepository,
  MongoRuntimeAssetBundleRepository,
  MongoStationRunQueueRepository,
  saveLearnerRuntimeAssetBundleFromGeneratedReport,
} from "./exam-repositories.js";
export {
  createExamRunLedger,
  examRunLedgerClaimBoundary,
  examRunLedgerNotEvidenceFor,
  MemoryExamRunLedger,
} from "./exam-run-ledger.js";
export type { CanonicalPhaseEventAdmission, OpenExamRunInput } from "./exam-run-ledger.js";
export { MongoFacultyScoreDraftRepository } from "./faculty-repositories.js";
export { createMongoApiPersistenceSink } from "./persistence-sink.js";
export { MongoEncounterCheckpointStore } from "./encounter-checkpoint-repository.js";
export type { ActiveEncounterCheckpoint } from "./encounter-checkpoint-repository.js";
export {
  durableActorTurnPersistenceScope,
  durableClinicalEventPersistenceScope,
  type EncounterMaterializationEvidenceRecord,
  type ScenarioReviewDecisionRecord,
} from "./records.js";
export {
  MongoReviewPacketRepository,
  MongoScenarioRepository,
  MongoScenarioReviewDecisionRepository,
  MongoTraceRepository,
} from "./scenario-repositories.js";
