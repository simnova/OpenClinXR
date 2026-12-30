import type { EmotionEventKind, EmotionTransition, HistoryTakingCoverageState } from "@openclinxr/conversation-policy";
import type { ActorResponseResult, ModelGateway } from "@openclinxr/model-gateway";
import type { ActorTurnPlan, Scenario, TraceEvent } from "@openclinxr/shared-schemas";
import {
  ACTOR_TURN_PLANNED_EVENT_TYPE,
  buildActorTurnPlan,
  classifyLearnerEmotionEvent,
} from "./actor-turn-plan.js";
import { bindPersistedActorTurn } from "./authored-turn-binding.js";
import {
  actorLocalAuthoredTurnIndex,
  actorResponseFromFrozenPlan,
  type DeterministicDialoguePort,
  tryResolveDeterministicActorTurnPlan,
} from "./deterministic-dialogue-runtime.js";
import { actorResponsePolicy, modelActorResponseRequestId } from "./provider-support.js";
import type {
  GenerateActorResponseFromContextInput,
  GenerateActorResponseResult,
  ScenarioRuntimeActorTurn,
  ScenarioRuntimeDurableStore,
  SessionRecord,
} from "./runtime-types.js";
import { durableEventRef } from "./trace.js";

const STAGE_ACTION =
  /^(?:(?:slowly|gently|slightly|quickly|quietly|weakly|then|tries to|starts to|is)\s+)*(?:nod|shak|shake|rais|raise|lift|lower|wav|wave|winc|wince|sigh|point|lean|turn|shrug|breath|breathe|inhal|inhale|exhal|exhale|cough|laugh|chuckl|chuckle|smil|smile|grimac|grimace|paus|pause|look|glanc|glance|tak|take|gasp|groan|moan|cry|cries|sob|hold|clutch|rub|touch|grip|squeez|squeeze|mov|move|sit|stand|reach|clos|close|open|hesitat|hesitate|frown|whisper|wheez|wheeze|pant|sniffl|sniffle|gulp|swallow|mumbl|mumble|murmur|cling|shiver|trembl|tremble)(?:s|es|ing)?\b/iu;

/** A note on how the line sounds: "small voice, wheezing", "in a shaky voice", "breathless", "barely audible". */
const VOICE_NOTE = /^(?:(?:in|with)\s+an?\s+(?:(?:very|quiet|small|soft|shaky|tiny|weak|hoarse|low|trembling|scared|strained|raspy)[\s,]+)*voice|(?:(?:very|quiet|small|soft|shaky|tiny|weak|hoarse|low|trembling|scared|strained|raspy)[\s,]+)+voice|breathless(?:ly)?|barely audible|short of breath|between breaths|sounds? of)\b/iu;

function isStageNote(text: string): boolean {
  const note = text.trim();
  return STAGE_ACTION.test(note) || VOICE_NOTE.test(note);
}

/**
 * "I can't *breathe*." and "I get (short of breath) on stairs" are speech: one
 * marked word, or a note on breath or voice, in the middle of a sentence. A
 * direction stands apart, after a stop or before a new sentence.
 */
function isMarkedSpeech(note: string, whole: string, offset: number, text: string): boolean {
  if (/\s/u.test(note.trim()) && !VOICE_NOTE.test(note.trim())) return false;
  if (!/[\p{L}\p{N}]\s*$/u.test(text.slice(0, offset))) return false;
  const after = text.slice(offset + whole.length).trim();
  // Nothing after it: "I can't *breathe*" is speech, "Okay *nods*" is not.
  return after === "" ? !/s$/iu.test(note.trim()) : /^(?:[.,!?;:]|\p{Ll})/u.test(after);
}

function withoutStageAction(whole: string, inner: string, offset: number, text: string): string {
  return isStageNote(inner) && !isMarkedSpeech(inner, whole, offset, text) ? "" : whole;
}

/**
 * Stage directions a model writes ("*raises right arm*", "(nods)",
 * "[waves]") are removed before a reply is shown, spoken or traced. This is
 * the one place that does it. Only spans that start with a visible action go:
 * "my sister (Ann)", "(about 500 mg)" and "2 * 500 mg" are speech and stay,
 * and an emphasised word ("*really* bad") loses only its asterisks. A reply
 * that was nothing but an action becomes "…", so the turn still has a line.
 */
