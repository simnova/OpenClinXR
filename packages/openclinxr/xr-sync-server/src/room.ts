import type { Client } from "@colyseus/core";
import { Room } from "@colyseus/core";
import { MapSchema } from "@colyseus/schema";
import type { ConversationTrace } from "@xr-sync-server-lib/conversation-trace";
import { ConversationTracer } from "@xr-sync-server-lib/conversation-trace";

// C3 reply table + picker live in conversation-trace.js (single source shared
// with the trace reducer); re-exported here so existing room.js importers
// (C4 RED, evidence harness dist imports) keep working.
export { C3_REPLY_TABLE, type C3ScriptedReply, pickC3Reply } from "@xr-sync-server-lib/conversation-trace";

import { OBSERVER_READ_ONLY_REASON, parseEncounterRole, rejectNotJoined } from "./observer.js";
import type { StationTiming } from "./phase-clock.js";
import * as PhaseClock from "./phase-clock.js";
import { type AckMessage, INTENT_KINDS, type IntentMessage, type RejectMessage } from "./protocol.js";
import type { EncounterRoomOptions, ProbeSelection, RoomProbeStats, TurnRecord } from "./room-types.js";
import { populateActorRoster } from "./roster.js";
import { type CastVoiceActor, castForStation, populateCastRoster, stationEmotionPolicy } from "@xr-sync-server-lib/topic-menu";
import {
  type ActorStateInstance,
  EncounterState,
  type EncounterStateInstance,
  LearnerState,
  type LearnerStateInstance,
} from "@xr-sync-server-lib/topic-menu";

// Wire protocol types live in protocol.js; re-exported here so the package
// "." surface and existing room.js importers keep working unchanged.
export type { AckMessage, IntentKind, IntentMessage, RejectMessage } from "./protocol.js";

import { applyUtteranceIntent } from "./actor-turns.js";
import { applyPoseIntent, applySelectActorIntent } from "./learner-intents.js";
import { NoteStation } from "./note-draft.js";
import { DEFAULT_NOTE_MAX_CHARS } from "./patient-note.js";
import { createScheduleDriver } from "./scenario-schedule.js";
import { handleStationClosed } from "./session-review-index.js";
import { handleSpeechAudioIntent, type SpeechRecognizer } from "./speech-audio.js";
import { createStationReadyController, type StationReadyController } from "./station-ready.js";
import {
  assertStationJoinAllowed,
  clearStationNoncesOnDispose,
  configureStationRoom,
  consumeRotateTokenForJoin,
  recordStationPose,
  type StationBinding,
  stationNonceCounts,
} from "./station-rotation.js";
import type { TopicAnswer } from "@xr-sync-server-lib/topic-menu";
import { setTopicMenuState, topicMenuForCast, topicMenuTags, trackAskedTopics } from "@xr-sync-server-lib/topic-menu";
import { parseResumeKey, type EncounterCheckpoint, type EncounterCheckpointStore } from "./encounter-checkpoint.js";
import { ticketClaimsOf } from "./room-auth.js";

/** Matchmaking name clients join to reach the authoritative encounter room. */
export const ENCOUNTER_ROOM_NAME = "encounter";
/** Seconds a dropped client keeps its seat, learner entry, and lastSeq. */
export const RECONNECT_ALLOWANCE_SECONDS = 30;

/** Latest live room, set in onCreate. Single-room C1 helper for tests/ops. */
let latestRoom: EncounterRoom | undefined;

