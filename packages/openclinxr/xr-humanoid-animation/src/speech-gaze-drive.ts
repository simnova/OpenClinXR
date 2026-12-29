import { Vector3 } from "three";
import { clampDialogueFacingYaw, normalizeHumanoidAnimationAngle } from "@xr-humanoid-animation-lib/face-rig";
import type {
  GeneratedHumanoidAnimationSlot,
  HumanoidAnimationRuntimeContext,
  HumanoidSpeechPlayback,
} from "@xr-humanoid-animation-lib/face-rig";

/**
 * Runtime gaze/speech drives, moved out of `gaze-evidence.ts` in surface S6.
 * These are core BEHAVIOUR, not evidence: they mutate slots/devices every frame
 * or feed the dialogue scheduler, so they stay in core under a name that says
 * what they do. The evidence builders that shared the old file
 * (`buildHumanoidSpeechEvidence`, the realism badge) moved to the
 * `@openclinxr/xr-humanoid-animation-evidence` side-car.
 */
export function humanoidDialogueDurationMs(phonemeCount: number, reviewCaptureMode: boolean): number {
  const baseDurationMs = Math.max(900, Math.min(4800, phonemeCount * 90));
  return reviewCaptureMode ? Math.max(baseDurationMs, 45_000) : baseDurationMs;
}

export function orientHumanoidEyeFocusCue(
  slot: GeneratedHumanoidAnimationSlot,
  gazeOrigin: Vector3,
  boundedTarget: Vector3,
): void {
  const offset = boundedTarget.clone().sub(gazeOrigin);
  const horizontal = Math.max(0.001, Math.hypot(offset.x, offset.z));
  slot.eyeFocusCue.visible = true;
  slot.eyeFocusCue.rotation.y = Math.atan2(offset.x, -offset.z);
  slot.eyeFocusCue.rotation.x = -Math.atan2(offset.y, horizontal) * 0.45;
}

/** Shared supine-frame predicate: the supine plant owns the root quaternion. */
export function isSupineSupportedFrame(slot: GeneratedHumanoidAnimationSlot): boolean {
  const rootPosture = (slot.root.userData as Record<string, unknown>)["openClinXrActorPosture"];
  const slotPosture = (slot.actorSlot.userData as Record<string, unknown>)["openClinXrActorPosture"];
  return rootPosture === "supine" || slotPosture === "supine";
}

export function orientHumanoidTowardGazeTarget(slot: GeneratedHumanoidAnimationSlot, targetWorld: Vector3): void {
  if (isSupineSupportedFrame(slot)) {
    slot.root.userData["openClinXrDialogueFacingCue"] = "supine_supported_plant_gaze_turn_suppressed";
    return;
  }
  const targetInActorSlot = slot.actorSlot.worldToLocal(targetWorld.clone());
  const direction = targetInActorSlot.sub(slot.root.position);
  const desiredYaw = Math.atan2(direction.x, direction.z) + Math.PI;
  const boundedYaw = slot.baseRotationY + clampDialogueFacingYaw(normalizeHumanoidAnimationAngle(desiredYaw - slot.baseRotationY));
  slot.root.rotation.y += normalizeHumanoidAnimationAngle(boundedYaw - slot.root.rotation.y) * 0.14;
  slot.root.userData["openClinXrDialogueFacingCue"] = "speaking_humanoid_turns_toward_gaze_target";
}

export function resolveHumanoidGazeTargetWorld(
  ctx: HumanoidAnimationRuntimeContext,
  speech: HumanoidSpeechPlayback,
  camera: import("three").PerspectiveCamera,
): Vector3 {
  if (speech.gazeTargetKind === "actor" && speech.gazeTargetActorId) {
    const targetActorSlot = ctx.actorSlotsByActorId.get(speech.gazeTargetActorId);
    if (targetActorSlot) {
      const position = targetActorSlot.getWorldPosition(new Vector3());
      position.y += 1.18;
      return position;
    }
  }
  return camera.getWorldPosition(new Vector3());
}

export function updateHumanoidGazeCue(
  ctx: HumanoidAnimationRuntimeContext,
  slot: GeneratedHumanoidAnimationSlot,
  speech: HumanoidSpeechPlayback,
  camera: import("three").PerspectiveCamera,
): void {
  const gazeOrigin = new Vector3(0, 1.57, 0.29);
  const targetWorld = resolveHumanoidGazeTargetWorld(ctx, speech, camera);
  const targetLocal = slot.root.worldToLocal(targetWorld.clone());
  const boundedTarget = targetLocal.sub(gazeOrigin).clampLength(0.35, 1.15).add(gazeOrigin);
  slot.gazeCue.geometry.setFromPoints([gazeOrigin, boundedTarget]);
  slot.gazeCue.visible = true;
  orientHumanoidEyeFocusCue(slot, gazeOrigin, boundedTarget);
  orientHumanoidTowardGazeTarget(slot, targetWorld);
  slot.gazeCue.userData["openClinXrCurrentGazeTargetKind"] = speech.gazeTargetKind;
  slot.gazeCue.userData["openClinXrCurrentGazeTargetActorId"] = speech.gazeTargetActorId;
  slot.eyeFocusCue.userData["openClinXrCurrentGazeTargetKind"] = speech.gazeTargetKind;
  slot.eyeFocusCue.userData["openClinXrCurrentGazeTargetActorId"] = speech.gazeTargetActorId;
}

export function updateVirtualDeviceActorSpeechPulses(ctx: HumanoidAnimationRuntimeContext, nowMs: number): void {
  for (const [actorId, speech] of ctx.activeVirtualDeviceSpeechByActorId) {
    const device = ctx.virtualDeviceSlotsByActorId.get(actorId);
    if (!device) {
      ctx.activeVirtualDeviceSpeechByActorId.delete(actorId);
      continue;
    }
    const progress = (nowMs - speech.startedAtMs) / speech.durationMs;
    if (progress >= 1) {
      device.scale.setScalar(1);
      device.userData["openClinXrVirtualDeviceSpeechPulse"] = "idle";
      ctx.activeVirtualDeviceSpeechByActorId.delete(actorId);
      continue;
    }
    const pulse = 1 + Math.sin(nowMs / 95) * 0.055;
    device.scale.setScalar(pulse);
    device.userData["openClinXrVirtualDeviceSpeechPulse"] = "active_non_humanoid_dialogue_pulse";
  }
}

/** Local type-guard twin: keep call sites honest about unshaped floor userData. */
export function isGeneratedRuntimeDrive(value: unknown): value is { locomotion?: unknown } {
  return typeof value === "object" && value !== null;
}