export function stripStageDirections(text: string): string {
  const spoken = text
    .replace(/\*{1,2}([A-Za-z][^*\n]{0,80}?)\*{1,2}/gu, (whole: string, inner: string, offset: number, all: string) => {
      // Between asterisks "I nod, breathing fast" is an action too; in brackets "(I take it daily)" is speech.
      const note = inner.replace(/^(?:I|he|she)\s+/iu, "");
      return isStageNote(note) && !isMarkedSpeech(note, whole, offset, all) ? "" : inner;
    })
    .replace(/\(([^()\n]{1,80})\)/gu, withoutStageAction)
    .replace(/\[([^[\]\n]{1,80})\]/gu, withoutStageAction)
    .replace(/\s+/gu, " ")
    .replace(/\s+([.!?,;:])/gu, "$1")
    .trim();
  return spoken === "" && text.trim() !== "" ? "…" : spoken;
}

type ReplyFailureCode = "provider_error" | "timeout" | "guardrail_blocked";

function classifyReplyFailure(error: unknown): "provider_error" | "timeout" {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  return name === "TimeoutError" || name === "AbortError" || /timed?\s*out|timeout/iu.test(message)
    ? "timeout"
    : "provider_error";
}

function replyFactsForResponse(
  response: ActorResponseResult,
  generatedSource: string,
): { replyMs?: number; replyFailure?: ReplyFailureCode } {
  const unmeasured = generatedSource === "capability-gateway" || response.provenance.providerId === "mock-model";
  // After a failover the gateway reports the whole wait; the answering provider only knows its own part.
  const latencyMs = response.replyMs ?? response.provenance.latencyMs;
  const replyMs = (response.replyMs !== undefined || !unmeasured) && typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs > 0
    ? latencyMs
    : undefined;
  const guardrailBlocked = generatedSource !== "capability-gateway"
    && (response.responseKind === "blocked_fallback"
      || response.provenance.guardrail?.status === "blocked"
      || response.provenance.safetyStatus === "blocked");
  const carried = response.replyFailure === "provider_error" || response.replyFailure === "timeout" || response.replyFailure === "guardrail_blocked"
    ? response.replyFailure
    : undefined;
  return {
    ...(replyMs !== undefined ? { replyMs } : {}),
    ...(guardrailBlocked ? { replyFailure: "guardrail_blocked" as const } : carried !== undefined ? { replyFailure: carried } : {}),
  };
}

export type ActorTurnTraceAppend = (
  session: SessionRecord,
  input: {
    eventType: string;
    atSecond: number;
    source: string;
    actorId?: string;
    tag?: string;
    payload?: Record<string, unknown>;
  },
) => TraceEvent;

export type ActorTurnGenerationHost = {
  scenario: Scenario;
  modelGateway: ModelGateway;
  durableStore?: ScenarioRuntimeDurableStore;
  /** Optional capability-gateway local-fixture dialogue. Absent → live model-gateway path. */
  deterministicDialogue?: DeterministicDialoguePort;
  /**
   * Folds this turn's primary tag through the branch scheduler before the
   * answer is picked. Returns the seed ids unlocked in this session and the
   * scheduling payload to store on the learner utterance event.
   */
  branchGate?: (input: {
    session: SessionRecord;
    actorId: string;
    atSecond: number;
    traceContextTags: readonly string[];
  }) => { unlockedSeedIds: readonly string[]; branchScheduling?: unknown };
  appendTrace: ActorTurnTraceAppend;
  applyEmotionEvent: (
    stationRunId: string,
    actorId: string,
    kind: EmotionEventKind,
    opts?: { atSecond?: number; turnIndex?: number },
  ) => EmotionTransition;
  applyHistoryTakingCoverageUpdate: (
    session: SessionRecord,
    input: { atSecond: number; learnerUtterance: string; traceContextTags: string[] },
  ) => HistoryTakingCoverageState;
};

