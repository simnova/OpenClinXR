import { createMongoMemoryTestContext } from "@cellix/server-mongodb-memory-mock";

type MongoMemoryTestContext = Awaited<ReturnType<typeof createMongoMemoryTestContext>>;
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoApiPersistenceSink } from "@openclinxr/data-mongodb";
import { COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE, COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR } from "@openclinxr/review-workflow";

describe("MongoApiPersistenceSink.saveActorTurn emotionalState", () => {
  let context: MongoMemoryTestContext;

  beforeAll(async () => {
    context = await createMongoMemoryTestContext();
  }, 120_000);

  afterAll(async () => {
    await context?.close();
  });

  it("keeps every version of a faculty what-if, for its own attempt only", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();
    const alternative = {
      alternativeId: "what_if_1",
      transitionId: "t_1",
      toBranchId: "early_ecg",
      hypotheticalConsequence: "The ECG would have come sooner.",
      authorId: "faculty_jones",
      reviewedAt: "2026-12-29T09:00:00.000Z",
    };
    const first = {
      stationRunId: "run_what_if_1",
      scenarioId: "ed_chest_pain_priority_v1",
      alternativeId: "what_if_1",
      version: 1,
      status: "active" as const,
      authorId: "faculty_jones",
      savedAt: "2026-12-29T09:00:00.000Z",
      sourceEventSequence: 3,
      alternative,
      claimScope: COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE,
      notEvidenceFor: COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR,
    };
    const withdrawn = { ...first, version: 2, status: "withdrawn" as const, savedAt: "2026-12-29T10:00:00.000Z" };
    await sink.saveCounterfactualAlternative(first);
    await sink.saveCounterfactualAlternative(withdrawn);
    await sink.saveCounterfactualAlternative({ ...first, stationRunId: "run_what_if_2" });

    await expect(sink.listCounterfactualAlternatives("run_what_if_1")).resolves.toEqual([first, withdrawn]);
    await expect(sink.saveCounterfactualAlternative({ ...first, version: 0 })).rejects.toThrow("version must be at least 1");
  });

  it("persists the runtime currentEmotion instead of hardcoded neutral", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();

    await sink.saveActorTurn("run_affect_current_emotion_001", {
      turnId: "turn_1_patient_anxious_120",
      stationRunId: "run_affect_current_emotion_001",
      actorId: "patient_robert_hayes_v1",
      atSecond: 120,
      responseText: "It started this morning.",
      learnerUtterance: "When did the pressure start?",
      traceContextTags: ["history_opqrst"],
      durableEventRef: "durable://station-runs/run_affect_current_emotion_001/events/4",
      currentEmotion: "anxious",
    });

    await expect(sink.listConversationTurns("run_affect_current_emotion_001")).resolves.toEqual([
      expect.objectContaining({
        turnId: "turn_1_patient_anxious_120",
        emotionalState: "anxious",
      }),
    ]);
  });

  it("prefers the spoken-line affect over currentEmotion", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();

    await sink.saveActorTurn("run_affect_spoken_line_001", {
      turnId: "turn_1_patient_reassured_180",
      stationRunId: "run_affect_spoken_line_001",
      actorId: "patient_robert_hayes_v1",
      atSecond: 180,
      responseText: "I feel a little better now.",
      currentEmotion: "anxious",
      affect: "reassured",
    });

    await expect(sink.listConversationTurns("run_affect_spoken_line_001")).resolves.toEqual([
      expect.objectContaining({
        turnId: "turn_1_patient_reassured_180",
        emotionalState: "reassured",
      }),
    ]);
  });

  it("keeps neutral when no mappable emotion is present", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();

    await sink.saveActorTurn("run_affect_absent_001", {
      turnId: "turn_1_patient_plain_120",
      stationRunId: "run_affect_absent_001",
      actorId: "patient_robert_hayes_v1",
      atSecond: 120,
      responseText: "It started this morning.",
    });
    await sink.saveActorTurn("run_affect_absent_001", {
      turnId: "turn_2_patient_unmappable_180",
      stationRunId: "run_affect_absent_001",
      actorId: "patient_robert_hayes_v1",
      atSecond: 180,
      responseText: "It still hurts.",
      currentEmotion: "furious" as never,
    });

    await expect(sink.listConversationTurns("run_affect_absent_001")).resolves.toEqual([
      expect.objectContaining({ turnId: "turn_1_patient_plain_120", emotionalState: "neutral" }),
      expect.objectContaining({ turnId: "turn_2_patient_unmappable_180", emotionalState: "furious" }),
    ]);
  });
});
