import type { Db } from "mongodb";
import type { ExamForm } from "@openclinxr/exam-assembly";
import type {
  DurableClinicalEventRecord,
  DurableClinicalEventReviewProjection,
  DurableConversationTurnRecord,
  DurableEmotionalStateTimelineRecord,
  LaunchPinnedStationAssetsInput,
  PersistExamFormEncounterBundlePinsInput,
} from "@openclinxr/session-state";
import type { PromoteReviewedFactoryOutputsInput } from "@openclinxr/asset-registry/runtime-asset-review";
import type { LearnerRuntimeAssetBundle } from "@openclinxr/asset-registry/runtime-bundles";
import type { InteractionEmotion, ReviewPacket, Scenario, TraceEvent } from "@openclinxr/shared-schemas";
import { emotionalStateForPersistedActorTurn } from "@data-mongodb-lib/actor-turn-emotion";
import { MongoAssembledExamRunRepository, MongoExamFormRepository, MongoRuntimeAssetBundleRepository, MongoStationRunQueueRepository } from "./exam-repositories.js";
import { MongoExamCodeRepository } from "./exam-code-repository.js";
import { MongoPromotedEncounterBundleRepository } from "./promoted-encounter-bundle-repository.js";
import { MongoExamFormEncounterBundlePinRepository } from "./exam-form-encounter-bundle-pin-repository.js";
import { MongoCounterfactualAlternativeRepository, MongoFacultyReviewDecisionRepository, MongoFacultyScoreDraftRepository } from "./faculty-repositories.js";
import { MongoDurableMultiActorSessionStore } from "./conversation-repositories.js";
import { MongoReviewPacketRepository, MongoScenarioRepository, MongoScenarioReviewDecisionRepository, MongoTraceRepository } from "./scenario-repositories.js";
import type { AssembledExamRunRecord, CounterfactualAlternativeRecord, ExamCodeRecord, ExamStationRunQueueSnapshot, FacultyReviewDecisionRecord, FacultyScoreDraftRecord, ScenarioReviewDecisionRecord } from "./records.js";

export class MongoApiPersistenceSink {
  private readonly examForms: MongoExamFormRepository;
  private readonly stationRunQueueSnapshots: MongoStationRunQueueRepository;
  private readonly traces: MongoTraceRepository;
  private readonly reviewPackets: MongoReviewPacketRepository;
  private readonly scenarioReviewDecisions: MongoScenarioReviewDecisionRepository;
  private readonly facultyScoreDrafts: MongoFacultyScoreDraftRepository;
  private readonly facultyReviewDecisions: MongoFacultyReviewDecisionRepository;
  private readonly counterfactualAlternatives: MongoCounterfactualAlternativeRepository;
  private readonly durableMultiActorSessions: MongoDurableMultiActorSessionStore;
  private readonly runtimeAssetBundles: MongoRuntimeAssetBundleRepository;
  private readonly promotedEncounterBundles: MongoPromotedEncounterBundleRepository;
  private readonly examFormEncounterBundlePins: MongoExamFormEncounterBundlePinRepository;
  private readonly scenarios: MongoScenarioRepository;
  private readonly examCodes: MongoExamCodeRepository;
  private readonly assembledExamRuns: MongoAssembledExamRunRepository;

