/**
 * C4 review-safe conversation trace for the xr-sync encounter room.
 *
 * The room records one actor-agnostic event per applied conversation intent
 * (select-actor / utterance-start / utterance-end) plus one server-generated
 * turn-completed event per finished actor turn. turns + emotions are a PURE
 * reduction over those events: the room and replayConversationTrace share
 * reduceConversationEvents, so the persisted file replays to itself. The room
 * adds only the clock timer that emits turn-completed.
 *
 * No learner sessionId and no reply text ever enter the trace: the learner
 * appears as actor-agnostic events (actorId ""), and reply text stays in the
 * server-side C3 reply table. No timestamps either (serverTick allowed only if
 * replay ignores it; this trace carries no tick at all).
 */
import {
  type CaseEmotionPolicy,
  EmotionEngine,
  type EmotionEventKind,
  type EmotionTransition,
} from "@openclinxr/conversation-policy";
import {
  applyAuthoredAffect,
  CAST_TRACE_OPENING_CUE_ID,
  type ConversationCastContext,
  castOpeningReplyId,
  isCastOpening,
  readCastContext,
  transitionWithCastHold,
} from "./conversation-trace-cast.js";
import { validateCoveredTags } from "@xr-sync-server-lib/topic-menu";
import { pickTopicAnswer, SPEECH_LOW_CONFIDENCE_TAG, UNMATCHED_TOPIC_TAG } from "@xr-sync-server-lib/topic-menu";
import { resolveTurnCueId } from "@xr-sync-server-lib/topic-menu";

export type { ConversationCastContext } from "./conversation-trace-cast.js";

/** Learner speech completed: the acknowledgement that opens an actor reply. */
const LEARNER_ACKNOWLEDGEMENT: EmotionEventKind = "learner_acknowledgement";
/** Learner speech started over an open actor turn. */
const LEARNER_INTERRUPTION: EmotionEventKind = "learner_interruption";

/** Schema tag written into every persisted conversation trace file. */
export const CONVERSATION_TRACE_SCHEMA = "openclinxr.xr-sync.conversation-trace.v1";
/** C3 server-side scripted actor reply: an id the page renders, text kept
 * server-side, a server-clock duration, and the audio/viseme cue the page
 * renders as a mouth bar while the reply speaks. */
export interface C3ScriptedReply {
  id: string;
  text: string;
  durationMs: number;
  /** Audio/viseme cue id. Distinct per row; named like the clip it selects. */
  cueId: string;
}

/**
 * C3 server-side scripted reply table (module-local const, no LLM, no network).
 * Every durationMs sits in [1500, 4000]: the floor is 30x the C2 Quest RTT max
 * (43 ms) plus the 50 ms patch interval so the probe can observe and interrupt
 * a turn on device; the ceiling keeps the scripted run short.
 */
export const C3_REPLY_TABLE: readonly C3ScriptedReply[] = [
  {
    id: "c3-ack-open",
    text: "Thanks for sharing that. Tell me a little more about what brings you in today.",
    durationMs: 2000,
    cueId: "cue-greeting-01",
  },
  {
    id: "c3-ack-onset",
    text: "I see. When did you first notice that change?",
    durationMs: 2500,
    cueId: "cue-followup-02",
  },
  {
    id: "c3-ack-recap",
    text: "Got it. Let me make sure I have that right before we go on.",
    durationMs: 3000,
    cueId: "cue-recap-03",
  },
];

/**
 * Deterministic C3 reply picker: the actor's own 1-based turn count selects the
 * reply, so the same intent script always replays the same turn log.
 */
export function pickC3Reply(actorTurnCount: number): C3ScriptedReply {
  const index = (Math.max(1, Math.floor(actorTurnCount)) - 1) % C3_REPLY_TABLE.length;
  const reply = C3_REPLY_TABLE[index];
  if (!reply) {
    throw new Error("empty C3 reply table");
  }
  return reply;
}