export async function generateActorResponseFromContext(
  host: ActorTurnGenerationHost,
  session: SessionRecord,
  input: GenerateActorResponseFromContextInput,
): Promise<GenerateActorResponseResult> {
  const actor = host.scenario.actors.find((candidate) => candidate.actorId === input.actorId);
  if (!actor) {
    throw new Error(`Actor not found: ${input.actorId}`);
  }

  const traceContextTags = [...(input.traceContextTags ?? [])];
  const primaryTag = traceContextTags[0];
  const branchGate = host.branchGate?.({
    session,
    actorId: input.actorId,
    atSecond: input.atSecond,
    traceContextTags,
  });
  const learnerEvent = host.appendTrace(session, {
    eventType: "learner.utterance",
    atSecond: input.atSecond,
    source: "learner",
    actorId: input.actorId,
    ...(primaryTag ? { tag: primaryTag } : {}),
    payload: {
      text: input.learnerUtterance,
      traceContextTags,
      durableEventRef: durableEventRef(session.run.stationRunId, session.nextSequence),
      ...(branchGate?.branchScheduling !== undefined ? { branchScheduling: branchGate.branchScheduling } : {}),
    },
  });

  const historyTakingCoverage = host.applyHistoryTakingCoverageUpdate(session, {
    atSecond: input.atSecond,
    learnerUtterance: input.learnerUtterance,
    traceContextTags,
  });

  session.actorTurnInProgress = {
    actorId: input.actorId,
    conversationTurn: input.conversationTurn,
    startedAtSecond: input.atSecond,
    learnerUtterance: input.learnerUtterance,
    stationRunId: session.run.stationRunId,
  };

  const authoredTurn = actorLocalAuthoredTurnIndex(session.frozenActorTurnPlans, input.actorId);
  const deterministicPlan = host.deterministicDialogue
    ? await tryResolveDeterministicActorTurnPlan(host.deterministicDialogue, {
        scenarioId: host.scenario.scenarioId,
        actorId: input.actorId,
        learnerUtterance: input.learnerUtterance,
        turnIndex: authoredTurn,
        stationRunId: session.run.stationRunId,
        ...(host.deterministicDialogue.claimLiveProvider !== undefined
          ? { claimLiveProvider: host.deterministicDialogue.claimLiveProvider }
          : {}),
        ...(host.deterministicDialogue.providerId !== undefined
          ? { providerId: host.deterministicDialogue.providerId }
          : {}),
        ...(branchGate !== undefined ? { unlockedSeedIds: branchGate.unlockedSeedIds } : {}),
      })
    : undefined;

  if (deterministicPlan) {
    host.applyEmotionEvent(session.run.stationRunId, input.actorId, deterministicPlan.eventKind, {
      atSecond: input.atSecond,
      turnIndex: input.conversationTurn,
    });
    const response = actorResponseFromFrozenPlan({
      plan: deterministicPlan,
      scenario: host.scenario,
      requestId: modelActorResponseRequestId(session.run.stationRunId, actor.actorId, input.conversationTurn),
      traceContextTags,
      retrievedMemoryIds: input.actorContext.retrievedMemoryIds,
    });
    return finalizeCommittedActorTurn({
      host,
      session,
      input,
      actor,
      learnerEvent,
      historyTakingCoverage,
      primaryTag,
      traceContextTags,
      response,
      committedPlan: deterministicPlan,
      generatedSource: "capability-gateway",
      lockSpokenTextToPlan: true,
      ...(branchGate !== undefined ? { unlockedSeedIds: branchGate.unlockedSeedIds } : {}),
    });
  }

  const classifierVerdict = classifyLearnerEmotionEvent({
    text: input.learnerUtterance,
    traceTags: traceContextTags,
    actorRole: actor.role,
  });
  const emotionTransition = host.applyEmotionEvent(
    session.run.stationRunId,
    input.actorId,
    classifierVerdict.kind,
    {
      atSecond: input.atSecond,
      turnIndex: input.conversationTurn,
    },
  );

  let response: ActorResponseResult;
  try {
    response = await host.modelGateway.generateActorResponse({
      requestId: modelActorResponseRequestId(session.run.stationRunId, actor.actorId, input.conversationTurn),
      stationRunId: session.run.stationRunId,
      scenarioId: host.scenario.scenarioId,
      scenarioVersion: host.scenario.version,
      actorId: actor.actorId,
      actorDisplayName: actor.displayName,
      actorRole: actor.role,
      conversationTurn: input.conversationTurn,
      learnerUtterance: input.learnerUtterance,
      ...(input.movementRequested !== undefined ? { movementRequested: input.movementRequested } : {}),
      ...(input.movementLabel !== undefined ? { movementLabel: input.movementLabel } : {}),
      ...(input.movementCannotDo !== undefined ? { movementCannotDo: input.movementCannotDo } : {}),
      visibleFacts: input.actorContext.visibleMemory.facts,
      hiddenFacts: [],
      retrievedMemoryIds: input.actorContext.retrievedMemoryIds,
      traceContextTags,
      clinicalState: {
        completedTraceTags: [...input.actorContext.clinicalState.completedTraceTags],
        openOrders: input.actorContext.clinicalState.openOrders.map((order) => ({ ...order })),
      },
      policy: actorResponsePolicy,
    });
  } catch (error) {
    session.actorTurnInProgress = null;
    host.appendTrace(session, {
      eventType: "actor.response.failed",
      atSecond: input.atSecond,
      source: "model-gateway",
      actorId: input.actorId,
      ...(primaryTag ? { tag: primaryTag } : {}),
      payload: {
        errorCode: "model_provider_error",
        replyFailure: classifyReplyFailure(error),
        traceContextTags,
        durableEventRef: durableEventRef(session.run.stationRunId, session.nextSequence),
      },
    });
    throw new Error("Actor response generation failed");
  }

  const turnId = `turn_${input.conversationTurn}_${input.actorId}_${input.atSecond}`;
  const boundPreview = bindPersistedActorTurn({
    scenarioId: host.scenario.scenarioId,
    actorId: input.actorId,
    actorDisplayName: actor.displayName,
    actorDemeanor: actor.demeanor ?? "",
    learnerUtterance: input.learnerUtterance,
    traceContextTags,
    responseText: response.text,
    engineEmotion: session.emotionEngines.get(input.actorId)?.currentEmotion,
    ...(branchGate !== undefined ? { unlockedSeedIds: branchGate.unlockedSeedIds } : {}),
    base: {
      turnId,
      stationRunId: session.run.stationRunId,
      actorId: input.actorId,
      atSecond: input.atSecond,
      conversationTurn: input.conversationTurn,
      learnerUtterance: input.learnerUtterance,
      responseKind: response.responseKind,
      traceContextTags,
      durableEventRef: durableEventRef(session.run.stationRunId, session.nextSequence + 1),
      learnerEventSequence: learnerEvent.sequence,
      actorResponseEventSequence: session.nextSequence + 1,
    },
  });
  const boundResponse = boundPreview.authoredBinding
    ? { ...response, text: boundPreview.responseText }
    : response;
  const spokenText = boundPreview.authoredBinding?.spokenText ?? boundResponse.text;
  const committedPlan = buildActorTurnPlan({
    event: classifierVerdict,
    emotionTransition,
    spokenText,
    actor,
    stationRunId: session.run.stationRunId,
    turnId,
    turnIndex: authoredTurn,
    somaticEmotion: null,
    languageProvenance: {
      fallbackUsed: boundResponse.responseKind === "blocked_fallback",
      providerId: boundResponse.provenance.providerId,
    },
  });
  return finalizeCommittedActorTurn({
    host,
    session,
    input,
    actor,
    learnerEvent,
    historyTakingCoverage,
    primaryTag,
    traceContextTags,
    response: boundResponse,
    committedPlan,
    generatedSource: "model-gateway",
    lockSpokenTextToPlan: false,
    ...(branchGate !== undefined ? { unlockedSeedIds: branchGate.unlockedSeedIds } : {}),
  });
}