  constructor(db: Db) {
    this.examForms = new MongoExamFormRepository(db);
    this.stationRunQueueSnapshots = new MongoStationRunQueueRepository(db);
    this.traces = new MongoTraceRepository(db);
    this.reviewPackets = new MongoReviewPacketRepository(db);
    this.scenarioReviewDecisions = new MongoScenarioReviewDecisionRepository(db);
    this.facultyScoreDrafts = new MongoFacultyScoreDraftRepository(db);
    this.facultyReviewDecisions = new MongoFacultyReviewDecisionRepository(db);
    this.counterfactualAlternatives = new MongoCounterfactualAlternativeRepository(db);
    this.durableMultiActorSessions = new MongoDurableMultiActorSessionStore(db);
    this.runtimeAssetBundles = new MongoRuntimeAssetBundleRepository(db);
    this.promotedEncounterBundles = new MongoPromotedEncounterBundleRepository(db);
    this.examFormEncounterBundlePins = new MongoExamFormEncounterBundlePinRepository(db);
    this.scenarios = new MongoScenarioRepository(db);
    this.examCodes = new MongoExamCodeRepository(db);
    this.assembledExamRuns = new MongoAssembledExamRunRepository(db);
  }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.examForms.ensureIndexes(),
      this.stationRunQueueSnapshots.ensureIndexes(),
      this.traces.ensureIndexes(),
      this.reviewPackets.ensureIndexes(),
      this.scenarioReviewDecisions.ensureIndexes(),
      this.facultyScoreDrafts.ensureIndexes(),
      this.facultyReviewDecisions.ensureIndexes(),
      this.counterfactualAlternatives.ensureIndexes(),
      this.durableMultiActorSessions.ensureIndexes(),
      this.runtimeAssetBundles.ensureIndexes(),
      this.promotedEncounterBundles.ensureIndexes(),
      this.examFormEncounterBundlePins.ensureIndexes(),
      this.scenarios.ensureIndexes(),
      this.examCodes.ensureIndexes(),
      this.assembledExamRuns.ensureIndexes(),
    ]);
  }

  async saveExamForm(form: ExamForm): Promise<void> {
    await this.examForms.save(form);
  }

  async loadExamForm(examFormId: string): Promise<ExamForm | undefined> {
    return this.examForms.findByExamFormId(examFormId);
  }

  async saveStationRunQueueSnapshot(snapshot: ExamStationRunQueueSnapshot): Promise<void> {
    await this.stationRunQueueSnapshots.save(snapshot);
  }

  async listStationRunQueueSnapshots(blueprintId: string): Promise<ExamStationRunQueueSnapshot[]> {
    return this.stationRunQueueSnapshots.listByBlueprint(blueprintId);
  }

  async saveTraceEvents(stationRunId: string, events: TraceEvent[]): Promise<void> {
    if (events.some((event) => event.stationRunId !== stationRunId)) {
      throw new Error("Trace event stationRunId must match sink stationRunId");
    }

    await this.traces.upsertMany(events);
  }

  async loadTraceEvents(stationRunId: string): Promise<TraceEvent[] | undefined> {
    const events = await this.traces.replay(stationRunId);
    return events.length > 0 ? events : undefined;
  }

  async saveReviewPacket(stationRunId: string, packet: ReviewPacket): Promise<void> {
    if (packet.stationRunId !== stationRunId) {
      throw new Error("Review packet stationRunId must match sink stationRunId");
    }

    await this.reviewPackets.save(packet);
  }

  async loadReviewPacket(stationRunId: string): Promise<ReviewPacket | undefined> {
    return (await this.reviewPackets.findByStationRunId(stationRunId)) ?? undefined;
  }

  /**
   * Map ScenarioRuntime actor turns into durable conversation turns.
   * Structural type avoids coupling data-mongodb → scenario-runtime package graph.
   * claimScope: conversation_turns only — not clinical validity / scoring.
   */
  async saveActorTurn(
    stationRunId: string,
    turn: {
      turnId: string;
      stationRunId: string;
      actorId: string;
      atSecond: number;
      responseText: string;
      learnerUtterance?: string;
      traceContextTags?: string[];
      durableEventRef?: string;
      /** Current affective state at the time this actor turn was produced (additive, back-compat). */
      currentEmotion?: InteractionEmotion | undefined;
      /** Spoken-line affect binding speaker, spokenText, caption, and affect. */
      affect?: InteractionEmotion | undefined;
    },
  ): Promise<void> {
    if (turn.stationRunId !== stationRunId) {
      throw new Error("Actor turn stationRunId must match sink stationRunId");
    }
    const text = turn.responseText.trim().length > 0 ? turn.responseText : (turn.learnerUtterance ?? "").trim();
    if (text.length === 0) {
      throw new Error("Actor turn requires non-empty responseText or learnerUtterance");
    }
    await this.saveConversationTurn({
      turnId: turn.turnId,
      stationRunId,
      actorId: turn.actorId,
      atSecond: turn.atSecond,
      sourceKind: "text",
      text,
      traceContextTags: [...(turn.traceContextTags ?? [])],
      emotionalState: emotionalStateForPersistedActorTurn(turn),
      routingReason: "single_patient_default",
      rawAudioStored: false,
      provenanceRefs: turn.durableEventRef ? [turn.durableEventRef] : [`runtime_actor_turn:${turn.turnId}`],
      durableStore: "database_source_of_truth",
    });
  }

  async saveScenarioReviewDecision(record: ScenarioReviewDecisionRecord): Promise<void> {
    await this.scenarioReviewDecisions.save(record);
  }

  async listScenarioReviewDecisions(): Promise<ScenarioReviewDecisionRecord[]> {
    return this.scenarioReviewDecisions.list();
  }

  async saveLearnerRuntimeAssetBundle(bundle: LearnerRuntimeAssetBundle): Promise<void> {
    await this.runtimeAssetBundles.saveLearnerBundle(bundle);
  }

  async getLearnerRuntimeAssetBundle(bundleId: string): Promise<LearnerRuntimeAssetBundle | undefined> {
    const promoted = await this.promotedEncounterBundles.findByOpaqueId(bundleId);
    if (promoted) {
      return promoted.learnerBundle;
    }
    return (await this.runtimeAssetBundles.findLearnerBundleById(bundleId)) ?? undefined;
  }

  async promoteImmutableEncounterBundle(input: PromoteReviewedFactoryOutputsInput) {
    return this.promotedEncounterBundles.promote(input);
  }

  async getPromotedEncounterBundle(bundleId: string) {
    return this.promotedEncounterBundles.findByOpaqueId(bundleId);
  }

  async saveExamFormEncounterBundlePins(input: PersistExamFormEncounterBundlePinsInput) {
    return this.examFormEncounterBundlePins.persist(input);
  }

  async getExamFormEncounterBundlePins(examFormId: string) {
    return this.examFormEncounterBundlePins.load(examFormId);
  }

  async launchPinnedExamStation(input: LaunchPinnedStationAssetsInput) {
    return this.examFormEncounterBundlePins.launchPinnedStationAssets(input);
  }

  async listLearnerRuntimeAssetBundles(): Promise<LearnerRuntimeAssetBundle[]> {
    return this.runtimeAssetBundles.listLearnerBundles();
  }

  async saveConversationTurn(record: DurableConversationTurnRecord): Promise<void> {
    await this.durableMultiActorSessions.saveConversationTurn(record);
  }

  async listConversationTurns(stationRunId: string): Promise<DurableConversationTurnRecord[]> {
    return this.durableMultiActorSessions.listConversationTurns(stationRunId);
  }

  async saveEmotionalStateTimeline(record: DurableEmotionalStateTimelineRecord): Promise<void> {
    await this.durableMultiActorSessions.saveEmotionalStateTimeline(record);
  }

  async listEmotionalStateTimeline(
    stationRunId: string,
    actorId: string,
  ): Promise<DurableEmotionalStateTimelineRecord[]> {
    return this.durableMultiActorSessions.listEmotionalStateTimeline(stationRunId, actorId);
  }

  async saveClinicalEvent(record: DurableClinicalEventRecord): Promise<void> {
    await this.durableMultiActorSessions.saveClinicalEvent(record);
  }

  async listClinicalEvents(stationRunId: string): Promise<DurableClinicalEventRecord[]> {
    return this.durableMultiActorSessions.listClinicalEvents(stationRunId);
  }

  async listClinicalEventReviewProjections(stationRunId: string): Promise<DurableClinicalEventReviewProjection[]> {
    return this.durableMultiActorSessions.listClinicalEventReviewProjections(stationRunId);
  }

  async saveAuthoredScenario(scenario: Scenario): Promise<void> {
    await this.scenarios.save(scenario);
  }

  async listAuthoredScenarios(): Promise<Scenario[]> {
    return this.scenarios.listAll();
  }

  async getAuthoredScenario(scenarioId: string): Promise<Scenario | undefined> {
    return (await this.scenarios.findLatestById(scenarioId)) ?? undefined;
  }

  async saveFacultyScoreDraft(record: FacultyScoreDraftRecord): Promise<void> {
    await this.facultyScoreDrafts.save(record);
  }

  async listFacultyScoreDrafts(stationRunId: string): Promise<FacultyScoreDraftRecord[]> {
    return this.facultyScoreDrafts.listByStationRunId(stationRunId);
  }

  async saveFacultyReviewDecision(record: FacultyReviewDecisionRecord): Promise<void> {
    await this.facultyReviewDecisions.save(record);
  }

  async listFacultyReviewDecisions(stationRunId: string): Promise<FacultyReviewDecisionRecord[]> {
    return this.facultyReviewDecisions.listByStationRunId(stationRunId);
  }

  async saveAssembledExamRun(examRunId: string, record: AssembledExamRunRecord): Promise<void> {
    if (record.examRunId !== examRunId) {
      throw new Error("Assembled exam run record examRunId must match sink examRunId");
    }
    await this.assembledExamRuns.save(record);
  }

  async getAssembledExamRun(examRunId: string): Promise<AssembledExamRunRecord | undefined> {
    return this.assembledExamRuns.findByExamRunId(examRunId);
  }

  async saveCounterfactualAlternative(record: CounterfactualAlternativeRecord): Promise<void> {
    await this.counterfactualAlternatives.save(record);
  }

  async listCounterfactualAlternatives(stationRunId: string): Promise<CounterfactualAlternativeRecord[]> {
    return this.counterfactualAlternatives.listByStationRunId(stationRunId);
  }

  async saveExamCode(record: ExamCodeRecord): Promise<void> {
    await this.examCodes.save(record);
  }

  async getExamCodeByHash(codeHash: string): Promise<ExamCodeRecord | undefined> {
    return (await this.examCodes.findByHash(codeHash)) ?? undefined;
  }

  async getExamCodeById(codeId: string): Promise<ExamCodeRecord | undefined> {
    return (await this.examCodes.findById(codeId)) ?? undefined;
  }

  async listExamCodes(): Promise<ExamCodeRecord[]> {
    return this.examCodes.list();
  }

  async withdrawExamCode(codeId: string, withdrawnAt: string): Promise<ExamCodeRecord | undefined> {
    return (await this.examCodes.withdraw(codeId, withdrawnAt)) ?? undefined;
  }
}

export function createMongoApiPersistenceSink(db: Db): MongoApiPersistenceSink {
  return new MongoApiPersistenceSink(db);
}
