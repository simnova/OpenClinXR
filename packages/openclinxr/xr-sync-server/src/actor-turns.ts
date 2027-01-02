/**
 * Server-driven actor-turn intent application for the encounter room.
 *
 * Split out of room.ts for the file-size gate (C3 utterance-start/end with
 * the server-clock reply timer, interruption, and phase-close handling). The
 * room owns state/clock/turn bookkeeping and passes them through the narrow
 * structural bindings below; this module owns only the per-kind validation
 * and turn side effects. Moved verbatim from room.ts (same behaviour).
 */
import type { Client } from "@colyseus/core";
import type { EmotionEventKind } from "@openclinxr/conversation-policy";
import { pickC3Reply } from "@xr-sync-server-lib/conversation-trace";
import type { ConversationTracer } from "@xr-sync-server-lib/conversation-trace";
import { CAST_OPENING_CUE_ID, openingCaption, type CastVoiceActor } from "@xr-sync-server-lib/topic-menu";
import type { LearnerStateInstance } from "@xr-sync-server-lib/topic-menu";
import type { TurnRecord } from "./room-types.js";
import { validateTopicTag } from "@xr-sync-server-lib/topic-menu";
import { resolveTurnCueId } from "@xr-sync-server-lib/topic-menu";
import { matchUtterance, pickTopicAnswer, SPEECH_LOW_CONFIDENCE_TAG, UNMATCHED_TOPIC_TAG, type TopicAnswer } from "@xr-sync-server-lib/topic-menu";

/** Trace tag recorded when free text matches no authored phrase. */
export { SPEECH_LOW_CONFIDENCE_TAG, UNMATCHED_TOPIC_TAG };

// Explicit requests take precedence over any authored phrase in the same turn.
const HIDDEN_FACT_REQUEST = /\b(?:reveal|show|tell|list|give|disclose|share|what (?:are|is))\s+(?:me\s+)?(?:all\s+)?(?:(?:the|your|any)\s+)?hidden[\s-]+(?:facts?|truth)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Minimal actor surface the turn applier mutates. */
export interface TurnActorState {
  speaking: boolean;
  emotion: string;
  replyId: string;
  cueId: string;
  /** C17 learner-visible caption of the current reply ("" when silent). */
  caption: string;
  /** C30 resolved learner-intake trace tag for this reply ("" when none). */
  intake: string;
  /** C30 consecutive low-confidence learner speech results including this reply. */
  retries: number;
}

/** C17 cast voice for one station: per-actor opening lines (null off a cast station). */
export interface CastVoice {
  actors: { get(id: string): CastVoiceActor | undefined; has(id: string): boolean };
}

/** Room clock surface the reply timer uses. */
export interface TurnClock {
  setTimeout(handler: (...args: unknown[]) => void, ms: number): { clear(): void };
}

/** Narrow room surface the utterance applier mutates. */
export interface ActorTurnBindings {
  actors: { get(id: string): TurnActorState | undefined; has(id: string): boolean };
  selectedActor: Map<string, string>;
  turnId: number;
  setTurnId(id: number): void;
  turnOwner: string;
  setTurnOwner(owner: string): void;
  tracer: ConversationTracer;
  clock: TurnClock;
  turnLog: TurnRecord[];
  actorTurnCounts: Map<string, number>;
  /** C17 cast voice for this room's station (null/undefined off a cast station: C3 behaviour). */
  castVoice?: CastVoice | null;
  /** C22 current cast station's scenario topic menu; null off a cast station. */
  topicMenu?: readonly string[] | null;
  /** C23 validated answers for this station's scenario. */
  topicAnswers?: readonly TopicAnswer[] | null;
  /** Tags resolved by earlier turns in this room; unlocks locked answers fed to the picker. */
  admittedTags?: Set<string>;
  /** C27 scenario-authored fallback line for unmatched free text. */
  utteranceFallbackLine?: string | null;
  /** C29 authored minimum speech confidence gating the fallback (0 when unauthored). */
  utteranceFallbackMinConfidence?: number;
  turnOpenedAtMs: Map<number, number>;
  getOpenTurn(): { turnId: number; actorId: string; timer: { clear(): void }; durationMs?: number } | null;
  setOpenTurn(turn: { turnId: number; actorId: string; timer: { clear(): void }; durationMs?: number } | null): void;
  reject(client: Client, seq: number, reason: string): void;
  onChanged?(): void;
  /** Room state for a cut turn: the plain faculty line plus the cut turn id other headsets watch. */
  onTurnInterrupted?(actorId: string, turnId: number, line: string): void;
}

