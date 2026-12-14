import { Mesh, Vector3 } from "three";
import type { Group, Object3D } from "three";
import {
  applyBlinkClosureToRoot,
  collectResolvedMorphTargets,
  expressionWeightsForEmotion,
  MOUTH_OPEN_CAP,
} from "@openclinxr/xr-dialogue/package-viseme";
import { cachedDictNames, cachedResolveMorphTarget } from "./morph-dict-cache.js";
import { humanoidRigIndex } from "./rig-index-scope.js";
import type { SpeechSlotLike } from "@openclinxr/xr-dialogue/package-viseme";
import { applyInnerMouthCavity } from "./inner-mouth-cavity-drive.js";
import { applyLipSealForClosedViseme, namedJawFraction, speechFrameNowMs } from "./lip-seal-drive.js";
import {
  humanoidEyeSchedulePhaseMs,
  sampleHumanoidBlinkSchedule,
  sampleHumanoidGazeBout,
} from "./conversational-eye-schedule.js";
import type { HumanoidConversationEyeState } from "./conversational-eye-schedule.js";
import { applyHumanoidEyeBoneGaze } from "./eye-bone-gaze.js";
import type {
  GeneratedHumanoidAnimationSlot,
  HumanoidEmotionExpressionState,
  HumanoidExpressionEmotion,
  HumanoidExpressionWeights,
  HumanoidEyeMotionMetrics,
  HumanoidSpeechPlayback,
} from "./types.js";

export function lerpHumanoidAnimation(from: number, to: number, alpha: number): number {
  return from + (to - from) * Math.min(1, Math.max(0, alpha));
}

export function normalizeHumanoidAnimationAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export function clampDialogueFacingYaw(value: number): number {
  return Math.min(0.42, Math.max(-0.42, value));
}

export function roundHumanoidExpressionWeights(weights: HumanoidExpressionWeights): HumanoidExpressionWeights {
  return {
    mouthOpen: Number(weights.mouthOpen.toFixed(3)),
    browConcern: Number(weights.browConcern.toFixed(3)),
    cheekTension: Number(weights.cheekTension.toFixed(3)),
  };
}

export function visemeOpenness(viseme: string): number {
  const openness: Record<string, number> = {
    rest: 0,
    closed: 0.08,
    teeth: 0.2,
    rounded: 0.34,
    wide: 0.46,
    mid: 0.52,
    open: 0.78,
  };
  return openness[viseme] ?? 0.35;
}

export function computeAffectRampIntensity(
  elapsedMs: number,
  durationMs: number,
  timeline: { intensity?: unknown; onsetMs?: unknown; transitionMs?: unknown; decayMs?: unknown } | null | undefined,
): number {
  if (!timeline || typeof timeline.intensity !== "number") return 0;
  const peak = Math.max(0, Math.min(1, timeline.intensity));
  const onset = Number(timeline.onsetMs ?? 0);
  const trans = Number(timeline.transitionMs ?? 500);
  const dec = Number(timeline.decayMs ?? 700);
  if (elapsedMs < onset) return 0;
  const rampEnd = onset + trans;
  if (elapsedMs < rampEnd) {
    const t = (elapsedMs - onset) / Math.max(1, trans);
    return peak * Math.min(1, Math.max(0, t));
  }
  const decayStart = Math.max(rampEnd, durationMs - dec);
  if (elapsedMs < decayStart) return peak;
  const d = (elapsedMs - decayStart) / Math.max(1, dec);
  return peak * Math.max(0, 1 - d);
}


export function computeHumanoidEyeMotionMetrics(
  speech: HumanoidSpeechPlayback,
  nowMs: number,
  state: HumanoidConversationEyeState = "talking",
  stateElapsedMs = Math.max(0, nowMs - speech.startedAtMs),
  suppressProceduralGaze = false,
): HumanoidEyeMotionMetrics {
  const elapsedMs = Math.max(0, stateElapsedMs);
  const bout = sampleHumanoidGazeBout(elapsedMs, state);
  const microYaw = Math.sin(elapsedMs / 173) * 0.018 + Math.sin(elapsedMs / 421) * 0.011;
  const microPitch = Math.sin(elapsedMs / 229) * 0.012;
  const microSaccadeYaw = suppressProceduralGaze ? 0 : microYaw + bout.yaw;
  const microSaccadePitch = suppressProceduralGaze ? 0 : microPitch + bout.pitch;
  const blinkIntensity = sampleHumanoidBlinkSchedule(elapsedMs, state).intensity;
  return {
    blinkIntensity: Number(blinkIntensity.toFixed(3)),
    microSaccadeYaw: Number(microSaccadeYaw.toFixed(3)),
    microSaccadePitch: Number(microSaccadePitch.toFixed(3)),
  };
}

