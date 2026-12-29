/**
 * Lean headset sync client: intents out with per-intent ack or reject, encounter state in via reflection-decoded patches.
 *
 * The only runtime dependency of this package is the Colyseus SDK. State is
 * never fetched or broadcast as JSON; the SDK decodes schema patches by
 * reflection and this module maps them to plain snapshots for consumers.
 * Do not add imports.
 */
import { Client, type Room } from "@colyseus/sdk";
import type { ConnectOptions } from "./options.js";

/** Client-to-server intent kinds, mirroring the server contract. */
export type IntentKind = "pose" | "select-actor" | "utterance-start" | "utterance-end" | "note-submit" | "note-draft" | "select-station" | "return-to-lobby" | "score-station" | "finalize-review" | "speech-audio";

/** JSON payload carried by one intent. */
export type IntentPayload = Record<string, unknown>;

/** Resolved outcome for an applied intent, with round-trip time. */
export interface AckResult {
  status: "ack";
  seq: number;
  serverTs: number;
  rttMs: number;
  transcript?: { text: string; confidence: number };
}

/** Resolved outcome for a rejected intent. State is unchanged. */
export interface RejectResult {
  status: "reject";
  seq: number;
  reason: string;
  rttMs: number;
}

/** Either outcome of one sent intent. */
export type IntentResult = AckResult | RejectResult;

/** Intent transport failure: the active room is no longer connected. */
export class SyncDisconnectedError extends Error {
  readonly code = "disconnected" as const;

  constructor(message = "sync connection is disconnected") {
    super(message);
    this.name = "SyncDisconnectedError";
  }
}

/** Plain view of one synced actor. */
export interface SnapshotActor {
  id: string;
  speaking: boolean;
  emotion: string;
  /** C3 server-driven reply id ("" before the actor's first turn). */
  replyId: string;
  /** C4 server-driven cue id ("" before the actor's first turn). */
  cueId: string;
  /** C17 learner-visible caption of the current reply ("" when silent). */
  caption?: string;
  /** C30 resolved learner-intake trace tag for this reply. */
  intake?: string;
  /** C30 consecutive low-confidence learner speech results. */
  retries?: number;
  /** C36 scenario actor display name ("" off a cast station; absent on old servers). */
  displayName?: string;
  /** C36 scenario actor role ("" off a cast station; absent on old servers). */
  role?: string;
}

/** Plain view of one synced learner, including intent cursor. */
export interface SnapshotLearner {
  sessionId: string;
  headX: number;
  headY: number;
  headZ: number;
  lastSeq: number;
  /** C3 learner speech flag: true between utterance-start and utterance-end. */
  speaking: boolean;
}

