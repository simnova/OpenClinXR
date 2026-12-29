import { createMongoMemoryTestContext } from "@cellix/server-mongodb-memory-mock";

type MongoMemoryTestContext = Awaited<ReturnType<typeof createMongoMemoryTestContext>>;
import { createApiApp } from "@openclinxr/api";
import { authoredContentIdentity } from "@openclinxr/domain";
import { createEdChestPainLocalLearnerRuntimeAssetBundle } from "@openclinxr/asset-registry/runtime-bundles";
import { adminGraphqlDocumentByOperationName } from "@openclinxr/graphql/documents";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { AsyncDurableMultiActorSessionStore } from "@openclinxr/session-state";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoApiPersistenceSink } from "@openclinxr/data-mongodb";

/** An adult draft case: a child case is refused approval until it passes the child-safety rules. */
const ADULT_DRAFT_ID = "telehealth_diabetes_health_literacy_v1";
const adultDraftScenario = scenarioBank.find((scenario) => scenario.scenarioId === ADULT_DRAFT_ID);
if (adultDraftScenario === undefined) throw new Error(`${ADULT_DRAFT_ID} is missing from the scenario bank`);

async function json(response: Response): Promise<unknown> {
  return response.json() as Promise<unknown>;
}

const MONGO_EXAM_RUN_ID = "exam_run_mongo_restart_001";
const MONGO_EXAM_LEARNER = "learner_mongo_restart_001";
const MONGO_EXAM_SCENARIO_A = "ed_chest_pain_priority_v1";
const MONGO_EXAM_SCENARIO_B = "peds_asthma_parent_anxiety_v1";

function mongoExamForm() {
  return {
    examFormId: "form_mongo_restart_001",
    blueprintId: "blueprint_mongo_restart_v1",
    title: "Two-station assembled exam (mongo restart)",
    stationRefs: [
      { order: 1, scenarioId: MONGO_EXAM_SCENARIO_A, scenarioVersion: 1, title: "ED chest pain" },
      { order: 2, scenarioId: MONGO_EXAM_SCENARIO_B, scenarioVersion: 1, title: "Peds asthma" },
    ],
    coverage: {
      requiredTraceTags: [],
      coveredTraceTags: [],
      missingTraceTags: [],
      requiredEnvironmentIds: [],
      coveredEnvironmentIds: [],
      missingEnvironmentIds: [],
      requiredSafetyCriticalTraceTags: [],
      coveredSafetyCriticalTraceTags: [],
      missingSafetyCriticalTraceTags: [],
      stationCount: { required: 2, actual: 2, ok: true },
    },
    assemblyIssues: [],
    status: "ready_for_review" as const,
  };
}

function mongoExamTimingWindow(startsAtSecond: number, durationSeconds: number) {
  return { startsAtSecond, endsAtSecond: startsAtSecond + durationSeconds, durationSeconds };
}

function mongoExamTimingPlan() {
  return {
    blueprintId: "blueprint_mongo_restart_v1",
    stationWindows: [
      {
        stationOrder: 1,
        slotId: "slot_a",
        label: "station 1",
        doorway: mongoExamTimingWindow(0, 60),
        encounter: mongoExamTimingWindow(60, 900),
        note: mongoExamTimingWindow(960, 300),
      },
      {
        stationOrder: 2,
        slotId: "slot_b",
        label: "station 2",
        doorway: mongoExamTimingWindow(1260, 60),
        encounter: mongoExamTimingWindow(1320, 900),
        note: mongoExamTimingWindow(2220, 300),
      },
    ],
    breakCheckpoints: [],
    breakWindows: [],
    totalStationTimeSeconds: 2520,
    totalBreakTimeSeconds: 0,
    totalFormTimeSeconds: 2520,
  };
}

/** The run-record shape as the public Mongo sink publishes it. */
type MongoSinkAssembledExamRun = Parameters<
  ReturnType<typeof createMongoApiPersistenceSink>["saveAssembledExamRun"]
