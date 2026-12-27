import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  clearActorMovementPlayer,
  enqueueActorMovement,
  setActorMovementEvidenceListener,
  type ActorMovementPlaybackEvent,
} from "./actor-movement-player.js";
import { createHumanoidEmotionExpressionState } from "./face-rig.js";
import {
  updateGeneratedHumanoidAnimations,
  type GeneratedHumanoidAnimationSlot,
  type HumanoidAnimationRuntimeContext,
} from "./index.js";

function quat(axis: THREE.Vector3, deg: number): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (deg * Math.PI) / 180);
  return [q.x, q.y, q.z, q.w];
}

describe("head-bone movement debug", () => {
  it("turn-head clip on supine resting slot finishes", () => {
    clearActorMovementPlayer();
    const events: ActorMovementPlaybackEvent[] = [];
    setActorMovementEvidenceListener((e) => events.push(e));
    const scene = new THREE.Scene();
    const actorSlot = new THREE.Group();
    actorSlot.position.set(1.5, 0, -0.5);
    scene.add(actorSlot);
    const root = new THREE.Group();
    root.name = "humanoid";
    actorSlot.add(root);
    const rig = new THREE.Group();
    root.add(rig);
    const mk = (name: string, parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Bone => {
      const b = new THREE.Bone();
      b.name = name;
      b.position.set(x, y, z);
      parent.add(b);
      return b;
    };
    const rootBone = mk("root", rig, 0, 0.887, -0.06);
    const spine = mk("spine03", rootBone, 0, 0.12, 0);
    const neck2 = mk("neck02", spine, 0, 0.15, 0);
    const neck3 = mk("neck03", neck2, 0, 0.08, 0);
    const head = mk("head", neck3, 0, 0.09, 0.02);
    root.userData["openClinXrActorPosture"] = "supine";
    actorSlot.userData["openClinXrActorPosture"] = "supine";
    actorSlot.userData["openClinXrRequiredSupportInstanceId"] = "ob_triage_room_v1:stretcher";
    const supportSlot = new THREE.Group();
    supportSlot.position.set(1.5, 0, -0.5);
    supportSlot.userData["openClinXrPlannedSupport"] = true;
    supportSlot.userData["fixtureSlotId"] = "stretcher";
    const supportGlb = new THREE.Group();
    supportGlb.rotation.y = -Math.PI / 2;
    supportGlb.position.set(0.2, 0, -0.7);
    supportSlot.add(supportGlb);
    scene.add(supportSlot);
    const resting = {
      root: quat(new THREE.Vector3(0, 0, 1), 90),
      spine03: quat(new THREE.Vector3(1, 0, 0), 10),
      neck02: quat(new THREE.Vector3(1, 0, 0), 5),
      neck03: quat(new THREE.Vector3(1, 0, 0), 5),
      head: quat(new THREE.Vector3(0, 1, 0), -8),
    };
    root.userData["openClinXrRestingPose"] = {
      schema: "openclinxr.settled-pose.v1", posture: "supine", support_kind: "stretcher",
      root_position_support_frame: [0, 0.78, 0.1], bones: resting,
    };
    const slot = {
      assetId: "t", actorId: "patient-1", root, actorSlot,
      baseX: 0, baseY: 0, baseZ: 0, baseScaleX: 1, baseScaleY: 1, baseScaleZ: 1, baseRotationY: 0, phaseOffsetMs: 0,
      mouthCue: { visible: false, scale: { set: () => {} }, userData: {} },
      gazeCue: { visible: false }, eyeFocusCue: { visible: false },
      expressionCue: { visible: false, scale: { set: () => {} }, position: { y: 0 } },
      sourceComparatorFreezeEnabled: false, responseClips: [],
      emotionExpression: createHumanoidEmotionExpressionState({ deterministicClock: true }),
    } as unknown as GeneratedHumanoidAnimationSlot;
    const ctx = {
      slots: [slot], activeVirtualDeviceSpeechByActorId: [], virtualDeviceSlotsByActorId: new Map(),
      runtimeActorRole: () => undefined, isPediatricAsthmaRuntimeScenario: () => false,
      runtimePatientActorId: () => "patient-1", runtimeFamilyActorId: () => "f", runtimeClinicalTeamActorId: () => "c",
      applyIdlePosture: vi.fn(() => {}), applyRolePosture: vi.fn(() => {}), seatedClipPerforming: () => false,
      recordActingCueEvidence: () => {}, scenarioIdForEvidence: () => "generic",
      bundleTurnsForScenario: () => [], runtimeTurnForTraceTag: () => undefined, liveTurnForCue: () => undefined,
      normalizeLiveEmotion: (e: string) => e, shouldUseCleanHumanoidSourceComparatorCapture: () => false,
      isDeterministicCaptureClock: () => true,
    } as unknown as HumanoidAnimationRuntimeContext;
    const camera = { position: { x: 0, y: 1.6, z: 3 } } as unknown as THREE.PerspectiveCamera;
    const frames = 90;
    const flat = (peak: number) => Array.from({ length: frames }, (_, i) => [0, peak * Math.sin((i / (frames - 1)) * Math.PI), 0]).flat();
    const clip = { frames, fps: 30, tracks: { neck02: flat(0.26), neck03: flat(0.2), head: flat(0.33) } };
    scene.updateMatrixWorld(true);
    for (let f = 0; f < 3; f++) updateGeneratedHumanoidAnimations(ctx, 1 / 60, f * 16.7, camera, null);
    expect(enqueueActorMovement({ actorId: "patient-1", movementId: "turn-head", clip }).playback).toBe("playing");
    let maxHeadDeg = 0;
    const restHead = new THREE.Quaternion(...resting.head).normalize();
    for (let f = 3; f < 600; f++) {
      updateGeneratedHumanoidAnimations(ctx, 1 / 60, f * 16.7, camera, null);
      const ang = 2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(restHead)))) * 180 / Math.PI;
      maxHeadDeg = Math.max(maxHeadDeg, ang);
      if (events.some((e) => e.playback === "finished")) break;
    }
    console.log("EVENTS", JSON.stringify(events), "maxHeadDeg", maxHeadDeg.toFixed(1));
    expect(events.map((e) => e.playback)).toContain("finished");
    expect(maxHeadDeg).toBeGreaterThan(10);
  });
});