/** Plain view of synced encounter state delivered to onState. */
export interface EncounterSnapshot {
  serverTick: number;
  phase: string;
  /** C6 integer seconds left in the current phase (0 when closed; absent on old servers / brief mode). */
  phaseRemainingS?: number;
  /** XS-READY false while the server is holding the full doorway duration for the scene latch. */
  stationStarted?: boolean;
  /** C3 actor-turn counter (0 before any actor turn). */
  turnId: number;
  /** C3 turn owner: "none" | "learner" | "actor". */
  turnOwner: string;
  actors: Record<string, SnapshotActor>;
  learners: Record<string, SnapshotLearner>;
  /** C5 connected faculty observers (read-only). Present once the server counts them. */
  observerCount?: number;
  /** C7 station id ("" when no stations: C6 behaviour). Always present on C7 servers. */
  stationId?: string;
  /** C7 station index (0 when no stations). */
  stationIndex?: number;
  /** C7 station count (0 when no stations). */
  stationCount?: number;
  /** C10 replay mode ("replay" in replay rooms; absent on old servers). */
  mode?: string;
  /** C10 last recorded turn end ("" before the first end; absent on old servers). */
  lastTurnEnd?: string;
  /** Plain faculty line for the last learner-cut turn ("" before any interruption; absent on old servers). */
  lastTurnInterruption?: string;
  /** Turn id the learner last cut (0 before any interruption; absent on old servers). */
  lastInterruptedTurnId?: number;
  /** C10 true after the last recorded event played (absent on old servers). */
  replayDone?: boolean;
  /** C11 patient-note status ("none" | "submitted"; absent on old servers). */
  noteStatus?: string;
  /** C11 length of the held note (0 when none; absent on old servers). */
  noteChars?: number;
  /** C45 "" | "explicit" | "draft"; absent on old servers. */
  noteSource?: string;
  /** C12 true when the recorded session ran to completion (lobby only). */
  sessionComplete?: boolean;
  /** C12 one entry per index station, in index order (lobby only). */
  lobbyStations?: Array<{ stationId: string; stationIndex: number; turnCount: number; notePresent: boolean; noteChars: number; noteSource?: string; available?: boolean; unavailableReason?: string }>;
  /** C13 checked rubric count for the replayed station (replay only). */
  scoreChecked?: number;
  /** C13 one badge per scored index station, in index order (lobby only). items ride the same validated score file in rubric order; absent on old servers. */
  lobbyScores?: Array<{ stationId: string; checkedCount: number; items?: Array<{ id: string; checked: boolean }> }>;
  /** C14 true once the reviewer signed off (the packet exists in scoreDir; lobby only). */
  reviewFinalized?: boolean;
  /** C15 factory blueprint id ("" without a blueprint; absent on old servers). */
  blueprintId?: string;
  /** C15 current slot label ("" without a blueprint; absent on old servers). */
  stationLabel?: string;
  /** C16 scenario id of the current station ("" without scenarios; absent on old servers). */
  scenarioId?: string;
  /** C16 scenario title of the current station ("" without scenarios; absent on old servers). */
  scenarioTitle?: string;
  /** C19 last schedule eventId that fired on this station ("" before any fire; absent on old servers). */
  lastScheduledEventId?: string;
  /** C20 the replayed station's scenario rubric checklist (replay only; [] without a scenario rubric; absent on old servers). */
  replayRubric?: Array<{ id: string; label: string }>;
  /** C21 persisted trace evidence counts aligned with replayRubric. */
  replayRubricCoverage?: Array<{ id: string; observedCount: number; requiredCount: number }>;
  /** C37 server-authored entries. */
  topicMenu?: Array<{ tag: string; label: string; labelSource: string; note: string; asked: boolean }>;
  /** C34 true when the server has a speech recognizer (absent on old servers). */
  speechAvailable?: boolean;
}

