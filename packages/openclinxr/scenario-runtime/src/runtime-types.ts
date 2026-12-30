import type { InMemoryTraceLedger } from "@cellix/trace-ledger";
import type { InMemoryAssetRegistry } from "@openclinxr/asset-registry";
import type {
  ActorTurnInProgress,
  BargeInResolution,
  CaseEmotionPolicy,
  ConversationPolicy,
  EmotionEngine,
  HistoryTakingCoverageSpec,
  HistoryTakingCoverageState,
  TurnTakingDecision,
} from "@openclinxr/conversation-policy";
import type { DeterministicDialogueRequestPayload } from "@openclinxr/capability-gateway";
import type { ScheduledEvent, StationRun } from "@openclinxr/domain";
import type { ActorResponseResult, ModelGateway } from "@openclinxr/model-gateway";
import type { PublicationTargetUse, ReviewerAttestationVerifier, ReviewerEvidence } from "@openclinxr/review-workflow";
import type {
  ActorModelContext,
  InteractionRoutingReason,
  MultiActorClinicalSession,
  RecordClinicalActionInput,
  RouteActorInteractionInput,
} from "@openclinxr/session-state";
import type {
  ActorTurnExecution,
  ActorTurnPlan,
  InteractionEmotion,
  ProviderHealth,
  ReviewPacket,
  Scenario,
  TraceEvent,
} from "@openclinxr/shared-schemas";
import type { AudioEvent, VoiceGateway } from "@openclinxr/voice-gateway";
import type { AdmittedLearnerEvent, BranchState, FrozenCaseSeed } from "@scenario-runtime-lib/branch-scheduler";
import type { SceneRequirementObservation } from "./encounter-admission.js";
import type { EncounterAdmissionSnapshot } from "./encounter-admission-runtime.js";

/**
 * Public + internal type surface for the scenario runtime. Split out of index.ts so the
 * orchestration class, feature helpers, and factories share one type SSOT without a
 * god-file. Values/logic live in scenario-runtime.ts and the feature helper modules.
 */

/**
 * Runtime-visible provider readiness for whatever adapters are actually wired.
 *
 * The four convenience keys (`model` / `voice` / `localModel` / `localVoice`) stay populated
 * when those historical adapter ids are present, so existing UI/API consumers keep working.
 * They are optional so a deployment that supplies only a real provider (no mock, no local)
 * can report health without inventing missing roster entries.
 *
 * `adapters` is the complete list of validated health entries from both gateways — the open
 * set source of truth after gateways became injectable.
 */
export type ProviderHealthSnapshot = {
  /** Present when `mock-model` is among the model adapters. */
  model?: ProviderHealth;
  /** Present when `mock-voice` is among the voice adapters. */
  voice?: ProviderHealth;
  /** Present when `local-model` is among the model adapters. */
  localModel?: ProviderHealth;
  /** Present when `local-voice` is among the voice adapters. */
  localVoice?: ProviderHealth;
  /** Every validated adapter health entry currently wired (model gateway then voice). */
  adapters: ProviderHealth[];
};

export type AssembledStationFormWindow = {
  startsAtSecond: number;
  endsAtSecond: number;
};

export type AssembledStationFormTiming = {
  doorway?: AssembledStationFormWindow;
  encounter: AssembledStationFormWindow;
  note: AssembledStationFormWindow;
};

/** Validated assembled-exam identity carried into a station session. Absent = standalone. */
export type AssembledStationContext = {
  examRunId: string;
  scenarioId: string;
  stationOrder: number;
  formTiming: AssembledStationFormTiming;
};

export type StartSessionInput = {
  learnerId: string;
  consentAccepted: boolean;
  /** When present, encounter/end-note/advance traces use the canonical replayable payload. */
  assembledStation?: AssembledStationContext;
};

export type RuntimeSessionSummary = {
  stationRunId: string;
  scenarioId: string;
  phase: StationRun["phase"];
};

export type LearnerEventInput = {
  eventType: string;
  atSecond: number;
  tag?: string;
  actorId?: string;
  /** Optional review-safe payload (e.g. clinical.touch region); additive. */
  payload?: Record<string, unknown>;
};

export type SubmitNoteInput = {
  atSecond: number;
  text: string;
  /** Assembled sessions stamp this onto station.advanced; ignored for standalone. */
  advanceReason?: string;
};

