import type { EncounterRuntimeDialogueTurn } from "@openclinxr/asset-registry/runtime-bundles";
import type { LiveActorTurnConsumption } from "@openclinxr/xr-dialogue/package-actor-turn";
import type {
  UiXrExpressionEmotion,
  UiXrExpressionWeights,
} from "@openclinxr/xr-dialogue/package-viseme";
import type { GeneratedDriveScalarInput, HumanoidSpeechEvidence } from "@openclinxr/xr-runtime-state";
import type { Group } from "three";

export type HumanoidExpressionEmotion = UiXrExpressionEmotion;
export type HumanoidExpressionWeights = UiXrExpressionWeights;

export type HumanoidEmotionExpressionState = {
  currentEmotion: HumanoidExpressionEmotion;
  targetEmotion: HumanoidExpressionEmotion;
  weights: HumanoidExpressionWeights;
  targetWeights: HumanoidExpressionWeights;
  transitionStartedAtMs: number;
  transitionDurationMs: number;
};

export type HumanoidDialogueGazeTarget = {
  kind: "learner_camera" | "actor";
  actorId: string | null;
};

export type HumanoidDialogueEmotionContext = {
  emotion: HumanoidExpressionEmotion;
  source: "runtime_affect_timeline" | "plan.dialogueEmotionTo" | "plan_missing";
  baselineMood: string[];
  cueIds: string[];
};

export type HumanoidSpeechPlayback = {
  actorId: string;
  assetId: string;
  gazeTargetKind: "learner_camera" | "actor";
  gazeTargetActorId: string | null;
  text: string;
  emotion: HumanoidExpressionEmotion;
  emotionContext: HumanoidDialogueEmotionContext;
  actorRuntimeRealismRequirement?: HumanoidSpeechEvidence["activeActorRuntimeRealismRequirement"];
  phonemeSequence: string[];
  visemeSequence: string[];
  bakedCues?: import("@openclinxr/xr-dialogue/package-viseme").PhonemeCue[];
  startedAtMs: number;
  durationMs: number;
};

export type GeneratedHumanoidAnimationSlot = {
  assetId: string;
  actorId: string;
  root: Group;
  actorSlot: Group;
  baseY: number;
  baseX: number;
  baseScaleX: number;
  baseScaleY: number;
  baseScaleZ: number;
  baseRotationY: number;
  baseZ: number;
  phaseOffsetMs: number;
  mouthCue: import("three").Mesh;
  gazeCue: import("three").Line;
  eyeFocusCue: Group;
  expressionCue: Group;
  emotionExpression: HumanoidEmotionExpressionState;
  sourceComparatorFreezeEnabled: boolean;
  activeSpeech?: HumanoidSpeechPlayback | undefined;
  mixer?: import("three").AnimationMixer | undefined;
  responseClips?: import("three").AnimationClip[] | undefined;
  /**
   * A retargeted locomotion take present on this actor, excluded from auto-play. A consumer that
   * wants the actor to walk names it; nothing plays it by default.
   */
  locomotionClipName?: string | undefined;
  activeRoleAnimationClipName?: string | undefined;
  activeGazeProbeAnimationClipName?: string | undefined;
};

export type HumanoidRuntimeDrive = {
  /**
   * MEASURED 2026-09-25. This ONE drive object is applied, unscoped, to every slot in
   * `updateGeneratedHumanoidAnimations`'s loop (`animation-loop.ts`) — before the walk-clip bind,
   * that was safe by ACCIDENT rather than by design: only the physician ever carried a
   * `locomotionClipName`, so `playLocomotionClip` could only ever find a playable clip on the
   * physician's own slot. Binding the same clip onto the OTHER scene_closure actors
   * (nurse/family/patient, per the walk-clip-all factory step) removed that accident: any actor
   * now sharing this drive's non-null `locomotion` AND carrying a locomotion clip would start
   * stepping in place too, whether or not that actor is the one this drive was computed for.
   * `actorId`, when set, scopes the locomotion effect (both the clip-play branch and its
   * no-clip fallback) to exactly that slot; absent (the pre-existing default) preserves the old,
   * unscoped behaviour for any caller that has not adopted it yet.
   */
  actorId?: string | undefined;
  locomotion?: GeneratedDriveScalarInput;
  /**
   * Multiplies the locomotion clip's derived playback rate. Absent/null means 1 (the normal
   * walk); the bedside approach's settling-phase clip-driven turn sets it below 1 so the clip
   * keeps stepping — a real contact window for the stance lock to pivot about — while the
   * executor prescribes zero forward advance. See `clip-driven-settling-turn-mod.ts`.
   */
  locomotionTimeScaleFactor?: GeneratedDriveScalarInput;
  /**
   * Target leg-chain effective weight in (0, 1]. Absent/null means 1 (the normal walk, unchanged);
   * the settling-phase clip-driven turn sets it below 1 to shrink stride amplitude around the
   * bound (pre-play) pose instead of translating the body. See `playLocomotionClip`'s own note.
   */
  locomotionLegWeight?: GeneratedDriveScalarInput;
  gaze?: GeneratedDriveScalarInput;
  gazeAversion?: GeneratedDriveScalarInput;
  lipSync?: GeneratedDriveScalarInput;
  lipSyncViseme?: GeneratedDriveScalarInput;
};

/**
 * One order-driven actor's walk target for this frame, keyed by actorId in the map
 * `updateGeneratedHumanoidAnimations` accepts. Named here (not an inline anonymous type at each
 * call site) so a composition root can type its own wrapper without repeating the shape.
 */
