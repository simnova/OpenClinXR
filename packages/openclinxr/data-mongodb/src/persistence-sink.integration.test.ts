import { createMongoMemoryTestContext } from "@cellix/server-mongodb-memory-mock";

type MongoMemoryTestContext = Awaited<ReturnType<typeof createMongoMemoryTestContext>>;
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoApiPersistenceSink } from "@openclinxr/data-mongodb";

describe("MongoApiPersistenceSink.saveActorTurn emotionalState", () => {
  let context: MongoMemoryTestContext;

  beforeAll(async () => {
    context = await createMongoMemoryTestContext();
  }, 120_000);

  afterAll(async () => {
    await context?.close();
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
