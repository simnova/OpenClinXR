import type { Collection, Db } from "mongodb";
import type { ExamForm } from "@openclinxr/exam-assembly";
import { promoteEncounterRuntimeAssetBundleForLocalUse } from "@openclinxr/asset-registry/runtime-asset-review";
import type { EncounterRuntimeAssetBundle, LearnerRuntimeAssetBundle } from "@openclinxr/asset-registry/runtime-bundles";
import {
  assertLearnerSafeRuntimeAssetBundle,
  cloneLearnerRuntimeAssetBundleForMongo,
  isRecord,
} from "./mongo-helpers.js";
import type { AssembledExamRunRecord, ExamStationRunQueueSnapshot } from "./records.js";
import { MongoExamRunLedger } from "./exam-run-ledger.js";

export function createMongoExamPersistence(db: Db) {
  const forms = new MongoExamFormRepository(db);
  const stationRunQueues = new MongoStationRunQueueRepository(db);
  const runtimeAssetBundles = new MongoRuntimeAssetBundleRepository(db);
  const examRunLedger = new MongoExamRunLedger(db);
  const assembledExamRuns = new MongoAssembledExamRunRepository(db);
  return {
    forms,
    stationRunQueues,
    runtimeAssetBundles,
    examRunLedger,
    assembledExamRuns,
    async ensureIndexes(): Promise<void> {
      await Promise.all([
        forms.ensureIndexes(),
        stationRunQueues.ensureIndexes(),
        runtimeAssetBundles.ensureIndexes(),
        examRunLedger.ensureIndexes(),
        assembledExamRuns.ensureIndexes(),
      ]);
    },
  };
}

export class MongoExamFormRepository {
  private readonly collection: Collection<ExamForm>;

  constructor(db: Db) {
    this.collection = db.collection<ExamForm>("exam_forms");
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ examFormId: 1 }, { unique: true });
    await this.collection.createIndex({ blueprintId: 1, status: 1 });
  }

  async save(form: ExamForm): Promise<void> {
    await this.collection.updateOne(
      { examFormId: form.examFormId },
      { $set: form },
      { upsert: true },
    );
  }

}

export class MongoStationRunQueueRepository {
  private readonly collection: Collection<ExamStationRunQueueSnapshot>;

  constructor(db: Db) {
    this.collection = db.collection<ExamStationRunQueueSnapshot>("station_run_queue_snapshots");
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ snapshotId: 1 }, { unique: true });
    await this.collection.createIndex({ "queue.blueprintId": 1, createdAt: -1 });
    // listByBlueprint: equality on blueprintId + sort createdAt desc, snapshotId
    await this.collection.createIndex({ "queue.blueprintId": 1, createdAt: -1, snapshotId: 1 });
    await this.collection.createIndex({ "queue.stationQueue.scenarioId": 1 });
  }

  async save(snapshot: ExamStationRunQueueSnapshot): Promise<void> {
    await this.collection.updateOne(
      { snapshotId: snapshot.snapshotId },
      { $set: snapshot },
      { upsert: true },
    );
  }

  async listByBlueprint(blueprintId: string): Promise<ExamStationRunQueueSnapshot[]> {
    return this.collection.find({ "queue.blueprintId": blueprintId }, { projection: { _id: 0 } }).sort({ createdAt: -1, snapshotId: 1 }).toArray();
  }
}

export class MongoRuntimeAssetBundleRepository {
  private readonly collection: Collection<LearnerRuntimeAssetBundle>;

  constructor(db: Db) {
    this.collection = db.collection<LearnerRuntimeAssetBundle>("learner_runtime_asset_bundles");
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ bundleId: 1 }, { unique: true });
    await this.collection.createIndex({ identityScope: 1, bundleId: 1 });
  }

  async saveLearnerBundle(bundle: LearnerRuntimeAssetBundle): Promise<void> {
    assertLearnerSafeRuntimeAssetBundle(bundle);
    await this.collection.updateOne(
      { bundleId: bundle.bundleId },
      { $set: cloneLearnerRuntimeAssetBundleForMongo(bundle) },
      { upsert: true },
    );
  }

  async findLearnerBundleById(bundleId: string): Promise<LearnerRuntimeAssetBundle | null> {
    return this.collection.findOne({ bundleId }, { projection: { _id: 0 } });
  }

  async listLearnerBundles(): Promise<LearnerRuntimeAssetBundle[]> {
    return this.collection.find({}, { projection: { _id: 0 } }).sort({ bundleId: 1 }).toArray();
  }
}

export async function saveLearnerRuntimeAssetBundleFromGeneratedReport(
  repository: MongoRuntimeAssetBundleRepository,
  reportValue: unknown,
): Promise<LearnerRuntimeAssetBundle> {
  if (!isRecord(reportValue)) {
    throw new Error("generated runtime bundle report must be an object");
  }
  if (reportValue["schemaVersion"] !== "openclinxr.generated-ed-station-runtime-bundle.v1") {
    throw new Error("generated runtime bundle report schemaVersion is unsupported");
  }
  if (reportValue["status"] !== "bundle_ready") {
    throw new Error(`generated runtime bundle report is not bundle_ready: ${String(reportValue["status"])}`);
  }
  if (!isRecord(reportValue["learnerBundle"])) {
    throw new Error("generated runtime bundle report requires learnerBundle");
  }
  if (isRecord(reportValue["bundle"])) {
    const promotion = promoteEncounterRuntimeAssetBundleForLocalUse({
      bundle: reportValue["bundle"] as EncounterRuntimeAssetBundle,
      decisions: Array.isArray(reportValue["runtimeAssetReviewDecisions"]) ? reportValue["runtimeAssetReviewDecisions"] : [],
    });
    if (!promotion.promoted) {
      throw new Error(`generated runtime bundle report did not pass local runtime promotion: ${promotion.blockers.join(", ")}`);
    }
  }
  const learnerBundle = reportValue["learnerBundle"] as LearnerRuntimeAssetBundle;
  await repository.saveLearnerBundle(learnerBundle);
  return learnerBundle;
}

