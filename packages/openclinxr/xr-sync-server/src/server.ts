import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Server as NodeHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import type { ExamBlueprint, Scenario } from "@openclinxr/shared-schemas";
import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { type AuthContext, Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ENCOUNTER_ROOM_NAME, EncounterRoom, getLatestRoom } from "./room.js";
import {
  createStationReplayRoomClass,
  type StationReplayBinding,
} from "./station-replay.js";
import {
  loadStationReplayDir,
  parseReplayStepMs,
  type LoadedStationReplay,
} from "./station-replay-loading.js";
import { parseReviewRubric, parseScoreDir } from "./faculty-score.js";
import { parseScenarioRubricBank, usableScenarioRubrics } from "./scenario-rubric.js";
import { assertScoreDirOutsideReplayDir } from "./review-packet.js";
import { parseNoteMaxChars } from "./patient-note.js";
import { parseStationTiming, type StationTiming } from "./phase-clock.js";
import { parseStationIds, type StationBinding } from "./station-rotation.js";
import { parseExamBlueprint } from "./exam-blueprint.js";
import { parseScenarioCasts, type ScenarioCast } from "@xr-sync-server-lib/topic-menu";
import { createReplayCaptionBank, firstUnresolvedReply, type ReplayCaptionBank } from "@xr-sync-server-lib/conversation-trace";
import type { RoomProbeStats } from "./room-types.js";
import type { SpeechRecognizer } from "./speech-audio.js";
import { snapshotState } from "@xr-sync-server-lib/topic-menu";
import type { ConversationTrace } from "@xr-sync-server-lib/conversation-trace";
import { applyDialogueSeeds } from "@xr-sync-server-lib/topic-menu";
import { FileEncounterCheckpointStore, type EncounterCheckpointStore } from "./encounter-checkpoint.js";
import { authenticateRoomTicket, createRoomTicketAuth, roomTicketFailureKey } from "./room-auth.js";

