import { phonemesForText, visemesForText } from "@openclinxr/xr-dialogue/package-actor-turn";
import {
  applyGazeToHumanoid,
  applyGeneratedScalarVisemeToRoot,
  applyNamedSpeechVisemes,
  expressionWeightsForEmotion,
} from "@openclinxr/xr-dialogue/package-viseme";
import {
  applyPosturePose,
  applyRestingPoseFrame,
  applySupinePoseHoldingIncline,
  holdSupinePlantFrame,
  reapplySupineHeadToStoredPillow,
  withRigIndex,
} from "@openclinxr/xr-pose";
import { generatedDriveScalar } from "@openclinxr/xr-runtime-state";
import type { Object3D, PerspectiveCamera } from "three";
import {
  applyHumanoidFaceRigControls, applyHumanoidMorphTargetCue, applyHumanoidRestBlink,
  computeAffectRampIntensity, computeHumanoidEyeMotionMetrics, normalizeHumanoidAnimationAngle,
  resetHumanoidFaceRigControls, roundHumanoidExpressionWeights, updateHumanoidEmotionExpression, visemeOpenness,
} from "./face-rig.js";
import { reconcileActorMovementPlayers, stepActorMovementPlayer } from "./actor-movement-player.js";
import { snapshotLocoGroundTap } from "./loco-ground-tap-mod.js";
import { driveSlotLocomotion } from "./locomotion-clip-playback-mod.js";
import { resolveIdleLifePhaseSeconds } from "./locomotion-drive-clock-mod.js";
import { applyLocomotionOrderStanceLocks, createLocomotionOrderRegistry, stepLocomotionOrders } from "./locomotion-order-mod.js";
import { isSupineSupportedFrame, resolveHumanoidGazeTargetWorld, updateHumanoidGazeCue, updateVirtualDeviceActorSpeechPulses } from "./speech-gaze-drive.js";
import { stampHumanoidSpeechEpoch, syncHumanoidSpeechEpochClock } from "./speech-epoch-clock.js";
import { resolveConversationEyeFrame } from "./conversation-eye-runtime-state.js";
import type { HumanoidConversationEyeState } from "@openclinxr/xr-humanoid-eye-schedule";
import type {
  GeneratedHumanoidAnimationSlot,
  HumanoidActingCueRecord,
  HumanoidAnimationRuntimeContext,
  HumanoidExpressionWeights,
  HumanoidRuntimeDrive,
  LocomotionOrderInput,
} from "./types.js";


export function pediatricAsthmaActingOverlayForSlot(
  ctx: HumanoidAnimationRuntimeContext,
  slot: GeneratedHumanoidAnimationSlot,
  t: number,
  isSpeaking: boolean,
): {
  cueIds: string[];
  intensity: number;
  rotationX: number;
  rotationZ: number;
  scaleXDelta: number;
  scaleYDelta: number;
  scaleZDelta: number;
  respiratoryRateCueHz?: number | undefined;
  gazeTargetActorId?: string | null | undefined;
} {
  if (!ctx.isPediatricAsthmaRuntimeScenario()) {
    return { cueIds: [], intensity: 0, rotationX: 0, rotationZ: 0, scaleXDelta: 0, scaleYDelta: 0, scaleZDelta: 0 };
  }
  if (slot.actorId !== ctx.runtimePatientActorId()) {
    return { cueIds: ["scenario_actor_idle_attention_shift_cue"], intensity: 0.01, rotationX: 0, rotationZ: 0, scaleXDelta: 0, scaleYDelta: 0, scaleZDelta: 0 };
  }
  const respiratoryRateCueHz = 0.78;
  const respiratoryPulse = Math.max(0, Math.sin(t * Math.PI * 2 * respiratoryRateCueHz));
  const targetActorId = Math.sin(t * 0.34) > 0 ? ctx.runtimeFamilyActorId() : ctx.runtimeClinicalTeamActorId();
  return {
    cueIds: [
      "pediatric_asthma_visible_work_of_breathing_idle_cue",
      "pediatric_patient_shoulder_hunch_respiratory_distress_cue",
      "pediatric_patient_idle_gaze_alternates_parent_nurse_learner",
      ...(isSpeaking ? ["pediatric_dialogue_breathing_overlay_preserved_while_speaking"] : []),
    ],
    intensity: Number((0.028 + respiratoryPulse * 0.032).toFixed(3)),
    rotationX: -0.018 - respiratoryPulse * 0.018,
    rotationZ: Math.sin(t * 1.7) * 0.01,
    scaleXDelta: respiratoryPulse * 0.012,
    scaleYDelta: -respiratoryPulse * 0.006,
    scaleZDelta: respiratoryPulse * 0.028,
    respiratoryRateCueHz,
    gazeTargetActorId: targetActorId,
  };
}