type StoredAssembledExamRun = { examRunId: string; revision: number; record: AssembledExamRunRecord };
type AssembledExamRunPhaseEvent = AssembledExamRunRecord["admittedPhaseEvents"][number];

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}

function cloneAssembledExamRun(record: AssembledExamRunRecord): AssembledExamRunRecord {
  return JSON.parse(JSON.stringify(record)) as AssembledExamRunRecord;
}

function phaseEventKey(event: AssembledExamRunPhaseEvent): string {
  return `${event.stationRunId}\0${event.sequence}`;
}

/** Same fields the routes fingerprint on; admission time (recordedAtIso) is not identity. */
function phaseEventFingerprint(event: AssembledExamRunPhaseEvent): string {
  return canonicalJson({
    examRunId: event.examRunId,
    stationRunId: event.stationRunId,
    sequence: event.sequence,
    eventType: event.eventType,
    phase: event.phase,
    scenarioId: event.scenarioId,
    stationOrder: event.stationOrder,
    atSecond: event.atSecond,
    formAtSecond: event.formAtSecond,
    source: event.source,
    durableEventRef: event.durableEventRef,
    advanceReason: event.advanceReason ?? "",
  });
}

/**
 * Union two snapshots of one run. Immutable identity must match exactly; phase
 * events union by (stationRunId, sequence) and a same-sequence event with a
 * different fingerprint is a conflict, never an overwrite. The sealed record
 * is taken from whichever snapshot holds it; two different sealed records conflict.
 */
function mergeAssembledExamRunRecords(
  stored: AssembledExamRunRecord,
  incoming: AssembledExamRunRecord,
): AssembledExamRunRecord {
  const identityFields = ["learnerId", "examFormId", "blueprintId", "form", "timingPlan", "orderedStations"] as const;
  for (const field of identityFields) {
    if (canonicalJson(stored[field]) !== canonicalJson(incoming[field])) {
      throw new Error(`assembled exam run identity conflict for ${stored.examRunId}: ${field} differs`);
    }
  }
  if (stored.sealedRecord && incoming.sealedRecord && canonicalJson(stored.sealedRecord) !== canonicalJson(incoming.sealedRecord)) {
    throw new Error(`assembled exam run sealed record conflict for ${stored.examRunId}`);
  }
  const mergedEvents = [...stored.admittedPhaseEvents];
  const byKey = new Map(mergedEvents.map((event) => [phaseEventKey(event), event]));
  for (const event of incoming.admittedPhaseEvents) {
    const existing = byKey.get(phaseEventKey(event));
    if (existing) {
      if (phaseEventFingerprint(existing) !== phaseEventFingerprint(event)) {
        throw new Error(
          `assembled exam run phase event conflict for ${stored.examRunId}: sequence ${event.sequence} already admitted differently`,
        );
      }
      continue;
    }
    byKey.set(phaseEventKey(event), event);
    mergedEvents.push(event);
  }
  return {
    ...cloneAssembledExamRun(stored),
    admittedPhaseEvents: mergedEvents,
    ...(stored.sealedRecord ?? incoming.sealedRecord ? { sealedRecord: stored.sealedRecord ?? incoming.sealedRecord } : {}),
  };
}

/**
 * Whole assembled-exam run records, one document per exam run. Saves merge
 * (see above) and write back under a revision guard, retrying the merge when a
 * concurrent writer won, so two servers or two quick requests cannot lose an
 * admitted event. An exact re-save is a no-op.
 */
export class MongoAssembledExamRunRepository {
  private readonly collection: Collection<StoredAssembledExamRun>;

  constructor(db: Db) {
    this.collection = db.collection<StoredAssembledExamRun>("assembled_exam_runs");
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ examRunId: 1 }, { unique: true });
  }

  async findByExamRunId(examRunId: string): Promise<AssembledExamRunRecord | undefined> {
    const doc = await this.collection.findOne({ examRunId }, { projection: { _id: 0 } });
    return doc ? cloneAssembledExamRun(doc.record) : undefined;
  }

  async save(record: AssembledExamRunRecord): Promise<void> {
    if (record.examRunId.trim().length === 0 || record.learnerId.trim().length === 0) {
      throw new Error("assembled exam run requires examRunId and learnerId");
    }
    const incoming = cloneAssembledExamRun(record);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const stored = await this.collection.findOne({ examRunId: incoming.examRunId }, { projection: { _id: 0 } });
      if (!stored) {
        try {
          await this.collection.updateOne(
            { examRunId: incoming.examRunId, revision: 0 },
            { $setOnInsert: { examRunId: incoming.examRunId, record: incoming, revision: 1 } },
            { upsert: true },
          );
          return;
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) throw error;
          continue;
        }
      }
      const merged = mergeAssembledExamRunRecords(stored.record, incoming);
      if (canonicalJson(merged) === canonicalJson(stored.record)) return;
      const result = await this.collection.updateOne(
        { examRunId: incoming.examRunId, revision: stored.revision },
        { $set: { record: merged }, $inc: { revision: 1 } },
      );
      if (result.matchedCount === 1) return;
    }
    throw new Error(`assembled exam run save conflict for ${incoming.examRunId}: too many concurrent writers`);
  }
}
