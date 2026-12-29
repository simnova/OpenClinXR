/**
 * C25: the production shell joins the xr-sync encounter room.
 *
 * Behind ?encounterSync=ws://host:port the shell connects through this thin
 * client (Colyseus SDK only, no IWSDK). The server owns the actor's turn; each
 * server turn (replyId, caption, emotion) becomes an ActorTurnPlan payload the
 * shell's existing actor-turn consumer reads. The shell supplies the player.
 * Lives in the package because apps/ui-xr is under a shrink-only line budget.
 */
import { type ActorVoice, createActorVoice, type SpokenTurnRecord, type VoiceEngine, type VoiceSink, type VoiceSlot } from "@xr-sync-client-lib/actor-voice";
import { createBrowserVoiceParts } from "./actor-voice-browser.js";
import { type GazeView, gazedActorId, pickAddressedActor, vocativeActorId } from "@xr-sync-client-lib/addressed-actor";
import { createLobbyPicker, type LobbyEvidence } from "./encounter-lobby.js";
import { mountRoomPanel, type RoomPanel } from "./encounter-room-panel.js";
import { createBreakAnnouncer, createPhaseAnnouncer, createStationAnnouncer, createTopicMenuAnnouncer, encounterSyncUrl } from "./encounter-sync-flags.js";
import { connect, type EncounterSnapshot, type IntentKind, type SyncConnection } from "./index.js";
import { EXAM_ROOM_AUTH_REFUSED_LINE, type ConnectOptions } from "./options.js";
import { armInteriorLatchReady } from "./scene-ready-latch.js";
import { mountSpeechCapture, type SpeechEvidence, type SpeechRecorder, type XrSessionLike } from "./speech-capture.js";
import { createBrowserSpeechRecorder } from "./speech-recorder-browser.js";

export { encounterSyncUrl };
const SPEECH_LOW_CONFIDENCE = "speech_low_confidence";

/** One server-authoritative actor turn, as seen on the speaking edge. */
export interface SyncedActorTurn {
  turnId: number;
  actorId: string;
  replyId: string;
  caption: string;
  emotion: string;
  intake: string;
  retries: number;
}
const DIALOGUE_EMOTIONS: ReadonlySet<string> = new Set(["anxious", "concerned", "reassured", "neutral"]);

/** Stateful detector: one turn per (actor, turnId) when the actor is speaking; turnId restarts per station room. */
export function createActorTurnDetector(): (snapshot: EncounterSnapshot) => SyncedActorTurn[] {
  const emitted = new Map<string, number>();
  let station: string | undefined;
  return (snapshot) => {
    if (snapshot.stationId !== station) {
      station = snapshot.stationId;
      emitted.clear();
    }
    const turns: SyncedActorTurn[] = [];
    // The SDK replays a snapshot before the first patch has populated the actor map.
    for (const [actorId, actor] of Object.entries(snapshot.actors ?? {})) {
      if (!actor.speaking || emitted.get(actorId) === snapshot.turnId) continue;
      emitted.set(actorId, snapshot.turnId);
      const turn = { turnId: snapshot.turnId, actorId, replyId: actor.replyId, caption: actor.caption ?? "", emotion: actor.emotion } as SyncedActorTurn;
      if (actor.intake === undefined && actor.retries === undefined) {
        Object.defineProperties(turn, {
          intake: { value: "", enumerable: false },
          retries: { value: 0, enumerable: false },
        });
      } else {
        turn.intake = actor.intake ?? "";
        turn.retries = actor.retries ?? 0;
      }
      turns.push(turn);
    }
    return turns;
  };
}

/** liveActorTurnFromPayload input for one synced turn: caption = spokenText, face = dialogueEmotionTo. */
export function syncedTurnPayload(turn: SyncedActorTurn, stationId: string): Record<string, unknown> {
  return {
    actorTurnPlan: {
      planId: `xr-sync:${stationId}:${turn.actorId}:${turn.replyId}`,
      turnId: String(turn.turnId),
      actorId: turn.actorId,
      spokenText: turn.caption,
      spokenTextForTts: turn.caption,
      dialogueEmotionTo: DIALOGUE_EMOTIONS.has(turn.emotion) ? turn.emotion : "neutral",
      prosody: { droppedTags: [] },
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
    },
  };
}