>[1];
type MongoSinkPhaseEvent = MongoSinkAssembledExamRun["admittedPhaseEvents"][number];

function mongoSinkPhaseEvent(overrides: Partial<MongoSinkPhaseEvent> = {}): MongoSinkPhaseEvent {
  return {
    examRunId: MONGO_EXAM_RUN_ID,
    stationRunId: `${MONGO_EXAM_RUN_ID}:station:1`,
    sequence: 0,
    eventType: "encounter.started",
    atSecond: 60,
    formAtSecond: 60,
    scenarioId: MONGO_EXAM_SCENARIO_A,
    stationOrder: 1,
    durableEventRef: `durable://station-runs/${MONGO_EXAM_RUN_ID}:station:1/events/0`,
    phase: "encounter",
    source: "system",
    recordedAtIso: "2026-05-03T15:39:58.000Z",
    ...overrides,
  };
}

function mongoSinkExamRun(overrides: Partial<MongoSinkAssembledExamRun> = {}): MongoSinkAssembledExamRun {
  return {
    examRunId: MONGO_EXAM_RUN_ID,
    learnerId: MONGO_EXAM_LEARNER,
    examFormId: "form_mongo_restart_001",
    blueprintId: "blueprint_mongo_restart_v1",
    form: mongoExamForm(),
    timingPlan: mongoExamTimingPlan(),
    orderedStations: [
      { stationOrder: 1, slotId: "slot_a", stationRunId: `${MONGO_EXAM_RUN_ID}:station:1`, scenarioId: MONGO_EXAM_SCENARIO_A, scenarioVersion: 1 },
      { stationOrder: 2, slotId: "slot_b", stationRunId: `${MONGO_EXAM_RUN_ID}:station:2`, scenarioId: MONGO_EXAM_SCENARIO_B, scenarioVersion: 1 },
    ],
    admittedPhaseEvents: [],
    claimBoundary: "assembled_exam_run_not_exam_equivalence",
    notEvidenceFor: ["exam_equivalence", "clinical_validity", "scoring_validity", "quest_readiness", "learner_readiness", "production_deployment"],
    examEquivalenceGate: false,
    ...overrides,
  };
}

// U5: the one shared identity over the complete persisted scenario; the
// local stripped-projection copy this file used to carry is gone.