/** Options for booting an in-process encounter server. */
export interface EncounterServerOptions {
  /** Port to bind. Defaults to 0 (ephemeral, read back from `port`). */
  port?: number;
  /**
   * Address to bind. Defaults to 127.0.0.1 (loopback). A non-loopback host
   * requires a real ticket secret (see authSecret): without one the server
   * refuses to start, because ticket-less entry is local development only.
   */
  host?: string;
  /**
   * Exam-room ticket secret (server config only, never client roomOptions).
   * With it, every join needs a fresh ticket signed with the same secret
   * (see @openclinxr/auth). Falls back to OPENCLINXR_AUTH_SECRET. Without
   * any secret the server keeps working without tickets on loopback only.
   */
  authSecret?: string;
  /**
   * Room name tickets must carry for this server. Every station, replay and
   * lobby room shares the Colyseus room name, so the default is that name
   * and a station move needs no new sign-in. A plain 1-64 char room name.
   */
  examRoomName?: string;
  /** SIGN2 test seam: ticket-verifier clock in unix seconds (defaults to the wall clock). */
  ticketNow?: () => number;
  /** Directory for the review-safe conversation trace file (<roomId>.conversation-trace.json), written on room dispose and again on close (same content). Omit to disable. */
  traceDir?: string;
  /**
   * C6 station phase clock ({ doorwaySeconds, encounterSeconds, noteSeconds },
   * integers >= 0). Server config only: the room ignores client
   * roomOptions.timing/phase. Omit for C1..C5 "brief" behaviour.
   */
  timing?: StationTiming;
  /**
   * C7 multi-station rotation (array of station ids, e.g.
   * ["station-1", "station-2"]). Server config only: the room ignores client
   * roomOptions.stationId/stationIndex. Omit or empty for C6 behaviour (no
   * rotation, stationId "", stationIndex 0, stationCount 0).
   */
  stations?: string[];
  /**
   * C15 factory exam blueprint (@openclinxr/shared-schemas ExamBlueprint, as
   * @openclinxr/exam-assembly builds it). Server config only. Stations,
   * timing, and the per-station labels come from the blueprint; the review
   * index records its id. Refuses boot together with stations or timing.
   */
  examBlueprint?: ExamBlueprint;
  /**
   * C16 per-slot scenario casts (@openclinxr/shared-schemas Scenario[],
   * scenarios[i] fills the blueprint's sorted slot i). Server config only.
   * Refuses boot together with a missing examBlueprint, a length mismatch
   * against the slot count, or any non-approved scenario.
   * C20: on a REPLAY server (with replayDir) scenarios is instead a
   * per-station rubric bank keyed by scenarioId (each scenario needs a
   * non-empty reviewRubric of unique rubricIds; duplicates refused); it
   * refuses boot together with reviewRubric and never needs examBlueprint.
   */
  scenarios?: Scenario[];
  /** C23 factory dialogue seed bank. Requires live scenarios; authored text remains live-memory-only. */
  dialogueSeeds?: unknown;
  /**
   * C8 rotation fault seam (server config only, never client-settable; the
   * product path leaves it unset). Forces the next N seat reservations to
   * fail (exercises retry + rotation-failed) and/or sends a bogus rotate
   * payload (exercises the client consume-fail path). Test-only.
   */
  rotationFaults?: { failNextReservations?: number; sendBogusRotate?: boolean; failNextStationCreate?: number };
  /**
   * C11 patient-note bound: the longest accepted note text in chars (server
   * config only, never client roomOptions.noteMaxChars). Defaults to 2000
   * when unset (a harness-oriented bound, not a Step 2 CS figure). Throws at
   * boot on invalid (fail fast, never per intent).
   */
  noteMaxChars?: number;
  /**
   * C10 faculty station replay (directory holding a C9
   * exam-session.review-index.json plus the per-station traces it names).
   * Server config only: a client joins with roomOptions.replayStationId.
   * When set, this server serves replay rooms only (never live rooms).
   */
  replayDir?: string;
  /**
   * C10 ms between recorded replay events on the room clock (server config
   * only). Defaults to 300.
   */
  replayStepMs?: number;
  /**
   * C13 faculty-score directory: <stationId>.faculty-score.json files are
   * written beside (never inside) the replay directory. Server config only.
   * Omit to disable scoring (score-station rejects "scoring-disabled").
   */
  scoreDir?: string;
  /**
   * C13 faculty review rubric ([{ id, label }], unique non-empty ids).
   * Server config only. Omit to disable scoring. Throws at boot on invalid.
   */
  reviewRubric?: { id: string; label: string }[];
  /**
   * C33 learner speech recognizer (server config only: the audio never persists).
   * Null (default) rejects speech-audio with "speech-recognizer-unavailable".
   */
  speechRecognizer?: SpeechRecognizer;
  /** Active-room checkpoint port. Reuse the same instance across in-process restarts. */
  checkpointStore?: EncounterCheckpointStore;
  /**
   * Folder holding the file checkpoint store (active-encounter-checkpoints.json
   * inside it), kept across restarts so learners resume. Used when
   * checkpointStore is not supplied.
   */
  checkpointDir?: string;
  /**
   * Shared-host mode: an HTTP server this call does not own and must not
   * close, plus the one prefix its room paths live under (for example
   * "/exam-room"). Matchmaking requests under `<pathPrefix>/matchmake/...`
   * and WebSocket upgrades to `<pathPrefix>/<processId>/<roomId>` are taken
   * by this server; every other request and upgrade is left to the host's
   * own listeners. The host's request listeners must be registered before
   * this call and skip the prefixed paths. `port`/`host` do not bind here.
   */
  httpServer?: NodeHttpServer;
  /** Path prefix for the shared host (required with httpServer, refused without it). */
  pathPrefix?: string;
  /**
   * Hosted deployment: wrong-ticket failures are keyed by the last
   * x-forwarded-for entry (the front end's own) instead of the framework's
   * first-hop resolution. Defaults to local behaviour.
   */
  hosted?: boolean;
}

/** Handle to a running encounter server with its bound address. */
export interface EncounterServer {
  port: number;
  /** Bound host (127.0.0.1 unless configured otherwise). */
  host: string;
  url: string;
  /** Stable-serialized authoritative state of the latest live room. */
  getStateJSON(): string;
  /** Read-only probe stats (intent counts, selection sequence, C3 turn log) of the latest live room. */
  getProbeStats(): RoomProbeStats;
  /** C4 live conversation trace (review-safe: no sessionId, no reply text). */
  getConversationTrace(): ConversationTrace;
  /** C8 exact per-station applied pose counts (survives room dispose). */
  getStationPoseCounts(): Record<string, number>;
  /** C53 boot-time notes (a copy), e.g. a break order with no break length; empty when none. */
  getBootTrace(): string[];
  close(): Promise<void>;
}