/**
 * Probe case emotion policy for the C4 sync probe (module-local server const).
 * Baseline neutral; acknowledgement reassures, interruption concerns, and a
 * further acknowledgement settles back to neutral. Bounds match the dialogue
 * subset so no transition ever clamps.
 */
export const PROBE_CASE_EMOTION_POLICY: CaseEmotionPolicy = {
  baseline: "neutral",
  upperBound: "anxious",
  lowerBound: "reassured",
  transitions: [
    { from: "neutral", triggeredBy: "learner_acknowledgement", to: "reassured" },
    { from: "reassured", triggeredBy: "learner_interruption", to: "concerned" },
    { from: "concerned", triggeredBy: "learner_acknowledgement", to: "neutral" },
  ],
};

/** Trace event kinds. turn-completed is server-generated (seq null). C5 adds
 * observer-joined/observer-left presence events (seq null, actorId "", turnId
 * null, no session id); the reducer ignores them for turns/emotions. C6 adds
 * phase-changed (seq null, actorId "", turnId null, phase set); the reducer
 * closes an open turn as "closed-by-phase" when the new phase is not
 * "encounter". C8 adds rotation-failed (seq null, actorId "", turnId null,
 * no identity); the reducer ignores it like presence. C11 adds
 * note-submitted (the learner's patient note was accepted in the note phase;
 * chars set, the note TEXT never enters the trace); the reducer ignores it
 * for turns/emotions. C19 adds scheduled-event (a server-clock cast
 * interjection: actorId + turnId + eventId + tag, never text); the reducer
 * opens one turn with replyId `scheduled:<eventId>`. */
export type ConversationTraceEventKind =
  | "select-actor" | "utterance-start" | "utterance-end" | "turn-completed"
  | "observer-joined" | "observer-left" | "phase-changed" | "rotation-failed"
  | "note-submitted" | "scheduled-event" | "station-ready" | "ready-timeout" | "ready-ignored";

/** C45 origin of an accepted patient note ("explicit" via note-submit, "draft" via promotion, "draft-cut-short" when the learner's last text was over the limit and the one before it was kept). */
export type NoteSource = "explicit" | "draft" | "draft-cut-short";

const NOTE_SOURCES: readonly unknown[] = ["explicit", "draft", "draft-cut-short"] satisfies NoteSource[];

function isNoteSource(value: unknown): value is NoteSource {
  return NOTE_SOURCES.includes(value);
}

/** One conversation event, in application order. Actor-agnostic: the learner
 * appears as utterance events with no sessionId; utterance-end names the
 * actor the reply targets (a roster id, never learner identity). */
export interface ConversationTraceEvent {
  /** Intent seq that produced this event; null for server-generated turn-completed. */
  seq: number | null;
  kind: ConversationTraceEventKind;
  /** Selected actor (select-actor), completed turn's actor (turn-completed),
   * the reply target (utterance-end), or "" for learner speech (utterance-start). */
  actorId: string;
  /** Turn the event belongs to: interrupted turn (interrupting utterance-start),
   * opened turn (utterance-end), completed turn (turn-completed); else null. */
  turnId: number | null;
  /** C6 station phase for "phase-changed" events; undefined for all other kinds. */
  phase?: string;
  /** C11 accepted-note length for "note-submitted" events; undefined otherwise. The note text never enters the trace. */
  chars?: number;
  /** C45 origin for "note-submitted" events only; never text. */
  source?: NoteSource;
  /** C19 schedule entry id + trace tag for "scheduled-event" events; undefined otherwise. Never text. */
  eventId?: string; tag?: string;
  /** C27 free-text match kind for "utterance-end" events; undefined otherwise. Never text. */
  match?: "exact" | "phrase" | "fallback";
  refusalReason?: "hidden_fact_request";
  /** C29, utterance-end only; confidence 0..1 rounded to 2 dp, speech only; never text. */
  modality?: "typed" | "speech"; confidence?: number;
  /** C30, utterance-end only; consecutive low-confidence results before this one; integer 1..99; never text. */
  retry?: number;
  /** C39, utterance-end only; every on-menu tag of the matched answer (deduped, authored order); first equals tag; only set when length > 1. */
  coveredTags?: string[];
  /** Interrupting utterance-start only; server-clock ms the patient had been speaking when the learner cut the turn. A duration, never a clock time or text. */
  interruptedAfterMs?: number;
}

