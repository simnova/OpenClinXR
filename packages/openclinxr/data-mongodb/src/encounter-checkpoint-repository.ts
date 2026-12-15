import type { Collection, Db } from "mongodb";

/** Structural copy of the sync-server checkpoint contract; avoids a runtime package edge. */
export interface ActiveEncounterCheckpoint {
  version: 1;
  resumeKey: string;
  savedAtMs: number;
  state: {
    serverTick: number; phase: string; phaseRemainingS: number; stationStarted: boolean;
    turnId: number; turnOwner: string; noteStatus: string; noteChars: number; noteSource: string;
    actors: Record<string, { id: string; speaking: boolean; emotion: string; replyId: string; cueId: string; caption: string; intake: string; retries: number; displayName: string; role: string }>;
    learners: Record<string, { sessionId: string; headX: number; headY: number; headZ: number; lastSeq: number; speaking: boolean }>;
  };
  selectedActors: Record<string, string>;
  actorTurnCounts: Record<string, number>;
  note: { text: string | null; draft: string | null; explicitAccepted: boolean; promoted: boolean };
}

/** One replaceable active checkpoint per stable encounter/resume key. */
export class MongoEncounterCheckpointStore {
  private readonly collection: Collection<ActiveEncounterCheckpoint>;

  constructor(db: Db) {
    this.collection = db.collection<ActiveEncounterCheckpoint>("active_encounter_checkpoints");
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ resumeKey: 1 }, { unique: true });
  }

  async load(resumeKey: string): Promise<ActiveEncounterCheckpoint | null> {
    return this.collection.findOne({ resumeKey }, { projection: { _id: 0 } });
  }

  async save(checkpoint: ActiveEncounterCheckpoint): Promise<void> {
    await this.collection.replaceOne({ resumeKey: checkpoint.resumeKey }, checkpoint, { upsert: true });
  }
}