export type LocomotionOrderInput = {
  target: { x: number; z: number };
  /** Facing once arrived. Defaults to facing the direction of travel. */
  facing?: { x: number; z: number } | undefined;
};

export type HumanoidActingCueRecord = {
  actorId: string;
  role: string | null;
  cueIds: string[];
  respiratoryRateCueHz?: number | undefined;
  gazeAlternationTargetActorId?: string | null | undefined;
  bodyMotionMode:
    | "procedural_idle_body_motion"
    | "scenario_dialogue_body_motion_runtime"
    | "scenario_pediatric_respiratory_distress_idle_overlay"
    | "source_comparator_runtime_pose_updates_disabled";
};

export type HumanoidEyeMotionMetrics = {
  blinkIntensity: number;
  microSaccadeYaw: number;
  microSaccadePitch: number;
};

export type LiveDialogueTurnSummary = Pick<LiveActorTurnConsumption, "faceEmotion" | "caption">;

export type HumanoidBundleDialogueTurn = {
  actorId: string;
  text: string;
  cue: string;
  affectTimeline?:
    | {
        emotion: string;
        intensity: number;
        onsetMs: number;
        transitionMs: number;
        decayMs: number;
      }
    | null
    | undefined;
};

export type HumanoidAnimationRuntimeContext = {
  slots: GeneratedHumanoidAnimationSlot[];
  slotsByActorId: Map<string, GeneratedHumanoidAnimationSlot>;
  actorSlotsByActorId: Map<string, Group>;
  virtualDeviceSlotsByActorId: Map<string, Group>;
  activeVirtualDeviceSpeechByActorId: Map<string, HumanoidSpeechPlayback>;
  runtimePatientActorId: () => string;
  runtimeFamilyActorId: () => string;
  runtimeClinicalTeamActorId: () => string;
  runtimeActorRole: (actorId: string) => string | undefined;
  isPediatricAsthmaRuntimeScenario: () => boolean;
  shouldUseCleanHumanoidSourceComparatorCapture: () => boolean;
  humanoidDialogueDurationMs: (phonemeCount: number) => number;
  applyIdlePosture: (root: Group) => void;
  applyRolePosture: (root: Group, actorId: string) => void;
  seatedClipPerforming: (root: Group, actorId: string) => boolean;
  resolveGazeTargetWorld: (speech: HumanoidSpeechPlayback, camera: import("three").PerspectiveCamera) => import("three").Vector3;
  normalizeLiveEmotion: (emotion: string) => HumanoidExpressionEmotion;
  liveTurnForCue: (cue: string) => LiveDialogueTurnSummary | undefined;
  bundleTurnsForScenario: () => HumanoidBundleDialogueTurn[];
  runtimeTurnForTraceTag: (tag: string) => EncounterRuntimeDialogueTurn | undefined;
  isDeterministicCaptureClock: () => boolean;
  isMouthGazePoseReviewCaptureMode: () => boolean;
  selectedCaptureMode: () => string;
  selectedHumanoidSourceComparator: () => string | null;
  scenarioIdForEvidence: () => string;
  comparatorScenarioId: (comparator: string) => string;
  assetPathForSlot: (slot: GeneratedHumanoidAnimationSlot) => string;
  animationPlaybackForSlot: (slot: GeneratedHumanoidAnimationSlot) => string | undefined;
  morphTargetAppliedTargetCount: (slot: GeneratedHumanoidAnimationSlot) => number;
  visemeTimelineComparatorEvidencePresent: (slot: GeneratedHumanoidAnimationSlot) => boolean;
  emotionTransitionCuePresent: (slot: GeneratedHumanoidAnimationSlot) => boolean;
  currentSpeechEvidence: () => HumanoidSpeechEvidence | undefined;
  recordActingCueEvidence: (actorCues: HumanoidActingCueRecord[]) => void;
  writeActingCueEvidence?: ((record: Record<string, unknown>) => void) | undefined;
  writeComparatorEvidenceRecord?: ((record: Record<string, unknown>) => void) | undefined;
  /**
   * Optional evidence observer port (surface S6). Core calls it at the exact
   * points where it used to call the evidence writers directly; the
   * `@openclinxr/xr-humanoid-animation-evidence` side-car implements it.
   * Absent means no evidence writes — the animation runtime is unchanged.
   */
  animationObserver?: HumanoidAnimationObserver | undefined;
};

/**
 * The port core owns for speech/comparator EVIDENCE (surface S6). Samples carry
 * exactly what the former in-core evidence writers received, so an observer
 * implementation reproduces the same window records and capture-mode garment
 * tagging where a composition root registers it. Core never imports the
 * implementation; verification depends on core, never the reverse.
 */
export type HumanoidAnimationObserver = {
  onSpeechFrame?: (sample: {
    speech: HumanoidSpeechPlayback;
    viseme: string;
    openness: number;
    expressionState: HumanoidEmotionExpressionState;
    eyeMotion: HumanoidEyeMotionMetrics;
    effWeights: HumanoidExpressionWeights;
    activeDialogueTurnRef: unknown;
    liveSource: "live_blueprint_dialogue_emotion_source" | undefined;
    nowMs: number;
    roundWeights: (weights: HumanoidExpressionWeights) => HumanoidExpressionWeights;
  }) => void;
  onMouthGazePoseComparator?: (sample: {
    ctx: HumanoidAnimationRuntimeContext;
    slot: GeneratedHumanoidAnimationSlot;
    speech: HumanoidSpeechPlayback;
    viseme: string;
    openness: number;
    expressionState: HumanoidEmotionExpressionState;
    nowMs: number;
    roundWeights: (weights: HumanoidExpressionWeights) => HumanoidExpressionWeights;
  }) => void;
};