export function getLatestRoom(): EncounterRoom | undefined {
  return latestRoom;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Server-authoritative encounter room. Clients send intents; only ack/reject go back as messages. */
export class EncounterRoom extends Room<{ state: EncounterStateInstance }> {
  /** Per-client selected actor. Server-side only, never synced. */
  private selectedActor = new Map<string, string>();
  /** Applied (acked) intents by kind, in arrival order. Probe observability only. */
  private intentCounts: Record<string, number> = { pose: 0, "select-actor": 0, "utterance-start": 0, "utterance-end": 0 };
  /** Applied select-actor intents in application order. Probe observability only. */
  private selectionLog: ProbeSelection[] = [];
  /** C3 server-driven actor turns, in application order. Probe observability only. */
  private turnLog: TurnRecord[] = [];
  /** Per-actor completed turn counts driving the deterministic reply picker. */
  private actorTurnCounts = new Map<string, number>();
  /** The currently open actor turn, if any, with its server-clock completion timer. */
  private openTurn: { turnId: number; actorId: string; timer: { clear(): void }; durationMs?: number } | null = null;
  /** C4 live conversation tracer: actor-agnostic events, no sessionId, no reply text. */
  private tracer = new ConversationTracer();
  /** Directory for the persisted conversation trace file; null disables persistence. */
  private traceDir: string | null = null;
  /** C5 connected faculty observers (read-only, no learners[] entry, no reconnection seat). */
  private observers = new Set<string>();
  /** C5 host-clock ms per opened turn (Date.now at turn open). Never synced, never in the trace. */
  private turnOpenedAtMs = new Map<number, number>();
  /**
   * C6 server-bound station timing (null = brief, C1..C5 behaviour). Bound
   * per server by a ConfiguredEncounterRoom subclass (see server.ts), never
   * from client roomOptions. A module cell cannot do this: it is consumed by
   * the first room only, so a second room on the same server would lose its
   * clock (and two servers in one process would overwrite each other).
   */
  protected stationTiming: StationTiming | null = null;
  /** C6 server-bound trace directory (null disables persistence). Same binding as stationTiming. */
  protected stationTraceDir: string | null = null;
  /** C11 server-bound patient-note bound (null uses the module default). Same binding as stationTiming. */
  protected stationNoteMaxChars: number | null = null;
  /** C11 held patient note + C45 latest draft (server-side only: never synced, never traced). */
  private notes = new NoteStation();
  /** C6 station ready + phase lifecycle (null when no timing: C1..C5 brief behaviour). */
  private stationReady: StationReadyController | null = null;
  /** C6 host-clock ms per entered phase (Date.now at phase enter). Probe only, never in the trace. */
  private phaseChangedAtMs = new Map<string, number>();
  /** C7 per-server station binding (stations + single-use nonces), shared by reference. */
  protected stationBinding: StationBinding = { stations: null, examBlueprint: null, scenarioCasts: null, creationNonces: new Map(), joinNonces: new Set(), appliedPoseByStation: new Map(), rotationFaults: { failNext: 0, bogusRotate: false } };
  /** C7 rotation guard: closed fires once per room; this is the backstop. */
  private rotationStarted = false;
  /**
   * C17 cast voice for this room's station (per-actor opening lines; null off
   * a cast station). Bound in onCreate: rooms are per-station, so the first
   * reply per actor per station is the scenario opening.
   */
  private castVoice: Map<string, CastVoiceActor> | null = null;
  /** C23 scenario-authored topic answers for this station (live text never traced). */
  private topicAnswers: TopicAnswer[] = [];
  /** Tags resolved by earlier turns in this room; unlocks locked answers. */
  private admittedTags = new Set<string>();
  /** C27 scenario-authored fallback line for unmatched free text (null when none). */
  private utteranceFallbackLine: string | null = null;
  private utteranceFallbackMinConfidence = 0;
  /** C19 schedule driver (room clock; null off a cast station). */
  private scheduleDriver: { startEncounter(): void; clear(): void } | null = null;
  /** C33 learner speech recognizer (server config only; null rejects). */
  protected speechRecognizer: SpeechRecognizer | null = null;
  private readonly speechBusy = new Set<string>();
  protected encounterCheckpointStore: EncounterCheckpointStore | null = null;
  private resumeKey = "default";
  private checkpointDirty = false;
  private checkpointInFlight: Promise<void> | null = null;
  private readonly learnerIdByClientSession = new Map<string, string>();

  private restoreCheckpoint(checkpoint: EncounterCheckpoint): void {
    const restored = checkpoint.state;
    this.state.serverTick = restored.serverTick;
    this.state.phase = restored.phase;
    this.state.phaseRemainingS = restored.phaseRemainingS;
    this.state.stationStarted = restored.stationStarted;
    this.state.turnId = restored.turnId;
    this.state.turnOwner = restored.turnOwner;
    this.state.noteStatus = restored.noteStatus;
    this.state.noteChars = restored.noteChars;
    this.state.noteSource = restored.noteSource;
    for (const [id, saved] of Object.entries(restored.actors)) {
      const actor = this.state.actors.get(id);
      if (actor === undefined) continue;
      actor.speaking = saved.speaking; actor.emotion = saved.emotion; actor.replyId = saved.replyId;
      actor.cueId = saved.cueId; actor.caption = saved.caption; actor.intake = saved.intake;
      actor.retries = saved.retries; actor.displayName = saved.displayName; actor.role = saved.role;
    }
    for (const [id, saved] of Object.entries(restored.learners)) {
      const learner = new LearnerState();
      learner.sessionId = id; learner.headX = saved.headX; learner.headY = saved.headY;
      learner.headZ = saved.headZ; learner.lastSeq = saved.lastSeq; learner.speaking = saved.speaking;
      this.state.learners.set(id, learner);
    }
    this.selectedActor = new Map(Object.entries(checkpoint.selectedActors));
    this.actorTurnCounts = new Map(Object.entries(checkpoint.actorTurnCounts));
    this.admittedTags = new Set(
      Array.isArray(checkpoint.admittedTags) ? checkpoint.admittedTags.filter((tag) => typeof tag === "string") : [],
    );
    this.notes.restore(checkpoint.note);
  }

  private checkpoint(): EncounterCheckpoint {
    const actors: EncounterCheckpoint["state"]["actors"] = {};
    for (const [id, actor] of this.state.actors) {
      actors[id] = { id: actor.id, speaking: actor.speaking, emotion: actor.emotion, replyId: actor.replyId, cueId: actor.cueId, caption: actor.caption, intake: actor.intake, retries: actor.retries, displayName: actor.displayName, role: actor.role };
    }
    const learners: EncounterCheckpoint["state"]["learners"] = {};
    for (const [id, learner] of this.state.learners) {
      learners[id] = { sessionId: id, headX: learner.headX, headY: learner.headY, headZ: learner.headZ, lastSeq: learner.lastSeq, speaking: learner.speaking };
    }
    return {
      version: 1, resumeKey: this.resumeKey, savedAtMs: Date.now(),
      state: { serverTick: this.state.serverTick, phase: this.state.phase, phaseRemainingS: this.state.phaseRemainingS, stationStarted: this.state.stationStarted, turnId: this.state.turnId, turnOwner: this.state.turnOwner, noteStatus: this.state.noteStatus, noteChars: this.state.noteChars, noteSource: this.state.noteSource, actors, learners },
      selectedActors: Object.fromEntries(this.selectedActor), actorTurnCounts: Object.fromEntries(this.actorTurnCounts), admittedTags: [...this.admittedTags], note: this.notes.checkpoint(),
    };
  }

  private startCheckpointSave(): void {
    const store = this.encounterCheckpointStore;
    if (store === null || this.checkpointInFlight !== null || !this.checkpointDirty) return;
    this.checkpointDirty = false;
    const checkpoint = this.checkpoint();
    const save = Promise.resolve()
      .then(() => store.save(checkpoint))
      .catch((error: unknown) => {
        console.warn(`Encounter checkpoint save failed for resume key "${this.resumeKey}"`, error);
      })
      .finally(() => {
        this.checkpointInFlight = null;
        this.startCheckpointSave();
      });
    this.checkpointInFlight = save;
  }

  private queueCheckpoint(): void {
    if (this.encounterCheckpointStore === null) return;
    this.checkpointDirty = true;
    this.startCheckpointSave();
  }

  async flushCheckpoint(): Promise<void> {
    while (this.checkpointDirty || this.checkpointInFlight !== null) {
      this.startCheckpointSave();
      await this.checkpointInFlight;
    }
  }

  /** Read-only copy of probe stats for the harness. Never sent on the wire. */
  getProbeStats(): RoomProbeStats {
    return {
      intentCounts: { ...this.intentCounts },
      selections: this.selectionLog.map((entry) => ({ ...entry })),
      turns: this.turnLog.map((entry) => ({ ...entry })),
      turnOpenedAtMs: Object.fromEntries(this.turnOpenedAtMs) as Record<number, number>,
      phaseChangedAtMs: Object.fromEntries(this.phaseChangedAtMs) as Record<string, number>,
      stationNonces: stationNonceCounts(this.stationBinding),
    };
  }

  /** C4 live conversation trace (turns + emotions recomputed by the shared reducer). */
  getConversationTrace(): ConversationTrace {
    return this.tracer.snapshot();
  }

  /** Persist the trace file now (server close path; same content as the dispose write). */
  flushConversationTrace(): void {
    if (this.traceDir) {
      this.tracer.persist(this.traceDir, this.roomId);
    }
  }

  override async onCreate(options?: EncounterRoomOptions): Promise<void> {
    // C12: a review lobby belongs on a replay server only. A reviewer
    // pointed at a live server must never get a live learner seat.
    if (isRecord(options) && (options as Record<string, unknown>)["reviewLobby"] === true) {
      throw new Error("review-lobby-live-refused: join a replay server with reviewLobby");
    }
    latestRoom = this;
    this.resumeKey = parseResumeKey(options);
    const checkpoint = await this.encounterCheckpointStore?.load(this.resumeKey) ?? null;
    // Server-bound config only: client roomOptions.timing / .phase /
    // .traceDir / .stationId / .stationIndex are never read.
    this.traceDir = this.stationTraceDir;
    this.setState(new EncounterState());
    this.state.serverTick = 0;
    this.state.turnId = 0;
    this.state.turnOwner = "none";
    this.state.observerCount = 0; this.state.noteStatus = "none"; this.state.noteChars = 0; this.state.noteSource = "";
    this.state.phaseRemainingS = 0;
    this.state.stationStarted = false;
    // C7 station assignment: server binding + creation nonce only (never client roomOptions).
    const station = configureStationRoom(this.stationBinding, options, this.state, this.tracer);
    // C15: the blueprint id + current slot label ride the synced state (""
    // without a blueprint). Rotation rooms re-resolve here per station.
    const blueprint = this.stationBinding.examBlueprint;
    this.state.blueprintId = blueprint?.blueprintId ?? "";
    this.state.stationLabel = blueprint?.labels.get(station.stationId) ?? "";
    this.state.speechAvailable = this.speechRecognizer !== null;
    // C16: a cast station replaces the roster with the slot's scenario cast
    // (first and every rotation: onCreate runs per room). Without scenarios,
    // the C15 behaviour is unchanged.
    const cast = castForStation(this.stationBinding.scenarioCasts, station.stationIndex);
    this.state.scenarioId = cast?.scenarioId ?? "";
    this.state.scenarioTitle = cast?.scenarioTitle ?? "";
    setTopicMenuState(this.state, topicMenuForCast(cast));
    this.state.actors = new MapSchema<ActorStateInstance>();
    if (cast !== null) {
      populateCastRoster(this.state.actors, cast);
      // C17: the station's cast voice (first reply per actor) and emotion
      // policy ride this room only (per-station rooms, so per-station voice).
      // C18: the tracer records the same cast (scenario id, roster, policy +
      // baseline) so the persisted trace recomputes the live replyIds/cues
      // and emotions from recorded data alone (no scenario bank, no text).
      this.castVoice = new Map(cast.castActors.map((entry) => [entry.actorId, entry]));
      this.topicAnswers = cast.topicAnswers;
      this.utteranceFallbackLine = cast.utteranceFallback?.line ?? null;
      this.utteranceFallbackMinConfidence = cast.utteranceFallback?.minSpeechConfidence ?? 0;
      const policy = stationEmotionPolicy(cast);
      this.tracer.setStationCast({ scenarioId: cast.scenarioId, actors: [...cast.actorIds], baseline: policy.baseline as string, emotionPolicy: policy, topicAnswers: cast.topicAnswers.map(({ actorId, topicTags, replyId, affect, lockedUntilTag }) => ({ actorId, topicTags: [...topicTags], replyId, ...(affect === undefined ? {} : { affect }), ...(lockedUntilTag === undefined ? {} : { lockedUntilTag }) })) });
      trackAskedTopics(this.state, this.tracer, cast);
    } else {
      populateActorRoster(this.state.actors, options);
      this.utteranceFallbackLine = null; this.utteranceFallbackMinConfidence = 0;
      this.tracer.setStationCast(null);
      trackAskedTopics(this.state, this.tracer, null);
    }
    this.state.learners = new MapSchema<LearnerStateInstance>();
    if (checkpoint !== null) this.restoreCheckpoint(checkpoint);
    // C19: a cast station runs its schedule on the room clock (see the driver).
    this.state.lastScheduledEventId = "";
    this.scheduleDriver = createScheduleDriver(this.clock, this.state, this.state.actors, this.tracer, this.turnLog, this.turnOpenedAtMs, { get: () => this.openTurn, set: (turn) => { this.openTurn = turn; } }, cast?.schedule ?? null, this.stationTiming?.encounterSeconds ?? 0);

    // C6 station clock from the server binding; client roomOptions.timing /
    // roomOptions.phase are ignored (see phase-clock.ts). C7 rotation fires
    // on the station's "closed" phase-changed, on the room clock.
    const breakSeconds = blueprint?.breakAfterStationIndexes.has(station.stationIndex) ? blueprint.breakSeconds : 0;
    this.stationReady = createStationReadyController({
      clock: this.clock,
      state: this.state,
      tracer: this.tracer,
      turnLog: this.turnLog,
      getOpenTurn: () => this.openTurn,
      clearPhaseTurn: () => { this.openTurn = null; },
      phaseChangedAtMs: this.phaseChangedAtMs,
      schedule: this.scheduleDriver,
      onStationClosed: () => { this.notes.promote(this.state, this.tracer); },
      onClosed: () => { if (breakSeconds > 0) this.phaseChangedAtMs.set("rotation-start", Date.now()); void this.rotateStation(); },
      timing: this.stationTiming,
      breakSeconds,
      resume: checkpoint?.state ?? null,
      onCheckpoint: () => { this.queueCheckpoint(); },
      // C1b: one registration serves every client; membership is checked at receipt.
      // SIGN2: learners are keyed by learnerId in ticket mode (and by the resumed
      // seat in ticket-less resume), so translate through the session mapping.
      onReady: (handler) => this.onMessage("ready", (client) => handler({ sessionId: this.learnerIdByClientSession.get(client.sessionId) ?? client.sessionId })),
    });
    // C7 isolation: non-first stations are server-created rooms for rotated learners only.
    if (station.stationIndex > 0) {
      void this.setPrivate(true);
      this.lock();
    }

    this.onMessage("intent", (client, message: IntentMessage) => {
      this.handleIntent(client, message);
    });
    // DESTRUCTIVE_PROBE_ANCHOR (T6 probe): the probe patch inserts a
    // this.broadcast("snapshot", ...) call in handleIntent. It must stay
    // absent: the only named server-to-client messages are ack/reject.
    // State reaches clients exclusively through Colyseus schema patches,
    // which the lean client decodes by reflection (no schema import).

    // Explicit catch-all: unknown client message types are dropped on the
    // floor. "intent" is already handled above, so it is skipped here.
    this.onMessage("*", (_client, type) => {
      if (type === "intent" || type === "ready") {
        return;
      }
    });
  }

  override onJoin(client: Client, options?: EncounterRoomOptions): void {
    // Every join passes here, also one with a server-issued seat, so the room's own
    // refusals live here: the framework ignores an instance onAuth beside the static one.
    if (isRecord(options) && (options as Record<string, unknown>)["reviewLobby"] === true) {
      throw new Error("review-lobby-live-refused: join a replay server with reviewLobby");
    }
    // Non-first rooms admit only server-issued rotations.
    assertStationJoinAllowed(this.stationBinding, this.state.stationIndex, options);
    // SIGN2: a ticket-mode join carries its verified claims as client.auth
    // (from the matchmaking static gate, or a server reservation carrying
    // them on rotation). Role and learner then come from the ticket only.
    // Ticket-less joins keep the option-based role below exactly as before.
    const ticketClaims = ticketClaimsOf(client.auth);
    // Unknown roles are refused here.
    const role = ticketClaims === null ? parseEncounterRole(options) : ticketClaims.purpose === "observer" ? "observer" : "learner";
    // C7 isolation backstop: consume the rotation nonce for non-first rooms.
    if (!consumeRotateTokenForJoin(this.state.stationIndex, this.stationBinding.joinNonces, options)) {
      throw new Error("c7-no-rotation-token");
    }
    if (role === "observer") {
      // Faculty observer: counted, traced, never a learner seat.
      this.observers.add(client.sessionId);
      this.state.observerCount = this.observers.size;
      this.tracer.push({ seq: null, kind: "observer-joined", actorId: "", turnId: null });
      return;
    }
    const requested = isRecord(options) ? options["resumeLearnerId"] : undefined;
    // Ticket mode seats the learner under the ticket's learnerId (the static
    // gate already refused a resume id naming anyone else), so a fresh
    // ticket after a restart resumes the same entry. Ticket-less joins keep
    // the session-id seat and its resumeLearnerId reclaim exactly as before.
    const learnerId = ticketClaims !== null
      ? ticketClaims.learnerId
      : typeof requested === "string" && this.state.learners.has(requested) ? requested : client.sessionId;
    // SIGN3: one learner, one seat. The newest sign-in keeps the seat; an
    // older page still connected under the same ticket learner is told in
    // one plain line and asked to leave, so the two devices never share a
    // seat (and their message numbers never clash). Ticket-less joins key
    // the seat by session id and cannot collide this way.
    if (ticketClaims !== null && ticketClaims.purpose === "learner") {
      for (const [sessionId, seatedLearnerId] of [...this.learnerIdByClientSession]) {
        if (seatedLearnerId !== learnerId || sessionId === client.sessionId) {
          continue;
        }
        this.learnerIdByClientSession.delete(sessionId);
        this.selectedActor.delete(sessionId);
        const previous = this.clients.get(sessionId);
        if (previous) {
          previous.send("signed-in-elsewhere", { message: "You are signed in on another device." });
          previous.leave();
        }
      }
    }
    this.learnerIdByClientSession.set(client.sessionId, learnerId);
    const selected = this.selectedActor.get(learnerId);
    if (selected !== undefined) this.selectedActor.set(client.sessionId, selected);
    // Same stable learner id can re-appear after a restart: never reset progress.
    if (!this.state.learners.has(learnerId)) {
      const learner = new LearnerState();
      learner.sessionId = learnerId;
      learner.headX = 0;
      learner.headY = 0;
      learner.headZ = 0;
      learner.lastSeq = 0;
      learner.speaking = false;
      this.state.learners.set(learnerId, learner);
    } else if (ticketClaims !== null && !(isRecord(options) && options["resuming"] === true)) {
      // Same learner on a freshly loaded page: its messages are numbered from 1 again.
      const returning = this.state.learners.get(learnerId);
      if (returning !== undefined) returning.lastSeq = 0;
    }
    this.queueCheckpoint();
  }

  override async onDrop(client: Client): Promise<void> {
    // C5: observer drops need no reconnection seat: remove immediately and
    // trace presence. Chosen because observers hold no progress (no learner
    // entry, no lastSeq, no selection) so there is nothing to resume.
    if (this.observers.delete(client.sessionId)) {
      this.state.observerCount = this.observers.size;
      this.tracer.push({ seq: null, kind: "observer-left", actorId: "", turnId: null });
      return;
    }
    // Unclean disconnect: hold the seat so the learner entry and lastSeq
    // survive a reconnect within the allowance.
    try {
      await this.allowReconnection(client, RECONNECT_ALLOWANCE_SECONDS);
    } catch {
      this.dropLearner(client.sessionId);
    }
  }

  override onLeave(client: Client): void {
    // Effective leave (consented, or reconnection allowance expired).
    // Observer guard first: delete returns true only once, so a drop+leave
    // pair emits exactly one observer-left.
    if (this.observers.delete(client.sessionId)) {
      this.state.observerCount = this.observers.size;
      this.tracer.push({ seq: null, kind: "observer-left", actorId: "", turnId: null });
      return;
    }
    this.dropLearner(client.sessionId);
  }

  override async onDispose(): Promise<void> {
    this.scheduleDriver?.clear();
    this.scheduleDriver = null;
    this.stationReady?.dispose();
    this.stationReady = null;
    await this.flushCheckpoint();
    this.flushConversationTrace();
    clearStationNoncesOnDispose(this.stationBinding);
  }

  /** C9: hold this station's review data, rotate, then write the session index once. */
  private async rotateStation(): Promise<void> {
    await handleStationClosed(
      {
        stations: this.stationBinding.stations,
        stationIndex: this.state.stationIndex,
        stationId: this.state.stationId,
        roomId: this.roomId,
        clients: this.clients,
        isObserver: (id) => this.observers.has(id),
        actorIds: [...this.state.actors.keys()],
        closedAt: this.phaseChangedAtMs.get("rotation-start") ?? this.phaseChangedAtMs.get("closed"),
        binding: this.stationBinding,
        traceDir: this.stationTraceDir,
        traceSnapshot: () => this.tracer.snapshot(),
        flushTrace: () => this.flushConversationTrace(),
        noteText: this.notes.text,
        onRotationFailed: () => this.tracer.push({ seq: null, kind: "rotation-failed", actorId: "", turnId: null }),
        rotationStarted: this.rotationStarted,
        setRotationStarted: (value) => { this.rotationStarted = value; },
      }, ENCOUNTER_ROOM_NAME);
  }

  private dropLearner(sessionId: string): void {
    const learnerId = this.learnerIdByClientSession.get(sessionId) ?? sessionId;
    this.learnerIdByClientSession.delete(sessionId);
    this.selectedActor.delete(sessionId);
    // The learner may already be back on a newer connection: that one keeps the seat.
    if ([...this.learnerIdByClientSession.values()].includes(learnerId)) return;
    this.state.learners.delete(learnerId);
    this.selectedActor.delete(learnerId);
  }

  private reject(client: Client, seq: number, reason: string): void {
    const message: RejectMessage = { seq, reason };
    client.send("reject", message);
  }

  private handleIntent(client: Client, message: IntentMessage): void {
    // C5 read-only gate: every observer intent rejects before any validation
    // or mutation, is never counted, and never touches serverTick. The seq
    // echoes the envelope when well-formed so the client can settle.
    if (this.observers.has(client.sessionId)) {
      // biome-ignore lint/complexity/useLiteralKeys: tsc noPropertyAccessFromIndexSignature mandates ["seq"] on this Record.
      const seq = isRecord(message) && Number.isInteger(message["seq"]) ? (message["seq"] as number) : 0;
      this.reject(client, seq, OBSERVER_READ_ONLY_REASON);
      return;
    }
    const learnerId = this.learnerIdByClientSession.get(client.sessionId) ?? client.sessionId;
    const learner = this.state.learners.get(learnerId);
    if (!learner) {
      rejectNotJoined((seqNum, reason) => this.reject(client, seqNum, reason), message);
      return;
    }
    if (!isRecord(message)) {
      this.reject(client, 0, "bad-envelope");
      return;
    }
    const { kind, seq, clientTs, payload } = message;
    if (typeof kind !== "string" || !INTENT_KINDS.has(kind)) {
      this.reject(client, Number.isInteger(seq) ? (seq as number) : 0, "unknown-kind");
      return;
    }
    if (!Number.isInteger(seq) || (seq as number) <= learner.lastSeq) {
      this.reject(client, Number.isInteger(seq) ? (seq as number) : 0, "stale-seq");
      return;
    }
    if (!isFiniteNumber(clientTs)) {
      this.reject(client, seq as number, "bad-client-ts");
      return;
    }
    const intentSeq = seq as number;
    // C13/C14 review intents live only in replay rooms: a live learner sending
    // one gets a clean reject (never routed into the utterance engine).
    if (kind === "return-to-lobby" || kind === "score-station" || kind === "finalize-review") {
      this.reject(client, intentSeq, "unknown-kind");
      return;
    }
    // C6 phase gate (brief mode has none: C1..C5 behaviour).
    const gated = PhaseClock.phaseGateReason(this.stationReady !== null, this.state.phase, kind as string);
    if (gated !== null) {
      this.reject(client, intentSeq, gated);
      return;
    }
    if (kind === "speech-audio") { handleSpeechAudioIntent({ recognizer: this.speechRecognizer, busy: this.speechBusy, reject: this.reject.bind(this) }, client, learner, intentSeq, payload); return; }
    const bindings = {
      actors: this.state.actors,
      selectedActor: this.selectedActor,
      selectionLog: this.selectionLog,
      tracer: this.tracer,
      reject: this.reject.bind(this),
    };
    const applied =
      kind === "pose"
        ? applyPoseIntent(bindings, client, learner, intentSeq, payload)
        : kind === "select-actor"
          ? applySelectActorIntent(bindings, client, intentSeq, payload)
          : kind === "note-submit" || kind === "note-draft"
            ? this.applyNote(client, intentSeq, kind, payload)
            : this.applyUtterance(client, learner, intentSeq, kind, payload);
    if (!applied) {
      return;
    }
    this.intentCounts[kind as string] = (this.intentCounts[kind as string] ?? 0) + 1;
    if (kind === "pose" && this.state.stationId !== "") recordStationPose(this.stationBinding, this.state.stationId);
    learner.lastSeq = intentSeq;
    this.state.serverTick += 1;
    this.queueCheckpoint();
    const ack: AckMessage = { seq: intentSeq, serverTs: Date.now() };
    client.send("ack", ack);
    // State sync is exclusively the schema patch tick. No per-intent
    // broadcast: see DESTRUCTIVE_PROBE_ANCHOR (T6 probe) in onCreate.
  }

  /** C11 note-submit / C45 note-draft application: validated and held in the note module. */
  private applyNote(client: Client, seq: number, kind: string, payload: unknown): boolean {
    const result = this.notes.apply(kind, this.state, this.tracer, client.sessionId, seq, payload, this.stationNoteMaxChars ?? DEFAULT_NOTE_MAX_CHARS, Date.now());
    if (result !== true) {
      // A refused draft can still clear the held one or mark it as cut short.
      if (kind === "note-draft") this.queueCheckpoint();
      this.reject(client, seq, result.reason);
      return false;
    }
    return true;
  }

  private applyUtterance(
    client: Client,
    learner: LearnerStateInstance,
    seq: number,
    kind: string,
    payload: unknown,
  ): boolean {
    return applyUtteranceIntent(
      {
        actors: this.state.actors,
        selectedActor: this.selectedActor,
        turnId: this.state.turnId,
        setTurnId: (id) => {
          this.state.turnId = id;
        },
        turnOwner: this.state.turnOwner,
        setTurnOwner: (owner) => {
          this.state.turnOwner = owner;
        },
        tracer: this.tracer,
        clock: this.clock,
        turnLog: this.turnLog,
        actorTurnCounts: this.actorTurnCounts,
        turnOpenedAtMs: this.turnOpenedAtMs,
        getOpenTurn: () => this.openTurn,
        setOpenTurn: (turn) => {
          this.openTurn = turn;
        },
        reject: this.reject.bind(this),
        castVoice: this.castVoice === null ? null : { actors: this.castVoice },
        topicMenu: this.castVoice === null ? null : topicMenuTags(this.state),
        topicAnswers: this.topicAnswers,
        admittedTags: this.admittedTags,
        utteranceFallbackLine: this.utteranceFallbackLine,
        utteranceFallbackMinConfidence: this.utteranceFallbackMinConfidence,
        onChanged: () => { this.queueCheckpoint(); },
        onTurnInterrupted: (_actorId, turnId, line) => { this.state.lastTurnInterruption = line; this.state.lastInterruptedTurnId = turnId; },
      },
      client,
      learner,
      seq,
      kind,
      payload,
    );
  }
}