export function createHumanoidEmotionExpressionState(options?: { deterministicClock?: boolean }): HumanoidEmotionExpressionState {
  const weights = expressionWeightsForEmotion("neutral");
  return {
    currentEmotion: "neutral",
    targetEmotion: "neutral",
    weights: { ...weights },
    targetWeights: { ...weights },
    transitionStartedAtMs: options?.deterministicClock === true ? 0 : performance.now(),
    transitionDurationMs: 850,
  };
}

export function startHumanoidEmotionTransition(
  slot: GeneratedHumanoidAnimationSlot,
  emotion: HumanoidExpressionEmotion,
  nowMs: number,
): void {
  if (slot.emotionExpression.targetEmotion === emotion) {
    return;
  }
  slot.emotionExpression.currentEmotion = slot.emotionExpression.targetEmotion;
  slot.emotionExpression.targetEmotion = emotion;
  slot.emotionExpression.targetWeights = expressionWeightsForEmotion(emotion);
  slot.emotionExpression.transitionStartedAtMs = nowMs;
  slot.emotionExpression.transitionDurationMs = emotion === "pain" || emotion === "anxious" ? 650 : 950;
}

export function updateHumanoidEmotionExpression(
  slot: GeneratedHumanoidAnimationSlot,
  nowMs: number,
): HumanoidEmotionExpressionState {
  const state = slot.emotionExpression;
  const progress = Math.min(1, Math.max(0, (nowMs - state.transitionStartedAtMs) / state.transitionDurationMs));
  const eased = progress * progress * (3 - 2 * progress);
  // Blend from the authored FROM emotion (captured as currentEmotion at start)
  // to targetWeights. The previous lerp used `eased * 0.34` against the live
  // weights, so a 60 Hz loop approached the target farther than a single jump
  // of the same elapsed time.
  const fromWeights = expressionWeightsForEmotion(state.currentEmotion);
  state.weights = {
    mouthOpen: lerpHumanoidAnimation(fromWeights.mouthOpen, state.targetWeights.mouthOpen, eased),
    browConcern: lerpHumanoidAnimation(fromWeights.browConcern, state.targetWeights.browConcern, eased),
    cheekTension: lerpHumanoidAnimation(fromWeights.cheekTension, state.targetWeights.cheekTension, eased),
  };
  slot.root.userData["openClinXrEmotionExpressionTransitionCue"] = {
    currentEmotion: state.currentEmotion,
    targetEmotion: state.targetEmotion,
    transitionProgress: Number(progress.toFixed(3)),
    transitionDurationMs: state.transitionDurationMs,
    weights: roundHumanoidExpressionWeights(state.weights),
    cueIds: ["emotion_aligned_expression_transition_cue", "visible_runtime_eyebrow_jaw_cheek_cue"],
    notEvidenceFor: "validated affect recognition, clinical scoring, or production facial animation quality",
  };
  return state;
}

type RigControlBase = {
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
};

function ensureRigControlBase(control: NonNullable<ReturnType<Group["getObjectByName"]>>): RigControlBase {
  const existing = control.userData["openClinXrRigControlBaseTransform"];
  if (
    existing
    && typeof existing === "object"
    && "position" in existing
    && "rotation" in existing
    && "scale" in existing
  ) {
    return existing as RigControlBase;
  }
  const base = {
    position: { x: control.position.x, y: control.position.y, z: control.position.z },
    rotation: { x: control.rotation.x, y: control.rotation.y, z: control.rotation.z },
    scale: { x: control.scale.x, y: control.scale.y, z: control.scale.z },
  };
  control.userData["openClinXrRigControlBaseTransform"] = base;
  return base;
}

