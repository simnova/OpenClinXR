import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { createHumanoidEmotionExpressionState } from "@openclinxr/xr-humanoid-animation";
import {
  updateGeneratedHumanoidAnimations,
  type GeneratedHumanoidAnimationSlot,
  type HumanoidAnimationRuntimeContext,
} from "@openclinxr/xr-humanoid-animation";

/**
 * PHY9 C: an actor with a saved settled pose plays that pose as rest. The
 * typed writers (idle/role posture at load of the frame, seated fold, supine
 * plant) never run for it; breathing still adds its small root term on top.
 */

function quat(axis: THREE.Vector3, deg: number): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (deg * Math.PI) / 180);
  return [q.x, q.y, q.z, q.w];
}

function buildRestingSlot(posture: "supine" | "seated") {
  const scene = new THREE.Scene();
  const actorSlot = new THREE.Group();
  actorSlot.position.set(1.5, 0, -0.5);
  scene.add(actorSlot);
  const root = new THREE.Group();
  root.name = "humanoid";
  actorSlot.add(root);
  const rig = new THREE.Group();
  rig.name = "standard_rig";
  root.add(rig);
  const rootBone = new THREE.Bone();
  rootBone.name = "root";
  rootBone.position.set(0, 0.887, -0.06);
  rig.add(rootBone);
  const spine = new THREE.Bone();
  spine.name = "spine03";
  spine.position.set(0, 0.12, 0);
  rootBone.add(spine);
  const head = new THREE.Bone();
  head.name = "head";
  head.position.set(0, 0.3, 0.02);
  spine.add(head);
  const thigh = new THREE.Bone();
  thigh.name = "upperleg01L";
  thigh.position.set(0.09, -0.02, 0);
  rootBone.add(thigh);

  root.userData["openClinXrActorPosture"] = posture;
  actorSlot.userData["openClinXrActorPosture"] = posture;
  actorSlot.userData["openClinXrRequiredSupportInstanceId"] = `ob_triage_room_v1:${posture === "supine" ? "stretcher" : "family_chair"}`;

  const supportSlot = new THREE.Group();
  supportSlot.name = "openclinxr.planned-support.stretcher";
  supportSlot.position.set(1.5, 0, -0.5);
  supportSlot.userData["openClinXrPlannedSupport"] = true;
  supportSlot.userData["fixtureSlotId"] = posture === "supine" ? "stretcher" : "family_chair";
  const supportGlb = new THREE.Group();
  supportGlb.rotation.y = posture === "supine" ? -Math.PI / 2 : Math.PI;
  supportGlb.position.set(0.2, 0, -0.7);
  supportSlot.add(supportGlb);
  scene.add(supportSlot);

  const pose = {
    schema: "openclinxr.settled-pose.v1",
    posture,
    support_kind: posture === "supine" ? "stretcher" : "chair",
    root_position_support_frame: posture === "supine" ? [0, 0.78, 0.1] : [0.18, 0.54, -0.231],
    bones: {
      root: quat(new THREE.Vector3(0, 0, 1), posture === "supine" ? 90 : 0),
      spine03: quat(new THREE.Vector3(1, 0, 0), 10),
      head: quat(new THREE.Vector3(0, 1, 0), -8),
      "upperleg01.L": quat(new THREE.Vector3(1, 0, 0), -80),
    },
  };
  root.userData["openClinXrRestingPose"] = pose;

  const slot: GeneratedHumanoidAnimationSlot = {
    assetId: "test-asset",
    actorId: "patient-1",
    root,
    actorSlot,
    baseX: root.position.x,
    baseY: root.position.y,
    baseZ: root.position.z,
    baseScaleX: 1,
    baseScaleY: 1,
    baseScaleZ: 1,
    baseRotationY: 0,
    phaseOffsetMs: 0,
    mouthCue: { visible: false, scale: { set: () => {} }, userData: {} } as unknown as THREE.Mesh,
    gazeCue: { visible: false } as unknown as THREE.Line,
    eyeFocusCue: { visible: false } as unknown as THREE.Group,
    expressionCue: { visible: false, scale: { set: () => {} }, position: { y: 0 } } as unknown as THREE.Group,
    sourceComparatorFreezeEnabled: false,
    responseClips: [],
    emotionExpression: createHumanoidEmotionExpressionState({ deterministicClock: true }),
  } as unknown as GeneratedHumanoidAnimationSlot;

  const scramble = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 1, 0).normalize(), 1.2);
  const ctx = {
    slots: [slot],
    activeVirtualDeviceSpeechByActorId: [],
    virtualDeviceSlotsByActorId: new Map(),
    runtimeActorRole: () => undefined,
    isPediatricAsthmaRuntimeScenario: () => false,
    runtimePatientActorId: () => "patient-1",
    runtimeFamilyActorId: () => "family-1",
    runtimeClinicalTeamActorId: () => "clinical-1",
    // If either typed writer ran, it would scramble the bones measurably.
    applyIdlePosture: vi.fn(() => { head.quaternion.copy(scramble); }),
    applyRolePosture: vi.fn(() => { thigh.quaternion.copy(scramble); }),
    seatedClipPerforming: () => false,
    recordActingCueEvidence: () => {},
    scenarioIdForEvidence: () => "generic",
    bundleTurnsForScenario: () => [],
    runtimeTurnForTraceTag: () => undefined,
    liveTurnForCue: () => undefined,
    normalizeLiveEmotion: (e: string) => e,
    shouldUseCleanHumanoidSourceComparatorCapture: () => false,
    isDeterministicCaptureClock: () => true,
  } as unknown as HumanoidAnimationRuntimeContext;

  return { scene, ctx, slot, root, rootBone, head, thigh, supportGlb, pose, scramble };
}

