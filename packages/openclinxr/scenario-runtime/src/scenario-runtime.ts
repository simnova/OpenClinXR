import type { ScenarioAssetReadiness } from "@openclinxr/asset-registry";
import {
  type ActorTurnInProgress,
  type ArbitrateTurnTakingInput,
  type ConversationPolicy,
  createDefaultConversationPolicy,
  EmotionEngine,
  type EmotionEventKind,
  type EmotionTransition,
  type HistoryTakingCoverageState,
  type LearnerBargeInInput,
  type TurnTakingDecision,
} from "@openclinxr/conversation-policy";
import { createStationRun, type ScheduledEvent, transitionStation } from "@openclinxr/domain";
import {
  buildReviewPacket,
  evaluateScenarioPublicationReadiness,
  type ScenarioPublicationReadiness,
} from "@openclinxr/review-workflow";
import {
  buildActorModelContext,
  createMultiActorClinicalSession,
  recordClinicalAction as recordSessionClinicalAction,
  routeActorInteraction,
} from "@openclinxr/session-state";
import type { ActorTurnPlan, InteractionEmotion, ReviewPacket, Scenario, TraceEvent } from "@openclinxr/shared-schemas";
import { collectVoiceStream } from "@openclinxr/voice-gateway";
import { generateActorResponseFromContext, type ActorTurnGenerationHost } from "./actor-turn-generation.js";
import { ACTOR_TURN_EXECUTED_EVENT_TYPE, executionFromFrozenPlan } from "./actor-turn-plan.js";
import {
  type AdmittedLearnerEvent,
  type BranchDecisionRecord,
  type BranchSchedulerResult,
  type BranchState,
  evaluateBranchScheduler,
  initialBranchState,
} from "@scenario-runtime-lib/branch-scheduler";
import { acknowledgeContextChannelOnSession, listAvailableContextChannels } from "./context-channel/runtime.js";
import { resolveCaseEmotionPolicy } from "./emotion-policy.js";
import { admitEncounterOrThrow, advanceScheduledEffects, applyScheduledEffects, createEncounterAdmissionHost, type EncounterAdmissionHost, type EncounterAdmissionSnapshot, recordRequirementObservation, type SceneRequirementObservation, type ScheduledEffectResult } from "./encounter-admission-runtime.js";
import { advanceMultiActorEnsemble as advanceTick, type MultiActorEnsembleTurn } from "./multi-actor-encounter/index.js";
import {
  actorInteractionRoutePayload,
  buildProviderHealthSnapshot,
  settleDurableStoreCall,
  voiceSynthesisPolicy,
  voiceSynthesisRequestId,
} from "./provider-support.js";
import {
  appendNoteSubmittedReasoningEvent,
  resolveLearnerEventRecording,
} from "./reasoning-capture/capture.js";
import type {
  EndEncounterInput,
  GenerateActorResponseInput,
  GenerateActorResponseResult,
  InterruptFrozenActorTurnInput,
  InterruptFrozenActorTurnResult,
  InterruptedActorTurnRecord,
  GenerateRoutedActorResponseInput,
  GenerateRoutedActorResponseResult,
  LearnerEventInput,
  ProviderHealthSnapshot,
  RecordRuntimeClinicalActionInput,
  RegisterLearnerBargeInResult,
  RouteRuntimeActorInteractionInput,
  RouteRuntimeActorInteractionResult,
  RuntimeSessionSummary,
  SaveFacultyScoreDraftInput,
  ScenarioPublicationReadinessInput,
  ScenarioRuntimeOptions,
  SessionRecord,
  StartEncounterInput,
  StartNoteInput,
  StartSessionInput,
  SubmitNoteInput,
  SubmitNoteResult,
  SynthesizeActorSpeechInput,
  SynthesizeActorSpeechResult,
} from "./runtime-types.js";
import { recachedMouthCuesFromAudioEvents } from "./recached-mouth-cues-from-audio-events.js";
import {
  appendAssembledPhase,
  assembledDomainAtSecond,
  type TraceEventInput,
  traceEvent,
  validateAssembledStationContext,
  withDurableEventRef,
} from "./trace.js";
import { executeWorldAffordanceOnSession, listAvailableWorldAffordances } from "./world-affordance/runtime.js";

export class ScenarioRuntime {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly conversationPolicy: ConversationPolicy;

  constructor(private readonly options: ScenarioRuntimeOptions) {
    this.conversationPolicy = options.conversationPolicy ?? createDefaultConversationPolicy();
  }

  /** The case this runtime serves (PHY10: the API reads placement/posture for exam requests). */
  get scenario(): Scenario {
    return this.options.scenario;
  }

