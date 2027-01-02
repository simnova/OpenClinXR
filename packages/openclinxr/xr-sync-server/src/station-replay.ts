/**
 * C10 faculty station replay from the recorded trace.
 *
 * Kept in its own module so room.ts stays under the file-size gate. When the
 * server is booted with { replayDir, replayStepMs } (server config only, never
 * client roomOptions), server.ts defines the room class built here under the
 * same room name instead of the live room: a faculty reviewer joins with
 * roomOptions.replayStationId and watches one recorded station play back.
 *
 * Playback is one recorded trace event per replayStepMs on the room clock,
 * applied into schema state AS RECORDED (replyId/cueId from trace.turns,
 * emotion from trace.emotions in event order): replay is not a recompute
 * through the current reply table, which may have changed between recording
 * and review. Every intent in a replay room rejects "replay-read-only", and a
 * replay room never writes (no trace persist, no review index): the replay
 * directory stays byte-identical.
 *
 * Each replay room locks itself at create, so concurrent reviewers of
 * different stations never share a room (every joinOrCreate creates anew).
 * Unknown or missing replayStationId refuses the join with a named error.
 */

import type { AuthContext, Client } from "@colyseus/core";
import { MapSchema } from "@colyseus/schema";
import type { ConversationTraceEvent } from "@xr-sync-server-lib/conversation-trace";
import { replayBaselineForCast } from "@xr-sync-server-lib/conversation-trace";
import {
  type FacultyScoreBinding,
  handleReplayReviewIntent,
} from "./faculty-score.js";
import type { ReplayCaptionBank } from "@xr-sync-server-lib/conversation-trace";
import { replayScoreChecked } from "./replay-rubric-coverage.js";
import {
  isReviewLobbyRequest,
  setupLobbyState,
} from "./review-lobby.js";
import {
  handleLobbyIntentWithFinalize,
  isReviewFinalized,
  launchLobbyReplayFor,
  launchReplayReturnFor,
  readValidLobbyScores,
  rejectReplayGuardedIntent,
} from "./review-packet.js";
import { formatTurnInterruptionLine } from "./actor-turns.js";
import { ENCOUNTER_ROOM_NAME, EncounterRoom } from "./room.js";
import { ActorState, type ActorStateInstance, EncounterState, LearnerState, type LearnerStateInstance } from "@xr-sync-server-lib/topic-menu";
import type { LoadedReplayStation, LoadedStationReplay } from "./station-replay-loading.js";
import { applyScheduledReplayEvent } from "./station-replay-loading.js";
import { setReplayRubricCoverageState, setReplayRubricState } from "./station-replay-rubric-state.js";
import { markReplayTopics, setTopicMenuState } from "@xr-sync-server-lib/topic-menu";

/** Reject reason every replay-room intent receives (C13 review intents excepted). */
export { REPLAY_READ_ONLY_REASON } from "./faculty-score.js";

import { parseEncounterRole } from "./observer.js";
import type { EncounterRoomOptions } from "./room-types.js";
import { authenticateRoomTicket, roomTicketFailureKey, type RoomTicketAuthState } from "./room-auth.js";
import {
  handleScenarioScoreIntent,
  readScenarioLobbyScores,
  stationScenarioRubric,
} from "./scenario-rubric.js";

/** Default ms between recorded replay events (see station-replay-loading.ts). */
export { DEFAULT_REPLAY_STEP_MS, parseReplayStepMs } from "./station-replay-loading.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Per-server replay binding closed over by the replay room class. */
export interface StationReplayBinding {
  replay: LoadedStationReplay | null;
  /** Boot-time load failure, refused at join with this named error. */
  loadError: string | null;
  stepMs: number;
  /** C14 replay directory (note files for the review packet; null when unset). */
  replayDir: string | null;
  /** C11 per-station trace failures (a bad trace refuses only its station). */
  stationFailures: Map<string, string>;
  /** C13 faculty score binding (scoreDir + rubric, server config only). */
  score: FacultyScoreBinding;
  /** C31 replay caption bank (null when booted without dialogueSeeds: silent). */
  captions: ReplayCaptionBank | null;
}

function replayStationIdOf(options: unknown): string {
  if (!isRecord(options)) {
    return "";
  }
  // biome-ignore lint/complexity/useLiteralKeys: tsc noPropertyAccessFromIndexSignature mandates ["replayStationId"] on this Record.
  const value = options["replayStationId"];
  return typeof value === "string" ? value : "";
}