/** One server-driven actor turn, recomputed from events alone. */
export interface ConversationTraceTurn {
  turnId: number;
  actorId: string;
  replyId: string;
  cueId: string;
  /** Seq of the utterance-end intent that opened the turn. */
  startSeq: number;
  end: "open" | "completed" | "interrupted" | "closed-by-phase";
  /** Seq of the interrupting utterance-start, or null when completed/open. */
  endSeq: number | null;
  /** Server-clock ms the patient had been speaking when cut; only on interrupted turns recorded with it. */
  interruptedAfterMs?: number;
}

/** Review-safe persisted conversation: schema tag, raw events, and the
 * recomputed derived views (turns + emotions). Derived views are fully
 * determined by events (+ the recorded cast context on a cast station);
 * replay ignores the stored copies. */
export interface ConversationTrace {
  schema: string;
  /** C7 station that recorded this trace ("" when no stations). Partition key: turns and phase events stay in their station. */
  stationId: string;
  /** C18 the slot's scenario id ("" off a cast station). */
  scenarioId: string;
  /** C18 cast context for the reducer (present only on a cast station). */
  cast?: ConversationCastContext;
  events: ConversationTraceEvent[];
  turns: ConversationTraceTurn[];
  emotions: EmotionTransition[];
}

/** Derived views recomputed from events alone. */
export interface ReducedConversation {
  turns: ConversationTraceTurn[];
  emotions: EmotionTransition[];
}

/**
 * Pure shared reducer: events in, turns + emotions out. No clock, no RNG, no
 * network. The room records events and replayConversationTrace runs this over
 * the file's events, so both compute identical derived views.
 *
 * Turn indexing mirrors the room: utterance-end opens turn N+1 on the
 * selected actor; utterance-start while open interrupts it. Emotions use one
 * engine per actor: utterance-end emits acknowledgement, interrupting start
 * emits interruption, a non-interrupting start emits nothing.
 *
 * C18: with a cast the reducer is cast-aware from recorded data only:
 * first turn per rostered actor uses `${actorId}:opening` + cue-opening-01,
 * emotions resolve against the recorded policy from its baseline. Without a
 * cast the C3 table + probe policy apply (off-cast unchanged).
 */