  async startSession(input: StartSessionInput): Promise<RuntimeSessionSummary> {
    if (!input.consentAccepted) {
      throw new Error("Consent is required before starting a station session");
    }

    const assembledStation = input.assembledStation
      ? validateAssembledStationContext(input.assembledStation, this.options.scenario.scenarioId)
      : undefined;
    const run = createStationRun(this.options.scenario.scenarioId, input.learnerId);
    const identity = { stationRunId: run.stationRunId, scenarioId: this.options.scenario.scenarioId };
    const frozenBranchSeeds = this.options.branchScheduling?.seedForSession(identity);
    const branchSeedList =
      frozenBranchSeeds === undefined ? undefined : Array.isArray(frozenBranchSeeds) ? frozenBranchSeeds : [frozenBranchSeeds];
    if (branchSeedList) {
      for (const frozenBranchSeed of branchSeedList) {
        for (const key of ["stationRunId", "scenarioId"] as const) {
          if (frozenBranchSeed[key] !== identity[key]) {
            throw new Error(`FrozenCaseSeed ${key} ${frozenBranchSeed[key]} ≠ session ${identity[key]}`);
          }
        }
      }
    }
    this.options.ledger.append(traceEvent({ stationRunId: run.stationRunId, sequence: 0, eventType: "station.started", atSecond: 0, source: "system" }));
    this.options.ledger.append(traceEvent({ stationRunId: run.stationRunId, sequence: 1, eventType: "consent.accepted", atSecond: 0, source: "learner" }));
    const historyTakingCoverageSpec = this.conversationPolicy.buildHistoryTakingCoverageSpec(this.options.scenario);
    const emotionPolicy = resolveCaseEmotionPolicy(this.options.scenario);
    const emotionEngines = new Map<string, EmotionEngine>();
    for (const actor of this.options.scenario.actors) {
      emotionEngines.set(actor.actorId, new EmotionEngine(emotionPolicy.baseline));
    }
    const sessionRecord: SessionRecord = {
      run,
      multiActorSession: createMultiActorClinicalSession({
        scenario: this.options.scenario,
        stationRunId: run.stationRunId,
      }),
      nextSequence: 2,
      actorTurnInProgress: null,
      historyTakingCoverageSpec,
      historyTakingCoverage: this.conversationPolicy.initialHistoryTakingCoverageState(historyTakingCoverageSpec),
      lastSpeakerActorId: null,
      emotionEngines,
      emotionPolicy,
      frozenActorTurnPlans: new Map(),
      interruptedActorTurns: new Map(),
      emittedScheduledEventIds: new Set<string>(),
      requirementObservations: new Map(),
      scheduledEffectAttempts: new Map(),
    };
    if (assembledStation) {
      sessionRecord.assembledStation = assembledStation;
    }
    if (branchSeedList && branchSeedList.length > 0) {
      sessionRecord.branchSeeds = branchSeedList;
      sessionRecord.branchStates = branchSeedList.map((seed) => initialBranchState(seed));
      sessionRecord.branchAdmittedPrefix = [];
      sessionRecord.unlockedDialogueSeedIds = new Set();
    }
    this.sessions.set(run.stationRunId, sessionRecord);

    return {
      stationRunId: run.stationRunId,
      scenarioId: this.options.scenario.scenarioId,
      phase: run.phase,
    };
  }

  startEncounter(stationRunId: string, input: StartEncounterInput): RuntimeSessionSummary {
    const session = this.requireSession(stationRunId);
    const domainAtSecond = assembledDomainAtSecond(session, input.atSecond, session.assembledStation?.formTiming.encounter, "encounter.started");
    admitEncounterOrThrow(this.admissionHost(), session, domainAtSecond);
    session.run = transitionStation(session.run, { type: "START_ENCOUNTER", atSecond: domainAtSecond });
    if (session.assembledStation) {
      appendAssembledPhase(session, this.options.ledger, "encounter.started", "encounter", input.atSecond, session.assembledStation.formTiming.encounter);
    } else {
      this.options.ledger.append(
        traceEvent({
          stationRunId,
          sequence: session.nextSequence,
          eventType: "encounter.started",
          atSecond: input.atSecond,
          source: "system",
        }),
      );
      session.nextSequence += 1;
    }

    return {
      stationRunId,
      scenarioId: this.options.scenario.scenarioId,
      phase: session.run.phase,
    };
  }

  endEncounter(stationRunId: string, input: EndEncounterInput): RuntimeSessionSummary {
    const session = this.requireSession(stationRunId);
    const domainAtSecond = assembledDomainAtSecond(session, input.atSecond, session.assembledStation?.formTiming.encounter, "encounter.ended");
    session.run = transitionStation(session.run, { type: "END_ENCOUNTER", atSecond: domainAtSecond });
    if (session.assembledStation) {
      appendAssembledPhase(session, this.options.ledger, "encounter.ended", "encounter", input.atSecond, session.assembledStation.formTiming.encounter);
    } else {
      this.options.ledger.append(
        traceEvent({
          stationRunId,
          sequence: session.nextSequence,
          eventType: "encounter.ended",
          atSecond: input.atSecond,
          source: "system",
        }),
      );
      session.nextSequence += 1;
    }
    return {
      stationRunId,
      scenarioId: this.options.scenario.scenarioId,
      phase: session.run.phase,
    };
  }

  startNote(stationRunId: string, input: StartNoteInput): RuntimeSessionSummary {
    const session = this.requireSession(stationRunId);
    if (session.run.phase !== "note") {
      throw new Error(`Cannot start note during ${session.run.phase}`);
    }
    if (session.assembledStation) {
      appendAssembledPhase(session, this.options.ledger, "note.started", "note", input.atSecond, session.assembledStation.formTiming.note);
    }
    return {
      stationRunId,
      scenarioId: this.options.scenario.scenarioId,
      phase: session.run.phase,
    };
  }