export function offsetHumanoidRigControl(
  control: ReturnType<Group["getObjectByName"]>,
  x: number,
  y: number,
  z: number,
): void {
  if (!control) {
    return;
  }
  const base = ensureRigControlBase(control);
  control.position.set(base.position.x + x, base.position.y + y, base.position.z + z);
}

export function rotateHumanoidRigControl(
  control: ReturnType<Group["getObjectByName"]>,
  x: number,
  y: number,
  z: number,
): void {
  if (!control) {
    return;
  }
  const base = ensureRigControlBase(control);
  control.rotation.set(base.rotation.x + x, base.rotation.y + y, base.rotation.z + z);
}

export function scaleHumanoidRigControl(
  control: ReturnType<Group["getObjectByName"]>,
  x: number,
  y: number,
  z: number,
): void {
  if (!control) {
    return;
  }
  const base = ensureRigControlBase(control);
  control.scale.set(base.scale.x * x, base.scale.y * y, base.scale.z * z);
}

export function resetHumanoidFaceRigControls(slot: Pick<GeneratedHumanoidAnimationSlot, "root">): void {
  // Exact-name first match, identical to getObjectByName, via the cached index on real roots.
  const index = humanoidRigIndex(slot.root);
  const find = (name: string): Object3D | undefined =>
    index ? (index.byExactName.get(name) as Object3D | undefined) : (slot.root.getObjectByName(name) ?? undefined);
  offsetHumanoidRigControl(find("openclinxr_upper_lip_sync_control"), 0, 0, 0);
  offsetHumanoidRigControl(find("openclinxr_lower_lip_sync_control"), 0, 0, 0);
  for (const controlName of ["openclinxr_left_eye_gaze_control", "openclinxr_right_eye_gaze_control"]) {
    const control = find(controlName);
    rotateHumanoidRigControl(control, 0, 0, 0);
    scaleHumanoidRigControl(control, 1, 1, 1);
  }
  for (const controlName of ["openclinxr_left_upper_eyelid_blink_control", "openclinxr_right_upper_eyelid_blink_control"]) {
    const control = find(controlName);
    offsetHumanoidRigControl(control, 0, 0, 0);
    scaleHumanoidRigControl(control, 1, 1, 1);
  }
}

/**
 * Blink a humanoid that is NOT speaking. DEFECT (measured 2026-09-16, 1,321-frame capture):
 * `updateHumanoidSpeechCue` returned before the face rig whenever `slot.activeSpeech` was
 * undefined, so across 883 silent frames (~8.7 s) blink intensity was 0 on every one, where a
 * 3.4 s mean interval predicts two or three blinks. The rest clock is slot-local and starts
 * when the slot first falls silent, so a figure does not blink the instant speech ends.
 */

/**
 * Blink drives the lid-tightener (eye-*-slit, AU7) alongside lid closure.
 *
 * DEFECT (CEO grade of docs/assets/speech-emotion-blink-closed-2026-09-17.png): lid closure
 * 0.9993 still left a blue iris sliver — closure alone does not seal the eye. max() keeps
 * keeps cheek_tension's AU7: emotion writes first at both call sites, so the blink takes the
 * max and never erases it; at 0 the blink adds nothing.
 */
function applyBlinkSlitToRoot(root: Group, blinkIntensity: number): void {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(blinkIntensity) ? blinkIntensity : 0));
  const writeMesh = (object: Mesh): void => {
    if (!(object instanceof Mesh) || !object.morphTargetDictionary || !object.morphTargetInfluences) return;
    const dict = object.morphTargetDictionary;
    const influences = object.morphTargetInfluences;
    for (const canonical of ["openclinxr_eye_left_slit", "openclinxr_eye_right_slit"] as const) {
      const resolved = cachedResolveMorphTarget(dict, canonical);
      if (resolved === null) continue;
      const index = dict[resolved];
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= influences.length) continue;
      influences[index] = Math.max(influences[index] ?? 0, clamped);
    }
  };
  const slitIndex = humanoidRigIndex(root);
  if (slitIndex) {
    for (const mesh of slitIndex.morphMeshes) writeMesh(mesh as unknown as Mesh);
    return;
  }
  root.traverse((object) => {
    writeMesh(object as Mesh);
  });
}

