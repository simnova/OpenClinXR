import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface EncounterCheckpointActor {
  id: string; speaking: boolean; emotion: string; replyId: string; cueId: string;
  caption: string; intake: string; retries: number; displayName: string; role: string;
}

export interface EncounterCheckpointLearner {
  sessionId: string; headX: number; headY: number; headZ: number; lastSeq: number; speaking: boolean;
}

export interface EncounterCheckpoint {
  version: 1;
  resumeKey: string;
  savedAtMs: number;
  state: {
    serverTick: number; phase: string; phaseRemainingS: number; stationStarted: boolean;
    turnId: number; turnOwner: string; noteStatus: string; noteChars: number; noteSource: string;
    actors: Record<string, EncounterCheckpointActor>;
    learners: Record<string, EncounterCheckpointLearner>;
  };
  selectedActors: Record<string, string>;
  actorTurnCounts: Record<string, number>;
  /** Tags earned in this room (unlocks); server-side only, absent in checkpoints saved before locks. */
  admittedTags?: string[];
  /** draftCutShort is absent in checkpoints saved before over-long notes kept their last fitting version. */
  note: { text: string | null; draft: string | null; draftCutShort?: boolean; explicitAccepted: boolean; promoted: boolean };
}

export interface EncounterCheckpointStore {
  load(resumeKey: string): Promise<EncounterCheckpoint | null>;
  save(checkpoint: EncounterCheckpoint): Promise<void>;
  flush?(): Promise<void>;
}

function clone(checkpoint: EncounterCheckpoint): EncounterCheckpoint {
  return structuredClone(checkpoint);
}

export class MemoryEncounterCheckpointStore implements EncounterCheckpointStore {
  private readonly checkpoints = new Map<string, EncounterCheckpoint>();

  async load(resumeKey: string): Promise<EncounterCheckpoint | null> {
    const checkpoint = this.checkpoints.get(resumeKey);
    return checkpoint === undefined ? null : clone(checkpoint);
  }

  async save(checkpoint: EncounterCheckpoint): Promise<void> {
    this.checkpoints.set(checkpoint.resumeKey, clone(checkpoint));
  }
}

/** Small deterministic JSON store for local dev. Writes are serialized and atomically renamed. */
export class FileEncounterCheckpointStore implements EncounterCheckpointStore {
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async load(resumeKey: string): Promise<EncounterCheckpoint | null> {
    await this.writeQueue;
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as Record<string, EncounterCheckpoint>;
      const checkpoint = parsed[resumeKey];
      return checkpoint?.version === 1 ? clone(checkpoint) : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  save(checkpoint: EncounterCheckpoint): Promise<void> {
    this.writeQueue = this.writeQueue.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      let all: Record<string, EncounterCheckpoint> = {};
      try {
        all = JSON.parse(await readFile(this.filePath, "utf8")) as Record<string, EncounterCheckpoint>;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      all[checkpoint.resumeKey] = clone(checkpoint);
      const temporary = `${this.filePath}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(all), "utf8");
      await rename(temporary, this.filePath);
    });
    return this.writeQueue;
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }
}

export function parseResumeKey(options: unknown): string {
  if (typeof options !== "object" || options === null) return "default";
  const value = (options as Record<string, unknown>)["resumeKey"];
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(value) ? value : "default";
}