  appendLearnerEvent(stationRunId: string, input: LearnerEventInput): TraceEvent {
    const session = this.requireSession(stationRunId);
    const recording = resolveLearnerEventRecording(
      {
        eventType: input.eventType,
        sequence: session.nextSequence,
        stationRunId,
        ...(input.payload ? { payload: input.payload } : {}),
      },
      this.options.ledger.replay(stationRunId),
    );
    const eventInput: TraceEventInput = {
      stationRunId,
      sequence: session.nextSequence,
      eventType: recording.eventType,
      atSecond: input.atSecond,
      source: "learner",
      payload: recording.payload,
    };
    if (input.tag) {
      eventInput.tag = input.tag;
    }
    if (input.actorId) {
      eventInput.actorId = input.actorId;
    }
    const scheduling = this.options.branchScheduling;
    let commitBranch: (() => void) | undefined;
    if (scheduling && session.branchSeeds && session.branchSeeds.length > 0 && session.branchStates && session.run.phase === "encounter") {
      const { sequence, atSecond, eventType, source, tag } = eventInput;
      const admitted: AdmittedLearnerEvent = { stationRunId, sequence, atSecond, eventType, source, ...(tag ? { tag } : {}) };
      const prefix = [...(session.branchAdmittedPrefix ?? []), admitted];
      const fold = this.evaluateBranchFold(session, prefix, scheduling.policyVersion);
      eventInput.payload = { ...(eventInput.payload ?? {}), branchScheduling: branchSchedulingPayload(session.branchSeeds.length, fold) };
      if (fold.ok) {
        commitBranch = () => {
          session.branchAdmittedPrefix = prefix;
          session.branchStates = fold.nextStates;
          for (const decision of fold.decisions) {
            this.noteUnlockedDialogueSeed(session, decision.actorCue.payload["seedId"]);
          }
        };
      }
    }
    const event = traceEvent(eventInput);
    this.options.ledger.append(event);
    commitBranch?.();
    session.nextSequence += 1;
    return event;
  }

  recordClinicalAction(stationRunId: string, input: RecordRuntimeClinicalActionInput): TraceEvent {
    const session = this.requireSession(stationRunId);
    session.multiActorSession = recordSessionClinicalAction(session.multiActorSession, input);
    const actorContext = buildActorModelContext(session.multiActorSession, input.actorId);

    return this.appendTrace(session, {
      eventType: "clinical.action.recorded",
      atSecond: input.atSecond,
      source: "session-state",
      actorId: input.actorId,
      tag: input.traceTag,
      payload: {
        actionType: input.actionType,
        label: input.label,
        completedTraceTags: actorContext.clinicalState.completedTraceTags,
        openOrderCount: actorContext.clinicalState.openOrders.length,
        findingCount: session.multiActorSession.clinicalState.findings.length,
      },
    });
  }

  /** A movement the actor agreed to that then could not be played. Evidence only: nobody said or did anything. */
  recordActorMovementFailure(
    stationRunId: string,
    input: { atSecond: number; actorId: string; movementId: string; reason: string },
  ): TraceEvent {
    return this.appendTrace(this.requireSession(stationRunId), {
      eventType: "actor.movement.failed",
      atSecond: input.atSecond,
      source: "session-state",
      actorId: input.actorId,
      payload: { movementId: input.movementId, reason: input.reason },
    });
  }

  routeActorInteractionTurn(
    stationRunId: string,
    input: RouteRuntimeActorInteractionInput,
  ): RouteRuntimeActorInteractionResult {
    const session = this.requireSession(stationRunId);
    const routed = routeActorInteraction(session.multiActorSession, input);
    session.multiActorSession = routed.updatedSession;

    const actorContext = buildActorModelContext(session.multiActorSession, routed.routedActorId);
    const primaryTag = input.traceContextTags?.[0];
    const interactionEvent = this.appendTrace(session, {
      eventType: "actor.interaction.routed",
      atSecond: input.atSecond,
      source: "session-state",
      actorId: routed.routedActorId,
      ...(primaryTag ? { tag: primaryTag } : {}),
      payload: withDurableEventRef(
        actorInteractionRoutePayload(input, routed.routingReason),
        stationRunId,
        session.nextSequence,
      ),
    });

    return {
      routedActorId: routed.routedActorId,
      routingReason: routed.routingReason,
      conversationTurn: actorContext.conversationTurn,
      actorContext,
      interactionEvent,
    };
  }

  async generateActorResponse(stationRunId: string, input: GenerateActorResponseInput): Promise<GenerateActorResponseResult> {
    const session = this.requireSession(stationRunId);
    const actorContext = buildActorModelContext(session.multiActorSession, input.actorId);
    return generateActorResponseFromContext(this.actorTurnGenerationHost(), session, {
      ...input,
      actorContext,
      conversationTurn: this.actorResponseTurnCount(stationRunId, input.actorId) + 1,
    });
  }

  async generateRoutedActorResponse(
    stationRunId: string,
    input: GenerateRoutedActorResponseInput,
  ): Promise<GenerateRoutedActorResponseResult> {
    const routed = this.routeActorInteractionTurn(stationRunId, input);
    const session = this.requireSession(stationRunId);
    const turnTakingDecision = this.turnTakingDecision(stationRunId, {
      routedActorId: routed.routedActorId,
      learnerUtterance: input.learnerUtterance,
      conversationTurn: routed.actorContext.conversationTurn,
    });
    const generated = await generateActorResponseFromContext(this.actorTurnGenerationHost(), session, {
      actorId: routed.routedActorId,
      learnerUtterance: input.learnerUtterance,
      atSecond: input.atSecond,
      ...(input.traceContextTags ? { traceContextTags: input.traceContextTags } : {}),
      actorContext: routed.actorContext,
      conversationTurn: routed.actorContext.conversationTurn,
    });
    return {
      ...generated,
      routedActorId: routed.routedActorId,
      routingReason: routed.routingReason,
      routeEvent: routed.interactionEvent,
      turnTakingDecision,
    };
  }