export function applyHumanoidRestBlink(
  slot: Pick<GeneratedHumanoidAnimationSlot, "actorId" | "root">,
  nowMs: number,
  state: HumanoidConversationEyeState = "rest",
  stateElapsedMs?: number,
  suppressProceduralGaze = false,
): number {
  const bag = slot as unknown as Record<string, unknown>;
  if (typeof bag["_restBlinkOriginMs"] !== "number") bag["_restBlinkOriginMs"] = nowMs;
  const originMs = bag["_restBlinkOriginMs"] as number;
  const elapsedMs = Math.max(0, stateElapsedMs ?? (nowMs - originMs)) + humanoidEyeSchedulePhaseMs(slot.actorId, state);
  const blinkIntensity = sampleHumanoidBlinkSchedule(elapsedMs, state).intensity;
  const gazeBout = sampleHumanoidGazeBout(elapsedMs, state);
  const microYaw = Math.sin(elapsedMs / 173) * 0.018 + Math.sin(elapsedMs / 421) * 0.011;
  const microPitch = Math.sin(elapsedMs / 229) * 0.012;
  const gazeYaw = suppressProceduralGaze ? 0 : gazeBout.yaw + microYaw;
  const gazePitch = suppressProceduralGaze ? 0 : gazeBout.pitch + microPitch;
  const restIndex = humanoidRigIndex(slot.root);
  const findControl = (name: string): Object3D | undefined =>
    restIndex ? (restIndex.byExactName.get(name) as Object3D | undefined) : (slot.root.getObjectByName(name) ?? undefined);
  const leftEye = findControl("openclinxr_left_eye_gaze_control");
  const rightEye = findControl("openclinxr_right_eye_gaze_control");
  const leftUpperEyelid = findControl("openclinxr_left_upper_eyelid_blink_control");
  const rightUpperEyelid = findControl("openclinxr_right_upper_eyelid_blink_control");
  rotateHumanoidRigControl(leftEye, gazePitch, gazeYaw, 0);
  rotateHumanoidRigControl(rightEye, gazePitch * 0.92, gazeYaw * 0.9, 0);
  if (!suppressProceduralGaze) {
    applyHumanoidEyeBoneGaze(slot.root, leftEye, rightEye, gazePitch, gazeYaw, gazePitch * 0.92, gazeYaw * 0.9);
  }
  offsetHumanoidRigControl(leftUpperEyelid, 0, -blinkIntensity * 0.002, -blinkIntensity * 0.012);
  offsetHumanoidRigControl(rightUpperEyelid, 0, -blinkIntensity * 0.002, -blinkIntensity * 0.012);
  scaleHumanoidRigControl(leftUpperEyelid, 1, 1 + blinkIntensity * 1.8, 1);
  scaleHumanoidRigControl(rightUpperEyelid, 1, 1 + blinkIntensity * 1.8, 1);
  applyBlinkClosureToRoot(slot.root, blinkIntensity);
  applyBlinkSlitToRoot(slot.root, blinkIntensity);
  slot.root.userData["openClinXrFaceRigRuntimeCue"] = {
    conversationState: state,
    gazeBoutKind: gazeBout.kind,
    gazeBoutIndex: gazeBout.boutIndex,
    blinkIntensity: Number(blinkIntensity.toFixed(3)),
    microSaccadeYaw: Number(gazeYaw.toFixed(3)),
    microSaccadePitch: Number(gazePitch.toFixed(3)),
    cueIds: ["state_dependent_blink_schedule", "state_dependent_mutual_away_gaze_schedule"],
    notEvidenceFor: "production facial animation quality, eye tracking, or clinical communication scoring",
  };
  return blinkIntensity;
}

/** One FACS target and the share of the canonical weight it carries. */
type FacsTargetWeight = { readonly target: string; readonly scale: number };