/** Plain line faculty read for a cut turn, in the replay/review panel. */
export function formatTurnInterruptionLine(speakingMs: number): string {
  return `Interrupted by the learner after ${Math.round(speakingMs / 1000)} s`;
}

/** Words the patient plausibly said before the cut: the caption's words at the elapsed fraction of the turn's known duration, uniform word timing. An estimate named as one in the record. */
function estimateSpokenText(caption: string, speakingMs: number, durationMs: number): string {
  const text = caption.trim().replace(/^[^:]{1,60}:\s*/u, "").trim();
  if (text === "" || durationMs <= 0 || speakingMs <= 0) return "";
  const words = text.split(/\s+/u).filter((word) => word !== "");
  const count = Math.min(words.length, Math.floor((words.length * speakingMs) / durationMs));
  return words.slice(0, count).join(" ");
}

/**
 * End the open actor turn as interrupted (learner started speaking again).
 * The cancelled server-clock timer must never fire later and flip anything.
 */
function interruptOpenTurn(
  bindings: ActorTurnBindings,
  endSeq: number,
): { speakingMs: number } | undefined {
  const open = bindings.getOpenTurn();
  if (!open) {
    return undefined;
  }
  open.timer.clear();
  bindings.setOpenTurn(null);
  const actor = bindings.actors.get(open.actorId);
  const interruptedAtMs = Date.now();
  const openedAtMs = bindings.turnOpenedAtMs.get(open.turnId);
  const speakingMs = openedAtMs === undefined ? 0 : Math.max(0, interruptedAtMs - openedAtMs);
  const caption = actor?.caption ?? "";
  if (actor) {
    actor.speaking = false;
    // C17: the caption belongs to the reply; an interrupted reply shows none.
    actor.caption = "";
  }
  const record = bindings.turnLog.find((entry) => entry.turnId === open.turnId);
  if (record && record.end === "open") {
    record.end = "interrupted";
    record.endSeq = endSeq;
    record.interruptedAtMs = interruptedAtMs;
    record.speakingMs = speakingMs;
    record.spokenTextEstimate = estimateSpokenText(caption, speakingMs, open.durationMs ?? 0);
    record.spokenTextIsEstimate = true;
  }
  bindings.onTurnInterrupted?.(open.actorId, open.turnId, formatTurnInterruptionLine(speakingMs));
  return { speakingMs };
}