/** Boot one encounter room on an HTTP and WebSocket transport, then listen. */
export async function createEncounterServer(
  options: EncounterServerOptions = {},
): Promise<EncounterServer> {
  // SIGN2 host gate: ticket-less entry is loopback local development only.
  // Any other address needs a real secret: OPENCLINXR_AUTH_SECRET (or the
  // authSecret option) of at least 32 characters that is not the repo's
  // local-development constant. The refusal never names a secret value.
  const host = options.host ?? "127.0.0.1";
  if (typeof host !== "string" || host.trim().length === 0) {
    throw new Error("bad-host: host must be a non-empty string");
  }
  // biome-ignore lint/complexity/useLiteralKeys: tsc noPropertyAccessFromIndexSignature mandates bracket access on process.env.
  const envSecret = process.env["OPENCLINXR_AUTH_SECRET"];
  const suppliedSecret = options.authSecret ?? envSecret;
  const ticketSecret = typeof suppliedSecret === "string" && suppliedSecret.trim().length > 0 ? suppliedSecret : null;
  const loopbackHost = host === "127.0.0.1" || host === "::1" || host === "localhost";
  const realSecret = ticketSecret !== null && ticketSecret.length >= 32 && ticketSecret !== DEFAULT_DEV_AUTH_SECRET;
  // Shared-host mode: the owner binds the server, so the loopback gate on
  // our own bind does not apply (ticket mode still follows the secret).
  const externalServer = options.httpServer ?? null;
  const pathPrefix = options.pathPrefix ?? null;
  if (externalServer !== null && pathPrefix === null) {
    throw new Error("bad-pathPrefix: pathPrefix is required with a shared httpServer");
  }
  if (externalServer === null && pathPrefix !== null) {
    throw new Error("bad-pathPrefix: pathPrefix needs a shared httpServer");
  }
  if (pathPrefix !== null && !/^\/[A-Za-z0-9][A-Za-z0-9_-]*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)*$/u.test(pathPrefix)) {
    throw new Error("bad-pathPrefix: pathPrefix must be plain path segments starting with /");
  }
  if (externalServer === null && !loopbackHost && !realSecret) {
    throw new Error(
      "refusing to start: a non-loopback xr-sync server needs OPENCLINXR_AUTH_SECRET (at least 32 characters, not the local development default)",
    );
  }
  const examRoomName = options.examRoomName ?? ENCOUNTER_ROOM_NAME;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(examRoomName)) {
    throw new Error("bad-examRoomName: examRoomName must be a short plain room name");
  }
  const ticketAuth = createRoomTicketAuth({
    secret: ticketSecret,
    examRoomName,
    hosted: options.hosted ?? false,
    ...(options.ticketNow === undefined ? {} : { nowSeconds: options.ticketNow }),
  });
  if (options.checkpointDir !== undefined && (typeof options.checkpointDir !== "string" || options.checkpointDir.trim().length === 0)) {
    throw new Error("bad-checkpointDir: checkpointDir must be a non-empty folder path");
  }
  const checkpointStore: EncounterCheckpointStore | null = options.checkpointStore
    ?? (options.checkpointDir !== undefined
      ? new FileEncounterCheckpointStore(join(options.checkpointDir, "active-encounter-checkpoints.json"))
      : null);
  // Standalone mode binds this server; shared-host mode keeps matchmaking
  // routes on a private server that never listens on the network and
  // forwards only the prefixed matchmaking requests to it.
  const httpServer = createServer();
  // C15: the session boots from the factory blueprint when given (stations,
  // timing, and labels all derive from it); inline stations/timing keep the
  // C6/C7 path. A blueprint together with either refuses boot.
  let timing = parseStationTiming(options.timing);
  let stations = parseStationIds(options.stations);
  let examBlueprint: { blueprintId: string; labels: ReadonlyMap<string, string>; breakSeconds: number; breakAfterStationIndexes: ReadonlySet<number> } | null = null;
  const bootTrace: string[] = [];
  if (options.examBlueprint !== undefined) {
    if (options.stations !== undefined) {
      throw new Error("bad-examBlueprint: examBlueprint cannot be combined with stations");
    }
    if (options.timing !== undefined) {
      throw new Error("bad-examBlueprint: examBlueprint cannot be combined with timing");
    }
    const parsed = parseExamBlueprint(options.examBlueprint);
    timing = parsed.timing;
    stations = parsed.stations;
    examBlueprint = { blueprintId: parsed.blueprintId, labels: parsed.labels, breakSeconds: parsed.breakSeconds, breakAfterStationIndexes: new Set(parsed.breakAfterStationIndexes) };
    bootTrace.push(...parsed.bootTrace);
  }
  // C16: the session casts each station from its scenario when given
  // (scenarios[i] fills the sorted slot i). Without a blueprint, or on a
  // slot-count or approval mismatch, boot refuses naming "scenarios". Live
  // servers only: on a replay server scenarios is a per-station rubric bank
  // (see the replay branch below), never a slot cast.
  const replayDir = typeof options.replayDir === "string" ? options.replayDir : null;
  let scenarioCasts: ScenarioCast[] | null = null;
  if (replayDir === null && options.scenarios !== undefined) {
    if (options.examBlueprint === undefined) {
      throw new Error("bad-scenarios: scenarios require examBlueprint");
    }
    scenarioCasts = parseScenarioCasts(options.scenarios, stations ?? []);
  }
  if (options.dialogueSeeds !== undefined && replayDir === null) {
    if (scenarioCasts === null) {
      throw new Error("bad-dialogueSeeds: dialogueSeeds require live scenarios");
    }
    scenarioCasts = applyDialogueSeeds(scenarioCasts, options.dialogueSeeds);
  }
  const noteMaxChars = parseNoteMaxChars(options.noteMaxChars);
  const traceDir = typeof options.traceDir === "string" ? options.traceDir : null;
  // Per-server room subclass: timing + traceDir + stations are bound in the
  // closure and read in onCreate via the protected hook. Every room on this
  // server shares this binding; client roomOptions.timing/.phase/.traceDir
  // /.stationId/.stationIndex are ignored, and no module cell leaks one
  // server's config into another room or server. Rotation nonces are
  // per-server single-use sets shared by reference across this server's rooms.
  const binding: StationBinding = {
    stations,
    examBlueprint,
    scenarioCasts,
    creationNonces: new Map(),
    joinNonces: new Set(),
    appliedPoseByStation: new Map(),
    rotationFaults: {
      failNext: options.rotationFaults?.failNextReservations ?? 0,
      bogusRotate: options.rotationFaults?.sendBogusRotate ?? false,
      failNextCreate: options.rotationFaults?.failNextStationCreate ?? 0,
    },
  };
  class ConfiguredEncounterRoom extends EncounterRoom {
    protected override stationTiming = timing;
    protected override speechRecognizer: SpeechRecognizer | null = options.speechRecognizer ?? null;
    protected override stationTraceDir = traceDir;
    protected override stationNoteMaxChars = noteMaxChars;
    protected override stationBinding: StationBinding = binding;
    protected override encounterCheckpointStore = checkpointStore;

    // SIGN2: the ticket-mode static gate (runs at matchmaking, before a seat
    // is reserved). Ticket-less servers return true here; the
    // room's own refusals are in onJoin. The verified claims ride the seat
    // reservation as the client's auth data; rotations carry them onward.
    static override async onAuth(token: string, joinOptions: unknown, context: AuthContext): Promise<unknown> {
      if (ticketAuth.secret === null) {
        return true;
      }
      return authenticateRoomTicket(ticketAuth, token, joinOptions, "live", roomTicketFailureKey(context, ticketAuth.hosted));
    }
  }
  const transport = new WebSocketTransport({ server: httpServer, maxPayload: 1024 * 1024 });
  const server = new Server({
    // dev-server.ts owns SIGTERM/SIGINT. Prevent each in-process server
    // instance from registering another set of process signal listeners.
    gracefullyShutdown: false,
    ...(externalServer !== null ? { greet: false } : {}),
    transport,
  });
  // Colyseus has a process-wide matchmaker. Register both room classes on
  // this server so their tickets, reservations and shutdown share one owner.
  const attached = externalServer !== null && replayDir === null && traceDir !== null && ticketSecret !== null;
  if (replayDir === null) {
    server.define(ENCOUNTER_ROOM_NAME, ConfiguredEncounterRoom);
  }
  const directory = replayDir ?? (attached ? traceDir : null);
  if (directory !== null) {
    const stepMs = parseReplayStepMs(options.replayStepMs);
    const scoreDir = parseScoreDir(attached ? resolve(directory) + ".scores" : options.scoreDir);
    // C14: the score packet lives beside the replay dir, never equal to or inside it.
    assertScoreDirOutsideReplayDir(directory, scoreDir);
    // C20: a replay server with a scenarios bank scores each station against
    // its own scenario rubric; scenarios together with a server-wide
    // reviewRubric refuses boot (the message names both).
    if (options.scenarios !== undefined && options.reviewRubric !== undefined) {
      throw new Error("bad-replay-config: scenarios (per-station rubric bank) cannot be combined with reviewRubric (server-wide rubric)");
    }
    const scenarioRubrics = options.scenarios !== undefined ? (attached ? usableScenarioRubrics(options.scenarios) : parseScenarioRubricBank(options.scenarios)) : null;
    // C31: a replay server with dialogueSeeds recomputes each replayed turn's
    // caption from the scenarios + seed bank (live-room inputs, never the
    // trace). A recorded replyId that resolves to nothing refuses its station.
    let captions: ReplayCaptionBank | null = null;
    if (options.dialogueSeeds !== undefined) {
      if (options.scenarios === undefined) {
        throw new Error("bad-dialogueSeeds: dialogueSeeds on a replay server require scenarios");
      }
      captions = createReplayCaptionBank(options.scenarios, options.dialogueSeeds);
    }
    const rubrics = scenarioRubrics !== null ? { rubric: null, scenarioRubrics } : { rubric: parseReviewRubric(options.reviewRubric) };
    const load = (): StationReplayBinding => {
      let replay: LoadedStationReplay | null = null;
      let loadError: string | null = null;
      try {
        replay = loadStationReplayDir(directory);
      } catch (error) {
        loadError = error instanceof Error ? error.message : String(error);
      }
      if (attached && !replay?.complete) {
        loadError = loadError && !loadError.startsWith("replay-no-index:")
          ? "replay-bad-index: the exam recording is invalid"
          : "exam-unfinished: no completed exam is available for review";
      }
      if (captions !== null && replay !== null) {
        for (const [stationId, station] of [...replay.stations]) {
          const bad = firstUnresolvedReply(captions, station);
          if (bad !== null) {
            replay.stations.delete(stationId);
            replay.failures.set(stationId, `replay-unresolved-reply: ${bad.slice(0, 64)}`);
          }
        }
      }

      // The API keeps one score folder per recording, so a later exam never shows or changes an earlier one's.
      const ownScores = attached && scoreDir !== null && replay !== null ? join(scoreDir, replay.recordingId) : scoreDir;
      return { replay, loadError, stepMs, replayDir: directory, stationFailures: replay?.failures ?? new Map(), score: { ...rubrics, scoreDir: ownScores }, captions };
    };
    // A newer exam can replace the recording while a review is open; that review keeps the one it opened.
    const opened = new Map<string, StationReplayBinding>();
    const open = (recordingId: string): StationReplayBinding => {
      const known = opened.get(recordingId);
      if (known !== undefined) return known;
      const newest = load();
      const id = newest.loadError === null ? newest.replay?.recordingId : undefined;
      if (id !== undefined) opened.set(id, newest);
      return newest;
    };
    // Standalone replay keeps its boot snapshot. The API starts before the
    // index exists, so each locked review room takes its snapshot on create.
    const name = attached ? REVIEW_ROOM_NAME : ENCOUNTER_ROOM_NAME;
    server.define(name, createStationReplayRoomClass(attached ? open : load(), ticketAuth, name));
  }
  // Shared-host forwarding: only matchmaking under the prefix is handed to
  // the private server (prefix stripped); the host's own listeners keep
  // every other route, including API routes under the same prefix.
  const forwardRoomMatchmake = (request: IncomingMessage, response: ServerResponse): void => {
    if (externalServer === null || pathPrefix === null || !isRoomMatchmakePath(request.url, pathPrefix)) {
      return;
    }
    const url = request.url ?? "/";
    const queryAt = url.indexOf("?");
    const pathname = queryAt >= 0 ? url.slice(0, queryAt) : url;
    const query = queryAt >= 0 ? url.slice(queryAt) : "";
    const route = pathname.slice(pathPrefix.length);
    const review = /^\/review\/matchmake\/(joinOrCreate|create|join)\/encounter$/u.exec(route);
    request.url = review
      ? `/matchmake/${review[1]}/${REVIEW_ROOM_NAME}${query}`
      : `${route}${query}`;
    httpServer.emit("request", request, response);
  };
  if (externalServer !== null && pathPrefix !== null) {
    await server.serverless();
    transport.attachToServer(externalServer, {
      filter: (request) => isRoomWebSocketUpgrade(request.url, pathPrefix),
    });
    externalServer.on("request", forwardRoomMatchmake);
  }
  const removeRoomForwarder = (): void => {
    if (externalServer !== null) {
      externalServer.removeListener("request", forwardRoomMatchmake);
    }
  };

  // Loopback by default: a wildcard bind lets another process take
  // 127.0.0.1:<port> on macOS and answer this server's clients. A configured
  // host is bound as given (the SIGN2 gate above refuses a non-loopback
  // host without a real ticket secret).
  if (externalServer === null) {
    await server.listen(options.port ?? 0, host);
  }
  const boundServer = externalServer ?? httpServer;
  const address = boundServer.address() as AddressInfo | null;
  const port = address?.port ?? options.port ?? 0;
  const boundHost = typeof address?.address === "string" && address.address.length > 0 ? address.address : host;
  const urlHost = boundHost === "0.0.0.0" || boundHost === "::" ? "127.0.0.1" : boundHost;
  const roomUrl = `ws://${urlHost}:${port}${pathPrefix ?? ""}`;

  // C11: on a replay-only server there is no live room by construction (the
  // replay rooms hold no live state). Name the replay server in the error so
  // operators stop looking for a live encounter room that can never exist.
  // The check ignores getLatestRoom: a stale live room from an earlier server
  // in the same process must not leak into a replay handle.
  if (replayDir !== null) {
    const replayError = "no live encounter room: this is a replay server (join a replayStationId room to review)";
    return {
      port,
      host,
      url: roomUrl,
      getStateJSON(): string {
        throw new Error(replayError);
      },
      getProbeStats(): RoomProbeStats {
        throw new Error(replayError);
      },
      getConversationTrace(): ConversationTrace {
        throw new Error(replayError);
      },
      getStationPoseCounts(): Record<string, number> {
        return {};
      },
      getBootTrace(): string[] {
        return [...bootTrace];
      },
      async close(): Promise<void> {
        removeRoomForwarder();
        await server.gracefullyShutdown(false);
      },
    };
  }

  return {
    port,
    host,
    url: roomUrl,
    getStateJSON(): string {
      const room = getLatestRoom();
      if (!room?.state) {
        throw new Error("no live encounter room");
      }
      return JSON.stringify(snapshotState(room.state));
    },
    getProbeStats(): RoomProbeStats {
      const room = getLatestRoom();
      if (!room) {
        throw new Error("no live encounter room");
      }
      return room.getProbeStats();
    },
    getConversationTrace(): ConversationTrace {
      const room = getLatestRoom();
      if (!room) {
        throw new Error("no live encounter room");
      }
      return room.getConversationTrace();
    },
    getStationPoseCounts(): Record<string, number> {
      return Object.fromEntries(binding.appliedPoseByStation);
    },
    getBootTrace(): string[] {
      return [...bootTrace];
    },
    async close(): Promise<void> {
      // Flush the trace file before shutdown (same content the room writes on
      // dispose; covers rooms that have not disposed yet).
      const room = getLatestRoom();
      room?.flushConversationTrace();
      await room?.flushCheckpoint();
      removeRoomForwarder();
      await server.gracefullyShutdown(false);
      await checkpointStore?.flush?.();
    },
  };
}

function pathnameOf(url: string | undefined): string {
  try {
    return new URL(url ?? "/", "http://localhost").pathname;
  } catch {
    return "/";
  }
}

const REVIEW_ROOM_NAME = "encounter_review";

/** Matchmaking lives at `<prefix>/matchmake/<method>/<roomName>`; nothing else under the prefix is the room's. */
export function isRoomMatchmakePath(url: string | undefined, pathPrefix: string): boolean {
  const path = pathnameOf(url);
  return path.startsWith(`${pathPrefix}/matchmake/`) || path.startsWith(`${pathPrefix}/review/matchmake/`);
}

/** The SDK joins at `<prefix>/<processId>/<roomId>`; other upgrades stay with the host. */
function isRoomWebSocketUpgrade(url: string | undefined, pathPrefix: string): boolean {
  const path = pathnameOf(url);
  if (!path.startsWith(pathPrefix)) return false;
  const rest = path.slice(pathPrefix.length);
  return /^\/(?:review\/)?[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/u.test(rest);
}
