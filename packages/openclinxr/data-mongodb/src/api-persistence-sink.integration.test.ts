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
});