  /** Register a learner barge-in against any in-progress actor turn. */
  registerLearnerBargeIn(stationRunId: string, input: LearnerBargeInInput): RegisterLearnerBargeInResult {
    const session = this.requireSession(stationRunId);
    const resolution = this.conversationPolicy.resolveLearnerBargeIn(session.actorTurnInProgress, input);
    if (resolution.outcome === "actor_turn_interrupted") {
      session.actorTurnInProgress = null;
    }
    const event = this.appendTrace(session, {
      eventType: "conversation.learner.barge_in",
      atSecond: input.atSecond,
      source: "conversation-policy",
      tag: resolution.bargeInTraceTag,
      ...(resolution.interruptedActorId ? { actorId: resolution.interruptedActorId } : {}),
      payload: {
        outcome: resolution.outcome,
        bargeInTraceTag: resolution.bargeInTraceTag,
        interruptedActorId: resolution.interruptedActorId,
        interruptedAtSecond: resolution.interruptedAtSecond,
        truncatedResponse: resolution.truncatedResponse,
        yieldedToLearner: resolution.yieldedToLearner,
        claimScope: resolution.claimScope,
        notEvidenceFor: [...resolution.notEvidenceFor],
        ...(input.learnerUtterance ? { learnerUtterance: input.learnerUtterance } : {}),
      },
    });
    return { resolution, event };
  }

  /**
   * Learner speech started during a frozen actor turn (live voice path): execute
   * the frozen plan through the voice gateway, carry the STT barge-in onto that
   * envelope, and record what was really said aloud before the cut. A second
   * call for the same turn is an idempotent replay with no new trace events.
   */
  async interruptFrozenActorTurn(
    stationRunId: string,
    input: InterruptFrozenActorTurnInput,
  ): Promise<InterruptFrozenActorTurnResult> {
    const session = this.requireSession(stationRunId);
    const plan = session.frozenActorTurnPlans.get(input.actorId);
    if (!plan) {
      throw new Error(`Actor not found: ${input.actorId}`);
    }
    if (input.turnId !== undefined && input.turnId !== plan.turnId) {
      throw new Error(`Cannot interrupt turn ${input.turnId}: the frozen turn is ${plan.turnId}`);
    }
    const prior = session.interruptedActorTurns.get(plan.turnId);
    if (prior) {
      return {
        outcome: "duplicate_interruption",
        duplicate: true,
        actorId: input.actorId,
        turnId: prior.turnId,
        planId: plan.planId,
        interruptionId: prior.interruptionId,
        atSecond: prior.atSecond,
        clockMs: prior.clockMs,
        truncatedSpokenText: prior.truncatedSpokenText,
        deliveredAudioChunkCount: prior.deliveredAudioChunkCount,
        actorTurnExecution: prior.actorTurnExecution,
        cancelledModalities: prior.cancelledModalities,
        bargeInEvent: prior.bargeInEvent,
      };
    }
    const elapsedMs = Math.max(0, Math.trunc(input.elapsedMsInTurn));
    const clockMs = Math.max(0, Math.trunc(input.atSecond * 1000));
    const startedAtMs = Math.max(0, clockMs - elapsedMs);
    const inProgress: ActorTurnInProgress = {
      actorId: plan.actorId,
      conversationTurn: plan.turnIndex + 1,
      startedAtSecond: Math.floor(startedAtMs / 1000),
      startedAtMs,
      stationRunId,
      turnId: plan.turnId,
      planId: plan.planId,
      ...(input.learnerUtterance !== undefined ? { learnerUtterance: input.learnerUtterance } : {}),
    };
    session.actorTurnInProgress = inProgress;
    const { event: bargeInEvent } = this.registerLearnerBargeIn(stationRunId, {
      atSecond: input.atSecond,
      atMs: clockMs,
      stationRunId,
      turnId: plan.turnId,
      ...(input.learnerUtterance !== undefined ? { learnerUtterance: input.learnerUtterance } : {}),
    });
    const stt = this.options.voiceGateway.transcribeLearnerAudio({
      stationRunId,
      streamId: input.streamId ?? "learner-mic",
      pcmOrFixtureId: input.learnerUtterance !== undefined
        ? new TextEncoder().encode(input.learnerUtterance)
        : "fixture:chest-onset",
      isFinal: false,
      bargeIn: true,
      atMs: clockMs,
      turnId: plan.turnId,
    });
    const { envelope, carry } = await this.options.voiceGateway.interruptFrozenActorTurn({ plan, stt, inProgress });
    let deliveredAudioChunkCount = 0;
    let deliveredMs = 0;
    for (const audioEvent of envelope.audioEvents) {
      deliveredMs += audioEvent.durationMs;
      if (deliveredMs <= elapsedMs) {
        deliveredAudioChunkCount += 1;
      } else {
        break;
      }
    }
    const tokens = plan.spokenText.trim().split(/\s+/).filter((token) => token.length > 0);
    const truncatedSpokenText = tokens.slice(0, deliveredAudioChunkCount).join(" ");
    const recorded: InterruptedActorTurnRecord = {
      turnId: plan.turnId,
      atSecond: input.atSecond,
      clockMs: carry.event.clockMs,
      interruptionId: carry.event.interruptionId,
      truncatedSpokenText,
      deliveredAudioChunkCount,
      actorTurnExecution: carry.event.actorTurnExecution,
      cancelledModalities: carry.event.cancelledModalities,
      bargeInEvent,
    };
    session.interruptedActorTurns.set(plan.turnId, recorded);
    this.appendTrace(session, {
      eventType: "actor_turn.learner_barge_in",
      atSecond: input.atSecond,
      source: "voice-gateway",
      actorId: plan.actorId,
      tag: "learner_barge_in",
      payload: { event: carry.event, truncatedSpokenText, interruptedAtSecond: input.atSecond },
    });
    this.appendTrace(session, {
      eventType: ACTOR_TURN_EXECUTED_EVENT_TYPE,
      atSecond: input.atSecond,
      source: "voice-gateway",
      actorId: plan.actorId,
      payload: { actorTurnExecution: carry.event.actorTurnExecution, truncatedSpokenText },
    });
    return {
      outcome: carry.resolution.outcome,
      duplicate: false,
      actorId: plan.actorId,
      turnId: plan.turnId,
      planId: plan.planId,
      interruptionId: carry.event.interruptionId,
      atSecond: input.atSecond,
      clockMs: carry.event.clockMs,
      truncatedSpokenText,
      deliveredAudioChunkCount,
      actorTurnExecution: carry.event.actorTurnExecution,
      cancelledModalities: carry.event.cancelledModalities,
      bargeInEvent,
    };
  }