/**
 * MULTI-TARGET expression groups. The shared 1:1 resolver sent `openclinxr_brow_concern` to the
 * LEFT inner brow alone and `openclinxr_cheek_tension` to null (no cheek target ships), so an
 * authored emotion moved half a face or nothing (mpfb-gown-adult-patient.glb, 47 targets).
 * Lives HERE, not in asset-registry: that surface is frozen under PSR psr-01d.
 *
 * ANATOMY: concern is AU1 bilaterally plus AU4 at 0.45 (worry, not anger); cheek tension rides
 * AU7 (eye-*-slit) plus the nose compressor.
 */
const MPFB_FACS_EXPRESSION_GROUPS: Readonly<Record<string, readonly FacsTargetWeight[]>> = {
  openclinxr_brow_concern: [
    { target: "eyebrows-left-inner-up", scale: 1 },
    { target: "eyebrows-right-inner-up", scale: 1 },
    { target: "eyebrows-left-down", scale: 0.45 },
    { target: "eyebrows-right-down", scale: 0.45 },
  ],
  openclinxr_cheek_tension: [
    { target: "eye-left-slit", scale: 0.85 },
    { target: "eye-right-slit", scale: 0.85 },
    { target: "nose-compression-uncompress", scale: 0.4 },
  ],
  openclinxr_mouth_open: [{ target: "mouth-open", scale: 1 }],
};

/**
 * Every target a canonical expression name drives on a body. Identity first (Anny rail still
 * drives one target), then the group above on FACS bodies, then the shared resolver. Empty
 * when nothing honest resolves — never a fabricated name.
 */
type GroupCacheEntry = { keyCount: number; groups: Map<string, readonly FacsTargetWeight[]> };
const groupCache = new WeakMap<Record<string, number>, GroupCacheEntry>();

function resolveMorphTargetGroup(
  dict: Record<string, number>,
  canonicalName: string,
): readonly FacsTargetWeight[] {
  const availableNames = cachedDictNames(dict);
  let entry = groupCache.get(dict);
  if (!entry || entry.keyCount !== availableNames.size) {
    entry = { keyCount: availableNames.size, groups: new Map() };
    groupCache.set(dict, entry);
  }
  const hit = entry.groups.get(canonicalName);
  if (hit !== undefined) return hit;
  let resolved: readonly FacsTargetWeight[];
  if (availableNames.has(canonicalName)) resolved = [{ target: canonicalName, scale: 1 }];
  else {
    const group = MPFB_FACS_EXPRESSION_GROUPS[canonicalName];
    if (group !== undefined) {
      const present = group.filter((row) => availableNames.has(row.target));
      if (present.length > 0) resolved = present;
      else {
        const direct = cachedResolveMorphTarget(dict, canonicalName);
        resolved = direct === null ? [] : [{ target: direct, scale: 1 }];
      }
    } else {
      const direct = cachedResolveMorphTarget(dict, canonicalName);
      resolved = direct === null ? [] : [{ target: direct, scale: 1 }];
    }
  }
  entry.groups.set(canonicalName, resolved);
  return resolved;
}

/** Reassured-only AU12 gate: keys off weights row, never cheekTension magnitude. */
const REASSURED_W = { mouthOpen: 0.08, browConcern: 0.18, cheekTension: 0.18 } as const;
function isReassuredExpressionWeights(w: HumanoidExpressionWeights): boolean {
  const t = 0.01;
  return Math.abs(w.mouthOpen - REASSURED_W.mouthOpen) <= t && Math.abs(w.browConcern - REASSURED_W.browConcern) <= t && Math.abs(w.cheekTension - REASSURED_W.cheekTension) <= t;
}