function recordingIdOf(options: unknown): string {
  return isRecord(options) && typeof options["recordingId"] === "string" ? options["recordingId"] : "";
}

/** True when the intent message asks to score the station. */
function isScoreStationIntent(message: unknown): boolean {
  if (!isRecord(message)) {
    return false;
  }
  // biome-ignore lint/complexity/useLiteralKeys: tsc noPropertyAccessFromIndexSignature mandates ["kind"] on this Record.
  return message["kind"] === "score-station";
}


/**
 * Build the per-server replay room class: one recorded station per room,
 * defined under the same room name when replayDir is set. Extends the live
 * room only for its schema state and no-op persistence (stationTraceDir stays
 * null, so flush/dispose never touch the replay directory); onCreate, auth,
 * join, intents, and dispose are all replay-owned here, never the live path.
 */
export function createStationReplayRoomClass(source: StationReplayBinding | ((recordingId: string) => StationReplayBinding), ticketAuth: RoomTicketAuthState, roomName = ENCOUNTER_ROOM_NAME): typeof EncounterRoom {
  class StationReplayRoom extends EncounterRoom {
    private binding = typeof source === "function" ? null : source;
    private replayStation: LoadedReplayStation | null = null;
    private replayTurnsById = new Map<number, LoadedReplayStation["turns"][number]>();
    private replayAdmittedTags = new Set<string>();
    private replayCursor = 0;
    private replayEmotionCursor = 0;
    private replayOpenTurn: { turnId: number; actorId: string } | null = null;
    private replayApplied: ConversationTraceEvent[] = [];
    private replayTimer: { clear(): void } | null = null;
    /** C13 per-lobby launch guard: a lobby launches at most once. */
    private lobbyLaunchPending = false;
    /** C14 per-replay-room return guard: a lobby launches back at most once. */
    private replayReturnGuard = { returnPending: false };

    // SIGN2: ticket-mode static gate for replay and lobby joins (a review
    // ticket only). Lobby launches and return-to-lobby seats are server
    // reservations carrying the verified claims, so no new ticket is asked.
    static override async onAuth(token: string, options: unknown, context: AuthContext): Promise<unknown> {
      if (ticketAuth.secret === null) {
        return true;
      }
      return authenticateRoomTicket(ticketAuth, token, options, "replay", roomTicketFailureKey(context, ticketAuth.hosted));
    }

    override async onCreate(options?: EncounterRoomOptions): Promise<void> {
      // A reviewer moving between the lobby and a station stays on the recording they opened.
      const binding = typeof source === "function" ? source(recordingIdOf(options)) : source;
      this.binding = binding;
      if (binding.loadError !== null || binding.replay === null) {
        throw new Error(binding.loadError ?? "replay-unavailable");
      }
      // C12 lobby: a reviewer lists the index stations, then picks one.
      // The lobby lives in its own locked room; the pick reserves a fresh
      // replay room for that station and sends the seat to this client only.
      if (isReviewLobbyRequest(options)) {
        const replay = binding.replay;
        this.replayStation = null;
        this.setState(new EncounterState());
        // C13 badges are read from disk when the lobby opens (a new server
        // over the same scoreDir shows earlier scores); C14 adds the
        // finalized flag from the packet on disk. Forged score files are
        // ignored by the strict reader (same validator as finalize). C20: on
        // a scenarios-bank server each badge validates against its own
        // station's scenario rubric.
        const stationIds = replay.lobbyStations.map((entry) => entry.stationId);
        const scenarioBank = binding.score.scenarioRubrics ?? null;
        const scores = scenarioBank !== null
          ? readScenarioLobbyScores(binding.score.scoreDir, stationIds, (id) => stationScenarioRubric(replay, scenarioBank, id))
          : readValidLobbyScores(binding.score.scoreDir, stationIds, binding.score.rubric);
        setupLobbyState(this.state, replay, scores, isReviewFinalized(binding.score.scoreDir));
        setReplayRubricState(this.state, null);
        setReplayRubricCoverageState(this.state, null);
        void this.setPrivate(true);
        this.lock();
        this.onMessage("intent", (client, message: unknown) => {
          this.handleLobbyIntent(client, message);
        });
        this.onMessage("*", (_client, type) => {
          if (type === "intent") {
            return;
          }
        });
        return;
      }
      const stationId = replayStationIdOf(options);
      if (stationId === "") {
        throw new Error("replay-missing-station-id");
      }
      const station = binding.replay.stations.get(stationId);
      if (!station) {
        // C11: a per-station trace failure refuses only that station (with
        // its stored load error); anything else is an unknown station.
        const failure = binding.stationFailures.get(stationId);
        throw new Error(failure ?? `replay-unknown-station: ${stationId.slice(0, 64)}`);
      }
      this.replayStation = station;
      this.replayTurnsById = new Map(station.turns.map((turn) => [turn.turnId, turn]));
      this.replayAdmittedTags = new Set<string>();
      this.setState(new EncounterState());
      this.state.serverTick = 0;
      this.state.turnId = 0;
      this.state.turnOwner = "none";
      this.state.observerCount = 0;
      this.state.phase = "";
      this.state.phaseRemainingS = 0;
      this.state.stationId = station.stationId;
      this.state.stationIndex = station.stationIndex;
      this.state.stationCount = station.stationCount;
      this.state.mode = "replay";
      this.state.lastTurnEnd = "";
      this.state.lastTurnInterruption = "";
      this.state.lastInterruptedTurnId = 0;
      this.state.replayDone = false;
      this.state.noteStatus = "none";
      this.state.noteChars = 0;
      this.state.noteSource = "";
      this.state.actors = new MapSchema<ActorStateInstance>();
      // The replayed cast is the recorded cast: distinct turn actorIds in
      // first-appearance order, starting at the recorded baseline (C18).
      const roster = new Set<string>();
      for (const turn of station.turns) {
        if (turn.actorId !== "" && !roster.has(turn.actorId)) {
          roster.add(turn.actorId);
        }
      }
      const castBaseline = replayBaselineForCast(station.cast);
      for (const id of roster) {
        const actor = new ActorState();
        actor.id = id;
        actor.speaking = false;
        actor.emotion = castBaseline;
        actor.replyId = "";
        actor.cueId = "";
        actor.caption = "";
        actor.displayName = "";
        actor.role = "";
        this.state.actors.set(id, actor);
      }
      this.state.learners = new MapSchema<LearnerStateInstance>();
      // C13: a re-opened station seeds its checked count from disk (0 when unscored).
      // C20: the replayed station's scenario checklist for the headset ([] when
      // the station's scenario is not in the bank); scoring below validates
      // against this same rubric.
      const scenarioBank = binding.score.scenarioRubrics ?? null;
      const scenarioResolved = scenarioBank !== null ? stationScenarioRubric(binding.replay, scenarioBank, station.stationId) : null;
      this.state.scoreChecked = replayScoreChecked(binding.score.scoreDir, station.stationId, scenarioBank, scenarioResolved);
      setReplayRubricState(this.state, scenarioResolved?.rubric ?? null);
      setReplayRubricCoverageState(this.state, scenarioResolved === null ? null : station.entry.rubricCoverage ?? [], scenarioResolved?.rubric ?? null);
      setTopicMenuState(this.state, binding.captions?.menu(station.scenarioId) ?? []);
      // One station per room: lock at create so a concurrent reviewer of a
      // different station creates anew instead of sharing this room. The
      // creating client's seat is already reserved, so it still joins.
      void this.setPrivate(true);
      this.lock();
      this.onMessage("intent", (client, message: unknown) => {
        // C14 guards (one return-to-lobby per room; locked scores) run before
        // the C13 review handler; every other intent still rejects
        // replay-read-only (see faculty-score.ts). C20: on a scenarios-bank
        // server, score-station validates against the station's own scenario
        // rubric (see scenario-rubric.ts).
        if (rejectReplayGuardedIntent(this.replayReturnGuard, binding.score, client, message)) {
          return;
        }
        if (scenarioBank !== null && isScoreStationIntent(message)) {
          handleScenarioScoreIntent(
            this.state,
            binding.score.scoreDir ?? "",
            station.stationId,
            station.scenarioId,
            scenarioResolved?.rubric ?? null,
            client,
            message,
          );
          return;
        }
        handleReplayReviewIntent(this.state, binding.score, station.stationId, client, message, (onFailed) => {
          launchReplayReturnFor(roomName, binding.replay?.recordingId ?? "", this.replayReturnGuard, station.stationId, client, onFailed);
        });
      });
      // Explicit catch-all: unknown client message types are dropped on the
      // floor, mirroring the live room (state flows only through patches).
      this.onMessage("*", (_client, type) => {
        if (type === "intent") {
          return;
        }
      });
      if (station.events.length === 0) {
        this.state.replayDone = true;
        return;
      }
      this.replayTimer = this.clock.setInterval(() => {
        this.stepReplay();
      }, binding.stepMs);
    }

    override onJoin(client: Client, options?: EncounterRoomOptions): void {
      // Refuse unknown roles, mirroring live.
      parseEncounterRole(options);
      // A replay room serves exactly its own station; lobby rooms admit their own reviewLobby joins.
      if (!isReviewLobbyRequest(options) && (this.replayStation === null || replayStationIdOf(options) !== this.replayStation.stationId)) {
        throw new Error("replay-station-mismatch");
      }
      // Reviewers hold a learner seat for snapshot normalcy only: every
      // intent still rejects replay-read-only and lastSeq never advances.
      // Lobby reviewers share the same seat shape; a select-station ack
      // advances lastSeq like a live applied intent.
      if (!this.state.learners.has(client.sessionId)) {
        const learner = new LearnerState();
        learner.sessionId = client.sessionId;
        learner.headX = 0;
        learner.headY = 0;
        learner.headZ = 0;
        learner.lastSeq = 0;
        learner.speaking = false;
        this.state.learners.set(client.sessionId, learner);
      }
    }

    /** C12 lobby select gate plus the C14 finalize sign-off (see review-packet.ts). */
    private handleLobbyIntent(client: Client, message: unknown): void {
      const room = this;
      const binding = this.binding;
      if (binding === null) return;
      const scenarioBank = binding.score.scenarioRubrics ?? null;
      handleLobbyIntentWithFinalize(
        {
          state: room.state,
          get launchPending(): boolean {
            return room.lobbyLaunchPending;
          },
          set launchPending(value: boolean) {
            room.lobbyLaunchPending = value;
          },
          replay: binding.replay,
        },
        binding.score,
        binding.replayDir,
        client,
        message,
        (stationId, onFailed) => {
          launchLobbyReplayFor(roomName, binding.replay?.recordingId ?? "", stationId, client, onFailed);
        },
        // C20: on a scenarios-bank server the sign-off validates each station
        // against its own scenario rubric (packet totalPossible is the sum of
        // the per-station rubric sizes).
        scenarioBank === null
          ? undefined
          : (id) => stationScenarioRubric(binding.replay, scenarioBank, id),
      );
    }

    override onLeave(client: Client): void {
      this.state.learners.delete(client.sessionId);
    }

    override async onDrop(client: Client): Promise<void> {
      void client;
    }

    override async onDispose(): Promise<void> {
      this.replayTimer?.clear();
      this.replayTimer = null;
      // No persistence here: a replay room never writes into the replay
      // directory (no trace file, no review index). The inherited dispose
      // only clears empty default nonces and flushes a null traceDir.
      await super.onDispose();
    }

    /** Next recorded emotion "to" value in event order. The load-time
     * emotion-count check makes exhaustion unreachable: assert, never fall
     * back to the live value (a silent fallback would replay a wrong state). */
    private consumeReplayEmotion(): string {
      const next = this.replayStation?.emotions[this.replayEmotionCursor];
      if (!next) {
        throw new Error("replay-emotion-exhausted");
      }
      this.replayEmotionCursor += 1;
      return next.to;
    }

    /** Apply one recorded event per room-clock step into schema state. */
    private stepReplay(): void {
      const station = this.replayStation;
      if (station === null) {
        return;
      }
      const event = station.events[this.replayCursor];
      if (event === undefined) {
        this.state.replayDone = true;
        this.replayTimer?.clear();
        this.replayTimer = null;
        return;
      }
      this.replayCursor += 1;
      this.applyReplayEvent(event);
      this.replayApplied.push(event);
      if (typeof event.tag === "string" || event.coveredTags !== undefined) markReplayTopics(this.state, this.replayApplied);
      this.state.serverTick += 1;
      if (this.replayCursor >= station.events.length) {
        this.state.replayDone = true;
        this.replayTimer?.clear();
        this.replayTimer = null;
      }
    }

    private applyReplayEvent(event: ConversationTraceEvent): void {
      switch (event.kind) {
        case "station-ready":
        case "ready-timeout": {
          this.state.stationStarted = true;
          this.state.phase = "doorway";
          break;
        }
        case "phase-changed": {
          const phase = event.phase ?? "";
          // a break is between stations, not part of the replayed station, so a replay never enters it.
          if (phase === "break") { break; }
          this.state.phase = phase;
          if (phase !== "encounter" && this.replayOpenTurn !== null) {
            const entry = this.replayTurnsById.get(this.replayOpenTurn.turnId);
            const actor = this.state.actors.get(this.replayOpenTurn.actorId);
            if (actor) {
              actor.speaking = false;
              actor.caption = "";
            }
            this.state.lastTurnEnd = entry?.end ?? "closed-by-phase";
            this.replayOpenTurn = null;
            this.state.turnOwner = "none";
          }
          break;
        }
        case "utterance-end": {
          // RECORDED values only: the reply table is never consulted (it may
          // have changed between recording and review).
          const entry = event.turnId !== null ? this.replayTurnsById.get(event.turnId) : undefined;
          const actorId = entry?.actorId ?? event.actorId;
          const actor = actorId !== "" ? this.state.actors.get(actorId) : undefined;
          if (entry && actor) {
            this.state.turnId = entry.turnId;
            actor.speaking = true;
            actor.replyId = entry.replyId;
            actor.caption = this.binding?.captions?.resolve(this.replayStation?.scenarioId ?? "", actorId, entry.replyId, event.match, this.replayAdmittedTags) ?? "";
            if (event.tag !== undefined) {
              this.replayAdmittedTags.add(event.tag);
            }
            for (const covered of event.coveredTags ?? []) {
              this.replayAdmittedTags.add(covered);
            }
            actor.cueId = entry.cueId;
            actor.emotion = this.consumeReplayEmotion();
            this.state.turnOwner = "actor";
            this.replayOpenTurn = { turnId: entry.turnId, actorId };
          }
          break;
        }
        case "utterance-start": {
          if (this.replayOpenTurn !== null) {
            const entry = this.replayTurnsById.get(this.replayOpenTurn.turnId);
            const actor = this.state.actors.get(this.replayOpenTurn.actorId);
            if (actor) {
              actor.speaking = false;
              actor.caption = "";
              actor.emotion = this.consumeReplayEmotion();
            }
            this.state.lastTurnEnd = entry?.end ?? "interrupted";
            this.state.lastTurnInterruption = event.interruptedAfterMs === undefined ? "" : formatTurnInterruptionLine(event.interruptedAfterMs);
            this.state.lastInterruptedTurnId = this.replayOpenTurn?.turnId ?? event.turnId ?? 0;
            this.state.turnOwner = "learner";
            this.replayOpenTurn = null;
          }
          break;
        }
        case "turn-completed": {
          if (event.turnId !== null) {
            const entry = this.replayTurnsById.get(event.turnId);
            const actor = entry && entry.actorId !== "" ? this.state.actors.get(entry.actorId) : undefined;
            if (actor) {
              actor.speaking = false;
              actor.caption = "";
            }
            this.state.lastTurnEnd = entry?.end ?? "completed";
            if (this.replayOpenTurn?.turnId === event.turnId) {
              this.replayOpenTurn = null;
            }
            this.state.turnOwner = "none";
          }
          break;
        }
        case "observer-joined": {
          this.state.observerCount += 1;
          break;
        }
        case "observer-left": {
          this.state.observerCount = Math.max(0, this.state.observerCount - 1);
          break;
        }
        case "note-submitted": {
          // C11: the recorded accepted-note length replays into state; the
          // note text was never recorded and is never replayed.
          this.state.noteStatus = "submitted";
          this.state.noteChars = typeof event.chars === "number" ? event.chars : 0;
          this.state.noteSource = typeof event.source === "string" ? event.source : "";
          break;
        }
        default: {
          // C19: the recorded scheduled interjection replays (replyId/cueId
          // from trace.turns); select-actor and rotation-failed carry no state.
          const scheduled = applyScheduledReplayEvent(this.state, this.replayTurnsById, event);
          if (scheduled !== null) {
            this.replayOpenTurn = scheduled;
          }
          break;
        }
      }
    }
  }
  return StationReplayRoom;
}