  /** Apply an emotion event; emits emotion_transition only when the emotion changes. */
  applyEmotionEvent(
    stationRunId: string,
    actorId: string,
    kind: EmotionEventKind,
    opts?: { atSecond?: number; turnIndex?: number },
  ): EmotionTransition {
    const session = this.requireSession(stationRunId);
    const engine = session.emotionEngines.get(actorId);
    if (!engine) {
      throw new Error(`No emotion engine for actor: ${actorId}`);
    }

    const atSecond = opts?.atSecond ?? 0;
    const transition = engine.transition({ kind }, session.emotionPolicy, opts?.turnIndex);

    if (transition.changed) {
      this.appendTrace(session, {
        eventType: "emotion_transition",
        atSecond,
        source: "emotion-engine",
        actorId,
        payload: {
          from: transition.from,
          to: transition.to,
          trigger: transition.trigger,
          turnIndex: transition.turnIndex,
        },
      });
    }

    return transition;
  }

  /** Frozen ActorTurnPlan for an actor, if generateActorResponse has committed one. */
  getFrozenActorTurnPlan(stationRunId: string, actorId: string): ActorTurnPlan | undefined {
    return this.requireSession(stationRunId).frozenActorTurnPlans.get(actorId);
  }

  /** Return the current InteractionEmotion for an actor in a session. */
  getActorEmotion(stationRunId: string, actorId: string): InteractionEmotion {
    const session = this.requireSession(stationRunId);
    const engine = session.emotionEngines.get(actorId);
    if (!engine) {
      throw new Error(`No emotion engine for actor: ${actorId}`);
    }
    return engine.currentEmotion;
  }

  /** History-taking coverage for a session (traced, not scored). */
  historyTakingCoverage(stationRunId: string): HistoryTakingCoverageState {
    return this.requireSession(stationRunId).historyTakingCoverage;
  }

  /** Deterministic who-speaks-next from session last speaker + scenario actors. */
  turnTakingDecision(
    stationRunId: string,
    input: {
      routedActorId?: string | null;
      learnerUtterance?: string;
      conversationTurn?: number;
    } = {},
  ): TurnTakingDecision {
    const session = this.requireSession(stationRunId);
    const actors = this.options.scenario.actors.map((actor) => ({
      actorId: actor.actorId,
      role: actor.role,
    }));
    const arbitrateInput: ArbitrateTurnTakingInput = {
      actors,
      lastActorId: session.lastSpeakerActorId,
      conversationTurn: input.conversationTurn ?? this.nextConversationTurnHint(stationRunId),
      ...(input.routedActorId !== undefined ? { routedActorId: input.routedActorId } : {}),
      ...(input.learnerUtterance !== undefined ? { learnerUtterance: input.learnerUtterance } : {}),
    };
    return this.conversationPolicy.arbitrateTurnTaking(arbitrateInput);
  }

  async synthesizeActorSpeech(stationRunId: string, input: SynthesizeActorSpeechInput): Promise<SynthesizeActorSpeechResult> {
    const session = this.requireSession(stationRunId);
    const actor = this.options.scenario.actors.find((candidate) => candidate.actorId === input.actorId);
    if (!actor) {
      throw new Error(`Actor not found: ${input.actorId}`);
    }
    const frozenPlan = session.frozenActorTurnPlans.get(input.actorId);
    if (!frozenPlan) {
      throw new Error("ActorTurnPlan must be frozen before speech render");
    }

    const voiceId = frozenPlan.voiceId;
    const actorTurnExecution = executionFromFrozenPlan(frozenPlan);
    const audioEvents = await collectVoiceStream(
      this.options.voiceGateway.synthesize({
        requestId: voiceSynthesisRequestId(stationRunId, input.actorId, voiceId),
        stationRunId,
        actorId: input.actorId,
        voiceId,
        text: frozenPlan.spokenTextForTts,
        performancePlanId: frozenPlan.performancePlanId, prosodySpeed: frozenPlan.prosody.speed,
        policy: voiceSynthesisPolicy,
      }),
    );
    const audioTraceEvents = audioEvents.map((audioEvent) =>
      this.appendTrace(session, {
        eventType: "voice.audio.generated",
        atSecond: input.atSecond,
        source: "voice-gateway",
        actorId: input.actorId,
        payload: {
          voiceId,
          audioFormat: audioEvent.audioFormat,
          chunkIndex: audioEvent.chunkIndex,
          durationMs: audioEvent.durationMs,
          visemeCue: audioEvent.visemeCue,
          provenance: audioEvent.provenance,
          actorTurnExecution,
        },
      }),
    );
    const executedEvent = this.appendTrace(session, {
      eventType: ACTOR_TURN_EXECUTED_EVENT_TYPE,
      atSecond: input.atSecond,
      source: "voice-gateway",
      actorId: input.actorId,
      payload: { actorTurnExecution },
    });

    const recachedMouthCues = recachedMouthCuesFromAudioEvents(audioEvents);
    return { audioEvents, traceEvents: [...audioTraceEvents, executedEvent], actorTurnExecution, recachedMouthCues };
  }