export function applyHumanoidMorphTargetCue(
  slot: Pick<GeneratedHumanoidAnimationSlot, "activeSpeech" | "root">,
  openness: number,
  viseme: string,
  expressionWeights: HumanoidExpressionWeights,
  applyNamedVisemes: (slot: SpeechSlotLike, nowMs: number) => { activeTargetName: string | null },
): void {
  let applied = 0;
  const drivenTargetNames = new Set<string>();
  const resolvedTargets: Record<string, string | null> = {
    openclinxr_mouth_open: null,
    openclinxr_brow_concern: null,
    openclinxr_cheek_tension: null,
  };
  const named = applyNamedVisemes(slot, speechFrameNowMs(slot.root)); const mouthDrive = namedJawFraction(slot.root, openness);
  const writeMesh = (object: Mesh): void => {
    if (!(object instanceof Mesh) || !object.morphTargetDictionary || !object.morphTargetInfluences) {
      return;
    }
    collectResolvedMorphTargets(object.morphTargetDictionary, resolvedTargets);
    const dict = object.morphTargetDictionary;
    const influences = object.morphTargetInfluences;
    // MULTI-TARGET drive. The 1:1 resolver sent brow concern to the LEFT inner brow alone and
    // cheek tension to nothing at all, so an authored emotion moved half a face or none of it.
    // resolveMorphTargetGroup keeps identity-first (the Anny rail still drives one target) and
    // only fans out on bodies that carry the FACS names.
    const driveGroup = (canonical: string, value: number, cap: number): void => {
      for (const { target, scale } of resolveMorphTargetGroup(dict, canonical)) {
        const index = dict[target];
        if (typeof index !== "number" || !Number.isInteger(index)) continue;
        if (index < 0 || index >= influences.length) continue;
        influences[index] = Math.min(cap, Math.max(0, value * scale));
        applied++;
        drivenTargetNames.add(target);
      }
    };
    driveGroup("openclinxr_mouth_open", mouthDrive + expressionWeights.mouthOpen * 0.18, MOUTH_OPEN_CAP);
    driveGroup("openclinxr_brow_concern", expressionWeights.browConcern + (viseme === "rest" ? 0 : 0.05), 0.95);
    driveGroup("openclinxr_cheek_tension", expressionWeights.cheekTension + mouthDrive * 0.22, 0.95);
    if (isReassuredExpressionWeights(expressionWeights)) {
      driveGroup("mouth-corner-puller", 0.5, 0.95);
    }
  };
  const morphIndex = humanoidRigIndex(slot.root);
  if (morphIndex) {
    for (const mesh of morphIndex.morphMeshes) writeMesh(mesh as unknown as Mesh);
  } else {
    slot.root.traverse((object) => {
      writeMesh(object as Mesh);
    });
  }
  if (named.activeTargetName) applied += 1; applyLipSealForClosedViseme(slot.root, viseme, named.activeTargetName);
  slot.root.userData["openClinXrMorphTargetRuntimeCue"] = {
    currentViseme: named.activeTargetName ?? viseme,
    mouthOpenness: Number(mouthDrive.toFixed(3)),
    expressionWeights: roundHumanoidExpressionWeights(expressionWeights),
    appliedTargetCount: applied,
    resolvedTargets,
    drivenTargetNames: [...drivenTargetNames].sort(),
    targetNames: ["openclinxr_mouth_open", "openclinxr_brow_concern", "openclinxr_cheek_tension", ...(named.activeTargetName ? [named.activeTargetName] : [])],
    cueIds: ["dialogue_viseme_and_gaze_mapping", "visible_runtime_mouth_shape_cue", "emotion_aligned_expression_transition_cue", "named_viseme_morph_drive"],
    notEvidenceFor: "production phoneme timing, validated facial animation, or clinical affect scoring",
  };
}

