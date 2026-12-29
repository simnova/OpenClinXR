import { createMongoMemoryTestContext } from "@cellix/server-mongodb-memory-mock";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoApiPersistenceSink } from "@openclinxr/data-mongodb";

// SIGN3: exam codes persist through the Mongo sink by keyed hash only, with
// a TTL index that removes old codes after their window ends.

type MongoMemoryTestContext = Awaited<ReturnType<typeof createMongoMemoryTestContext>>;

const HASH = "a".repeat(64);

function examCode(overrides: Record<string, unknown> = {}) {
  return {
    codeId: "code_1",
    codeHash: HASH,
    examFormId: "form_openclinxr_pilot_001",
    learnerId: "learner_random_1",
    learnerLabel: "Seat 4",
    createdBy: "faculty_1",
    createdAt: "2026-12-29T09:00:00.000Z",
    validFrom: "2026-12-29T09:00:00.000Z",
    validUntil: "2026-12-30T09:00:00.000Z",
    ...overrides,
  };
}

describe("MongoApiPersistenceSink exam codes", () => {
  let context: MongoMemoryTestContext;

  beforeAll(async () => {
    context = await createMongoMemoryTestContext();
  }, 120_000);

  afterAll(async () => {
    await context?.close();
  });

  it("saves by hash, finds by hash and id, lists, and withdraws without storing a plain code", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();
    await sink.saveExamCode(examCode());
    await sink.saveExamCode(examCode({ codeId: "code_2", codeHash: "b".repeat(64), learnerLabel: "Seat 5" }));

    await expect(sink.getExamCodeByHash(HASH)).resolves.toMatchObject({ codeId: "code_1", learnerLabel: "Seat 4" });
    await expect(sink.getExamCodeById("code_2")).resolves.toMatchObject({ learnerLabel: "Seat 5" });
    await expect(sink.getExamCodeByHash("f".repeat(64))).resolves.toBeUndefined();
    await expect(sink.listExamCodes()).resolves.toHaveLength(2);

    const raw = await context.db.collection("exam_codes").findOne({ codeId: "code_1" });
    expect(raw).not.toBeNull();
    expect(Object.keys(raw as Record<string, unknown>)).not.toContain("code");
    expect((raw as { purgeAt?: unknown }).purgeAt).toBeInstanceOf(Date);

    const withdrawn = await sink.withdrawExamCode("code_1", "2026-12-29T10:00:00.000Z");
    expect(withdrawn?.withdrawnAt).toBe("2026-12-29T10:00:00.000Z");
    const again = await sink.withdrawExamCode("code_1", "2026-12-29T11:00:00.000Z");
    expect(again?.withdrawnAt).toBe("2026-12-29T10:00:00.000Z");
    await expect(sink.withdrawExamCode("no-such-code", "2026-12-29T10:00:00.000Z")).resolves.toBeUndefined();
  });

  it("upserts a used-marking save under the same code id instead of duplicating, and refuses a duplicate hash", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.saveExamCode(examCode({ firstUsedAt: "2026-12-29T09:30:00.000Z", lastUsedAt: "2026-12-29T09:30:00.000Z" }));
    const codes = await sink.listExamCodes();
    expect(codes.filter((candidate) => candidate.codeId === "code_1")).toHaveLength(1);
    await expect(sink.saveExamCode(examCode({ codeId: "code_3" }))).rejects.toThrow();
  });

  it("carries a TTL index on the purge date so old codes are removed after a while", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await sink.ensureIndexes();
    const indexes = await context.db.collection("exam_codes").indexes();
    const ttl = indexes.find((index) => index.key["purgeAt"] === 1);
    expect(ttl?.expireAfterSeconds).toBe(0);
    const byHash = indexes.find((index) => index.key["codeHash"] === 1);
    expect(byHash?.unique).toBe(true);
  });

  it("rejects a record with a blank hash", async () => {
    const sink = createMongoApiPersistenceSink(context.db);
    await expect(sink.saveExamCode(examCode({ codeId: "code_4", codeHash: "  " }))).rejects.toThrow();
  });
});