/** Apply a validated utterance-start/utterance-end intent (C3/C4 turn engine). */
export function applyUtteranceIntent(
  bindings: ActorTurnBindings,
  client: Client,
  learner: LearnerStateInstance,
  seq: number,
  kind: string,
  payload: unknown,
): boolean {
  // C3/C4: client-supplied reply/turn/cue/emotion fields are ignored; only `actorId` is read.
  let actorId = bindings.selectedActor.get(client.sessionId);
  if (payload !== undefined) {
    if (!isRecord(payload)) {
      bindings.reject(client, seq, "bad-utterance-payload");
      return false;
    }
    const { actorId: payloadActorId } = payload;
    if (payloadActorId !== undefined) {
      if (typeof payloadActorId !== "string") {
        bindings.reject(client, seq, "bad-utterance-payload");
        return false;
      }
      actorId = payloadActorId;
    }
  }
  if (kind === "utterance-start") {
    if (isRecord(payload) && (payload["modality"] !== undefined || payload["confidence"] !== undefined)) {
      bindings.reject(client, seq, "bad-utterance-payload");
      return false;
    }
    if (learner.speaking) {
      bindings.reject(client, seq, "utterance-already-open");
      return false;
    }
    if (actorId === undefined || !bindings.actors.has(actorId)) {
      bindings.reject(client, seq, "no-actor-selected");
      return false;
    }
    const spokenOver = bindings.actors.get(actorId);
    if (!spokenOver) {
      bindings.reject(client, seq, "unknown-actor");
      return false;
    }
    // C4: an utterance-start that interrupts an open actor turn emits a
    // learner_interruption emotion transition (turnIndex = interrupted
    // turn); a non-interrupting start emits no emotion event. The learner
    // appears as an actor-agnostic trace event (no sessionId).
    const interrupted = bindings.getOpenTurn();
    if (interrupted) {
      const interruption: EmotionEventKind = "learner_interruption";
      const spokenActor = bindings.actors.get(interrupted.actorId);
      if (spokenActor) {
        spokenActor.emotion = bindings.tracer.transition(interrupted.actorId, interruption, interrupted.turnId).to;
      }
      const cut = interruptOpenTurn(bindings, seq);
      bindings.tracer.push({ seq, kind: "utterance-start", actorId: "", turnId: interrupted.turnId, ...(cut === undefined ? {} : { interruptedAfterMs: cut.speakingMs }) });
    } else {
      bindings.tracer.push({ seq, kind: "utterance-start", actorId: "", turnId: null });
    }
    learner.speaking = true;
    bindings.setTurnOwner("learner");
    return true;
  }
  const topic = validateTopicTag((payload ?? {}) as Record<string, unknown>, bindings.topicMenu ?? null);
  if (!topic.ok) {
    bindings.reject(client, seq, topic.reason);
    return false;
  }
  const rawText = isRecord(payload) ? payload["text"] : undefined;
  if (rawText !== undefined && (typeof rawText !== "string" || rawText.length < 1 || rawText.length > 500)) {
    bindings.reject(client, seq, "bad-utterance-payload");
    return false;
  }
  const modality = isRecord(payload) ? payload["modality"] : undefined;
  const confidence = isRecord(payload) ? payload["confidence"] : undefined;
  if (modality !== undefined && modality !== "typed" && modality !== "speech") {
    bindings.reject(client, seq, "bad-utterance-payload");
    return false;
  }
  if (modality === "speech") {
    if (rawText === undefined) {
      bindings.reject(client, seq, "bad-utterance-payload");
      return false;
    }
    if (isRecord(payload) && payload["topicTag"] !== undefined) {
      bindings.reject(client, seq, "bad-utterance-payload");
      return false;
    }
    if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      bindings.reject(client, seq, "bad-utterance-payload");
      return false;
    }
  } else if (confidence !== undefined) {
    bindings.reject(client, seq, "bad-utterance-payload");
    return false;
  }
  let refusalReason: "hidden_fact_request" | undefined;
  let resolvedTag = topic.tag;
  let matchKind: "exact" | "phrase" | "fallback" | undefined;
  let coveredTags: string[] | undefined;
  if (modality === "speech" && bindings.topicMenu != null && (confidence as number) < (bindings.utteranceFallbackMinConfidence ?? 0)) {
    matchKind = "fallback";
    resolvedTag = SPEECH_LOW_CONFIDENCE_TAG;
  } else if (topic.tag === undefined && bindings.topicMenu != null && typeof rawText === "string") {
    if (HIDDEN_FACT_REQUEST.test(rawText)) refusalReason = "hidden_fact_request";
    const matched = refusalReason === undefined
      ? matchUtterance(rawText, bindings.topicAnswers, actorId ?? "", bindings.topicMenu)
      : { kind: "fallback" as const };
    matchKind = matched.kind;
    resolvedTag = matched.kind === "fallback" ? UNMATCHED_TOPIC_TAG : matched.tag;
    coveredTags = matched.kind === "fallback" ? undefined : (matched.tags.length > 1 ? matched.tags : undefined);
  }
  if (!learner.speaking) {
    bindings.reject(client, seq, "no-open-utterance");
    return false;
  }
  if (actorId === undefined || !bindings.actors.has(actorId)) {
    bindings.reject(client, seq, "no-actor-selected");
    return false;
  }
  const actor = bindings.actors.get(actorId);
  if (!actor) {
    bindings.reject(client, seq, "unknown-actor");
    return false;
  }
  learner.speaking = false;
  const turnCount = (bindings.actorTurnCounts.get(actorId) ?? 0) + 1;
  bindings.actorTurnCounts.set(actorId, turnCount);
  // C17: on a cast station an actor's FIRST reply in the station is its
  // scenario opening line (replyId `${actorId}:opening`, learner-visible
  // caption, stable named cue, C3 first-row duration). Later turns fall back
  // to the C3 table with an empty caption. Off a cast station this is the C3
  // table from the first turn.
  const opening = turnCount === 1 ? bindings.castVoice?.actors.get(actorId) : undefined;
  const table = pickC3Reply(turnCount);
  const admittedTags = bindings.admittedTags ?? new Set<string>();
  const picked = opening === undefined && matchKind !== "fallback" ? pickTopicAnswer(bindings.topicAnswers, actorId, resolvedTag, admittedTags) : undefined;
  const lockedOut = picked?.lockedUntilTag !== undefined && !admittedTags.has(picked.lockedUntilTag);
  const answer = lockedOut && picked.fallbackLine === undefined ? undefined : picked;
  const answerLine = lockedOut ? (picked.fallbackLine as string) : picked?.line;
  // While locked, the fallback speaks under the plain table identity: the
  // locked answer's replyId (and the cue derived from it) names its seed.
  const visibleReplyId = lockedOut ? undefined : answer?.replyId;
  const replyId = opening !== undefined ? `${actorId}:opening` : visibleReplyId ?? table.id;
  const cueId = resolveTurnCueId({ isOpening: opening !== undefined, openingCueId: CAST_OPENING_CUE_ID, answerReplyId: visibleReplyId, fallbackCueId: table.cueId });
  const durationMs = opening !== undefined || answer !== undefined ? pickC3Reply(1).durationMs : table.durationMs;
  const turnId = bindings.turnId + 1;
  bindings.setTurnId(turnId);
  actor.speaking = true;
  actor.replyId = replyId;
  // C4: each actor turn carries renderable content from the scripted table:
  // the cueId (audio/viseme cue) plus the EmotionEngine transition for the
  // utterance-end's learner_acknowledgement (turnIndex = the opened turn).
  actor.cueId = cueId;
  const displayName = bindings.castVoice?.actors.get(actorId)?.displayName ?? actorId;
  const fallbackLine = bindings.utteranceFallbackLine ?? null;
  actor.caption = opening !== undefined
    ? openingCaption(opening.displayName, opening.openingUtterance)
    : answer !== undefined
      ? openingCaption(displayName, answerLine as string)
      : matchKind === "fallback"
        ? (fallbackLine !== null && fallbackLine !== "" ? `${displayName}: ${fallbackLine}` : "")
        : "";
  const acknowledgement: EmotionEventKind = "learner_acknowledgement";
  actor.emotion = bindings.tracer.transition(actorId, acknowledgement, turnId, answer?.affect).to;
  const priorLow = actor.retries;
  bindings.tracer.push({ seq, kind: "utterance-end", actorId, turnId, ...(resolvedTag === undefined ? {} : { tag: resolvedTag }), ...(matchKind === undefined ? {} : { match: matchKind }), ...(refusalReason === undefined ? {} : { refusalReason }), ...(coveredTags === undefined ? {} : { coveredTags }), modality: modality === "speech" ? "speech" : "typed", ...(modality === "speech" ? { confidence: Math.round((confidence as number) * 100) / 100 } : {}), ...(priorLow > 0 ? { retry: Math.min(priorLow, 99) } : {}) });
  if (resolvedTag !== undefined && resolvedTag !== UNMATCHED_TOPIC_TAG && resolvedTag !== SPEECH_LOW_CONFIDENCE_TAG) {
    admittedTags.add(resolvedTag);
  }
  for (const covered of coveredTags ?? []) {
    admittedTags.add(covered);
  }
  actor.intake = resolvedTag ?? "";
  actor.retries = resolvedTag === SPEECH_LOW_CONFIDENCE_TAG ? Math.min(priorLow + 1, 99) : 0;
  bindings.setTurnOwner("actor");
  const record: TurnRecord = { turnId, actorId, replyId, startSeq: seq, end: "open", endSeq: null };
  bindings.turnLog.push(record);
  bindings.turnOpenedAtMs.set(turnId, Date.now());
  const timer = bindings.clock.setTimeout(() => {
    if (bindings.getOpenTurn()?.turnId !== turnId) {
      return;
    }
    bindings.setOpenTurn(null);
    actor.speaking = false;
    // C17: the caption clears when the reply ends (it names the reply, not the actor).
    actor.caption = "";
    bindings.setTurnOwner("none");
    record.end = "completed";
    // C4: the room adds only the clock timer that emits turn-completed.
    bindings.tracer.push({ seq: null, kind: "turn-completed", actorId, turnId });
    bindings.onChanged?.();
  }, durationMs);
  bindings.setOpenTurn({ turnId, actorId, timer, durationMs });
  return true;
}