async function finalizeCommittedActorTurn(args: {
  host: ActorTurnGenerationHost;
  session: SessionRecord;
  input: GenerateActorResponseFromContextInput;
  actor: Scenario["actors"][number];
  learnerEvent: TraceEvent;
  historyTakingCoverage: HistoryTakingCoverageState;
  primaryTag: string | undefined;
  traceContextTags: string[];
  response: ActorResponseResult;
  committedPlan: ActorTurnPlan;
  generatedSource: string;
  lockSpokenTextToPlan: boolean;
  unlockedSeedIds?: readonly string[];
}): Promise<GenerateActorResponseResult> {
  const {
    host,
    session,
    input,
    actor,
    learnerEvent,
    historyTakingCoverage,
    primaryTag,
    traceContextTags,
    committedPlan,
    generatedSource,
    lockSpokenTextToPlan,
  } = args;

  session.actorTurnInProgress = null;
  session.lastSpeakerActorId = input.actorId;

  // PHY12 fix 6 (one place): stage directions never reach the shown/spoken
  // reply, the frozen plan, or the trace. Unchanged text keeps the same plan
  // object (authored plans are frozen and replay-compared by identity).
  const cleanPlanText = stripStageDirections(committedPlan.spokenText);
  const cleanPlan: ActorTurnPlan = cleanPlanText === committedPlan.spokenText
    ? committedPlan
    : { ...committedPlan, spokenText: cleanPlanText };
  session.frozenActorTurnPlans.set(input.actorId, cleanPlan);

  const responseText = lockSpokenTextToPlan ? cleanPlan.spokenText : stripStageDirections(args.response.text);
  const bound = bindPersistedActorTurn({
    scenarioId: host.scenario.scenarioId,
    actorId: input.actorId,
    actorDisplayName: actor.displayName,
    actorDemeanor: actor.demeanor ?? "",
    learnerUtterance: input.learnerUtterance,
    traceContextTags,
    responseText,
    engineEmotion: session.emotionEngines.get(input.actorId)?.currentEmotion,
    ...(args.unlockedSeedIds !== undefined ? { unlockedSeedIds: args.unlockedSeedIds } : {}),
    base: {
      turnId: committedPlan.turnId,
      stationRunId: session.run.stationRunId,
      actorId: input.actorId,
      atSecond: input.atSecond,
      conversationTurn: input.conversationTurn,
      learnerUtterance: input.learnerUtterance,
      responseKind: args.response.responseKind,
      traceContextTags,
      durableEventRef: durableEventRef(session.run.stationRunId, session.nextSequence + 1),
      learnerEventSequence: learnerEvent.sequence,
      actorResponseEventSequence: session.nextSequence + 1,
    },
  });
  const boundResponse = lockSpokenTextToPlan
    ? { ...args.response, text: cleanPlan.spokenText }
    : bound.authoredBinding
      ? { ...args.response, text: stripStageDirections(bound.responseText) }
      : { ...args.response, text: stripStageDirections(args.response.text) };

  const plannedEvent = host.appendTrace(session, {
    eventType: ACTOR_TURN_PLANNED_EVENT_TYPE,
    atSecond: input.atSecond,
    source: generatedSource === "capability-gateway" ? "capability-gateway" : "conversation-policy",
    actorId: input.actorId,
    ...(primaryTag ? { tag: primaryTag } : {}),
    payload: {
      actorTurnPlan: cleanPlan,
      ...(generatedSource === "capability-gateway"
        ? {
            deterministicDialogue: {
              profile: "local-development",
              capabilityId: "model-dialogue",
              providerId: committedPlan.languageProvenance.providerId,
            },
          }
        : {}),
    },
  });
  const replyFacts = replyFactsForResponse(args.response, generatedSource);
  const generatedDurableRef = durableEventRef(session.run.stationRunId, session.nextSequence);
  const actorResponseEvent = host.appendTrace(session, {
    eventType: "actor.response.generated",
    atSecond: input.atSecond,
    source: generatedSource,
    actorId: input.actorId,
    ...(primaryTag ? { tag: primaryTag } : {}),
    payload: {
      text: boundResponse.text,
      responseKind: boundResponse.responseKind,
      traceTags: boundResponse.traceTags,
      provenance: boundResponse.provenance,
      durableEventRef: generatedDurableRef,
      actorTurnPlan: cleanPlan,
      ...replyFacts,
      ...(bound.authoredBinding && !lockSpokenTextToPlan ? { authoredBinding: bound.authoredBinding } : {}),
    },
  });
  const spokenText = lockSpokenTextToPlan ? cleanPlan.spokenText : bound.turn.spokenText;
  const actorTurn: ScenarioRuntimeActorTurn = {
    ...bound.turn,
    responseText: boundResponse.text,
    ...(spokenText !== undefined ? { spokenText } : {}),
    actorResponseEventSequence: actorResponseEvent.sequence,
    durableEventRef: generatedDurableRef,
    actorTurnPlan: cleanPlan,
  };
  await host.durableStore?.saveActorTurn?.(session.run.stationRunId, actorTurn);

  return {
    conversationTurn: input.conversationTurn,
    response: boundResponse,
    learnerEvent,
    actorResponseEvent,
    historyTakingCoverage,
    actorTurnPlan: cleanPlan,
    plannedEvent,
  };
}