/** One learner trace action sent as intents; statuses hold the result of each intent actually sent. */
interface SentTraceAction {
  actorId: string;
  topicTag: string;
  statuses: string[];
}

/** One learner free-text utterance sent as intents; statuses hold the result of each intent actually sent. Never the text. */
export interface SentUtterance {
  actorId: string;
  chars: number;
  statuses: string[];
}

/** One learner speech utterance sent as intents; statuses hold the result of each intent actually sent. Never the text. */
export interface SentSpeech {
  actorId: string;
  chars: number;
  confidence: number;
  statuses: string[];
}

/** Send intent steps in order, stopping at the first non-ack; never throws. */
async function sendIntentSteps(
  sendIntent: SyncConnection["sendIntent"],
  statuses: string[],
  steps: Array<[IntentKind, Record<string, string | number>]>,
  onTransportFailure?: (kind: IntentKind, error: unknown) => void,
): Promise<void> {
  for (const [kind, payload] of steps) {
    try {
      const result = await sendIntent(kind, payload);
      statuses.push(result.status);
      if (result.status !== "ack") return;
    } catch (error) {
      statuses.push("error");
      onTransportFailure?.(kind, error);
      return;
    }
  }
}

/**
 * C26: a learner trace action (topic selection) as the three intents the room reads:
 * select-actor, utterance-start, utterance-end{topicTag}. Stops at the first non-ack; never throws.
 */
async function sendTraceActionIntents(
  sendIntent: SyncConnection["sendIntent"],
  log: SentTraceAction[],
  actorId: string | undefined,
  topicTag: string,
  onTransportFailure?: (kind: IntentKind, error: unknown) => void,
): Promise<void> {
  if (actorId === undefined || actorId === "") return;
  const entry: SentTraceAction = { actorId, topicTag, statuses: [] };
  log.push(entry);
  await sendIntentSteps(sendIntent, entry.statuses, [["select-actor", { actorId }], ["utterance-start", {}], ["utterance-end", { topicTag }]], onTransportFailure);
}

/** C27: a learner free-text utterance as select-actor, utterance-start, utterance-end{text}. Never throws. */
async function sendUtteranceIntents(
  sendIntent: SyncConnection["sendIntent"],
  log: SentUtterance[],
  actorId: string | undefined,
  text: string,
  onTransportFailure?: (kind: IntentKind, error: unknown) => void,
): Promise<void> {
  if (actorId === undefined || actorId === "") return;
  const trimmed = text.trim();
  // The room rejects text over 500 chars after utterance-start opened the turn, which would wedge later sends.
  if (trimmed === "" || trimmed.length > 500) return;
  const entry: SentUtterance = { actorId, chars: trimmed.length, statuses: [] };
  log.push(entry);
  await sendIntentSteps(sendIntent, entry.statuses, [["select-actor", { actorId }], ["utterance-start", {}], ["utterance-end", { text: trimmed }]], onTransportFailure);
}

/** C29: a recognized speech utterance as select-actor, utterance-start, utterance-end{text, modality, confidence}. Never throws. */
export async function sendSpeechIntents(
  sendIntent: SyncConnection["sendIntent"],
  log: SentSpeech[],
  actorId: string | undefined,
  text: string,
  confidence: number,
  onTransportFailure?: (kind: IntentKind, error: unknown) => void,
): Promise<void> {
  if (actorId === undefined || actorId === "") return;
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > 500) return;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return;
  const entry: SentSpeech = { actorId, chars: trimmed.length, confidence, statuses: [] };
  log.push(entry);
  await sendIntentSteps(sendIntent, entry.statuses, [["select-actor", { actorId }], ["utterance-start", {}], ["utterance-end", { text: trimmed, modality: "speech", confidence }]], onTransportFailure);
}

export interface EncounterSyncHandle {
  readonly sessionId: string;
  /** Learner trace-action sends, in order. */
  readonly intents: readonly SentTraceAction[];
  sendTraceAction(actorId: string | undefined, topicTag: string): Promise<void>;
  /** C27 learner free-text sends, in order (lengths and statuses, never text). */
  readonly utterances: readonly SentUtterance[];
  sendUtterance(actorId: string | undefined, text: string): Promise<void>;
  /** C29 learner speech sends, in order (lengths, confidence and statuses, never text). */
  readonly speechUtterances: readonly SentSpeech[];
  sendSpeech(actorId: string | undefined, text: string, confidence: number): Promise<void>;
  /** Every turn forwarded to onTurn, in order. */
  readonly turns: readonly SyncedActorTurn[];
  sendIntent: SyncConnection["sendIntent"];
  sendReady(): void;
  leave(): Promise<void>;
}