export type SynthesizeActorSpeechInput = {
  actorId: string;
  voiceId: string;
  text: string;
  atSecond: number;
};

export type RecachedMouthCue = {
  phoneme: string;
  atSecond: number;
  durationSeconds: number;
};

export type SynthesizeActorSpeechResult = {
  audioEvents: AudioEvent[];
  traceEvents: TraceEvent[];
  actorTurnExecution?: ActorTurnExecution;
  recachedMouthCues: RecachedMouthCue[];
};

export type StartEncounterInput = {
  atSecond: number;
};

export type EndEncounterInput = {
  atSecond: number;
};

export type StartNoteInput = {
  atSecond: number;
};

export type GenerateActorResponseInput = {
  actorId: string;
  learnerUtterance: string;
  atSecond: number;
  traceContextTags?: string[];
  /** PHY12 fix 6: the learner asked this actor for an exam movement. */
  movementRequested?: boolean;
  /** PHY11b: plain verb phrase for the movement ("point at the monitor"). */
  movementLabel?: string;
  /** PHY11b: the movement is already known to be refused before this reply. */
  movementCannotDo?: boolean;
};

export type RecordRuntimeClinicalActionInput = RecordClinicalActionInput;

export type RouteRuntimeActorInteractionInput = RouteActorInteractionInput;

export type GenerateRoutedActorResponseInput = RouteRuntimeActorInteractionInput;

export type RouteRuntimeActorInteractionResult = {
  routedActorId: string;
  routingReason: InteractionRoutingReason;
  conversationTurn: number;
  actorContext: ActorModelContext;
  interactionEvent: TraceEvent;
};

export type GenerateActorResponseResult = {
  conversationTurn: number;
  response: ActorResponseResult;
  learnerEvent: TraceEvent;
  actorResponseEvent: TraceEvent;
  /** Additive: history-taking domain coverage after this learner turn (traced, not scored). */
  historyTakingCoverage?: HistoryTakingCoverageState;
  /** Frozen post-mapper plan. eventKind is classifier-owned; spokenText is model-owned. */
  actorTurnPlan: ActorTurnPlan;
  plannedEvent: TraceEvent;
};

export type GenerateRoutedActorResponseResult = GenerateActorResponseResult & {
  routedActorId: string;
  routingReason: InteractionRoutingReason;
  routeEvent: TraceEvent;
  /** Additive: deterministic who-speaks-next decision for this routed turn. */
  turnTakingDecision?: TurnTakingDecision;
};

export type RegisterLearnerBargeInResult = {
  resolution: BargeInResolution;
  event: TraceEvent;
};

/** Learner speech started during one frozen actor turn (live voice path only). */
export type InterruptFrozenActorTurnInput = {
  actorId: string;
  atSecond: number;
  /** Audio position inside the actor turn when the learner started, from the playback clock. */
  elapsedMsInTurn: number;
  turnId?: string;
  learnerUtterance?: string;
  streamId?: string;
};

export type InterruptFrozenActorTurnResult = {
  outcome: BargeInResolution["outcome"];
  duplicate: boolean;
  actorId: string;
  turnId: string;
  planId: string;
  interruptionId: string;
  atSecond: number;
  clockMs: number;
  truncatedSpokenText: string;
  deliveredAudioChunkCount: number;
  actorTurnExecution: ActorTurnExecution;
  cancelledModalities: readonly string[];
  bargeInEvent: TraceEvent;
};

export type InterruptedActorTurnRecord = {
  turnId: string;
  atSecond: number;
  clockMs: number;
  interruptionId: string;
  truncatedSpokenText: string;
  deliveredAudioChunkCount: number;
  actorTurnExecution: ActorTurnExecution;
  cancelledModalities: readonly string[];
  bargeInEvent: TraceEvent;
};

export type ScenarioPublicationReadinessInput = {
  targetUse: PublicationTargetUse;
  reviewerEvidence: ReviewerEvidence[];
  attestationVerifier?: ReviewerAttestationVerifier;
};

export type SaveFacultyScoreDraftInput = {
  reviewerId: string;
  comments: string;
  rubricScores: Record<string, unknown>;
};

export type SubmitNoteResult = {
  phase: StationRun["phase"];
  note: StationRun["note"];
};