export function applyHumanoidFaceRigControls(
  slot: GeneratedHumanoidAnimationSlot,
  openness: number,
  viseme: string,
  speech: HumanoidSpeechPlayback,
  camera: import("three").PerspectiveCamera,
  eyeMotion: HumanoidEyeMotionMetrics,
  expressionWeights: HumanoidExpressionWeights,
  resolveGazeTargetWorld: (speech: HumanoidSpeechPlayback, camera: import("three").PerspectiveCamera) => Vector3,
  applyMorphTargetCue: (slot: GeneratedHumanoidAnimationSlot, openness: number, viseme: string, weights: HumanoidExpressionWeights) => void,
  suppressBoneGaze = false,
): void {
  const faceIndex = humanoidRigIndex(slot.root);
  const findFace = (name: string): Object3D | undefined =>
    faceIndex ? (faceIndex.byExactName.get(name) as Object3D | undefined) : (slot.root.getObjectByName(name) ?? undefined);
  const upperLip = findFace("openclinxr_upper_lip_sync_control");
  const lowerLip = findFace("openclinxr_lower_lip_sync_control");
  const leftEye = findFace("openclinxr_left_eye_gaze_control");
  const rightEye = findFace("openclinxr_right_eye_gaze_control");
  const leftUpperEyelid = findFace("openclinxr_left_upper_eyelid_blink_control");
  const rightUpperEyelid = findFace("openclinxr_right_upper_eyelid_blink_control");

  applyMorphTargetCue(slot, openness, viseme, expressionWeights);
  const lip = namedJawFraction(slot.root, openness);
  offsetHumanoidRigControl(upperLip, 0, lip * 0.006, lip * 0.004); offsetHumanoidRigControl(lowerLip, 0, -lip * 0.024, lip * 0.01);
  applyInnerMouthCavity(slot.root, 0);

  const gazeOrigin = new Vector3(0, 1.57, 0.29);
  const targetWorld = resolveGazeTargetWorld(speech, camera);
  const targetLocal = slot.root.worldToLocal(targetWorld.clone());
  const offset = targetLocal.sub(gazeOrigin).clampLength(0.35, 1.15);
  const horizontal = Math.max(0.001, Math.hypot(offset.x, offset.z));
  const yaw = Math.atan2(offset.x, -offset.z) * 0.35;
  const pitch = -Math.atan2(offset.y, horizontal) * 0.28;
  const { blinkIntensity, microSaccadeYaw, microSaccadePitch } = eyeMotion;
  rotateHumanoidRigControl(leftEye, pitch + microSaccadePitch, yaw + microSaccadeYaw, 0);
  rotateHumanoidRigControl(rightEye, pitch + microSaccadePitch * 0.92, yaw + microSaccadeYaw * 0.9, 0);
  if (!suppressBoneGaze) {
    applyHumanoidEyeBoneGaze(
      slot.root, leftEye, rightEye, pitch + microSaccadePitch, yaw + microSaccadeYaw,
      (pitch + microSaccadePitch) * 0.92, (yaw + microSaccadeYaw) * 0.9);
  }
  scaleHumanoidRigControl(leftEye, 1, 1 - blinkIntensity * 0.72, 1 + blinkIntensity * 0.08);
  scaleHumanoidRigControl(rightEye, 1, 1 - blinkIntensity * 0.72, 1 + blinkIntensity * 0.08);
  offsetHumanoidRigControl(leftUpperEyelid, 0, -blinkIntensity * 0.002, -blinkIntensity * 0.012);
  offsetHumanoidRigControl(rightUpperEyelid, 0, -blinkIntensity * 0.002, -blinkIntensity * 0.012);
  scaleHumanoidRigControl(leftUpperEyelid, 1, 1 + blinkIntensity * 1.8, 1);
  scaleHumanoidRigControl(rightUpperEyelid, 1, 1 + blinkIntensity * 1.8, 1);
  applyBlinkClosureToRoot(slot.root, blinkIntensity);
  applyBlinkSlitToRoot(slot.root, blinkIntensity);

  slot.root.userData["openClinXrFaceRigRuntimeCue"] = {
    currentViseme: viseme,
    currentEmotion: speech.emotion,
    mouthOpenness: Number(openness.toFixed(3)),
    expressionWeights: roundHumanoidExpressionWeights(expressionWeights),
    activeControlNames: [
      "openclinxr_upper_lip_sync_control",
      "openclinxr_lower_lip_sync_control",
      "openclinxr_left_eye_gaze_control",
      "openclinxr_right_eye_gaze_control",
      "openclinxr_left_upper_eyelid_blink_control",
      "openclinxr_right_upper_eyelid_blink_control",
    ],
    blinkIntensity: Number(blinkIntensity.toFixed(3)),
    microSaccadeYaw: Number(microSaccadeYaw.toFixed(3)),
    microSaccadePitch: Number(microSaccadePitch.toFixed(3)),
    cueIds: ["dialogue_viseme_and_gaze_mapping", "face_lip_eye_rig_contract_cue", "dialogue_eye_micro_saccade_blink_cue", "generated_eyelid_blink_control_cue", "emotion_aligned_expression_transition_cue"],
    notEvidenceFor: "production facial animation quality or validated phoneme timing",
  };
}