/**
 * Speaking leans the root 2 deg and turns it up to 3.4 deg toward the listener. Both used to switch
 * on and off in one frame, which threw the head 4-7 cm (tapped 2026-12-14). `level` ramps 0..1 over
 * SPEECH_POSTURE_RAMP_S and `yaw` is the root yaw last shown, eased toward this frame's.
 */
const SPEECH_POSTURE_RAMP_S = 0.5;
const SPEECH_YAW_EASE_S = 0.2;
const speechPosture = new WeakMap<GeneratedHumanoidAnimationSlot, { level: number; yaw?: number }>();

/** Order-driven actors' approach state, keyed by actorId -- module-scoped, progress persists across frames. */
const locomotionOrderRegistry = createLocomotionOrderRegistry();

export function updateGeneratedHumanoidAnimations(
  ctx: HumanoidAnimationRuntimeContext,
  deltaSeconds: number,
  nowMs: number,
  camera: PerspectiveCamera,
  /** A map lets more than one actor be driven at once, each slot resolving its own drive by actorId. */
  driveInput?: HumanoidRuntimeDrive | ReadonlyMap<string, HumanoidRuntimeDrive> | null,
  /**
   * Any actor that should walk to a point this frame, keyed by actorId. Stepped via
   * `locomotion-order-mod.ts`'s `stepLocomotionOrders` -- the SAME producer
   * (`createCaseOwnedApproachForOrder` / `advanceCaseOwnedBedsideApproach` /
   * `applyCaseOwnedStanceLock`) the frozen-plan physician runs -- merged into the effective drive
   * below; the stance lock for these actors runs AFTER the per-slot loop (see end of function).
   */
  locomotionOrders?: ReadonlyMap<string, LocomotionOrderInput> | null,
  /**
   * The running scene root, for real obstacle observation (`observeMountedApproachGeometry`).
   * A plain parameter, not a `HumanoidAnimationRuntimeContext` field: that context's frozen
   * `arch-ceiling.json` field count is a shrink-only ratchet already over its normal budget.
   */
  locomotionOrdersScene?: Object3D | null,
): void {
  let drive: HumanoidRuntimeDrive | ReadonlyMap<string, HumanoidRuntimeDrive> | null = driveInput ?? null;
  if (locomotionOrders && locomotionOrders.size > 0) {
    const slotsByActorId = new Map(ctx.slots.map((slot) => [slot.actorId, slot] as const));
    const orderDrives = stepLocomotionOrders(locomotionOrders, slotsByActorId, locomotionOrderRegistry, nowMs, deltaSeconds, locomotionOrdersScene ?? undefined);
    if (orderDrives.size > 0) {
      const merged = new Map<string, HumanoidRuntimeDrive>(orderDrives);
      if (drive instanceof Map) {
        for (const [actorId, entry] of drive as ReadonlyMap<string, HumanoidRuntimeDrive>) merged.set(actorId, entry);
      } else if (drive !== null) {
        const single = drive as HumanoidRuntimeDrive;
        merged.set(single.actorId ?? "", single);
      }
      drive = merged;
    }
  }
  // PHY11b: a movement whose actor/root is no longer live (station closed
  // or case changed) stops here, claims released, before any slot steps.
  reconcileActorMovementPlayers(ctx.slots.map((slot) => ({ actorId: slot.actorId, root: slot.root })));
  const actorCues: HumanoidActingCueRecord[] = [];
  const anyActorSpeaking = ctx.slots.some((entry) => entry.activeSpeech !== undefined);
  for (const slot of ctx.slots) {
    if (slot.sourceComparatorFreezeEnabled) {
      slot.mouthCue.visible = false;
      slot.gazeCue.visible = false;
      slot.eyeFocusCue.visible = false;
      slot.expressionCue.visible = false;
      slot.root.userData["openClinXrBodyMotionCue"] = {
        cueIds: ["source_comparator_runtime_pose_freeze_cue"],
        mode: "source_comparator_runtime_pose_updates_disabled",
        intensity: 0,
        notEvidenceFor: "runtime acting, body-motion realism, Quest headset kinematic certification, or production animation quality",
      };
      actorCues.push({
        actorId: slot.actorId,
        role: ctx.runtimeActorRole(slot.actorId) ?? null,
        cueIds: (slot.root.userData["openClinXrBodyMotionCue"] as { cueIds: string[] }).cueIds,
        bodyMotionMode: "source_comparator_runtime_pose_updates_disabled",
      });
      continue;
    }
    // One index validation per actor per frame. The mouth cavity adds its meshes once, on the
    // first speaking frame; nothing looks them up through the index, and the next frame rebuilds it.
    withRigIndex(slot.root, () => {
      // Pinned-capture seam (hair r1 determinism): a capture script may set
      // `__openClinXrPinMixerTimeSeconds` to hold every mixer at one absolute
      // clip time instead of accumulating frame-count-dependent phase. Absent
      // the pin (all normal rendering and every other capture) this is the
      // ordinary update.
      const mixerPin = (globalThis as { __openClinXrPinMixerTimeSeconds?: unknown }).__openClinXrPinMixerTimeSeconds;
      if (ctx.isDeterministicCaptureClock() && typeof mixerPin === "number") slot.mixer?.setTime(mixerPin);
      else slot.mixer?.update(deltaSeconds);
      snapshotLocoGroundTap(slot, "mixer");
      const rootUserData = slot.root.userData as Record<string, unknown>;
      const actorSlotUserData = slot.actorSlot.userData as Record<string, unknown>;
      const isSupineFrame =
        rootUserData["openClinXrActorPosture"] === "supine"
        || actorSlotUserData["openClinXrActorPosture"] === "supine";
      const isSeatedFrame =
        rootUserData["openClinXrActorPosture"] === "seated"
        || actorSlotUserData["openClinXrActorPosture"] === "seated";
      const seatedClipPerforming = isSeatedFrame && ctx.seatedClipPerforming(slot.root, slot.actorId);
      // FOURTH carve-out, beside the freeze at :92, the supine/seated userData checks above and
      // seatedClipPerforming — and it needs NO new context member. A motion executor claims its
      // chains on the actor (userData.openClinXrOwnedBoneChains) and the posture pass itself skips
      // exactly those bones, so this call site is unchanged. The first draft added two ctx members
      // and the context-field budget refused them, correctly: the claim belongs on the actor being
      // driven, not on the runtime context.
      // PHY9: a saved settled pose (openClinXrRestingPose stamp) IS the rest pose. It is
      // re-applied from the baked locals every frame (never composed onto the previous
      // frame), and the typed writers below — idle/role posture, seated fold, supine
      // plant/hold, arm flex, head-pillow — do not run for that actor. Breathing (root
      // branch below), gaze/viseme drive and the speech cue still run on top.
      const restingPose = applyRestingPoseFrame(slot.root);
      const restingPoseScaleY = restingPose !== undefined ? slot.root.scale.y : 0;
      if (!isSupineFrame && !seatedClipPerforming && restingPose === undefined) {
        ctx.applyIdlePosture(slot.root);
        ctx.applyRolePosture(slot.root, slot.actorId);
      }
      if (isSeatedFrame && restingPose === undefined) {
        applyPosturePose(slot.root, "seated");
      }
      if (isSupineFrame && restingPose === undefined) {
        applySupinePoseHoldingIncline(slot.root);
      }
      // A map resolves each slot's OWN drive by actorId, so more than one actor can be driven at
      // once (see `updateGeneratedHumanoidAnimations`'s own parameter doc). A single drive keeps
      // the pre-existing behaviour: `actorId`, when set, scopes the LOCOMOTION effect to the one
      // slot it was computed for — see `HumanoidRuntimeDrive.actorId`'s own header for why. Gaze
      // and viseme stay unscoped for the single-drive case (unchanged): those were never gated on
      // a clip the OTHER actors have only just started carrying, so binding the walk clip onto
      // them did not turn a previously-safe shared value into a newly-unsafe one for those two.
      const slotDrive = drive instanceof Map ? (drive.get(slot.actorId) ?? null) : (drive ?? null);
      const locomotionAppliesToThisSlot = slotDrive?.actorId === undefined || slotDrive.actorId === slot.actorId;
      const t = resolveIdleLifePhaseSeconds(slot, drive, deltaSeconds, nowMs, ctx.isDeterministicCaptureClock());
      const breathing = Math.sin(t * 1.15);
      const isSpeaking = slot.activeSpeech !== undefined;
      const posture = speechPosture.get(slot) ?? { level: isSpeaking ? 1 : 0 };
      speechPosture.set(slot, posture);
      const step = deltaSeconds / SPEECH_POSTURE_RAMP_S;
      posture.level = Math.min(1, Math.max(0, posture.level + (isSpeaking ? step : -step)));
      const speaking = posture.level * posture.level * (3 - 2 * posture.level);
      const dialogueLean =
        (1 - speaking) * Math.sin(t * 0.51) * 0.006 + speaking * (-0.035 + Math.sin(t * 2.6) * 0.008);
      const emotionalSway = Math.sin(t * 0.43) * 0.012;
      const dialogueWeightShift = speaking * Math.sin(t * 3.1) * 0.008;
      const pediatricAsthmaOverlay = pediatricAsthmaActingOverlayForSlot(ctx, slot, t, isSpeaking);
      if (slotDrive && !isSupineFrame) {
        // PHY9: a resting-pose actor does not locomote; gaze/viseme below stay live.
        const locomotion = restingPose === undefined && locomotionAppliesToThisSlot ? generatedDriveScalar(slotDrive.locomotion) : null;
        if (locomotion !== null) {
          driveSlotLocomotion(
            slot,
            locomotion,
            deltaSeconds,
            generatedDriveScalar(slotDrive.locomotionTimeScaleFactor) ?? 1,
            generatedDriveScalar(slotDrive.locomotionLegWeight) ?? 1,
          );
        }
        const gaze = generatedDriveScalar(slotDrive.gazeAversion ?? slotDrive.gaze);
        if (gaze !== null) applyGazeToHumanoid(slot.root, gaze);
        const viseme = generatedDriveScalar(slotDrive.lipSyncViseme ?? slotDrive.lipSync);
        if (viseme !== null) applyGeneratedScalarVisemeToRoot(slot.root, viseme);
      }
      if (isSupineFrame && restingPose !== undefined) {
        // PHY9: the settled root (set above from the support) stays; breathing is the
        // same mild supine term the plant hold uses, added on top, never accumulated.
        slot.root.position.y += breathing * 0.006;
        slot.root.scale.y = restingPoseScaleY + breathing * 0.006;
      } else if (isSupineFrame) {
        holdSupinePlantFrame(slot.root, {
          x: slot.baseX, y: slot.baseY, z: slot.baseZ,
          scaleX: slot.baseScaleX, scaleY: slot.baseScaleY, scaleZ: slot.baseScaleZ,
        }, breathing);
        reapplySupineHeadToStoredPillow(slot.root);
      } else if (restingPose !== undefined) {
        // PHY9 seated on a saved pose: same mild breathing term as the supine branch.
        slot.root.position.y += breathing * 0.006;
        slot.root.scale.y = restingPoseScaleY + breathing * 0.006;
      } else {
        // BREATHING DOES NOT TRANSLATE A STANDING BODY'S FEET. This was
        // `slot.baseY + breathing * 0.018`, a rigid +/-18 mm translation of the whole actor written to
        // every standing slot every frame with nothing holding its feet down. A browser run measured
        // 238 of 782 toe readings below the named floor plane, 150 deeper than the 0.005 m perceptual
        // floor; the trace is one sinusoid, 0.0340 m peak-to-peak at 5.4 s, and `sin(t * 1.15)` has a
        // 5.464 s period. The floor plane was not at fault (origin -8.9e-10; the toes oscillated about
        // it). REMOVING IT LIFTS NOTHING: `sin` has zero mean, so the composed height is `slot.baseY`
        // either way — what goes is an oscillation whose lower half has no floor under it. Breathing
        // keeps the `scale.y` term below, which expands the body about the group origin at the feet,
        // so the chest rises and the toes stay. Measured: 412 of 1440 sub-floor readings with the bob,
        // 0 without. The assignment stays because the supine branch also writes `position.y` and a
        // posture change would otherwise keep the other branch's height.
        // Full derivation: docs/openclinxr/scene-closure-2026-09-09/evidence/sc-05.md, "The browser run".
        slot.root.position.y = slot.baseY;
        // COMPOSE, matching the line above and the scale lines below. This was the only component
        // that ASSIGNED: slot.baseX is captured at xr-asset-loading/src/humanoid-animation.ts:119
        // and was never read, so any child-local X the placement chain resolved was erased on the
        // next frame. Latent until now only because the loader zeroes the humanoid child
        // (generated-loaders.ts:112), which is exactly the offset this card set makes non-zero.
        slot.root.position.x = slot.baseX;
        // THE SAME DEFECT AS THE Y-BREATHING NOTE ABOVE, ONE AXIS OVER. `emotionalSway` and
        // `dialogueWeightShift` used to be ADDED to `position.x` — a rigid horizontal translation of
        // `slot.root`, which sits at the character's OWN feet (see the scale.y note above). Nothing
        // downstream corrects it: `applySettledPostureCorrection` (stance-lock-mod.ts) only lifts a
        // submerged toe's Y by rotating hip/knee, and it never reads or restores toe X/Z. Measured on
        // the shipped physician's own rest-frame toe offset (0.096, 0.016, 0.035 relative to
        // `slot.root`, SC-05's decoded value) over 30 s standing idle: 0.0122 m worst XZ displacement
        // from rest, 2.4x the 0.005 m perceptual floor — the same class of defect reported as "the
        // patient's foot still moves against the surface supporting it" (docs/progress.html, entries
        // 99-101; 0.01604 m at peak, 0.00954 m once settled, cause recorded there as undetermined: this
        // is that cause). Composed into `rotation.z` instead: a lean about `slot.root`'s own near-floor
        // origin displaces a toe at that offset by ~2 mm at the same sway amplitude — under the
        // perceptual floor — while still moving the torso for the idle-life cue.
        // Full derivation: the-standing-actor-does-not-slide-during-idle-sway.test.ts.
        slot.root.rotation.x = dialogueLean + pediatricAsthmaOverlay.rotationX;
        slot.root.rotation.z =
          Math.sin(t * 0.72) * 0.012 + emotionalSway + dialogueWeightShift + pediatricAsthmaOverlay.rotationZ;
        slot.root.scale.x = slot.baseScaleX + pediatricAsthmaOverlay.scaleXDelta;
        slot.root.scale.y = slot.baseScaleY + breathing * 0.012 + pediatricAsthmaOverlay.scaleYDelta;
        slot.root.scale.z = slot.baseScaleZ + pediatricAsthmaOverlay.scaleZDelta;
      }
      slot.root.userData["openClinXrBodyMotionCue"] = {
        cueIds: isSpeaking
          ? [
              "scenario_dialogue_body_lean_cue",
              "idle_breathing_sway_cue",
              "emotion_microstep_weight_shift_cue",
              ...pediatricAsthmaOverlay.cueIds,
            ]
          : ["idle_breathing_sway_cue", ...pediatricAsthmaOverlay.cueIds],
        mode: pediatricAsthmaOverlay.cueIds.length > 0
          ? "scenario_pediatric_respiratory_distress_idle_overlay"
          : isSpeaking ? "scenario_dialogue_body_motion_runtime" : "procedural_idle_body_motion",
        intensity: Number((Math.abs(dialogueLean) + Math.abs(dialogueWeightShift) + Math.abs(breathing) * 0.02 + pediatricAsthmaOverlay.intensity).toFixed(3)),
        notEvidenceFor: "full-body motion-capture realism or Quest headset kinematic certification",
      };
      if (pediatricAsthmaOverlay.gazeTargetActorId) {
        slot.root.userData["openClinXrIdleGazeAlternationCue"] = {
          targetActorId: pediatricAsthmaOverlay.gazeTargetActorId,
          cueIds: ["pediatric_patient_idle_gaze_alternates_parent_nurse_learner"],
          notEvidenceFor: "production eye tracking or validated clinical communication scoring",
        };
      }
      const bodyMotionCue = slot.root.userData["openClinXrBodyMotionCue"] as { cueIds: string[]; mode: HumanoidActingCueRecord["bodyMotionMode"] };
      actorCues.push({
        actorId: slot.actorId,
        role: ctx.runtimeActorRole(slot.actorId) ?? null,
        cueIds: bodyMotionCue.cueIds,
        respiratoryRateCueHz: pediatricAsthmaOverlay.respiratoryRateCueHz,
        gazeAlternationTargetActorId: pediatricAsthmaOverlay.gazeTargetActorId,
        bodyMotionMode: bodyMotionCue.mode,
      });
      snapshotLocoGroundTap(slot, "posture");
      const eyeFrame = resolveConversationEyeFrame(slot, anyActorSpeaking, nowMs);
      // Authored gazeAversion drives the skinned eye bones above and wins over procedural
      // mutual/away offsets by suppressing those offsets on the rig controls for this frame.
      const authoredGazeAversion = generatedDriveScalar(slotDrive?.gazeAversion) !== null;
      updateHumanoidSpeechCue(ctx, slot, nowMs, camera, eyeFrame.state, eyeFrame.elapsedMs, authoredGazeAversion);
      // The role posture resets the root yaw every frame, so the gaze turn never builds up: it is all there or gone.
      // PHY9: a resting-pose root yaw is owned by the settled pose, never eased.
      if (!isSupineFrame && !seatedClipPerforming && restingPose === undefined) {
        const yaw = slot.root.rotation.y;
        const from = posture.yaw ?? yaw;
        posture.yaw = from + normalizeHumanoidAnimationAngle(yaw - from) * (1 - Math.exp(-deltaSeconds / SPEECH_YAW_EASE_S));
        slot.root.rotation.y = posture.yaw;
      }
      // PHY11: a checked exam movement is the LAST body writer this frame —
      // after mixer, resting pose, idle/role, seated/supine pose, locomotion,
      // gaze/viseme, breathing and the speech cue — and before skinning.
      stepActorMovementPlayer(
        slot.root,
        slot.actorId,
        deltaSeconds,
        slotDrive !== null && locomotionAppliesToThisSlot && (generatedDriveScalar(slotDrive.locomotion) ?? 0) > 0,
      );
    });
  }
  ctx.recordActingCueEvidence(actorCues);
  updateVirtualDeviceActorSpeechPulses(ctx, nowMs);
  // AFTER the pose: a lock reading last frame's pose cancels nothing (same reasoning main.ts's own
  // call to `applyStationBedsideStanceLock` after this function documents for the physician).
  applyLocomotionOrderStanceLocks(locomotionOrderRegistry, deltaSeconds, nowMs);
}