export type SessionRecord = {
  run: StationRun;
  multiActorSession: MultiActorClinicalSession;
  nextSequence: number;
  facultyScoreDraft?: ReviewPacket["facultyScoreDraft"];
  actorTurnInProgress: ActorTurnInProgress | null;
  historyTakingCoverage: HistoryTakingCoverageState;
  historyTakingCoverageSpec: HistoryTakingCoverageSpec;
  lastSpeakerActorId: string | null;
  emotionEngines: Map<string, EmotionEngine>;
  emotionPolicy: CaseEmotionPolicy;
  /** Last frozen ActorTurnPlan per actor. Render modalities consume this, never a draft. */
  frozenActorTurnPlans: Map<string, ActorTurnPlan>;
  /** TurnId → what was really said aloud before a learner interruption cut the turn. */
  interruptedActorTurns: Map<string, InterruptedActorTurnRecord>;
  /** Set of scheduled event IDs that have already been emitted for this session. */
  emittedScheduledEventIds: Set<string>;
  /**
   * Latest consumer observation per required starting predicate, keyed by requirementId.
   * Owned by the runtime; a client cannot write here (see recordRequirementObservation).
   */
  requirementObservations: Map<string, SceneRequirementObservation>;
  /** Attempt count per scheduled event, so a retry after failure is countable rather than silent. */
  scheduledEffectAttempts: Map<string, number>;
  /** Written by startEncounter BEFORE the transition, so it precedes any due-zero effect. */
  encounterAdmission?: EncounterAdmissionSnapshot;
  assembledStation?: AssembledStationContext;
  /** Session-owned scheduler fold: one state per frozen seed (one per lock). Absent when `branchScheduling` was not injected. */
  branchStates?: BranchState[];
  /** Prior successfully folded admitted learner events for this session. */
  branchAdmittedPrefix?: AdmittedLearnerEvent[];
  /** Frozen seeds captured at session start after identity validation. */
  branchSeeds?: FrozenCaseSeed[];
  /** Dialogue seed ids the scheduler has unlocked in this session. */
  unlockedDialogueSeedIds?: Set<string>;
};

export type GenerateActorResponseFromContextInput = {
  actorId: string;
  learnerUtterance: string;
  atSecond: number;
  traceContextTags?: string[];
  /** PHY12 fix 6: forwarded to the model prompt when a movement was asked for. */
  movementRequested?: boolean;
  /** PHY11b: forwarded to the model prompt (see GenerateActorResponseInput). */
  movementLabel?: string;
  movementCannotDo?: boolean;
  actorContext: ActorModelContext;
  conversationTurn: number;
};

export type ScenarioRuntimeActorTurn = {
  turnId: string;
  stationRunId: string;
  actorId: string;
  atSecond: number;
  conversationTurn: number;
  learnerUtterance: string;
  responseText: string;
  responseKind: string;
  traceContextTags: string[];
  durableEventRef: string;
  learnerEventSequence: number;
  actorResponseEventSequence: number;
  /** Current affective state at the time this actor turn was produced (additive, back-compat). */
  currentEmotion?: InteractionEmotion | undefined;
  /** One seed or plan identifier binding speaker, spokenText, caption, and affect. */
  authoredBindingId?: string;
  speakerActorId?: string;
  spokenText?: string;
  caption?: string;
  affect?: InteractionEmotion;
  actorTurnPlan?: ActorTurnPlan;
};

export type ScenarioRuntimeDurableStore = {
  saveReviewPacket?(stationRunId: string, packet: ReviewPacket): void | Promise<void>;
  saveActorTurn?(stationRunId: string, turn: ScenarioRuntimeActorTurn): void | Promise<void>;
};

/**
 * ApiPersistenceSink-shaped hooks for review packets + actor turns.
 * Hosts (API bootstrap residual, CLIs) attach sinks without coupling
 * scenario-runtime to apps/api or data-mongodb.
 */
export type DurableStorePersistenceHooks = {
  saveReviewPacket?(stationRunId: string, packet: ReviewPacket): void | Promise<void>;
  saveActorTurn?(stationRunId: string, turn: ScenarioRuntimeActorTurn): void | Promise<void>;
};

/**
 * What the actual effect consumer must expose for a scheduled effect to count as APPLIED.
 *
 * A thrown error is a failure the runtime retries; a returned acknowledgment id is the only thing
 * that marks the event emitted. There is no boolean success flag by design — a consumer that
 * returns `true` without doing anything is the report-authored pass this card removes.
 */