  submitNote(stationRunId: string, input: SubmitNoteInput): SubmitNoteResult {
    const session = this.requireSession(stationRunId);
    const assembled = session.assembledStation;
    if (!assembled && session.run.phase === "encounter") {
      session.run = transitionStation(session.run, { type: "END_ENCOUNTER", atSecond: 960 });
      this.options.ledger.append(
        traceEvent({
          stationRunId,
          sequence: session.nextSequence,
          eventType: "encounter.ended",
          atSecond: 960,
          source: "system",
        }),
      );
      session.nextSequence += 1;
    }
    const domainAtSecond = assembled
      ? assembledDomainAtSecond(session, input.atSecond, assembled.formTiming.note, "note.submitted")
      : input.atSecond;
    session.run = transitionStation(session.run, {
      type: "SUBMIT_NOTE",
      atSecond: domainAtSecond,
      noteText: input.text,
    });
    appendNoteSubmittedReasoningEvent(session, this.options.ledger, input);
    if (assembled) {
      appendAssembledPhase(
        session,
        this.options.ledger,
        "station.advanced",
        "complete",
        input.atSecond,
        assembled.formTiming.note,
        input.advanceReason ?? "patient_note_submitted_advancing",
      );
    }

    return {
      phase: session.run.phase,
      note: session.run.note,
    };
  }

  reviewPacket(stationRunId: string): ReviewPacket {
    const packet = this.buildReviewPacketForSession(stationRunId);
    settleDurableStoreCall(this.options.durableStore?.saveReviewPacket?.(stationRunId, packet));
    return packet;
  }

  /** Build review packet and await optional durableStore.saveReviewPacket. */
  async reviewPacketAndPersist(stationRunId: string): Promise<ReviewPacket> {
    const packet = this.buildReviewPacketForSession(stationRunId);
    await this.options.durableStore?.saveReviewPacket?.(stationRunId, packet);
    return packet;
  }

  saveFacultyScoreDraft(stationRunId: string, input: SaveFacultyScoreDraftInput): ReviewPacket {
    const session = this.requireSession(stationRunId);
    const reviewerId = input.reviewerId.trim();
    const comments = input.comments.trim();
    if (reviewerId.length === 0) {
      throw new Error("Faculty score draft requires reviewerId");
    }
    if (comments.length === 0) {
      throw new Error("Faculty score draft requires comments");
    }

    session.facultyScoreDraft = {
      reviewerId,
      status: "draft",
      comments,
    };
    this.options.ledger.append(traceEvent({
      stationRunId,
      sequence: session.nextSequence,
      eventType: "faculty.score_draft.saved",
      atSecond: session.run.note?.submittedAtSecond ?? 0,
      source: "faculty",
      payload: {
        reviewerId,
        rubricScoreCount: Object.keys(input.rubricScores).length,
      },
    }));
    session.nextSequence += 1;

    return this.reviewPacket(stationRunId);
  }

  traceEvents(stationRunId: string): TraceEvent[] {
    this.requireSession(stationRunId);
    return this.options.ledger.replay(stationRunId);
  }

  async providerHealth(): Promise<ProviderHealthSnapshot> {
    const [modelHealth, voiceHealth] = await Promise.all([this.options.modelGateway.health(), this.options.voiceGateway.health()]);
    // Snapshot describes what is actually wired — not a fixed four-id roster.
    return buildProviderHealthSnapshot(modelHealth, voiceHealth);
  }

  assetReadiness(): ScenarioAssetReadiness {
    return this.options.assetRegistry.evaluateScenarioReadiness(this.options.scenario);
  }