export function reduceConversationEvents(
  events: readonly ConversationTraceEvent[],
  cast?: ConversationCastContext,
): ReducedConversation {
  let currentActor: string | null = null;
  const actorTurnCounts = new Map<string, number>();
  const engines = new Map<string, EmotionEngine>();
  const turns: ConversationTraceTurn[] = [];
  const emotions: EmotionTransition[] = [];
  let openTurnId: number | null = null;
  const admittedTags = new Set<string>();
  const policy = cast?.emotionPolicy ?? PROBE_CASE_EMOTION_POLICY;
  const baseline = (cast?.baseline ?? PROBE_CASE_EMOTION_POLICY.baseline) as EmotionEngine["currentEmotion"];
  const castActors = cast !== undefined ? new Set(cast.actors) : null;

  const engineFor = (actorId: string): EmotionEngine => {
    let engine = engines.get(actorId);
    if (!engine) {
      engine = new EmotionEngine(baseline);
      engines.set(actorId, engine);
    }
    return engine;
  };
  const transitionFor = (actorId: string, kind: EmotionEventKind, turnIndex: number): EmotionTransition =>
    transitionWithCastHold(engineFor(actorId), policy, kind, turnIndex);

  for (const event of events) {
    switch (event.kind) {
      case "select-actor": {
        if (event.actorId !== "") {
          currentActor = event.actorId;
        }
        break;
      }
      case "utterance-start": {
        if (openTurnId !== null) {
          const record = turns.find((entry) => entry.turnId === openTurnId);
          if (record && record.end === "open") {
            record.end = "interrupted";
            record.endSeq = event.seq;
            if (event.interruptedAfterMs !== undefined) record.interruptedAfterMs = event.interruptedAfterMs;
          }
          if (record) {
            emotions.push(transitionFor(record.actorId, LEARNER_INTERRUPTION, openTurnId));
          }
          openTurnId = null;
        }
        break;
      }
      case "utterance-end": {
        // The room records the turn's target actor (a roster id) so a payload
        // actorId override replays; older events with "" fall back to the selection.
        const actorId = event.actorId !== "" ? event.actorId : currentActor;
        if (!actorId) {
          break;
        }
        const turnCount = (actorTurnCounts.get(actorId) ?? 0) + 1;
        actorTurnCounts.set(actorId, turnCount);
        // C18: the recorded cast marks opening turns (live: `${actorId}:opening`
        // with the stable opening cue). Later turns use the C3 table at the
        // same 1-based per-actor count the live room uses.
        const isOpening = isCastOpening(castActors, actorId, turnCount);
        const reply = pickC3Reply(turnCount);
        const answer = isOpening || event.match === "fallback" ? undefined : pickTopicAnswer(cast?.topicAnswers, actorId, event.tag, admittedTags);
        if (event.tag !== undefined && event.tag !== UNMATCHED_TOPIC_TAG && event.tag !== SPEECH_LOW_CONFIDENCE_TAG) {
          admittedTags.add(event.tag);
        }
        for (const covered of event.coveredTags ?? []) {
          admittedTags.add(covered);
        }
        const replyId = isOpening ? castOpeningReplyId(actorId) : answer?.replyId ?? reply.id;
        const cueId = resolveTurnCueId({ isOpening, openingCueId: CAST_TRACE_OPENING_CUE_ID, answerReplyId: answer?.replyId, fallbackCueId: reply.cueId });
        const turnId = turns.length + 1;
        turns.push({
          turnId,
          actorId,
          replyId,
          cueId,
          startSeq: event.seq ?? 0,
          end: "open",
          endSeq: null,
        });
        openTurnId = turnId;
        const ack = transitionFor(actorId, LEARNER_ACKNOWLEDGEMENT, turnId);
        emotions.push(applyAuthoredAffect(engineFor(actorId), ack, answer?.affect));
        break;
      }
      case "turn-completed": {
        if (event.turnId !== null) {
          const record = turns.find((entry) => entry.turnId === event.turnId);
          if (record && record.end === "open") {
            record.end = "completed";
          }
          if (openTurnId === event.turnId) {
            openTurnId = null;
          }
        }
        break;
      }
      case "scheduled-event": {
        // C19: the server-clock interjection opens one turn with replyId
        // `scheduled:<eventId>` (empty cue, no emotion: nothing was
        // acknowledged or interrupted). Later turn-completed / interrupt /
        // phase-close handling is generic above and below.
        const scheduledId = typeof event.eventId === "string" ? event.eventId : "";
        const scheduledTurnId = turns.length + 1;
        turns.push({ turnId: scheduledTurnId, actorId: event.actorId, replyId: `scheduled:${scheduledId}`, cueId: "", startSeq: event.seq ?? 0, end: "open", endSeq: null });
        openTurnId = scheduledTurnId;
        break;
      }
      case "observer-joined":
      case "observer-left":
      case "rotation-failed":
      case "note-submitted": {
        // C5 presence / C8 rotation failure / C11 accepted note: no turns,
        // no emotions, no selection change.
        break;
      }
      case "phase-changed": {
        // C6: leaving the encounter with a turn open ends it as
        // "closed-by-phase" (shared reducer, same as live). Entering a phase
        // (including "encounter") never opens or completes a turn.
        if (event.phase !== "encounter" && openTurnId !== null) {
          const record = turns.find((entry) => entry.turnId === openTurnId);
          if (record && record.end === "open") {
            record.end = "closed-by-phase";
          }
          openTurnId = null;
        }
        break;
      }
    }
  }
  return { turns, emotions };
}