export function updateHumanoidSpeechCue(
  ctx: HumanoidAnimationRuntimeContext,
  slot: GeneratedHumanoidAnimationSlot,
  nowMs: number,
  camera: PerspectiveCamera,
  conversationEyeState: HumanoidConversationEyeState = slot.activeSpeech ? "talking" : "rest",
  stateElapsedMs = slot.activeSpeech ? Math.max(0, nowMs - slot.activeSpeech.startedAtMs) : 0,
  suppressProceduralGaze = false,
): void {
  syncHumanoidSpeechEpochClock(slot, nowMs);
  const speech = slot.activeSpeech;
  if (!speech) {
    slot.mouthCue.visible = false;
    slot.gazeCue.visible = false;
    slot.eyeFocusCue.visible = false;
    slot.expressionCue.visible = false;
    slot.expressionCue.scale.set(1, 1, 1);
    resetHumanoidFaceRigControls(slot);
    (slot as unknown as Record<string, unknown>)["_liveAffectRamp"] = undefined;
    applyHumanoidMorphTargetCue(slot, 0, "rest", updateHumanoidEmotionExpression(slot, nowMs).weights, applyNamedSpeechVisemes);
    // A silent humanoid still blinks. Applied AFTER the reset and the morph cue, both of which
    // zero the lid channel, so neither can undo it.
    applyHumanoidRestBlink(slot, nowMs, conversationEyeState, stateElapsedMs, suppressProceduralGaze);
    // PHY9: the resting-pose stamp (xr-pose/resting-pose.ts) owns the root yaw.
    if (!isSupineSupportedFrame(slot) && slot.root.userData["openClinXrRestingPose"] === undefined) slot.root.rotation.y += normalizeHumanoidAnimationAngle(slot.baseRotationY - slot.root.rotation.y) * 0.08;
    return;
  }
  (slot as unknown as Record<string, unknown>)["_restBlinkOriginMs"] = undefined;
  if (ctx.shouldUseCleanHumanoidSourceComparatorCapture()) {
    slot.mouthCue.visible = false;
    slot.gazeCue.visible = false;
    slot.eyeFocusCue.visible = false;
    slot.expressionCue.visible = false;
    slot.expressionCue.scale.set(1, 1, 1);
    return;
  }
  const progress = (nowMs - speech.startedAtMs) / speech.durationMs;
  if (progress >= 1) {
    slot.activeSpeech = undefined;
    slot.mouthCue.visible = false;
    slot.gazeCue.visible = false;
    slot.eyeFocusCue.visible = false;
    slot.expressionCue.visible = false;
    slot.expressionCue.scale.set(1, 1, 1);
    resetHumanoidFaceRigControls(slot);
    (slot as unknown as Record<string, unknown>)["_liveAffectRamp"] = undefined;
    applyHumanoidMorphTargetCue(slot, 0, "rest", updateHumanoidEmotionExpression(slot, nowMs).weights, applyNamedSpeechVisemes);
    return;
  }
  let viseme = "rest";
  let openness = 0.35;
  let activeDialogueTurnRef: {
    traceTag: string;
    turnId: unknown;
    source: "bundle_dialogue_turn";
    affectTimelineEmotion: string;
    affectTimeline: {
      emotion: string;
      intensity: number;
      onsetMs: number;
      transitionMs: number;
      decayMs: number;
      liveRampIntensity: number;
    } | null;
  } | undefined;
  let liveSource: "live_blueprint_dialogue_emotion_source" | undefined;
  if (ctx.scenarioIdForEvidence() === "peds_asthma_parent_anxiety_v1" && speech.actorId) {
    const bundleTurns = ctx.bundleTurnsForScenario();
    const matchingTurn = bundleTurns.find((turn) => turn.actorId === speech.actorId);
    const rtTurn = matchingTurn ? ctx.runtimeTurnForTraceTag(matchingTurn.cue) : undefined;
    if (matchingTurn && rtTurn) {
      try {
        const ttext = matchingTurn.text || speech.text;
        const phon = phonemesForText(ttext);
        void phon;
        const vseq = visemesForText(ttext);
        const p = Math.min(1, Math.max(0, progress));
        const lidx = Math.min(vseq.length - 1, Math.max(0, Math.floor(p * vseq.length)));
        viseme = vseq[lidx] ?? "rest";
        openness = visemeOpenness(viseme) * (0.65 + Math.sin(nowMs / 58) * 0.18);
        const timeline = rtTurn.affectTimeline ?? matchingTurn.affectTimeline;
        const liveTurn = ctx.liveTurnForCue(matchingTurn.cue);
        const turnEmotion = liveTurn?.faceEmotion ?? speech.emotion;
        const bundleAffectEmotion = timeline?.emotion
          ? ctx.normalizeLiveEmotion(String(timeline.emotion))
          : speech.emotion;
        const elapsedMs = nowMs - speech.startedAtMs;
        const rampIntensity = computeAffectRampIntensity(elapsedMs, speech.durationMs, timeline);
        (slot as unknown as Record<string, unknown>)["_liveAffectRamp"] = timeline ? {
          emotion: turnEmotion,
          intensity: Number(rampIntensity.toFixed(3)),
          onsetMs: timeline.onsetMs,
          transitionMs: timeline.transitionMs,
          decayMs: timeline.decayMs,
          sourceIntensity: timeline.intensity,
        } : undefined;
        activeDialogueTurnRef = {
          traceTag: matchingTurn.cue,
          turnId: (matchingTurn as unknown as Record<string, unknown>)["turnId"],
          source: "bundle_dialogue_turn",
          affectTimelineEmotion: bundleAffectEmotion,
          affectTimeline: timeline ? {
            emotion: timeline.emotion,
            intensity: timeline.intensity,
            onsetMs: timeline.onsetMs,
            transitionMs: timeline.transitionMs,
            decayMs: timeline.decayMs,
            liveRampIntensity: Number(rampIntensity.toFixed(3)),
          } : null,
        };
        liveSource = "live_blueprint_dialogue_emotion_source";
      } catch {
        (slot as unknown as Record<string, unknown>)["_liveAffectRamp"] = undefined;
      }
    }
  }
  if (viseme === "rest" && openness === 0.35 && speech.visemeSequence?.length) {
    const index = Math.min(speech.visemeSequence.length - 1, Math.max(0, Math.floor(progress * speech.visemeSequence.length)));
    viseme = speech.visemeSequence[index] ?? "rest";
    openness = visemeOpenness(viseme) * (0.65 + Math.sin(nowMs / 58) * 0.18);
  }
  slot.mouthCue.visible = true;
  slot.mouthCue.scale.set(1 + openness * 1.4, 1 + openness * 3.6, 1);
  const expressionState = updateHumanoidEmotionExpression(slot, nowMs);
  const ramp = (slot as unknown as Record<string, unknown>)["_liveAffectRamp"] as
    | { emotion: string; intensity: number }
    | undefined;
  let effWeights: HumanoidExpressionWeights = expressionState.weights;
  if (ramp && ramp.intensity > 0.01) {
    const peakW = expressionWeightsForEmotion(ctx.normalizeLiveEmotion(ramp.emotion) || expressionState.targetEmotion);
    const i = ramp.intensity;
    effWeights = {
      mouthOpen: Math.min(0.95, peakW.mouthOpen * i * 0.85 + expressionState.weights.mouthOpen * 0.15),
      browConcern: Math.min(0.95, peakW.browConcern * i * 0.85 + expressionState.weights.browConcern * 0.15),
      cheekTension: Math.min(0.95, peakW.cheekTension * i * 0.85 + expressionState.weights.cheekTension * 0.15),
    };
  }
  slot.expressionCue.visible = true;
  slot.expressionCue.scale.set(1 + effWeights.cheekTension * 0.22, 1 + effWeights.browConcern * 0.16, 1);
  slot.expressionCue.position.y = -openness * 0.012 + effWeights.browConcern * 0.012;
  slot.root.userData["openClinXrRuntimeExpressionCue"] = {
    expressionSource: liveSource ? "live_blueprint_dialogue_emotion_source" : "scenario_dialogue_viseme_gaze_runtime",
    currentViseme: viseme,
    currentEmotion: expressionState.currentEmotion,
    targetEmotion: expressionState.targetEmotion,
    mouthOpenness: Number(openness.toFixed(3)),
    expressionTransitionMs: Number(Math.max(0, nowMs - expressionState.transitionStartedAtMs).toFixed(0)),
    expressionWeights: roundHumanoidExpressionWeights(effWeights),
    cueIds: [
      "visible_runtime_mouth_shape_cue",
      "visible_runtime_eye_focus_cue",
      "visible_runtime_eyebrow_jaw_cheek_cue",
      "emotion_aligned_expression_transition_cue",
    ],
  };
  slot.mouthCue.userData["openClinXrCurrentPhoneme"] = speech.phonemeSequence[0] ?? "sil";
  slot.mouthCue.userData["openClinXrCurrentViseme"] = viseme;
  const eyeMotion = computeHumanoidEyeMotionMetrics(speech, nowMs, conversationEyeState, stateElapsedMs, suppressProceduralGaze);
  applyHumanoidFaceRigControls(
    slot,
    openness,
    viseme,
    speech,
    camera,
    eyeMotion,
    effWeights,
    (entry, entryCamera) => resolveHumanoidGazeTargetWorld(ctx, entry, entryCamera),
    (entry, entryOpenness, entryViseme, entryWeights) =>
      applyHumanoidMorphTargetCue(entry, entryOpenness, entryViseme, entryWeights, applyNamedSpeechVisemes),
    suppressProceduralGaze,
  );
  stampHumanoidSpeechEpoch(slot, speech, viseme, openness, nowMs, activeDialogueTurnRef);
  ctx.animationObserver?.onSpeechFrame?.({
    speech,
    viseme,
    openness,
    expressionState,
    eyeMotion,
    effWeights,
    activeDialogueTurnRef,
    liveSource,
    nowMs,
    roundWeights: roundHumanoidExpressionWeights,
  });
  ctx.animationObserver?.onMouthGazePoseComparator?.({
    ctx,
    slot,
    speech,
    viseme,
    openness,
    expressionState,
    nowMs,
    roundWeights: roundHumanoidExpressionWeights,
  });
  updateHumanoidGazeCue(ctx, slot, speech, camera);
}