/** Live headset-side connection: intents out, snapshots in. */
export interface SyncConnection {
  readonly sessionId: string;
  readonly reconnectionToken: string;
  /** C8: last rotation-failed notice from the server (null when none). */
  readonly rotationFailed: { stationId: string } | null;
  sendIntent(kind: IntentKind, payload?: IntentPayload): Promise<IntentResult>;
  /** Signal that the learner scene is ready; idempotent for this room and carried across rotations. */
  sendReady(): void;
  onState(callback: (snapshot: EncounterSnapshot) => void): () => void;
  /** C8: typed callback for the server rotation-failed notice (no station choice). */
  onRotationFailed(callback: (info: { stationId: string }) => void): () => void;
  /** Room-lifecycle connection transitions: "disconnected" on drop/error/leave, "reconnecting" while the SDK auto-reconnect or a manual reconnect() attempt is pending, "connected" on recovery. Transitions only; subscribing emits nothing. Optional so test doubles that never drop need not implement it. */
  onConnectionState?(callback: (state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere") => void): () => void;
  leave(consented?: boolean): Promise<void>;
  reconnect(): Promise<void>;
}

const INTENT_TIMEOUT_MS = 5000;
const ROOM_NAME = "encounter";

interface PendingIntent {
  room: Room;
  resolve: (result: IntentResult) => void;
  reject: (error: Error) => void;
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface QueuedIntent {
  seq: number;
  kind: IntentKind;
  payload: IntentPayload;
  resolve: (result: IntentResult) => void;
  reject: (error: Error) => void;
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/** Map the reflection-decoded room state to a plain snapshot. Undefined while undecodable or before the first sync. */
function toSnapshot(state: unknown): EncounterSnapshot | undefined {
  if (typeof state !== "object" || state === null) {
    return undefined;
  }
  const candidate = state as { toJSON?: unknown };
  if (typeof candidate.toJSON !== "function") {
    return undefined;
  }
  const json = (candidate.toJSON as () => unknown)();
  if (typeof json !== "object" || json === null) {
    return undefined;
  }
  // C34 the join confirmation lands before the first state dump, so the
  // synchronous push on subscribe would deliver an empty placeholder.
  // serverTick is a required C1 field, present in every real snapshot.
  if (typeof (json as { serverTick?: unknown }).serverTick !== "number") {
    return undefined;
  }
  return json as EncounterSnapshot;
}

/** Set a fresh ticket on a client as the SDK auth token (no-op without one). */
async function applyTicket(client: Client, getTicket: ConnectOptions["getTicket"]): Promise<void> {
  if (getTicket === undefined) {
    return;
  }
  const ticket = await getTicket();
  if (typeof ticket === "string" && ticket.length > 0) {
    client.auth.token = ticket;
  }
}

/** Join the encounter room at url and wire intent, snapshot, and reconnect handling. */
export async function connect(url: string, options: ConnectOptions = {}, deferReady = false): Promise<SyncConnection> {
  const client = new Client(url);
  await applyTicket(client, options.getTicket);
  const supplied = options.roomOptions ?? {};
  const joinOptions: Record<string, unknown> = {
    ...supplied,
    resumeKey: typeof supplied["resumeKey"] === "string" ? supplied["resumeKey"] : "default",
  };
  const initialRoom = await client.joinOrCreate<Room>(ROOM_NAME, joinOptions);
  return createConnection(url, client, initialRoom, !deferReady, joinOptions, options.getTicket);
}

function createConnection(url: string, initialClient: Client, initialRoom: Room, autoReady: boolean, joinOptions: Record<string, unknown>, getTicket?: ConnectOptions["getTicket"]): SyncConnection {
  let client = initialClient;
  let room: Room = initialRoom;
  let connected = true;
  let seq = 0;
  const pending = new Map<number, PendingIntent>();
  const stateListeners = new Set<(snapshot: EncounterSnapshot) => void>();
  const rotationFailedListeners = new Set<(info: { stationId: string }) => void>();
  const connectionStateListeners = new Set<(state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere") => void>();
  /** The caller asked to leave: closing the room is then not an outage. */
  let leaving = false;
  /** SIGN3: a newer sign-in on another device took this learner's seat. */
  let replacedByNewerSignIn = false;
  let lastConnectionState: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere" | null = null;
  const notifyConnectionState = (state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere"): void => {
    if (state === lastConnectionState) return;
    lastConnectionState = state;
    for (const listener of connectionStateListeners) listener(state);
  };
  let lastRotationFailed: { stationId: string } | null = null;
  let rotating = false;
  const rotationQueue: QueuedIntent[] = [];
  let readyEnabled = autoReady;
  const resumeLearnerId = initialRoom.sessionId;

  const pushCurrent = (): void => {
    const snapshot = toSnapshot(room.state);
    if (snapshot === undefined) {
      return;
    }
    for (const listener of stateListeners) {
      listener(snapshot);
    }
  };

  const failRoomPending = (target: Room, error: Error): void => {
    for (const [key, item] of [...pending]) {
      if (item.room === target) {
        pending.delete(key);
        clearTimeout(item.timer);
        item.reject(error);
      }
    }
  };

  const failRotationQueue = (error: Error): void => {
    for (const entry of rotationQueue.splice(0, rotationQueue.length)) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  };

  const disconnectRoom = (target: Room, detail: string, reconnecting: boolean): void => {
    const error = new SyncDisconnectedError(detail);
    failRoomPending(target, error);
    // A rotated-out room may close after the incoming room is already active.
    // Its lifecycle must not disconnect or drain intents for the new room.
    if (target !== room) return;
    const wasConnected = connected;
    connected = false;
    failRotationQueue(error);
    if (leaving) return;
    if (!reconnecting) {
      // An error or a leave is final, also when it ends the SDK's own retries after a drop.
      notifyConnectionState("disconnected");
    } else if (wasConnected) {
      notifyConnectionState("disconnected");
      notifyConnectionState("reconnecting");
    }
  };

  const settleFrom = (
    source: Room,
    message: { seq?: unknown; serverTs?: unknown; reason?: unknown; transcript?: unknown },
    status: "ack" | "reject",
  ): void => {
    const messageSeq = message.seq;
    if (typeof messageSeq !== "number") {
      return;
    }
    const item = pending.get(messageSeq);
    if (!item || item.room !== source) {
      return;
    }
    pending.delete(messageSeq);
    clearTimeout(item.timer);
    const rttMs = performance.now() - item.startedAt;
    if (status === "ack") {
      const resolved: AckResult = {
        status: "ack",
        seq: messageSeq,
        serverTs: typeof message.serverTs === "number" ? message.serverTs : 0,
        rttMs,
      };
      const transcript = message.transcript;
      if (typeof transcript === "object" && transcript !== null) {
        const record = transcript as Record<string, unknown>;
        if (typeof record["text"] === "string" && typeof record["confidence"] === "number" && Number.isFinite(record["confidence"])) {
          resolved.transcript = { text: record["text"], confidence: record["confidence"] };
        }
      }
      item.resolve(resolved);
    } else {
      item.resolve({
        status: "reject",
        seq: messageSeq,
        reason: typeof message.reason === "string" ? message.reason : "unknown",
        rttMs,
      });
    }
  };

  const sendOn = (target: Room, current: number, kind: IntentKind, payload: IntentPayload): void => {
    const item = pending.get(current);
    if (!item) {
      return;
    }
    try {
      target.send("intent", { kind, seq: current, clientTs: Date.now(), payload });
    } catch (error) {
      pending.delete(current);
      clearTimeout(item.timer);
      item.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const flushRotationQueue = (): void => {
    const queued = rotationQueue.splice(0, rotationQueue.length);
    for (const entry of queued) {
      pending.set(entry.seq, { room, resolve: entry.resolve, reject: entry.reject, startedAt: entry.startedAt, timer: entry.timer });
      sendOn(room, entry.seq, entry.kind, entry.payload);
    }
  };

  const notifyRotationFailed = (message: { stationId?: unknown }): void => {
    const stationId = message.stationId;
    const info = { stationId: typeof stationId === "string" ? stationId : "" };
    lastRotationFailed = info;
    for (const listener of rotationFailedListeners) {
      listener(info);
    }
  };

  const wireRoom = (next: Room): void => {
    room = next;
    connected = true;
    const bound = next;
    room.onMessage("ack", (message) => settleFrom(bound, message as { seq?: unknown }, "ack"));
    room.onMessage("reject", (message) => settleFrom(bound, message as { seq?: unknown }, "reject"));
    room.onMessage("rotation-failed", (message) => {
      notifyRotationFailed(message as { stationId?: unknown });
    });
    // SIGN3: the newest sign-in keeps the seat. This page leaves for good
    // (consented, so the SDK does not retry on its own) and says so once;
    // a manual reconnect() afterwards is refused with the same plain line.
    room.onMessage("signed-in-elsewhere", () => {
      if (bound !== room || replacedByNewerSignIn) {
        return;
      }
      replacedByNewerSignIn = true;
      leaving = true;
      connected = false;
      notifyConnectionState("signed-in-elsewhere");
      void bound.leave(true).catch(() => undefined);
    });
    // C8 rotation: the server moves the learner AND the observer to the next
    // station's room with a server-issued seat reservation. The client
    // consumes it (it never picks a station): seq stays monotonic, onState
    // subscriptions survive, pending intents are per room (an intent settles
    // only from the room it was sent to; old-room leave fails only that
    // room's pending), and intents sent while a rotation is in flight are
    // queued and sent to the new room in order. leave/reconnect target current.
    room.onMessage("rotate", (reservation: unknown) => {
      rotating = true;
      void (async () => {
        const old = bound;
        try {
          const incoming = await client.consumeSeatReservation(
            reservation as Parameters<Client["consumeSeatReservation"]>[0],
          );
          wireRoom(incoming as unknown as Room);
          rotating = false;
          flushRotationQueue();
          try {
            await old.leave();
          } catch {
            // Old room leave is best-effort; the new room is already wired and
            // its pending is untouched (per-room fail only fails old's own).
          }
        } catch {
          rotating = false;
          flushRotationQueue();
          // Reservation consume failed: the connection stays on the old room
          // (closed). Surface it through the same typed channel as a server
          // rotation-failed (no station choice); the station is the room the
          // client failed to leave.
          const snap = toSnapshot(old.state);
          notifyRotationFailed({ stationId: (snap as { stationId?: unknown } | undefined)?.stationId });
          // Queued intents were flushed to the old room and surface there.
        }
      })();
    });
    room.onStateChange(() => {
      pushCurrent();
    });
    room.onDrop?.((code, reason) => {
      disconnectRoom(bound, `sync transport closed (${code}${reason ? `: ${reason}` : ""})`, true);
    });
    room.onError?.((code, message) => {
      disconnectRoom(bound, `sync transport error (${code}${message ? `: ${message}` : ""})`, false);
    });
    room.onReconnect?.(() => {
      if (bound === room && !replacedByNewerSignIn) {
        connected = true;
        notifyConnectionState("connected");
      }
    });
    room.onLeave((code, reason) => {
      disconnectRoom(bound, `sync room left (${code}${reason ? `: ${reason}` : ""})`, false);
    });
    pushCurrent();
    if (readyEnabled) room.send("ready");
    // A wireRoom from a successful manual reconnect/fallback join recovers a
    // notified outage; the initial wire and rotations notify nothing.
    if (lastConnectionState === "disconnected" || lastConnectionState === "reconnecting") {
      notifyConnectionState("connected");
    }
  };

  wireRoom(initialRoom);

  return {
    get sessionId(): string {
      return room.sessionId;
    },
    get reconnectionToken(): string {
      return room.reconnectionToken;
    },
    get rotationFailed(): { stationId: string } | null {
      return lastRotationFailed;
    },
    sendIntent(kind: IntentKind, payload: IntentPayload = {}): Promise<IntentResult> {
      if (!connected) {
        return Promise.reject(new SyncDisconnectedError());
      }
      seq += 1;
      const current = seq;
      const startedAt = performance.now();
      // C33 speech-audio waits on a server-side recognizer round trip.
      const timeoutMs = kind === "speech-audio" ? 20000 : INTENT_TIMEOUT_MS;
      return new Promise<IntentResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(current);
          const queuedIndex = rotationQueue.findIndex((entry) => entry.seq === current);
          if (queuedIndex >= 0) {
            rotationQueue.splice(queuedIndex, 1);
          }
          reject(new Error(`intent ${current} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        if (rotating) {
          rotationQueue.push({ seq: current, kind, payload, resolve, reject, startedAt, timer });
          return;
        }
        pending.set(current, { room, resolve, reject, startedAt, timer });
        sendOn(room, current, kind, payload);
      });
    },
    sendReady(): void {
      if (readyEnabled) return;
      readyEnabled = true;
      room.send("ready");
    },
    onState(callback: (snapshot: EncounterSnapshot) => void): () => void {
      stateListeners.add(callback);
      pushCurrent();
      return () => {
        stateListeners.delete(callback);
      };
    },
    onRotationFailed(callback: (info: { stationId: string }) => void): () => void {
      rotationFailedListeners.add(callback);
      return () => {
        rotationFailedListeners.delete(callback);
      };
    },
    onConnectionState(callback: (state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere") => void): () => void {
      connectionStateListeners.add(callback);
      return () => {
        connectionStateListeners.delete(callback);
      };
    },
    async leave(consented = true): Promise<void> {
      leaving = true;
      connected = false;
      failRotationQueue(new SyncDisconnectedError("sync connection left"));
      await room.leave(consented);
    },
    async reconnect(): Promise<void> {
      if (replacedByNewerSignIn) {
        throw new Error("You are signed in on another device.");
      }
      notifyConnectionState("reconnecting");
      let next: Room;
      try {
        // Some SDK room instances refuse access to their token after the
        // backing room is disposed, so token retrieval belongs inside the
        // same fallback boundary as the reconnect request.
        const token = room.reconnectionToken;
        next = await client.reconnect(token) as Room;
      } catch (reconnectError) {
        // A restarted server cannot know the old process' room token. A
        // fresh join with the stable resume key is also the safe fallback for
        // other matchmaking reconnect refusals; if the server is still down,
        // this join rejects with the underlying connectivity error.
        const fallbackClient = new Client(url);
        await applyTicket(fallbackClient, getTicket);
        try {
          // With a ticket provider the ticket's learner is the resume identity
          // (a ticket-mode server keys the seat by learnerId and refuses a
          // resumeLearnerId that is not the ticket's own). Without one, the
          // ticket-less session resume below is the local-dev path.
          // `resuming` keeps the message numbering, so a resent intent is never applied twice.
          const fallbackOptions = getTicket === undefined ? { ...joinOptions, resumeLearnerId } : { ...joinOptions, resuming: true };
          next = await fallbackClient.joinOrCreate<Room>(ROOM_NAME, fallbackOptions);
        } catch (joinError) {
          const reconnectDetail = typeof reconnectError === "object" && reconnectError !== null && typeof (reconnectError as { message?: unknown }).message === "string" ? (reconnectError as { message: string }).message : String(reconnectError);
          const joinDetail = typeof joinError === "object" && joinError !== null && typeof (joinError as { message?: unknown }).message === "string" ? (joinError as { message: string }).message : String(joinError);
          notifyConnectionState("disconnected");
          throw new Error(`resume join failed after reconnect refusal (${reconnectDetail}): ${joinDetail}`);
        }
        client = fallbackClient;
      }
      wireRoom(next as Room);
    },
  };
}