/**
 * Replay a persisted (or live) trace from its events: turns and emotions are
 * RECOMPUTED, never echoed. Only events (+ recorded C18 cast) are read.
 * Unknown schemas or event kinds throw.
 */
export interface ReplayableConversationTrace {
  schema: string;
  /** C7 station partition key; optional for C4/C6 files, preserved when present. */
  stationId?: string;
  /** C18 the slot's scenario id; optional for pre-C18 files, preserved when present. */
  scenarioId?: string;
  /** C18 recorded cast context; optional for pre-C18/off-cast files. */
  cast?: {
    scenarioId?: unknown;
    actors?: unknown;
    baseline?: unknown;
    emotionPolicy?: unknown;
  };
  events: readonly {
    seq: number | null;
    kind: string;
    actorId: string;
    turnId: number | null;
    phase?: string;
    chars?: unknown;
    source?: unknown;
    eventId?: unknown;
    tag?: unknown;
    refusalReason?: unknown;
    retry?: unknown;
    interruptedAfterMs?: unknown;
  }[];
}

function isTraceEventKind(kind: string): kind is ConversationTraceEventKind {
  return (
    kind === "select-actor" || kind === "utterance-start" || kind === "utterance-end" ||
    kind === "turn-completed" || kind === "observer-joined" || kind === "observer-left" ||
    kind === "rotation-failed" || kind === "phase-changed" || kind === "note-submitted" ||
    kind === "scheduled-event" || kind === "station-ready" || kind === "ready-timeout" ||
    kind === "ready-ignored"
  );
}

