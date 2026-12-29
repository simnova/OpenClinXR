import type { Collection, Db } from "mongodb";
import { assertNonblankMongoField } from "./mongo-helpers.js";
import type { ExamCodeRecord } from "./records.js";

/** Stored shape: the record plus the TTL purge date (stripped on the way out). */
type StoredExamCodeRecord = ExamCodeRecord & { purgeAt: Date };

/** Old codes are removed a week after their window ends. */
const PURGE_AFTER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function toStored(record: ExamCodeRecord): StoredExamCodeRecord {
  assertNonblankMongoField(record.codeId, "exam codeId");
  assertNonblankMongoField(record.codeHash, "exam codeHash");
  assertNonblankMongoField(record.examFormId, "exam examFormId");
  assertNonblankMongoField(record.learnerId, "exam learnerId");
  assertNonblankMongoField(record.learnerLabel, "exam learnerLabel");
  const validUntilMs = Date.parse(record.validUntil);
  if (!Number.isFinite(validUntilMs)) {
    throw new Error("exam code validUntil must be an ISO timestamp");
  }
  return { ...record, purgeAt: new Date(validUntilMs + PURGE_AFTER_WINDOW_MS) };
}

function toRecord(stored: StoredExamCodeRecord): ExamCodeRecord {
  const { purgeAt: _purgeAt, ...record } = stored;
  return record;
}

export class MongoExamCodeRepository {
  private readonly collection: Collection<StoredExamCodeRecord>;

  constructor(db: Db) {
    this.collection = db.collection<StoredExamCodeRecord>("exam_codes");
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ codeId: 1 }, { unique: true });
    await this.collection.createIndex({ codeHash: 1 }, { unique: true });
    await this.collection.createIndex({ examFormId: 1, createdAt: -1 });
    await this.collection.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 });
  }

  async save(record: ExamCodeRecord): Promise<void> {
    const stored = toStored(record);
    await this.collection.updateOne(
      { codeId: stored.codeId },
      { $set: stored },
      { upsert: true },
    );
  }

  async findByHash(codeHash: string): Promise<ExamCodeRecord | null> {
    const found = await this.collection.findOne(
      { codeHash },
      { projection: { _id: 0, purgeAt: 0 } },
    );
    return found === null ? null : toRecord(found);
  }

  async findById(codeId: string): Promise<ExamCodeRecord | null> {
    const found = await this.collection.findOne(
      { codeId },
      { projection: { _id: 0, purgeAt: 0 } },
    );
    return found === null ? null : toRecord(found);
  }

  async list(): Promise<ExamCodeRecord[]> {
    const found = await this.collection
      .find({}, { projection: { _id: 0, purgeAt: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    return found.map(toRecord);
  }

  async withdraw(codeId: string, withdrawnAt: string): Promise<ExamCodeRecord | null> {
    const updated = await this.collection.findOneAndUpdate(
      { codeId },
      { $set: { withdrawnAt } },
      { projection: { _id: 0, purgeAt: 0 }, returnDocument: "after" },
    );
    return updated === null ? null : toRecord(updated);
  }
}