export type ScheduledEffectConsumer = {
  applyEffect(input: {
    event: ScheduledEvent;
    stationRunId: string;
    atSecond: number;
    attempt: number;
    acceptedAtDomainSecond: number;
  }): { acknowledgmentId: string };
};

/** Admission policy for one runtime. Absent means default freshness and no effect consumer. */
export type EncounterAdmissionOptions = {
  /** Maximum age an observation may have when entry is attempted. */
  observationFreshnessMs?: number;
  /** Injected clock, so freshness is testable without sleeping. */
  now?: () => number;
  scheduledEffectConsumer?: ScheduledEffectConsumer;
};

/**
 * Composition-root injection for the private branch scheduler.
 * Uses the scheduler's canonical types without adding a public entrypoint export.
 */
export type BranchSchedulingComposition = {
  /** One frozen seed, or one per lock when the composition compiles several. */
  seedForSession(input: { stationRunId: string; scenarioId: string }): FrozenCaseSeed | FrozenCaseSeed[];
  policyVersion: string;
};

/**
 * Scripted-dialogue port (MVP1 feature 3): resolves an authored-seed plan
 * for one learner utterance. Defined here, beside the runtime options that
 * carry it, so the deterministic module and provider support do not cycle
 * back through the options type.
 */
export type DeterministicDialoguePort = {
  resolvePlan: (
    payload: DeterministicDialogueRequestPayload,
  ) => Promise<ActorTurnPlan> | ActorTurnPlan;
  claimLiveProvider?: boolean;
  providerId?: string;
};

export type ScenarioRuntimeOptions = {
  scenario: Scenario;
  ledger: InMemoryTraceLedger;
  assetRegistry: InMemoryAssetRegistry;
  modelGateway: ModelGateway;
  voiceGateway: VoiceGateway;
  /** Optional durable sink. In-memory default when unset. */
  durableStore?: ScenarioRuntimeDurableStore;
  /**
   * Optional deterministic conversation policy (turn-taking, barge-in, history coverage).
   * When omitted, a default local policy is constructed internally.
   */
  conversationPolicy?: ConversationPolicy;
  /** Starting-predicate admission policy and the effect consumer scheduled events are applied to. */
  encounterAdmission?: EncounterAdmissionOptions;
  branchScheduling?: BranchSchedulingComposition;
  /**
   * Scripted (deterministic) dialogue port. When set, authored seed lines
   * answer before the model gateway; a question with no written answer
   * falls through to the model path. Absent = model gateway only.
   */
  deterministicDialogue?: DeterministicDialoguePort;
};

export type CreateDefaultScenarioRuntimeOptions = {
  /** Override the default ED chest pain scenario. When set, asset manifests are built for this scenario. */
  scenario?: Scenario;
  durableStore?: ScenarioRuntimeDurableStore;
  conversationPolicy?: ConversationPolicy;
  /**
   * Override the model gateway so the composing PROCESS chooses which provider adapters are live.
   *
   * Without this the adapter list is fixed inside createDefaultScenarioRuntime (Mock + a
   * `not_configured` Local), which means a real provider cannot be introduced without editing that
   * factory — the ports-and-adapters seam exists but nothing can reach it. Adapter selection is a
   * composition-root decision, not a library default.
   */
  modelGateway?: ModelGateway;
  /** Same rationale as {@link CreateDefaultScenarioRuntimeOptions.modelGateway}, for voice. */
  voiceGateway?: VoiceGateway;
  /** Forwarded to {@link ScenarioRuntimeOptions.encounterAdmission}. */
  encounterAdmission?: EncounterAdmissionOptions;
  /**
   * Branch-scheduler injection forwarded to the runtime. When absent, the
   * factory compiles one from the scenario's locked dialogue lines.
   */
  branchScheduling?: BranchSchedulingComposition;
  /**
   * Answer from the scenario's own written dialogue lines (scripted replies)
   * instead of a language model where a written answer exists. The composing
   * process decides (OPENCLINXR_SCRIPTED_REPLIES in apps/api); off by default.
   */
  scriptedReplies?: boolean;
  /** Explicit scripted-dialogue port; wins over `scriptedReplies`. */
  deterministicDialogue?: DeterministicDialoguePort;
};