function expectedQuat(value: readonly [number, number, number, number]): THREE.Quaternion {
  return new THREE.Quaternion(value[0], value[1], value[2], value[3]).normalize();
}

describe("a resting-pose actor in the frame loop (PHY9)", () => {
  it.each(["supine", "seated"] as const)("the typed writers do not run and bones stay at the saved locals (%s)", (posture) => {
    const { scene, ctx, slot, rootBone, head, thigh, supportGlb, pose } = buildRestingSlot(posture);
    const camera = { position: { x: 0, y: 1.6, z: 3 } } as unknown as THREE.PerspectiveCamera;
    const bones = pose.bones as Record<string, [number, number, number, number]>;
    scene.updateMatrixWorld(true);
    const expectedRootWorld = new THREE.Vector3(...pose.root_position_support_frame)
      .applyMatrix4(supportGlb.matrixWorld.clone());
    let minRootDistance = Number.POSITIVE_INFINITY;
    for (let frame = 0; frame < 90; frame += 1) {
      updateGeneratedHumanoidAnimations(ctx, 1 / 30, frame * (1000 / 30), camera);
      expect(head.quaternion.equals(expectedQuat(bones["head"] as [number, number, number, number]))).toBe(true);
      expect(thigh.quaternion.equals(expectedQuat(bones["upperleg01.L"] as [number, number, number, number]))).toBe(true);
      const world = rootBone.getWorldPosition(new THREE.Vector3());
      minRootDistance = Math.min(minRootDistance, world.distanceTo(expectedRootWorld));
      // Breathing adds its two mild terms on top of the settled root: the
      // 0.006 m position term plus the same coefficient on scale.y acting on
      // the root bone's offset from the humanoid origin.
      expect(world.distanceTo(expectedRootWorld)).toBeLessThanOrEqual(0.012);
    }
    // Over 3 s the breathing sinusoid crosses zero: the root returns to the
    // settled position within a micron-scale frame step.
    expect(minRootDistance).toBeLessThan(0.001);
    const idle = (ctx as unknown as { applyIdlePosture: ReturnType<typeof vi.fn> }).applyIdlePosture;
    const role = (ctx as unknown as { applyRolePosture: ReturnType<typeof vi.fn> }).applyRolePosture;
    expect(idle).not.toHaveBeenCalled();
    expect(role).not.toHaveBeenCalled();
    void slot;
  });

  it.each(["supine", "seated"] as const)("breathing does not build up while no support is mounted, then the pose lands on it (%s)", (posture) => {
    const { scene, ctx, root, rootBone, supportGlb, pose } = buildRestingSlot(posture);
    const camera = { position: { x: 0, y: 1.6, z: 3 } } as unknown as THREE.PerspectiveCamera;
    const supportSlot = supportGlb.parent as THREE.Object3D;
    // Another support is already loaded; the actor's own one is still loading.
    const other = new THREE.Group();
    other.userData["openClinXrPlannedSupport"] = true;
    other.userData["fixtureSlotId"] = "other";
    other.position.set(4, 0, 0);
    other.add(new THREE.Group());
    supportSlot.remove(supportGlb);
    for (let frame = 0; frame < 300; frame += 1) {
      updateGeneratedHumanoidAnimations(ctx, 1 / 30, frame * (1000 / 30), camera);
      expect(Math.abs(root.position.y)).toBeLessThan(0.007);
      expect(Math.abs(root.scale.y - 1)).toBeLessThan(0.007);
    }
    scene.remove(supportSlot);
    scene.add(other);
    updateGeneratedHumanoidAnimations(ctx, 1 / 30, 10_000, camera);
    supportSlot.add(supportGlb);
    scene.add(supportSlot);
    scene.updateMatrixWorld(true);
    updateGeneratedHumanoidAnimations(ctx, 1 / 30, 10_033, camera);
    const expected = new THREE.Vector3(...pose.root_position_support_frame).applyMatrix4(supportGlb.matrixWorld.clone());
    expect(rootBone.getWorldPosition(new THREE.Vector3()).distanceTo(expected)).toBeLessThanOrEqual(0.012);
  });
});