/** Ticket purpose the shell may ask for: a live learner seat, or faculty review (replay/lobby). */
type ExamRoomTicketPurpose = "learner" | "review";

/** The room name a ticket is minted for. Shared by every station, replay and lobby room on one server, so a station move needs no new sign-in. */
const DEFAULT_EXAM_ROOM_NAME = "encounter";

export interface JoinEncounterRoomOptions {
  url: string;
  actorIds: readonly string[];
  replayStation?: string;
  reviewLobby?: boolean;
  /** Fetches a fresh ticket (purpose learner, or review for replay/lobby) from the signed-in API. Unset joins without a ticket (ticket-less loopback servers). */
  getExamRoomTicket?: (request: { purpose: ExamRoomTicketPurpose; room: string }) => Promise<string | undefined>;
  /** Room name tickets are minted for; defaults to the shared encounter room name above. */
  examRoomName?: string;
  onSnapshot?(snapshot: EncounterSnapshot): void;
  /** Room-lifecycle connection transitions from the connection, forwarded as they arrive. */
  onConnectionState?(state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere"): void;
  onTurn(turn: SyncedActorTurn, stationId: string): void;
  onRefusal?(kind: string, reason: string): void;
  connectFn?: (url: string, options?: ConnectOptions) => Promise<SyncConnection>;
}

/** Join the room and forward each detected actor turn to onTurn. */
export async function joinEncounterRoom(options: JoinEncounterRoomOptions): Promise<EncounterSyncHandle> {
  const connectFn = options.connectFn ?? connect;
  const roomOptions = options.reviewLobby === true
    ? { reviewLobby: true }
    : { actors: [...options.actorIds], ...(options.replayStation === undefined ? {} : { replayStationId: options.replayStation }) };
  const getExamRoomTicket = options.getExamRoomTicket;
  const ticketPurpose: ExamRoomTicketPurpose = options.reviewLobby === true || options.replayStation !== undefined ? "review" : "learner";
  const ticketRoom = options.examRoomName ?? DEFAULT_EXAM_ROOM_NAME;
  const connectOptions: ConnectOptions = {
    roomOptions,
    ...(getExamRoomTicket === undefined ? {} : { getTicket: () => getExamRoomTicket({ purpose: ticketPurpose, room: ticketRoom }) }),
  };
  const connection = options.connectFn === undefined
    ? await connect(options.url, connectOptions, true)
    : await connectFn(options.url, connectOptions);
  const detect = createActorTurnDetector();
  const turns: SyncedActorTurn[] = [];
  connection.onConnectionState?.((state) => options.onConnectionState?.(state));
  connection.onState((snapshot) => {
    options.onSnapshot?.(snapshot);
    for (const turn of detect(snapshot)) {
      turns.push(turn);
      options.onTurn(turn, snapshot.stationId ?? "");
    }
  });
  const intents: SentTraceAction[] = [];
  const utterances: SentUtterance[] = [];
  const speechUtterances: SentSpeech[] = [];
  let queue: Promise<void> = Promise.resolve();
  const sendObserved: SyncConnection["sendIntent"] = async (kind, payload) => {
    const result = await connection.sendIntent(kind, payload);
    if (result.status === "reject") options.onRefusal?.(kind, result.reason);
    return result;
  };
  const reportTransportFailure = (kind: IntentKind, error: unknown): void => {
    options.onRefusal?.(kind, error instanceof Error ? error.message : String(error));
  };
  return {
    sessionId: connection.sessionId,
    intents,
    // One trace action at a time: a second click waits for the first one's three intents.
    sendTraceAction: (actorId, topicTag) => (queue = queue.then(() => sendTraceActionIntents((kind, payload) => sendObserved(kind, payload), intents, actorId, topicTag, reportTransportFailure))),
    utterances,
    // Same queue as trace actions: text waits for the open action's three intents and vice versa.
    sendUtterance: (actorId, text) => (queue = queue.then(() => sendUtteranceIntents((kind, payload) => sendObserved(kind, payload), utterances, actorId, text, reportTransportFailure))),
    speechUtterances,
    sendSpeech: (actorId, text, confidence) => (queue = queue.then(() => sendSpeechIntents((kind, payload) => sendObserved(kind, payload), speechUtterances, actorId, text, confidence, reportTransportFailure))),
    turns,
    sendIntent: (kind: IntentKind, payload) => sendObserved(kind, payload),
    sendReady: () => connection.sendReady(),
    leave: () => connection.leave(),
  };
}

/** One played turn as published on window.__openClinXrEncounterSync. */
export interface PlayedSyncedTurn extends SyncedActorTurn {
  stationId: string;
  /** Emotion read back from the registered plan (plan.dialogueEmotionTo). */
  faceEmotion: string;
  /** Caption read back from the registered plan (plan.spokenText). */
  planCaption: string;
  playedAtMs: number;
  /** False when the server turn carried no caption (an uncast fallback reply): recorded, not played. */
  spoken: boolean;
}

/** Window evidence for the host and Quest harnesses. */
export interface EncounterSyncEvidence {
  url: string;
  state: "joining" | "joined" | "failed";
  sessionId: string;
  error: string;
  turns: PlayedSyncedTurn[];
  sendIntent?: SyncConnection["sendIntent"];
  /** C26: learner trace actions sent to the room, with per-intent statuses. */
  intents?: readonly SentTraceAction[];
  sendTraceAction?: EncounterSyncHandle["sendTraceAction"];
  /** C27: learner free-text sends, with text lengths and per-intent statuses (never the text). */
  utterances?: readonly SentUtterance[];
  sendUtterance?: EncounterSyncHandle["sendUtterance"];
  /** C29: learner speech sends, with text lengths, confidence and per-intent statuses (never the text). */
  speechUtterances?: readonly SentSpeech[];
  sendSpeech?: EncounterSyncHandle["sendSpeech"];
  /** C28: the actor the learner's view names right now (the first thing the typed-text box addresses). */
  gazedActorId?: () => string | undefined;
  /** C31: the replayed station id when joined from ?encounterReplayStation= (a replay room rejects every intent). */
  replayStation?: string;
  /** C30 on-device actor-voice evidence and user-gesture audio unlock. */
  voice?: { records: readonly SpokenTurnRecord[]; unlock(): Promise<void>; stop(): boolean; mouth(actorId: string): number; mouthTargets(actorId: string): Record<string, number>; audioState(): string; error?: string };
  /** C30 low-confidence actor turns that asked the learner to repeat. */
  repeatPrompts?: Array<{ actorId: string; turnId: number; retries: number }>;
  /** C32 review-lobby station list and select-station outcomes. */
  lobby?: LobbyEvidence;
  /** C33 learner speech captures (counts and statuses, never text or audio). */
  speech?: SpeechEvidence;
}

/** Structural input/button surface for the learner free-text box (no DOM lib in this package). */
export interface UtteranceBoxElement {
  id: string;
  value?: string;
  textContent: string | null;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  hidden?: boolean;
  appendChild(child: UtteranceBoxElement): unknown;
  style?: { background?: string };
  setAttribute?(name: string, value: string): void;
  addEventListener(type: string, listener: (event: { key?: string; isComposing?: boolean; shiftKey?: boolean; preventDefault?: () => void; stopPropagation?: () => void }) => void): void;
}

/** DOM mount point for the learner free-text box. */
export interface UtteranceBoxDeps {
  doc: { createElement(tag: string): UtteranceBoxElement };
  parent: UtteranceBoxElement; replayAnchor?: UtteranceBoxElement;
}

export interface StartEncounterSyncDeps {
  search: string; onReplay?(): void; // C48: fires once when the shell joined a replay (?encounterReplayStation=)
  onStation?(index: number, count: number): void; // C50: the server's station position (0-based index, rotation length); fires on the first snapshot and whenever (index, count) changes; never for stationCount 0, replay or lobby rooms
  onBreak?(remainingS: number | null): void; // C53: the server's break countdown (whole seconds) while the room is in phase "break", then null once when it ends; never for replay or lobby rooms
  onPhase?(phase: string, remainingS: number): void; // C55': the server phase and whole-second countdown; fires on the first snapshot and whenever either changes; never for replay or lobby rooms
  onTopicMenu?(menu: NonNullable<EncounterSnapshot["topicMenu"]>): void; // B'': the station's topic menu; fires on the first snapshot carrying one and whenever the asked set changes; never for replay or lobby rooms
  onConnectionState?(state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere"): void; // forwarded room-lifecycle transitions (disconnected / reconnecting / connected), including replay and lobby rooms
  actorIds(): string[];
  /** Plays one registered turn: the shell's triggerHumanoidDialogue with plan-sourced emotion. */
  play(actorId: string, caption: string, faceEmotion: string): void;
  /** Learner speech started (hold-to-speak squeeze/press): the shell stops the patient's turn audio/mouth/gaze at once. */
  onLearnerSpeechStart?(): void;
  /** The server ended this actor's turn as interrupted (another headset's learner spoke): the shell ends the speech exactly as a normal turn end (mouth rest, gaze released). */
  onActorTurnInterrupted?(actorId: string): void;
  register(payload: Record<string, unknown>, tag: string): { caption: string; faceEmotion: string } | undefined;
  publish(evidence: EncounterSyncEvidence): void;
  nowMs(): number;
  connectFn?: JoinEncounterRoomOptions["connectFn"];
  /** Fetches a fresh exam-room ticket before joining (see JoinEncounterRoomOptions). */
  getExamRoomTicket?: JoinEncounterRoomOptions["getExamRoomTicket"];
  /** Room name tickets are minted for; defaults to the shared encounter room name. */
  examRoomName?: string;
  /** C28: the learner's eye, view axis and the cast's head positions right now; the typed-text box addresses the actor in view first. */
  gazeView?(): GazeView | undefined;
  /** Spoken words that address each cast actor (addressTermsForRole); enables vocative routing ("Nurse, ..."). */
  actorAddressTerms?(): ReadonlyArray<{ actorId: string; terms: readonly string[] }>;
  /** C27 learner free-text box mount; unset mounts nothing. */
  utteranceBox?: UtteranceBoxDeps;
  noteText?(): string; // C41 the shell's patient-note text; unset mounts no note control.
  /** C33 learner speech capture; unset mounts no hold-to-speak button. */
  speech?: { recorder?: SpeechRecorder; xrSession?: () => XrSessionLike | null | undefined; inject?: boolean };
  /** C30 on-device actor voice wired to the shell's existing speech slot. */
  voice?: {
    assetBase: string;
    slotFor(actorId: string): VoiceSlot | undefined;
    voiceFor(actorId: string): string | undefined;
    engine?: VoiceEngine;
    sink?: VoiceSink;
  };
}

/** Join when ?encounterSync= is present; resolves after the join settles. No-op (null) without the flag. */
export async function startEncounterSyncFromUrl(deps: StartEncounterSyncDeps): Promise<EncounterSyncHandle | null> {
  const flag = encounterSyncUrl(deps.search);
  if (flag === null) return null;
  const isReplayRoom = flag.replayStation !== undefined; if (isReplayRoom) deps.onReplay?.();
  const isLobby = flag.reviewLobby === true;
  const announceStation = deps.onStation !== undefined && !isReplayRoom && !isLobby ? createStationAnnouncer(deps.onStation) : undefined;
  const announceBreak = deps.onBreak !== undefined && !isReplayRoom && !isLobby ? createBreakAnnouncer(deps.onBreak) : undefined;
  const announcePhase = deps.onPhase !== undefined && !isReplayRoom && !isLobby ? createPhaseAnnouncer(deps.onPhase) : undefined;
  const announceTopicMenu = deps.onTopicMenu !== undefined && !isReplayRoom && !isLobby ? createTopicMenuAnnouncer(deps.onTopicMenu) : undefined;
  const evidence: EncounterSyncEvidence = { url: flag.url, state: "joining", sessionId: "", error: "", turns: [] };
  if (flag.replayStation !== undefined) evidence.replayStation = flag.replayStation;
  let sendSelect: (stationId: string) => Promise<{ status: string; reason?: string }> = () =>
    Promise.resolve({ status: "error", reason: "not-joined" });
  let sendReturn: () => Promise<{ status: string; reason?: string }> = () =>
    Promise.resolve({ status: "error", reason: "not-joined" });
  const picker = isLobby && deps.utteranceBox !== undefined
    ? createLobbyPicker({ box: deps.utteranceBox, select: (stationId) => sendSelect(stationId), returnToLobby: () => sendReturn() })
    : undefined;
  if (picker !== undefined) evidence.lobby = picker.evidence;
  let voice: ActorVoice | undefined;
  if (deps.voice !== undefined) {
    try {
      const parts = deps.voice.engine !== undefined && deps.voice.sink !== undefined
        ? undefined
        : createBrowserVoiceParts({ assetBase: deps.voice.assetBase });
      const engine = deps.voice.engine ?? parts?.engine;
      const sink = deps.voice.sink ?? parts?.sink;
      if (engine === undefined || sink === undefined) throw new Error("actor voice engine and sink are required");
      voice = createActorVoice({
        engine,
        sink,
        slotFor: deps.voice.slotFor,
        voiceFor: deps.voice.voiceFor,
        nowMs: deps.nowMs,
      });
      evidence.voice = { records: voice.records, unlock: parts?.unlock ?? (async () => undefined), stop: () => voice?.stop() ?? false, mouth: (actorId) => voice?.mouth(actorId) ?? 0, mouthTargets: (actorId) => voice?.mouthTargets(actorId) ?? {}, audioState: parts?.audioState ?? (() => "injected") };
    } catch (error) {
      evidence.voice = { records: [], unlock: async () => undefined, stop: () => false, mouth: () => 0, mouthTargets: () => ({}), audioState: () => "none", error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (deps.utteranceBox !== undefined && !isReplayRoom && !isLobby) evidence.repeatPrompts = [];
  deps.publish(evidence);
  /** The cast actor the text addresses by role word, if exactly one; only cast ids count. */
  const vocativeNow = (text: string): string | undefined => {
    const actor = deps.actorAddressTerms === undefined ? undefined : vocativeActorId(text, deps.actorAddressTerms());
    return actor !== undefined && deps.actorIds().includes(actor) ? actor : undefined;
  };
  const gazedNow = (): string | undefined => {
    const view = deps.gazeView?.();
    return view === undefined ? undefined : gazedActorId(view.eye, view.forward, view.actors);
  };
  let lastSpokeActorId: string | undefined;
  let lastAddressedActorId: string | undefined;
  const speakingTurns = new Map<string, number>();
  const interruptedTurns = new Set<number>();
  let speakingStation: string | undefined;
  let arrived = false;
  let repeatPrompt: UtteranceBoxElement | undefined;
  let speechEvidence: SpeechEvidence | undefined;
  let serverSpeechSeen: boolean | undefined;
  let roomPanel: RoomPanel | undefined;
  let lastSnapshot: EncounterSnapshot | undefined;
  try {
    const handle = await joinEncounterRoom({
      url: flag.url,
      actorIds: deps.actorIds(),
      ...(flag.replayStation === undefined ? {} : { replayStation: flag.replayStation }),
      reviewLobby: isLobby,
      ...(deps.getExamRoomTicket === undefined ? {} : { getExamRoomTicket: deps.getExamRoomTicket }),
      ...(deps.examRoomName === undefined ? {} : { examRoomName: deps.examRoomName }),
      onSnapshot: (snapshot) => {
        lastSnapshot = snapshot;
        const fireInterrupted = (actorId: string, turnId: number): void => {
          if (interruptedTurns.has(turnId)) return;
          interruptedTurns.add(turnId);
          voice?.stop();
          deps.onActorTurnInterrupted?.(actorId);
        };
        const cutTurnId = snapshot.lastInterruptedTurnId ?? 0;
        if (!arrived || snapshot.stationId !== speakingStation) {
          arrived = true;
          speakingStation = snapshot.stationId;
          speakingTurns.clear();
          interruptedTurns.clear();
          // Cut before this headset arrived in the station: nothing here to stop.
          if (cutTurnId > 0) interruptedTurns.add(cutTurnId);
        }
        if (cutTurnId > 0 && !interruptedTurns.has(cutTurnId)) {
          let cutActor = lastSpokeActorId;
          for (const [actorId, turnId] of speakingTurns) if (turnId === cutTurnId) cutActor = actorId;
          if (cutActor !== undefined) fireInterrupted(cutActor, cutTurnId);
        }
        for (const [actorId, actor] of Object.entries(snapshot.actors ?? {})) {
          if (actor.speaking) speakingTurns.set(actorId, snapshot.turnId);
          else {
            const wasTurnId = speakingTurns.get(actorId);
            speakingTurns.delete(actorId);
            if (wasTurnId !== undefined && snapshot.turnOwner === "learner") fireInterrupted(actorId, wasTurnId);
          }
        }
        announceStation?.(snapshot); announceBreak?.(snapshot); announcePhase?.(snapshot); announceTopicMenu?.(snapshot); roomPanel?.render(snapshot); picker?.render(snapshot); serverSpeechSeen = snapshot.speechAvailable; speechEvidence?.setServerSpeech(serverSpeechSeen);
      },
      ...(deps.connectFn === undefined ? {} : { connectFn: deps.connectFn }),
      ...(deps.onConnectionState === undefined ? {} : { onConnectionState: deps.onConnectionState }),
      onRefusal: (kind, reason) => roomPanel?.refuse(reason, kind),
      onTurn: (turn, stationId) => {
        lastSpokeActorId = turn.actorId;
        if (turn.intake === SPEECH_LOW_CONFIDENCE) {
          if (repeatPrompt !== undefined) repeatPrompt.textContent = turn.retries === 1 ? "Please repeat that." : `Please repeat that. (attempt ${turn.retries})`;
          evidence.repeatPrompts?.push({ actorId: turn.actorId, turnId: turn.turnId, retries: turn.retries });
        } else if (repeatPrompt !== undefined) {
          repeatPrompt.textContent = "";
        }
        const registered = deps.register(syncedTurnPayload(turn, stationId), `xr-sync:${turn.turnId}:${turn.actorId}`);
        if (registered === undefined) return;
        const spoken = registered.caption !== "";
        if (spoken) {
          deps.play(turn.actorId, registered.caption, registered.faceEmotion);
          void voice?.speakTurn({ actorId: turn.actorId, caption: registered.caption, turnKey: `${turn.turnId}:${turn.actorId}` });
        }
        evidence.turns.push({ ...turn, stationId, faceEmotion: registered.faceEmotion, planCaption: registered.caption, playedAtMs: deps.nowMs(), spoken });
      },
    });
    evidence.state = "joined";
    evidence.sessionId = handle.sessionId;
    evidence.sendIntent = handle.sendIntent;
    evidence.intents = handle.intents;
    evidence.sendTraceAction = handle.sendTraceAction;
    evidence.utterances = handle.utterances;
    evidence.sendUtterance = handle.sendUtterance;
    evidence.speechUtterances = handle.speechUtterances;
    evidence.sendSpeech = (actorId, text, confidence) => handle.sendSpeech(actorId, text, confidence);
    evidence.gazedActorId = gazedNow;
    if (!isReplayRoom && !isLobby) armInteriorLatchReady(handle);
    sendSelect = (stationId) => handle.sendIntent("select-station", { stationId });
    sendReturn = () => handle.sendIntent("return-to-lobby", {});
    if (deps.utteranceBox !== undefined && isReplayRoom) { roomPanel = mountRoomPanel(deps.utteranceBox, () => undefined, undefined, true, deps.nowMs); if (lastSnapshot !== undefined) roomPanel.render(lastSnapshot); }
    if (deps.utteranceBox !== undefined && !isReplayRoom && !isLobby) {
      roomPanel = mountRoomPanel(deps.utteranceBox, (tag) => { const actorId = pickAddressedActor({ actorIds: deps.actorIds(), gazedActorId: gazedNow(), lastSpokeActorId, lastAddressedActorId }); if (actorId === undefined || actorId === "") return; lastAddressedActorId = actorId; void handle.sendTraceAction(actorId, tag).catch((error: unknown) => roomPanel?.refuse(error instanceof Error ? error.message : String(error), "trace-action")); }, deps.noteText === undefined ? undefined : { text: () => deps.noteText?.() ?? "", submit: (text) => handle.sendIntent("note-submit", { text }), draft: (text) => handle.sendIntent("note-draft", { text }) }, false, deps.nowMs);
      if (lastSnapshot !== undefined) roomPanel.render(lastSnapshot);
      repeatPrompt = deps.utteranceBox.doc.createElement("div");
      repeatPrompt.id = "repeat-prompt"; repeatPrompt.textContent = "";
      deps.utteranceBox.parent.appendChild(repeatPrompt);
      const caption = deps.utteranceBox.doc.createElement("div");
      caption.id = "learner-caption";
      caption.textContent = "";
      deps.utteranceBox.parent.appendChild(caption);
      const setCaption = (text: string, confidence?: number): void => {
        caption.textContent = confidence !== undefined ? `You said (${confidence.toFixed(2)}): ${text.trim()}` : `You said: ${text.trim()}`;
      };
      evidence.sendSpeech = (actorId, text, confidence) => {
        const trimmed = text.trim();
        if (actorId !== undefined && actorId !== "" && trimmed !== "" && trimmed.length <= 500 && typeof confidence === "number" && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1) {
          setCaption(text, confidence);
        }
        return handle.sendSpeech(actorId, text, confidence);
      };
      const input = deps.utteranceBox.doc.createElement("input");
      input.id = "utterance-input";
      input.type = "text";
      input.placeholder = "Type what you say to the patient";
      const button = deps.utteranceBox.doc.createElement("button");
      button.id = "utterance-send";
      button.textContent = "Say";
      deps.utteranceBox.parent.appendChild(input);
      deps.utteranceBox.parent.appendChild(button);
      const submit = (): void => {
        const text = input.value ?? "";
        if (text.trim() === "" || text.trim().length > 500) return;
        input.value = "";
        const actorId = vocativeNow(text) ?? pickAddressedActor({ actorIds: deps.actorIds(), gazedActorId: gazedNow(), lastSpokeActorId, lastAddressedActorId });
        if (actorId === undefined || actorId === "") return;
        lastAddressedActorId = actorId;
        setCaption(text);
        void handle.sendUtterance(actorId, text).catch((error: unknown) => roomPanel?.refuse(error instanceof Error ? error.message : String(error), "utterance-end"));
      };
      button.addEventListener("click", submit);
      input.addEventListener("keydown", (event) => {
        // Typing must not trigger the shell's keyboard shortcuts.
        event.stopPropagation?.();
        if (event.key !== "Enter" || event.shiftKey === true || event.isComposing === true) return;
        event.preventDefault?.();
        submit();
      });
      if (deps.speech !== undefined) {
        const recorder = deps.speech.recorder ?? createBrowserSpeechRecorder();
        const xr = deps.speech.xrSession === undefined ? {} : { xrSession: deps.speech.xrSession };
        const shellOnSpeechStart = deps.onLearnerSpeechStart;
        const onStart = voice === undefined && shellOnSpeechStart === undefined ? {} : { onSpeechStart: () => { voice?.stop(); shellOnSpeechStart?.(); } };
        speechEvidence = mountSpeechCapture({ box: deps.utteranceBox, speech: { recorder, ...xr }, ...onStart, nowMs: deps.nowMs,
          sendAudio: (pcm): Promise<{ status: string; reason?: string; transcript?: { text: string; confidence: number } }> => handle.sendIntent("speech-audio", { pcm, sampleRate: 16000 }).then((r): { status: string; reason?: string; transcript?: { text: string; confidence: number } } => (r.status === "ack" ? (r.transcript === undefined ? { status: r.status } : { status: r.status, transcript: r.transcript }) : { status: r.status, reason: r.reason })),
          pickActor: () => { const actor = pickAddressedActor({ actorIds: deps.actorIds(), gazedActorId: gazedNow(), lastSpokeActorId, lastAddressedActorId }); if (actor !== undefined) lastAddressedActorId = actor; return actor; },
          vocativeActor: (text) => { const actor = vocativeNow(text); if (actor !== undefined) lastAddressedActorId = actor; return actor; },
          sendSpeech: (a, t, c) => evidence.sendSpeech!(a, t, c) });
        speechEvidence.setServerSpeech(serverSpeechSeen);
        evidence.speech = speechEvidence;
        if (deps.speech.inject !== true) delete evidence.speech.inject;
      }
    }
    return handle;
  } catch (error) {
    evidence.state = "failed";
    const message = error instanceof Error ? error.message : String(error);
    // A refused ticket shows the person one plain line, never a trace.
    evidence.error = message === EXAM_ROOM_AUTH_REFUSED_LINE ? message : (error instanceof Error ? error.stack ?? error.message : String(error)).slice(0, 700);
    return null;
  }
}