export function replayConversationTrace(trace: ReplayableConversationTrace): ConversationTrace {
  if (trace.schema !== CONVERSATION_TRACE_SCHEMA) {
    throw new Error(`unsupported conversation trace schema: ${trace.schema}`);
  }
  const events: ConversationTraceEvent[] = trace.events.map((event) => {
    if (!isTraceEventKind(event.kind)) {
      throw new Error(`unknown conversation trace event kind: ${event.kind}`);
    }
    const out: ConversationTraceEvent = { seq: event.seq, kind: event.kind, actorId: event.actorId, turnId: event.turnId };
    if (event.phase !== undefined) {
      out.phase = event.phase;
    }
    if (typeof event.chars === "number") {
      out.chars = event.chars;
    }
    if (event.source !== undefined) {
      if (event.kind !== "note-submitted" || !isNoteSource(event.source)) {
        throw new Error("replay-bad-trace: malformed note source");
      }
      out.source = event.source;
    }
    if (typeof event.eventId === "string") {
      out.eventId = event.eventId;
    }
    if (typeof event.tag === "string") {
      out.tag = event.tag;
    }
    const rawCovered = (event as { coveredTags?: unknown }).coveredTags;
    if (rawCovered !== undefined) {
      const covered = validateCoveredTags(event.kind, out.tag, rawCovered);
      if (!covered.ok) {
        throw new Error(covered.reason === "not-utterance-end" ? "replay-bad-trace: only an utterance-end may carry coveredTags" : "replay-bad-trace: malformed coveredTags");
      }
      out.coveredTags = covered.tags;
    }
    const match = (event as { match?: unknown }).match;
    if (match === "exact" || match === "phrase" || match === "fallback") {
      out.match = match;
    }
    if (event.refusalReason !== undefined) {
      if (event.refusalReason !== "hidden_fact_request" || out.kind !== "utterance-end" || out.match !== "fallback" || out.tag !== UNMATCHED_TOPIC_TAG) {
        throw new Error("replay-bad-trace: invalid refusal reason");
      }
      out.refusalReason = event.refusalReason;
    }
    const modality = (event as { modality?: unknown }).modality;
    if (modality === "typed" || modality === "speech") {
      out.modality = modality;
    }
    const confidence = (event as { confidence?: unknown }).confidence;
    if (typeof confidence === "number" && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1) {
      out.confidence = confidence;
    }
    const interruptedAfterMs = (event as { interruptedAfterMs?: unknown }).interruptedAfterMs;
    if (interruptedAfterMs !== undefined) {
      if (event.kind !== "utterance-start" || typeof interruptedAfterMs !== "number" || !Number.isInteger(interruptedAfterMs) || interruptedAfterMs < 0) {
        throw new Error("replay-bad-trace: malformed interruptedAfterMs");
      }
      out.interruptedAfterMs = interruptedAfterMs;
    }
    const retry = event.retry;
    if (retry !== undefined) {
      if (typeof retry !== "number" || !Number.isInteger(retry) || retry < 1 || retry > 99) {
        throw new Error("replay-bad-trace: malformed retry");
      }
      if (event.kind !== "utterance-end") {
        throw new Error("replay-bad-trace: only an utterance-end may carry retry");
      }
      out.retry = retry;
    }
    // Pre-C29 traces carry no modality on an utterance-end: read as typed. Any other malformed field is refused.
    if ((modality !== undefined && out.modality === undefined) || (confidence !== undefined && out.confidence === undefined)) {
      throw new Error("replay-bad-trace: malformed modality or confidence");
    }
    if (event.kind !== "utterance-end" && (modality !== undefined || confidence !== undefined)) {
      throw new Error("replay-bad-trace: only an utterance-end may carry modality or confidence");
    }
    if (out.match === "fallback" && out.tag === undefined) {
      throw new Error("replay-bad-trace: a fallback event must carry a reserved tag");
    }
    if (out.modality === "speech" && (out.confidence === undefined || Math.round(out.confidence * 100) / 100 !== out.confidence)) {
      throw new Error("replay-bad-trace: a speech event needs a confidence in [0,1] with at most 2 decimals");
    }
    if (out.confidence !== undefined && out.modality !== "speech") {
      throw new Error("replay-bad-trace: only a speech event may carry a confidence");
    }
    if (out.match === "fallback" && out.tag !== undefined && out.tag !== UNMATCHED_TOPIC_TAG && out.tag !== SPEECH_LOW_CONFIDENCE_TAG) {
      throw new Error("replay-bad-trace: a fallback event must carry a reserved tag");
    }
    if (out.tag === SPEECH_LOW_CONFIDENCE_TAG && (out.modality !== "speech" || out.match !== "fallback")) {
      throw new Error("replay-bad-trace: the low-confidence tag belongs to a speech fallback event");
    }
    return out;
  });
  // C30: a recorded retry must equal the actor's run of consecutive speech_low_confidence results before it (saturating at 99);
  // a trace without retry (pre-C30) is accepted as it stands.
  const lowStreak = new Map<string, number>();
  for (const event of events) {
    if (event.kind !== "utterance-end") continue;
    const streak = lowStreak.get(event.actorId) ?? 0;
    if (event.retry !== undefined && event.retry !== Math.min(streak, 99)) {
      throw new Error("replay-bad-trace: retry does not match the preceding low-confidence results of that actor");
    }
    lowStreak.set(event.actorId, event.tag === SPEECH_LOW_CONFIDENCE_TAG ? Math.min(streak + 1, 99) : 0);
  }
  const cast = readCastContext(trace.cast, "trace");
  const scenarioId = typeof trace.scenarioId === "string" ? trace.scenarioId : (cast?.scenarioId ?? "");
  const { turns, emotions } = reduceConversationEvents(events, cast);
  const out: ConversationTrace = {
    schema: CONVERSATION_TRACE_SCHEMA,
    stationId: typeof trace.stationId === "string" ? trace.stationId : "",
    scenarioId,
    events,
    turns,
    emotions,
  };
  if (cast !== undefined) {
    out.cast = cast;
  }
  return out;
}

/** Persisted-file name suffix for the review-safe conversation trace. */
export const CONVERSATION_TRACE_FILE_SUFFIX = ".conversation-trace.json";