describe("Mongo-backed API persistence sink", () => {
  let context: MongoMemoryTestContext;

  beforeAll(async () => {
    context = await createMongoMemoryTestContext();
  }, 120_000);

  afterAll(async () => {
    await context?.close();
  });

  it("replays scenario review decisions after API app recreation", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();

    const submitScenarioReviewDocument = adminGraphqlDocumentByOperationName("SubmitScenarioReview");
    const scenarioReviewDecisionsDocument = adminGraphqlDocumentByOperationName("ScenarioReviewDecisions");
    const scenarioDetailDocument = adminGraphqlDocumentByOperationName("ScenarioDetail");
    const app = createApiApp(undefined, sink);
    const currentAuthoredContentIdentity = authoredContentIdentity(adultDraftScenario);
    const reviewResponse = await app.request("/admin/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: submitScenarioReviewDocument.source,
        operationName: "SubmitScenarioReview",
        variables: {
          input: {
            scenarioId: ADULT_DRAFT_ID,
            version: 1,
            reviewerRole: "clinical",
            reviewerId: "clinician_001",
            decision: "APPROVED",
            comments: "Clinical objectives are plausible for local formative review.",
            evidenceRefs: [
              `authoredContentIdentity:${currentAuthoredContentIdentity}`,
              "evidence:telehealth:clinical:mongo-restart",
            ],
          },
        },
      }),
    });

    expect(reviewResponse.status).toBe(200);
    await expect(json(reviewResponse)).resolves.toMatchObject({
      data: {
        submitScenarioReview: {
          scenarioId: ADULT_DRAFT_ID,
          review: { clinical: "approved" },
        },
      },
    });

    const restartedSink = createMongoApiPersistenceSink(context.db);
    await restartedSink.ensureIndexes();
    const restartedApp = createApiApp(undefined, restartedSink);
    const restartedDetailResponse = await restartedApp.request("/admin/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: scenarioDetailDocument.source,
        operationName: "ScenarioDetail",
        variables: { scenarioId: ADULT_DRAFT_ID, version: 1 },
      }),
    });
    const restartedDetail = await json(restartedDetailResponse) as {
      data?: {
        scenario: {
          scenarioId: string;
          status: string;
          review: { clinical: string; psychometric: string; legal: string; simulationQa: string };
          actors: Array<{ hiddenFacts?: string[] }>;
        } | null;
      };
      errors?: Array<{ message: string }>;
    };

    expect(restartedDetailResponse.status).toBe(200);
    expect(restartedDetail.errors).toBeUndefined();
    expect(restartedDetail.data?.scenario).toMatchObject({
      scenarioId: ADULT_DRAFT_ID,
      status: "READY_FOR_REVIEW",
      review: {
        clinical: "approved",
        psychometric: "draft",
        legal: "draft",
        simulationQa: "draft",
      },
    });
    expect(JSON.stringify(restartedDetail)).not.toContain("hiddenFacts");

    const restartedDecisionsResponse = await restartedApp.request("/admin/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: scenarioReviewDecisionsDocument.source,
        operationName: "ScenarioReviewDecisions",
        variables: { scenarioId: ADULT_DRAFT_ID, version: 1 },
      }),
    });
    const restartedDecisions = await json(restartedDecisionsResponse) as {
      data?: {
        scenarioReviewDecisions: Array<{
          scenarioId: string;
          reviewerRole: string;
          reviewerId: string;
          decision: string;
          evidenceRefs: string[];
        }>;
      };
      errors?: Array<{ message: string }>;
    };

    expect(restartedDecisionsResponse.status).toBe(200);
    expect(restartedDecisions.errors).toBeUndefined();
    expect(restartedDecisions.data?.scenarioReviewDecisions).toEqual([
      expect.objectContaining({
        scenarioId: ADULT_DRAFT_ID,
        reviewerRole: "clinical",
        reviewerId: "clinician_001",
        decision: "approved",
        evidenceRefs: [
          `authoredContentIdentity:${currentAuthoredContentIdentity}`,
          "evidence:telehealth:clinical:mongo-restart",
        ],
      }),
    ]);
    expect(JSON.stringify(restartedDecisions)).not.toContain("hiddenFacts");
  });

  it("serves a persisted learner runtime asset bundle after API app recreation", async () => {
    const bundle = {
      ...createEdChestPainLocalLearnerRuntimeAssetBundle(),
      bundleId: "restart_persisted_ed_chest_pain_runtime_bundle",
    };
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();
    await sink.saveLearnerRuntimeAssetBundle(bundle);

    const restartedSink = createMongoApiPersistenceSink(context.db);
    await restartedSink.ensureIndexes();
    const restartedApp = createApiApp(undefined, restartedSink);
    const response = await restartedApp.request("/runtime/asset-bundles/restart_persisted_ed_chest_pain_runtime_bundle");
    const body = await json(response) as {
      bundleId: string;
      identityScope: string;
      retrievalMode: string;
      productionCloudCall: boolean;
      tenantId?: string;
      userId?: string;
      examRunId?: string;
      encounterId?: string;
    };

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      bundleId: "restart_persisted_ed_chest_pain_runtime_bundle",
      identityScope: "learner_runtime_opaque_bundle",
      retrievalMode: "persistence_sink",
      productionCloudCall: false,
    });
    expect(body.tenantId).toBeUndefined();
    expect(body.userId).toBeUndefined();
    expect(body.examRunId).toBeUndefined();
    expect(body.encounterId).toBeUndefined();
  });

  it("replays durable multi-actor records after persistence sink recreation without API route wiring", async () => {
    const stationRunId = "station_run_api_sink_restart_durable_multi_actor_001";
    const sink: AsyncDurableMultiActorSessionStore = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes?.();
    await sink.saveConversationTurn({
      turnId: "turn_001_spouse_anna_hayes_v1_120",
      stationRunId,
      actorId: "spouse_anna_hayes_v1",
      atSecond: 120,
      sourceKind: "voice_transcript",
      text: "Anna, what happened right before he came in?",
      traceContextTags: ["history_onset", "family_collateral"],
      emotionalState: "anxious",
      routingReason: "addressed_actor_name",
      rawAudioStored: false,
      provenanceRefs: ["trace:voice_stream_station_001:segment_0008_final"],
      durableStore: "database_source_of_truth",
    });
    await sink.saveClinicalEvent({
      clinicalEventId: "event_001_ecg_order",
      stationRunId,
      actorId: "nurse_maria_alvarez_v1",
      atSecond: 180,
      eventKind: "order_status_changed",
      traceTag: "ecg_request",
      label: "12-lead ECG",
      status: "requested",
      payload: {
        public: {
          orderId: "order_1_ecg_request",
          requestedOrder: "12-lead ECG",
        },
        private: {
          hiddenFactRefs: ["fact:patient_robert_hayes_v1:1"],
          serverOnlyNotes: ["Recent cocaine use remains hidden until elicited."],
        },
      },
      provenanceRefs: ["trace:station_run_api_sink_restart_durable_multi_actor_001:180"],
      durableStore: "database_source_of_truth",
    });

    const restartedSink: AsyncDurableMultiActorSessionStore = createMongoApiPersistenceSink(context.db);
    await restartedSink.ensureIndexes?.();

    await expect(restartedSink.listConversationTurns(stationRunId)).resolves.toEqual([
      expect.objectContaining({
        turnId: "turn_001_spouse_anna_hayes_v1_120",
        stationRunId,
        actorId: "spouse_anna_hayes_v1",
        rawAudioStored: false,
        durableStore: "database_source_of_truth",
      }),
    ]);
    await expect(restartedSink.listClinicalEventReviewProjections(stationRunId)).resolves.toEqual([
      expect.objectContaining({
        clinicalEventId: "event_001_ecg_order",
        stationRunId,
        privatePayloadRedacted: true,
        payload: {
          orderId: "order_1_ecg_request",
          requestedOrder: "12-lead ECG",
        },
      }),
    ]);
    expect(JSON.stringify(await restartedSink.listClinicalEventReviewProjections(stationRunId))).not.toContain("Recent cocaine use");
  });

  it("U8: keeps validationStageBasis in Mongo and all four approvals current after promotion and app recreation", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();

    const caseId = "u8_mongo_approval_survives_v1";
    const authored = {
      ...adultDraftScenario,
      scenarioId: caseId,
      status: "draft" as const,
      review: { clinical: "draft" as const, psychometric: "draft" as const, legal: "draft" as const, simulationQa: "draft" as const },
      governance: { ...adultDraftScenario.governance, validationStage: "stage_0_synthetic_draft" as const },
    };
    const identity = authoredContentIdentity(authored);

    const app = createApiApp(undefined, sink);
    const saveResponse = await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: authored }),
    });
    expect(saveResponse.status).toBe(201);

    const submitDocument = adminGraphqlDocumentByOperationName("SubmitScenarioReview");
    for (const reviewerRole of ["clinical", "psychometric", "legal", "simulationQa"]) {
      const response = await app.request("/admin/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: submitDocument.source,
          operationName: "SubmitScenarioReview",
          variables: {
            input: {
              scenarioId: caseId,
              version: 1,
              reviewerRole,
              reviewerId: `reviewer_${reviewerRole}`,
              decision: "APPROVED",
              comments: `${reviewerRole} gate read for formative practice.`,
              evidenceRefs: [`authoredContentIdentity:${identity}`, `evidence:u8-mongo:${reviewerRole}`],
            },
          },
        }),
      });
      expect(response.status).toBe(200);
      const body = await json(response) as { errors?: Array<{ message: string }> };
      expect(body.errors).toBeUndefined();
    }

    // Mongo keeps the server-written basis (no schema stripping on save).
    const storedInMongo = (await sink.listAuthoredScenarios()).find((s) => s.scenarioId === caseId) as
      | (typeof authored & { governance: { validationStage: string; validationStageBasis?: unknown } })
      | undefined;
    expect(storedInMongo?.governance.validationStage).toBe("stage_1_expert_reviewed");
    expect(storedInMongo?.governance.validationStageBasis).toBeDefined();
    expect(JSON.stringify(storedInMongo?.governance.validationStageBasis ?? "")).toContain("reviewer_clinical");
    // The promotion write must not move the identity the approvals bound to.
    expect(authoredContentIdentity(storedInMongo)).toBe(identity);

    const restartedSink = createMongoApiPersistenceSink(context.db);
    await restartedSink.ensureIndexes();
    const restartedApp = createApiApp(undefined, restartedSink);
    const detailDocument = adminGraphqlDocumentByOperationName("ScenarioDetail");
    const detailResponse = await restartedApp.request("/admin/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: detailDocument.source,
        operationName: "ScenarioDetail",
        variables: { scenarioId: caseId, version: 1 },
      }),
    });
    const detail = await json(detailResponse) as {
      errors?: Array<{ message: string }>;
      data?: {
        scenario?: {
          authoredContentIdentity?: string | null;
          review?: Record<string, string>;
        } | null;
      };
    };
    expect(detail.errors).toBeUndefined();
    expect(detail.data?.scenario?.authoredContentIdentity).toBe(identity);
    expect(detail.data?.scenario?.review).toEqual({
      clinical: "approved",
      psychometric: "approved",
      legal: "approved",
      simulationQa: "approved",
    });
  });

  it("keeps an assembled exam run, its events and sealed record across an API restart on Mongo", async () => {
    const learnerApp = (learnerId: string) => {
      const sink = createMongoApiPersistenceSink(context.db);
      return { sink, app: createApiApp(undefined, sink, { auth: { defaultIdentity: { subject: learnerId, role: "learner", learnerId } } }) };
    };
    const facultyApp = () => {
      const sink = createMongoApiPersistenceSink(context.db);
      return createApiApp(undefined, sink, { auth: { defaultIdentity: { subject: "faculty_mongo_001", role: "faculty" } } });
    };
    const stationEvents = (stationOrder: 1 | 2, fromSequence: number, toSequenceExclusive = 5) => {
      const base = stationOrder === 1 ? 60 : 1320;
      const all = [
        { eventType: "encounter.started", formAtSecond: base },
        { eventType: "encounter.ended", formAtSecond: base + 900 },
        { eventType: "note.started", formAtSecond: base + 900 },
        { eventType: "note.submitted", formAtSecond: base + 1200 },
        { eventType: "station.advanced", formAtSecond: base + 1200 },
      ];
      return all.slice(fromSequence, toSequenceExclusive).map((event, index) => ({ ...event, sequence: fromSequence + index }));
    };
    const admit = async (app: ReturnType<typeof learnerApp>["app"], stationOrder: 1 | 2, fromSequence: number, toSequenceExclusive?: number) => {
      const stationRunId = `${MONGO_EXAM_RUN_ID}:station:${stationOrder}`;
      const scenarioId = stationOrder === 1 ? MONGO_EXAM_SCENARIO_A : MONGO_EXAM_SCENARIO_B;
      for (const event of stationEvents(stationOrder, fromSequence, toSequenceExclusive)) {
        const response = await app.request(`/exam-runs/${MONGO_EXAM_RUN_ID}/phase-events`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            learnerId: MONGO_EXAM_LEARNER,
            stationRunId,
            sequence: event.sequence,
            eventType: event.eventType,
            scenarioId,
            stationOrder,
            atSecond: event.formAtSecond,
            formAtSecond: event.formAtSecond,
            ...(event.eventType === "station.advanced"
              ? { advanceReason: stationOrder === 1 ? "patient_note_submitted_advancing" : "last_station_note_submitted_exam_complete" }
              : {}),
          }),
        });
        expect(response.status).toBe(201);
      }
    };

    const first = learnerApp(MONGO_EXAM_LEARNER);
    await first.sink.ensureIndexes();
    const started = await first.app.request("/exam-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        learnerId: MONGO_EXAM_LEARNER,
        consentAccepted: true,
        examRunId: MONGO_EXAM_RUN_ID,
        examForm: mongoExamForm(),
        timingPlan: mongoExamTimingPlan(),
      }),
    });
    expect(started.status).toBe(201);
    await admit(first.app, 1, 0, 2);

    // Restart mid-station: a NEW sink and NEW API app on the same database.
    const restarted = learnerApp(MONGO_EXAM_LEARNER);
    await restarted.sink.ensureIndexes();
    const resumedResponse = await restarted.app.request(`/exam-runs/${MONGO_EXAM_RUN_ID}`);
    const resumed = await json(resumedResponse) as {
      examRunId: string;
      stationRunId: string;
      admittedPhaseEvents: Array<{ eventType: string; sequence: number }>;
    };
    expect(resumedResponse.status).toBe(200);
    expect(resumed.examRunId).toBe(MONGO_EXAM_RUN_ID);
    expect(resumed.stationRunId).toBe(`${MONGO_EXAM_RUN_ID}:station:1`);
    expect(resumed.admittedPhaseEvents.map((event) => event.eventType)).toEqual([
      "encounter.started", "encounter.ended",
    ]);

    // A second learner is refused after the restart; faculty may still read.
    const other = learnerApp("learner_mongo_other_001");
    await other.sink.ensureIndexes();
    const otherRead = await other.app.request(`/exam-runs/${MONGO_EXAM_RUN_ID}`);
    expect(otherRead.status).toBe(403);
    expect(await json(otherRead)).toMatchObject({ error: "forbidden", reason: "run_ownership_required" });
    const otherWrite = await other.app.request(`/exam-runs/${MONGO_EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        learnerId: "learner_mongo_other_001",
        stationRunId: `${MONGO_EXAM_RUN_ID}:station:2`,
        sequence: 0,
        eventType: "encounter.started",
        scenarioId: MONGO_EXAM_SCENARIO_B,
        stationOrder: 2,
        atSecond: 1320,
        formAtSecond: 1320,
      }),
    });
    expect(otherWrite.status).toBe(403);
    const facultyRead = await facultyApp().request(`/exam-runs/${MONGO_EXAM_RUN_ID}`);
    expect(facultyRead.status).toBe(200);

    // Continue to the end on the restarted app and read the sealed record.
    await admit(restarted.app, 1, 2);
    await admit(restarted.app, 2, 0);
    const sealedResponse = await restarted.app.request(`/assembled-exam-runs/${MONGO_EXAM_RUN_ID}/sealed-record`);
    const sealed = await json(sealedResponse) as {
      examRunId: string;
      record: { manifestId: string; learnerId: string; status: string; stations: unknown[] };
      replayOrder: Array<{ kind: string; stationOrder: number }>;
    };
    expect(sealedResponse.status).toBe(200);
    expect(sealed.examRunId).toBe(MONGO_EXAM_RUN_ID);
    expect(sealed.record.manifestId).toBe(`attempt_manifest_${MONGO_EXAM_RUN_ID}`);
    expect(sealed.record.learnerId).toBe(MONGO_EXAM_LEARNER);
    expect(sealed.record.status).toBe("sealed");
    expect(sealed.record.stations).toHaveLength(2);
    expect(sealed.replayOrder.map((segment) => segment.kind)).toEqual(["station", "station"]);
    expect(sealed.replayOrder.map((segment) => segment.stationOrder)).toEqual([1, 2]);

    const otherSealed = await other.app.request(`/assembled-exam-runs/${MONGO_EXAM_RUN_ID}/sealed-record`);
    expect(otherSealed.status).toBe(403);
  });

  it("reads a retired document back as retired beside a newer draft after sink recreation", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();
    const caseId = "mongo_retired_case_v1";
    const retired = { ...adultDraftScenario, scenarioId: caseId, version: 1, status: "retired" as const };
    const newerDraft = { ...adultDraftScenario, scenarioId: caseId, version: 2, status: "draft" as const };
    await sink.saveAuthoredScenario(retired);
    await sink.saveAuthoredScenario(newerDraft);

    const restartedSink = createMongoApiPersistenceSink(context.db);
    await restartedSink.ensureIndexes();
    const readBack = (await restartedSink.listAuthoredScenarios())
      .filter((scenario) => scenario.scenarioId === caseId)
      .sort((a, b) => a.version - b.version)
      .map((scenario) => ({ version: scenario.version, status: scenario.status }));
    expect(readBack).toEqual([
      { version: 1, status: "retired" },
      { version: 2, status: "draft" },
    ]);
  });

  it("merges concurrent assembled-exam-run saves from two sinks without losing an event", async () => {
    const sinkA = createMongoApiPersistenceSink(context.db);
    const sinkB = createMongoApiPersistenceSink(context.db);
    await Promise.all([sinkA.ensureIndexes(), sinkB.ensureIndexes()]);
    const concurrentRunId = "exam_run_mongo_concurrent_001";
    const base = mongoSinkExamRun({ examRunId: concurrentRunId });
    const stationRunId = `${concurrentRunId}:station:1`;
    const event0 = mongoSinkPhaseEvent({ examRunId: concurrentRunId, stationRunId });
    const event1 = mongoSinkPhaseEvent({
      examRunId: concurrentRunId,
      stationRunId,
      sequence: 1,
      eventType: "encounter.ended",
      atSecond: 960,
      formAtSecond: 960,
      durableEventRef: `durable://station-runs/${stationRunId}/events/1`,
      recordedAtIso: "2026-05-03T15:54:58.000Z",
    });
    await sinkA.saveAssembledExamRun(concurrentRunId, base);

    // Two "servers": each saves a snapshot built on the same base, each adding
    // a different next event. Neither save is a blind overwrite.
    const fromA = { ...base, admittedPhaseEvents: [event0] };
    const fromB = { ...base, admittedPhaseEvents: [event1] };
    await Promise.all([
      sinkA.saveAssembledExamRun(concurrentRunId, fromA),
      sinkB.saveAssembledExamRun(concurrentRunId, fromB),
    ]);

    const reader = createMongoApiPersistenceSink(context.db);
    const merged = await reader.getAssembledExamRun(concurrentRunId);
    expect(merged?.admittedPhaseEvents.map((event) => event.sequence).sort((x, y) => x - y)).toEqual([0, 1]);
    expect(merged?.admittedPhaseEvents.map((event) => event.eventType).sort()).toEqual(["encounter.ended", "encounter.started"]);

    // An exact re-save is idempotent; a rewritten sequence or a different
    // learner is refused instead of overwriting what is stored.
    await expect(sinkA.saveAssembledExamRun(concurrentRunId, fromA)).resolves.toBeUndefined();
    await expect(
      sinkA.saveAssembledExamRun(concurrentRunId, { ...base, admittedPhaseEvents: [{ ...event0, atSecond: 61 }] }),
    ).rejects.toThrow(/phase event conflict/);
    await expect(
      sinkB.saveAssembledExamRun(concurrentRunId, { ...base, learnerId: "learner_mongo_other_001" }),
    ).rejects.toThrow(/identity conflict/);
    const afterRefusals = await reader.getAssembledExamRun(concurrentRunId);
    expect(afterRefusals?.learnerId).toBe(MONGO_EXAM_LEARNER);
    expect(afterRefusals?.admittedPhaseEvents).toHaveLength(2);
  });
});