  /** Events newly due at or before `atSecond`, applied at the effect consumer when wired. */
  advanceScheduledEvents(stationRunId: string, atSecond: number): ScheduledEvent[] {
    return advanceScheduledEffects(this.admissionHost(), this.requireSession(stationRunId), atSecond);
  }
  availableContextChannels(stationRunId: string, atSecond: number) {
    return listAvailableContextChannels(this.requireSession(stationRunId), this.options.scenario, atSecond);
  }
  acknowledgeContextChannel(stationRunId: string, input: { channelId: string; modality: "viewed" | "heard"; atSecond: number }) {
    const session = this.requireSession(stationRunId);
    return acknowledgeContextChannelOnSession(session, this.options.scenario, input, (eventInput) => this.appendTrace(session, eventInput));
  }
  availableWorldAffordances(stationRunId: string, atSecond: number) {
    return listAvailableWorldAffordances(this.requireSession(stationRunId), this.options.scenario, atSecond);
  }
  executeWorldAffordance(stationRunId: string, input: { affordanceId: string; kind: "inspect" | "use" | "move" | "request-exam" | "observe-result"; atSecond: number; stationId: string; bundleId: string; actorId?: string; equipmentId?: string; examRunId?: string; stationOrder?: number }) {
    return executeWorldAffordanceOnSession(this.requireSession(stationRunId), this.options.scenario, input, this.appendTrace.bind(this));
  }
  advanceEnsemble(stationRunId: string, atSecond: number): MultiActorEnsembleTurn | null {
    const session = this.requireSession(stationRunId);
    return advanceTick(
      {
        scenario: this.options.scenario,
        atSecond,
        stationRunId,
        learnerUtterance: "",
        emittedEventIds: session.emittedScheduledEventIds,
        priorTurnOwnerActorIds: session.lastSpeakerActorId === null ? [] : [session.lastSpeakerActorId],
        ledgerSequence: session.nextSequence,
      },
      (traceInput) => this.appendTrace(session, traceInput),
    );
  }
  recordRequirementObservation(stationRunId: string, observation: SceneRequirementObservation): SceneRequirementObservation {
    return recordRequirementObservation(this.admissionHost(), this.requireSession(stationRunId), observation);
  }
  encounterAdmissionSnapshot(stationRunId: string): EncounterAdmissionSnapshot | undefined {
    return this.requireSession(stationRunId).encounterAdmission;
  }
  /** Apply scheduled effects due at `atSecond` at the consumer, with retry and stop. */
  applyScheduledEffects(stationRunId: string, atSecond: number): ScheduledEffectResult {
    return applyScheduledEffects(this.admissionHost(), this.requireSession(stationRunId), atSecond);
  }
  private admissionHost(): EncounterAdmissionHost {
    return createEncounterAdmissionHost(this.options.scenario, this.options.encounterAdmission, this.appendTrace.bind(this));
  }
  scenarioPublicationReadiness(input: ScenarioPublicationReadinessInput): ScenarioPublicationReadiness {
    return evaluateScenarioPublicationReadiness({
      scenario: this.options.scenario,
      targetUse: input.targetUse,
      reviewerEvidence: input.reviewerEvidence,
      assetReadiness: this.assetReadiness(),
      ...(input.attestationVerifier ? { attestationVerifier: input.attestationVerifier } : {}),
    });
  }

  private requireSession(stationRunId: string): SessionRecord {
    const session = this.sessions.get(stationRunId);
    if (!session) throw new Error(`Session not found: ${stationRunId}`);
    return session;
  }

  private buildReviewPacketForSession(stationRunId: string): ReviewPacket {
    const session = this.requireSession(stationRunId);
    return buildReviewPacket({
      stationRunId,
      scenarioId: this.options.scenario.scenarioId,
      requiredTraceTags: this.options.scenario.requiredTraceTags,
      traceEvents: this.options.ledger.replay(stationRunId),
      ...(session.run.note ? { patientNote: session.run.note } : {}),
      facultyScoreDraft: session.facultyScoreDraft ?? {
        reviewerId: "faculty_001",
        status: "draft",
        comments: "Generated from local in-memory scenario runtime.",
      },
    });
  }

  private appendTrace(
    session: SessionRecord,
    input: {
      eventType: string;
      atSecond: number;
      source: string;
      actorId?: string;
      tag?: string;
      payload?: Record<string, unknown>;
    },
  ): TraceEvent {
    const event = traceEvent({
      stationRunId: session.run.stationRunId,
      sequence: session.nextSequence,
      eventType: input.eventType,
      atSecond: input.atSecond,
      source: input.source,
      ...(input.actorId ? { actorId: input.actorId } : {}),
      ...(input.tag ? { tag: input.tag } : {}),
      ...(input.payload ? { payload: input.payload } : {}),
    });
    this.options.ledger.append(event);
    session.nextSequence += 1;
    return event;
  }

  private actorResponseTurnCount(stationRunId: string, actorId: string): number {
    return this.options.ledger.replay(stationRunId).filter((event) =>
      (event.eventType === "actor.response.generated" || event.eventType === "actor.response.failed") && event.actorId === actorId
    ).length;
  }

  private nextConversationTurnHint(stationRunId: string): number {
    return this.options.ledger.replay(stationRunId).filter((event) =>
      event.eventType === "actor.response.generated" || event.eventType === "actor.response.failed"
    ).length + 1;
  }

  private applyHistoryTakingCoverageUpdate(
    session: SessionRecord,
    input: {
      atSecond: number;
      learnerUtterance: string;
      traceContextTags: string[];
    },
  ): HistoryTakingCoverageState {
    const update = this.conversationPolicy.updateHistoryTakingCoverage(
      session.historyTakingCoverage,
      {
        traceTags: input.traceContextTags,
        learnerUtterance: input.learnerUtterance,
      },
      session.historyTakingCoverageSpec,
    );
    session.historyTakingCoverage = update.state;

    // Emit only on state CHANGE (newly covered domains) so unchanged paths stay lean.
    if (update.newlyCoveredDomainIds.length > 0) {
      const singleNewTag =
        update.newlyCoveredDomainIds.length === 1
          ? update.state.coverageTraceTags.find((tag) =>
            tag === `history_coverage:${update.newlyCoveredDomainIds[0]}`
          )
          : undefined;
      this.appendTrace(session, {
        eventType: "conversation.history_coverage.updated",
        atSecond: input.atSecond,
        source: "conversation-policy",
        ...(singleNewTag ? { tag: singleNewTag } : {}),
        payload: {
          coveredDomainIds: [...update.state.coveredDomainIds],
          missingDomainIds: [...update.state.missingDomainIds],
          newlyCoveredDomainIds: [...update.newlyCoveredDomainIds],
          coveragePercent: update.state.coveragePercent,
          coverageTraceTags: [...update.state.coverageTraceTags],
          claimScope: update.state.claimScope,
          notEvidenceFor: [...update.state.notEvidenceFor],
        },
      });
    }

    return update.state;
  }

  private noteUnlockedDialogueSeed(session: SessionRecord, seedId: unknown): void {
    if (typeof seedId !== "string" || seedId === "") {
      return;
    }
    session.unlockedDialogueSeedIds ??= new Set();
    session.unlockedDialogueSeedIds.add(seedId);
  }

  /**
   * Folds the current turn's primary tag through the branch scheduler at the
   * point the server picks the answer. The learner utterance event that
   * follows carries this sequence, so the decision lands on that event.
   */
  private branchGateForTurn(input: {
    session: SessionRecord;
    actorId: string;
    atSecond: number;
    traceContextTags: readonly string[];
  }): { unlockedSeedIds: readonly string[]; branchScheduling?: unknown } {
    const { session } = input;
    const unlocked = [...(session.unlockedDialogueSeedIds ?? [])];
    const scheduling = this.options.branchScheduling;
    if (!scheduling || !session.branchSeeds || session.branchSeeds.length === 0 || !session.branchStates || session.run.phase !== "encounter") {
      return { unlockedSeedIds: unlocked };
    }
    const primaryTag = input.traceContextTags[0];
    const admitted: AdmittedLearnerEvent = {
      stationRunId: session.run.stationRunId,
      sequence: session.nextSequence,
      atSecond: input.atSecond,
      eventType: "learner.utterance",
      source: "learner",
      ...(primaryTag ? { tag: primaryTag } : {}),
    };
    const prefix = [...(session.branchAdmittedPrefix ?? []), admitted];
    const fold = this.evaluateBranchFold(session, prefix, scheduling.policyVersion);
    if (!fold.ok) {
      return {
        unlockedSeedIds: unlocked,
        branchScheduling: { ok: false as const, reason: fold.reason, detail: fold.detail },
      };
    }
    session.branchAdmittedPrefix = prefix;
    session.branchStates = fold.nextStates;
    for (const decision of fold.decisions) {
      this.noteUnlockedDialogueSeed(session, decision.actorCue.payload["seedId"]);
    }
    return {
      unlockedSeedIds: [...(session.unlockedDialogueSeedIds ?? [])],
      branchScheduling: branchSchedulingPayload(session.branchSeeds.length, fold),
    };
  }

  /**
   * Folds one admitted prefix through every lock seed in the session. A
   * refusal from any seed refuses the whole fold and commits nothing, so
   * lock states never diverge from the stored prefix.
   */
  private evaluateBranchFold(
    session: SessionRecord,
    prefix: readonly AdmittedLearnerEvent[],
    policyVersion: string,
  ): { ok: true; decisions: BranchDecisionRecord[]; nextStates: BranchState[] } | Extract<BranchSchedulerResult, { ok: false }> {
    const seeds = session.branchSeeds ?? [];
    const states = session.branchStates ?? [];
    const decisions: BranchDecisionRecord[] = [];
    const nextStates: BranchState[] = [];
    for (let index = 0; index < seeds.length; index += 1) {
      const seed = seeds[index];
      const current = states[index];
      if (seed === undefined || current === undefined) continue;
      const result = evaluateBranchScheduler({
        seed,
        admittedLearnerEvents: prefix,
        current,
        policyVersion,
      });
      if (!result.ok) {
        return result;
      }
      decisions.push(result.decision);
      nextStates.push(result.nextState);
    }
    return { ok: true, decisions, nextStates };
  }

  private actorTurnGenerationHost(): ActorTurnGenerationHost {
    return {
      scenario: this.options.scenario,
      modelGateway: this.options.modelGateway,
      ...(this.options.durableStore ? { durableStore: this.options.durableStore } : {}),
      ...(this.options.deterministicDialogue ? { deterministicDialogue: this.options.deterministicDialogue } : {}),
      branchGate: (input) => this.branchGateForTurn(input),
      appendTrace: this.appendTrace.bind(this),
      applyEmotionEvent: this.applyEmotionEvent.bind(this),
      applyHistoryTakingCoverageUpdate: this.applyHistoryTakingCoverageUpdate.bind(this),
    };
  }
}

type BranchFold =
  | { ok: true; decisions: BranchDecisionRecord[]; nextStates: BranchState[] }
  | Extract<BranchSchedulerResult, { ok: false }>;

/**
 * The `payload.branchScheduling` record stored on learner events. One seed
 * keeps the legacy single-decision shape old packets already read; several
 * seeds store every lock's decision so faculty replay can show each lock.
 */
function branchSchedulingPayload(seedCount: number, fold: BranchFold): unknown {
  if (!fold.ok) {
    return { ok: false as const, reason: fold.reason, detail: fold.detail };
  }
  if (seedCount === 1) {
    return { ok: true as const, decision: fold.decisions[0] };
  }
  return { ok: true as const, decisions: fold.decisions };
}

// Factory functions extracted to default-runtime-factory.ts to keep class file under freeze.
export { createDefaultScenarioRuntime, createScenarioRuntimeWithPersistenceHooks } from "./default-runtime-factory.js";
