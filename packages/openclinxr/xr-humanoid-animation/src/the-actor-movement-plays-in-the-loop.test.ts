import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { applyGeneratedHumanoidClinicalIdlePosture, declareOwnedChains } from "@openclinxr/xr-pose";
import {
  enqueueActorMovement,
  setActorMovementGeneration,
} from "@openclinxr/xr-humanoid-animation";
import { createHumanoidEmotionExpressionState } from "@xr-humanoid-animation-lib/face-rig";
import {
  updateGeneratedHumanoidAnimations,
  type GeneratedHumanoidAnimationSlot,
  type HumanoidAnimationRuntimeContext,
} from "@openclinxr/xr-humanoid-animation";
import type { HumanoidRuntimeDrive } from "@xr-humanoid-animation-lib/face-rig";

/**
 * PHY11: a checked clip handed to the player reaches the bones through the
 * real frame loop — lying (resting pose), seated (resting pose) and standing
 * (frame base) — while other bones match a no-movement run within 1e-6 and no
 * frame-to-frame step exceeds 6 degrees at 60 fps (start, replacement, end).
 */

type ActorMovementPlaybackEvent = {
  actorId: string;
  movementId: string | null;
  playback: string;
  reason?: string;
};

type ActorMovementSink = {
  actorId?: unknown;
  movementId?: unknown;
  playback?: unknown;
  reason?: unknown;
};

function actorMovementSink(): ActorMovementSink | undefined {
  return (globalThis as unknown as { __openClinXrActorMovement?: ActorMovementSink })
    .__openClinXrActorMovement;
}

let activeCollectSink: (() => void) | undefined;

/** Observe the public default sink (`globalThis.__openClinXrActorMovement`) after
 * every enqueue and every frame; each emit replaces the sink object, so a changed
 * reference is one event. Two emits inside one call (replacement) surface only
 * the final one here. */
function observeActorMovementSink(events: ActorMovementPlaybackEvent[]): () => void {
  let lastSeen = actorMovementSink();
  const collect = (): void => {
    const sink = actorMovementSink();
    if (sink === undefined || sink === lastSeen) return;
    lastSeen = sink;
    events.push({
      actorId: String(sink.actorId ?? ""),
      movementId: typeof sink.movementId === "string" ? sink.movementId : null,
      playback: String(sink.playback ?? ""),
      ...(typeof sink.reason === "string" ? { reason: sink.reason } : {}),
    });
  };
  activeCollectSink = collect;
  return collect;
}

function enqueueTracked(input: Parameters<typeof enqueueActorMovement>[0]): ReturnType<typeof enqueueActorMovement> {
  const result = enqueueActorMovement(input);
  activeCollectSink?.();
  return result;
}

/** Collect every emit by wrapping the public sink itself: a setter on
 * `globalThis.__openClinXrActorMovement` sees each assignment as it happens,
 * so two emits inside one enqueue call (replaced, then playing) are both
 * recorded, unlike polling after the call. Returns a restore function that
 * puts back a plain value property and clears the polling collector. */
function collectActorMovementSinkBySetter(events: ActorMovementPlaybackEvent[]): () => void {
  const host = globalThis as unknown as { __openClinXrActorMovement?: ActorMovementSink };
  let current: ActorMovementSink | undefined = host.__openClinXrActorMovement;
  Object.defineProperty(host, "__openClinXrActorMovement", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (value: ActorMovementSink | undefined) => {
      current = value;
      if (value === undefined) return;
      events.push({
        actorId: String(value.actorId ?? ""),
        movementId: typeof value.movementId === "string" ? value.movementId : null,
        playback: String(value.playback ?? ""),
        ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
      });
    },
  });
  activeCollectSink = () => {};
  return () => {
    Object.defineProperty(host, "__openClinXrActorMovement", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: current,
    });
    activeCollectSink = undefined;
  };
}

function quat(axis: THREE.Vector3, deg: number): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (deg * Math.PI) / 180);
  return [q.x, q.y, q.z, q.w];
}

function quatOf(value: readonly [number, number, number, number]): THREE.Quaternion {
  return new THREE.Quaternion(value[0], value[1], value[2], value[3]).normalize();
}

function angleDeg(a: THREE.Quaternion, b: THREE.Quaternion): number {
  return (2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * 180) / Math.PI;
}

function sameQuatWithin(a: THREE.Quaternion, b: THREE.Quaternion, tolerance: number): boolean {
  const sign = a.dot(b) < 0 ? -1 : 1;
  return (
    Math.abs(a.x - sign * b.x) <= tolerance &&
    Math.abs(a.y - sign * b.y) <= tolerance &&
    Math.abs(a.z - sign * b.z) <= tolerance &&
    Math.abs(a.w - sign * b.w) <= tolerance
  );
}

const FRAMES = 31;
function armClip(peakZ: number, movementBone = "upperarm01.R") {
  const flat = (peak: number) =>
    Array.from({ length: FRAMES }, (_, i) => {
      const v = Math.sin((i / (FRAMES - 1)) * Math.PI) * peak;
      return [0, 0, v];
    }).flat();
  return {
    frames: FRAMES,
    fps: 30,
    tracks: {
      [movementBone]: flat(peakZ),
      "lowerarm01.R": flat(peakZ * 0.45),
    },
  };
}

type BuiltSlot = {
  scene: THREE.Scene;
  ctx: HumanoidAnimationRuntimeContext;
  slot: GeneratedHumanoidAnimationSlot;
  root: THREE.Group;
  bones: Record<string, THREE.Bone>;
  resting: Record<string, [number, number, number, number]> | undefined;
  idleBase: Record<string, THREE.Quaternion>;
};

function buildSlot(posture: "supine" | "seated" | "standing", actorId = "patient-1"): BuiltSlot {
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
  const mk = (name: string, parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Bone => {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.set(x, y, z);
    parent.add(bone);
    return bone;
  };
  const rootBone = mk("root", rig, 0, 0.887, -0.06);
  const spine = mk("spine03", rootBone, 0, 0.12, 0);
  const head = mk("head", spine, 0, 0.3, 0.02);
  const upperR = mk("upperarm01.R", spine, 0.18, 0.1, 0);
  const lowerR = mk("lowerarm01.R", upperR, 0, -0.28, 0);
  const wristR = mk("wrist.R", lowerR, 0, -0.26, 0);
  const upperL = mk("upperarm01.L", spine, -0.18, 0.1, 0);
  const bones: Record<string, THREE.Bone> = {
    root: rootBone,
    spine03: spine,
    head,
    "upperarm01.R": upperR,
    "lowerarm01.R": lowerR,
    "wrist.R": wristR,
    "upperarm01.L": upperL,
  };

  const idleBase: Record<string, THREE.Quaternion> = {
    "upperarm01.R": new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.2),
    "lowerarm01.R": new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.35),
    head: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.1),
  };

  let resting: BuiltSlot["resting"];
  if (posture !== "standing") {
    root.userData["openClinXrActorPosture"] = posture;
    actorSlot.userData["openClinXrActorPosture"] = posture;
    actorSlot.userData["openClinXrRequiredSupportInstanceId"] =
      `ob_triage_room_v1:${posture === "supine" ? "stretcher" : "family_chair"}`;
    const supportSlot = new THREE.Group();
    supportSlot.position.set(1.5, 0, -0.5);
    supportSlot.userData["openClinXrPlannedSupport"] = true;
    supportSlot.userData["fixtureSlotId"] = posture === "supine" ? "stretcher" : "family_chair";
    const supportGlb = new THREE.Group();
    supportGlb.rotation.y = posture === "supine" ? -Math.PI / 2 : Math.PI;
    supportGlb.position.set(0.2, 0, -0.7);
    supportSlot.add(supportGlb);
    scene.add(supportSlot);
    resting = {
      root: quat(new THREE.Vector3(0, 0, 1), posture === "supine" ? 90 : 0),
      spine03: quat(new THREE.Vector3(1, 0, 0), 10),
      head: quat(new THREE.Vector3(0, 1, 0), -8),
      "upperarm01.R": quat(new THREE.Vector3(0, 0, 1), 25),
      "lowerarm01.R": quat(new THREE.Vector3(1, 0, 0), -20),
      "wrist.R": quat(new THREE.Vector3(1, 0, 0), 5),
      "upperarm01.L": quat(new THREE.Vector3(0, 0, 1), -25),
    };
    root.userData["openClinXrRestingPose"] = {
      schema: "openclinxr.settled-pose.v1",
      posture,
      support_kind: posture === "supine" ? "stretcher" : "chair",
      root_position_support_frame: posture === "supine" ? [0, 0.78, 0.1] : [0.18, 0.54, -0.231],
      bones: resting,
    };
  }

  const slot = {
    assetId: "test-asset",
    actorId,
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
    mouthCue: { visible: false, scale: { set: () => {} }, userData: {} },
    gazeCue: { visible: false },
    eyeFocusCue: { visible: false },
    expressionCue: { visible: false, scale: { set: () => {} }, position: { y: 0 } },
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
    runtimePatientActorId: () => actorId,
    runtimeFamilyActorId: () => "family-1",
    runtimeClinicalTeamActorId: () => "clinical-1",
    // Standing idle writer: writes the frame base the player must compose on.
    // Resting-pose actors must never see it run (the loop skips idle for them).
    applyIdlePosture: vi.fn(() => {
      if (posture === "standing") {
        for (const [name, q] of Object.entries(idleBase)) bones[name]?.quaternion.copy(q);
      } else {
        head.quaternion.copy(scramble);
      }
    }),
    applyRolePosture: vi.fn(() => {}),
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

  return { scene, ctx, slot, root, bones, resting, idleBase };
}

const camera = { position: { x: 0, y: 1.6, z: 3 } } as unknown as THREE.PerspectiveCamera;

function drive(
  built: BuiltSlot,
  frames: number,
  startFrame: number,
  driveInput?: HumanoidRuntimeDrive | null,
): { quats: Map<string, THREE.Quaternion>[]; maxStepDeg: number } {
  const quats: Map<string, THREE.Quaternion>[] = [];
  let maxStepDeg = 0;
  let previous: Map<string, THREE.Quaternion> | undefined;
  for (let i = 0; i < frames; i += 1) {
    const frame = startFrame + i;
    updateGeneratedHumanoidAnimations(built.ctx, 1 / 60, frame * (1000 / 60), camera, driveInput ?? null);
    activeCollectSink?.();
    const snap = new Map<string, THREE.Quaternion>();
    for (const [name, bone] of Object.entries(built.bones)) snap.set(name, bone.quaternion.clone());
    if (previous !== undefined) {
      for (const name of ["upperarm01.R", "lowerarm01.R"]) {
        maxStepDeg = Math.max(maxStepDeg, angleDeg(previous.get(name) as THREE.Quaternion, snap.get(name) as THREE.Quaternion));
      }
    }
    previous = snap;
    quats.push(snap);
  }
  return { quats, maxStepDeg };
}

describe("PHY11 actor movement in the real loop", () => {
  it.each(["supine", "seated"] as const)("lying/seated (%s): the clip reaches the bones, other bones match a control run within 1e-6, steps stay <= 6 deg", (posture) => {
    const events: ActorMovementPlaybackEvent[] = [];
    observeActorMovementSink(events);
    const built = buildSlot(posture);
    const control = buildSlot(posture, "patient-control");
    built.scene.updateMatrixWorld(true);
    control.scene.updateMatrixWorld(true);

    // PHY11b: the loop reconciles against each ctx's live cast, so drive
    // the control ctx first; the built ctx (the production-shaped one,
    // both actors in one cast) registers patient-1 last before enqueue.
    drive(control, 3, 0);
    drive(built, 3, 0);
    const result = enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip: armClip(0.9) });
    expect(result).toEqual({ playback: "playing" });

    const played = drive(built, 200, 3);
    const controlRun = drive(control, 200, 3);

    // Mid-clip (clip t ~= 0.5 s, peak rotvec 0.9 about z): resting * R(delta).
    const restingUpper = quatOf(built.resting?.["upperarm01.R"] as [number, number, number, number]);
    const expected = restingUpper.clone().multiply(
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.9),
    );
    const mid = played.quats[29]?.get("upperarm01.R") as THREE.Quaternion;
    expect(angleDeg(mid, expected), "mid-clip upper arm is not resting * R(rotvec)").toBeLessThan(2);

    // Bones the clip does not drive equal the no-movement run within 1e-6.
    for (let i = 0; i < played.quats.length; i += 1) {
      for (const name of ["head", "spine03", "upperarm01.L", "wrist.R"]) {
        expect(
          sameQuatWithin(played.quats[i]?.get(name) as THREE.Quaternion, controlRun.quats[i]?.get(name) as THREE.Quaternion, 1e-6),
          `${name} diverged from control at frame ${i}`,
        ).toBe(true);
      }
    }
    expect(played.maxStepDeg, "per-frame step over 6 degrees").toBeLessThanOrEqual(6);

    // Finished: exactly back at the resting local, claim released, evidence finished.
    expect(events.map((e) => e.playback)).toContain("finished");
    const end = played.quats[played.quats.length - 1]?.get("upperarm01.R") as THREE.Quaternion;
    expect(sameQuatWithin(end, restingUpper, 1e-6)).toBe(true);
    expect(built.root.userData["openClinXrOwnedBoneChains"]).toBeUndefined();
  });

  it("standing: the clip composes on the frame pose the loop produced, for clip bones only", () => {
    const events: ActorMovementPlaybackEvent[] = [];
    observeActorMovementSink(events);
    const built = buildSlot("standing");
    built.scene.updateMatrixWorld(true);
    drive(built, 3, 0);
    expect(enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip: armClip(0.9) }).playback).toBe("playing");
    const played = drive(built, 200, 3);

    const base = built.idleBase["upperarm01.R"] as THREE.Quaternion;
    const expected = base.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.9));
    const mid = played.quats[29]?.get("upperarm01.R") as THREE.Quaternion;
    expect(angleDeg(mid, expected), "standing mid-clip is not frameBase * R(rotvec)").toBeLessThan(2);
    expect(played.maxStepDeg).toBeLessThanOrEqual(6);
    expect(events.map((e) => e.playback)).toContain("finished");
    const end = played.quats[played.quats.length - 1]?.get("upperarm01.R") as THREE.Quaternion;
    expect(sameQuatWithin(end, base, 1e-6)).toBe(true);
  });

  it("replacement: a newer clip replaces the running one from the displayed pose, with no step over 6 deg and a replaced event", () => {
    const events: ActorMovementPlaybackEvent[] = [];
    // Setter-wrapped sink: replaced + playing emit inside one enqueue call,
    // so polling after the call would surface only the final playing event.
    const restoreSink = collectActorMovementSinkBySetter(events);
    let firstHalf: ReturnType<typeof drive>;
    let secondHalf: ReturnType<typeof drive>;
    try {
      const built = buildSlot("supine");
      built.scene.updateMatrixWorld(true);
      drive(built, 3, 0);
      enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip: armClip(0.9) });
      firstHalf = drive(built, 30, 3);
      expect(enqueueTracked({ actorId: "patient-1", movementId: "wave", clip: armClip(-0.9) }).playback).toBe("playing");
      secondHalf = drive(built, 200, 33);
    } finally {
      restoreSink();
    }

    const boundary = angleDeg(
      firstHalf.quats[firstHalf.quats.length - 1]?.get("upperarm01.R") as THREE.Quaternion,
      secondHalf.quats[0]?.get("upperarm01.R") as THREE.Quaternion,
    );
    expect(boundary, "jump at replacement").toBeLessThanOrEqual(6);
    expect(Math.max(firstHalf.maxStepDeg, secondHalf.maxStepDeg)).toBeLessThanOrEqual(6);
    expect(events).toContainEqual(expect.objectContaining({ playback: "replaced", movementId: "raise-right-arm" }));
    expect(events).toContainEqual(expect.objectContaining({ playback: "playing", movementId: "wave" }));
    expect(events.map((e) => e.playback)).toContain("finished");
  });

  it("PHY11b frame rates: 30, 72 and 90 fps give the same pose at the same time within 1 deg, and the end is always reached", () => {
    // Peak angular speed ~270 deg/s: above the old 5 deg/frame cap at
    // 30 fps (150 deg/s) but below the per-second cap (300 deg/s), so the
    // old per-frame limiter lagged at 30 fps while 72/90 fps did not.
    const clip = armClip(1.6);
    const poseAt = new Map<number, Map<number, THREE.Quaternion>>();
    const finishedAt = new Map<number, boolean>();
    for (const fps of [30, 72, 90]) {
      const events: ActorMovementPlaybackEvent[] = [];
      const collect = observeActorMovementSink(events);
      const built = buildSlot("supine");
      built.scene.updateMatrixWorld(true);
      drive(built, 3, 0);
      expect(enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip }).playback).toBe("playing");
      const dt = 1 / fps;
      const snapshots = new Map<number, THREE.Quaternion>();
      const totalFrames = Math.round(6 * fps);
      for (let i = 1; i <= totalFrames; i += 1) {
        updateGeneratedHumanoidAnimations(built.ctx, dt, i * (1000 / fps), camera, null);
        collect();
        const elapsed = i * dt;
        for (const t of [0.5, 1.0]) {
          if (Math.abs(elapsed - t) < dt / 2) {
            snapshots.set(t, (built.bones["upperarm01.R"] as THREE.Bone).quaternion.clone());
          }
        }
      }
      poseAt.set(fps, snapshots);
      finishedAt.set(fps, events.map((e) => e.playback).includes("finished"));
      const restingUpper = quatOf(built.resting?.["upperarm01.R"] as [number, number, number, number]);
      const end = (built.bones["upperarm01.R"] as THREE.Bone).quaternion;
      expect(sameQuatWithin(end, restingUpper, 1e-6), `end pose at ${fps} fps`).toBe(true);
      expect(built.root.userData["openClinXrOwnedBoneChains"], `claims at ${fps} fps`).toBeUndefined();
    }
    for (const t of [0.5, 1.0]) {
      const at30 = poseAt.get(30)?.get(t) as THREE.Quaternion;
      const at72 = poseAt.get(72)?.get(t) as THREE.Quaternion;
      const at90 = poseAt.get(90)?.get(t) as THREE.Quaternion;
      expect(angleDeg(at30, at90), `30 vs 90 fps at ${t}s`).toBeLessThanOrEqual(1);
      expect(angleDeg(at72, at90), `72 vs 90 fps at ${t}s`).toBeLessThanOrEqual(1);
    }
    expect([...finishedAt.values()]).toEqual([true, true, true]);
  });

  it("PHY11b station close / case change: a playing movement stops cleanly, claims released, no player state left", () => {
    const events: ActorMovementPlaybackEvent[] = [];
    observeActorMovementSink(events);
    const built = buildSlot("supine");
    built.scene.updateMatrixWorld(true);
    drive(built, 3, 0);
    enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip: armClip(0.9) });
    drive(built, 30, 3);
    expect(built.root.userData["openClinXrOwnedBoneChains"], "claims while playing").toBeDefined();

    // Station closes: no live slots any more.
    (built.ctx as unknown as { slots: unknown[] }).slots = [];
    drive(built, 2, 33);
    expect(built.root.userData["openClinXrOwnedBoneChains"], "claims after close").toBeUndefined();
    expect(events).toContainEqual(expect.objectContaining({ playback: "refused", reason: "case_changed" }));
    // The module-level scene registry forgot the actor too.
    expect(enqueueTracked({ actorId: "patient-1", movementId: "wave", clip: armClip(0.9) })).toEqual({
      playback: "refused",
      reason: "wrong_actor",
    });

    // A new case: same actor id, new root. The old movement must not apply.
    const rebuilt = buildSlot("supine", "patient-1");
    rebuilt.scene.updateMatrixWorld(true);
    drive(rebuilt, 10, 0);
    const restingUpper = quatOf(rebuilt.resting?.["upperarm01.R"] as [number, number, number, number]);
    const shown = (rebuilt.bones["upperarm01.R"] as THREE.Bone).quaternion;
    expect(sameQuatWithin(shown, restingUpper, 1e-6), "new case root shows only its resting pose").toBe(true);
  });

  it("walking mid-play: the movement fades out, finishes, and releases its claims", () => {
    const events: ActorMovementPlaybackEvent[] = [];
    observeActorMovementSink(events);
    const built = buildSlot("standing");
    built.scene.updateMatrixWorld(true);
    drive(built, 3, 0);
    enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip: armClip(0.9) });
    drive(built, 20, 3);
    const walkingDrive: HumanoidRuntimeDrive = { actorId: "patient-1", locomotion: 1 };
    drive(built, 300, 23, walkingDrive);
    expect(events.map((e) => e.playback)).toContain("finished");
    expect(events.filter((e) => e.playback === "refused")).toEqual([]);
    expect(built.root.userData["openClinXrOwnedBoneChains"]).toBeUndefined();
    const base = built.idleBase["upperarm01.R"] as THREE.Quaternion;
    const end = (built.bones["upperarm01.R"] as THREE.Bone).quaternion;
    expect(sameQuatWithin(end, base, 1e-6)).toBe(true);
  });

  it("a clip whose delta returns to rest early still finishes (out-snapshot equals base)", () => {
    // Regression: when the clip ends at zero delta, the fade-out snapshot IS
    // the base pose; slerp's near-parallel path left ~1e-4 deg of error and a
    // 1e-6 deg reach tolerance never accepted it -- playback stuck in "out"
    // forever (measured in the app on turn-head/deep-breath).
    const events: ActorMovementPlaybackEvent[] = [];
    observeActorMovementSink(events);
    const built = buildSlot("supine");
    built.scene.updateMatrixWorld(true);
    drive(built, 3, 0);
    const earlyRestClip = {
      frames: FRAMES,
      fps: 30,
      tracks: {
        head: Array.from({ length: FRAMES }, (_, i) => {
          const v = i < FRAMES / 2 ? Math.sin((i / (FRAMES / 2)) * Math.PI) * 0.33 : 0;
          return [0, v, 0];
        }).flat(),
      },
    };
    expect(enqueueTracked({ actorId: "patient-1", movementId: "turn-head", clip: earlyRestClip }).playback).toBe("playing");
    drive(built, 400, 3);
    expect(events.map((e) => e.playback)).toContain("finished");
  });

  it("walking standing actor: the movement is refused with reason walking and writes nothing", () => {
    const events: ActorMovementPlaybackEvent[] = [];
    observeActorMovementSink(events);
    const built = buildSlot("standing");
    built.scene.updateMatrixWorld(true);
    const walkingDrive: HumanoidRuntimeDrive = { actorId: "patient-1", locomotion: 1 };
    drive(built, 3, 0);
    enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip: armClip(0.9) });
    const played = drive(built, 30, 3, walkingDrive);
    expect(events).toContainEqual(expect.objectContaining({ playback: "refused", reason: "walking" }));
    const base = built.idleBase["upperarm01.R"] as THREE.Quaternion;
    for (const snap of played.quats) {
      expect(sameQuatWithin(snap.get("upperarm01.R") as THREE.Quaternion, base, 1e-6)).toBe(true);
    }
  });

  it("wrong person, stale generation and unknown bones are refused and write nothing", () => {
    const events: ActorMovementPlaybackEvent[] = [];
    observeActorMovementSink(events);
    const built = buildSlot("seated");
    built.scene.updateMatrixWorld(true);
    drive(built, 3, 0);
    const before = (built.bones["upperarm01.R"] as THREE.Bone).quaternion.clone();

    expect(enqueueTracked({ actorId: "someone-else", movementId: "wave", clip: armClip(0.9) })).toEqual({
      playback: "refused",
      reason: "wrong_actor",
    });
    setActorMovementGeneration("case-gen-2");
    expect(
      enqueueTracked({ actorId: "patient-1", movementId: "wave", clip: armClip(0.9), generation: "case-gen-1" }),
    ).toEqual({ playback: "refused", reason: "case_changed" });
    expect(
      enqueueTracked({
        actorId: "patient-1",
        movementId: "wave",
        clip: { frames: 31, fps: 30, tracks: { "nosuchbone.R": Array.from({ length: 93 }, () => 0) } },
      }),
    ).toEqual({ playback: "refused", reason: "unknown_bone:nosuchbone.R" });

    drive(built, 30, 3);
    const after = (built.bones["upperarm01.R"] as THREE.Bone).quaternion;
    expect(sameQuatWithin(after, before, 1e-6)).toBe(true);
    expect(events.filter((e) => e.playback === "refused").map((e) => e.reason)).toEqual([
      "wrong_actor",
      "case_changed",
      "unknown_bone:nosuchbone.R",
    ]);
  });

  it("PHY14: a bounded translation track moves the bone and fades back to its base position", () => {
    const events: ActorMovementPlaybackEvent[] = [];
    const collect = observeActorMovementSink(events);
    const built = buildSlot("seated");
    built.scene.updateMatrixWorld(true);
    drive(built, 3, 0);
    const spine = built.bones["spine03"] as THREE.Bone;
    const baseZ = spine.position.z;
    const peak = 0.03;
    const env = (i: number) => Math.sin((i / (FRAMES - 1)) * Math.PI);
    const clip = {
      frames: FRAMES,
      fps: 30,
      tracks: {
        spine03: Array.from({ length: FRAMES }, (_, i) => [0, 0, 0.02 * env(i)]).flat(),
      },
      translations: {
        spine03: Array.from({ length: FRAMES }, (_, i) => [0, 0, peak * env(i)]).flat(),
      },
    };
    expect(enqueueTracked({ actorId: "patient-1", movementId: "deep-breath", clip }).playback).toBe("playing");
    let maxOffset = 0;
    for (let f = 3; f < 400 && !events.some((e) => e.playback === "finished"); f += 1) {
      updateGeneratedHumanoidAnimations(built.ctx, 1 / 60, f * (1000 / 60), camera, null);
      collect();
      maxOffset = Math.max(maxOffset, Math.abs(spine.position.z - baseZ));
    }
    expect(events.some((e) => e.playback === "finished")).toBe(true);
    expect(maxOffset, "translation track never moved the bone").toBeGreaterThan(0.02);
    expect(Math.abs(spine.position.z - baseZ), "bone did not return to its base position").toBeLessThan(1e-6);
  });

  it("PHY14: a breath interrupted at its peak returns the chest to rest, however it is interrupted", () => {
    const breath = {
      frames: FRAMES,
      fps: 30,
      tracks: { spine03: Array.from({ length: FRAMES * 3 }, () => 0) },
      translations: {
        spine03: Array.from({ length: FRAMES }, (_, i) => [0, 0, 0.03 * Math.sin((i / (FRAMES - 1)) * Math.PI)]).flat(),
      },
    };
    const cases = [
      { name: "another movement", next: [armClip(0.9)] },
      { name: "a second breath", next: [breath] },
      { name: "two quick replacements", next: [armClip(0.9), armClip(0.5)] },
    ];
    for (const { name, next } of cases) {
      const events: ActorMovementPlaybackEvent[] = [];
      const collect = observeActorMovementSink(events);
      const built = buildSlot("seated");
      built.scene.updateMatrixWorld(true);
      drive(built, 3, 0);
      const spine = built.bones["spine03"] as THREE.Bone;
      const rest = spine.position.clone();
      enqueueTracked({ actorId: "patient-1", movementId: "deep-breath", clip: breath });
      let frame = 3;
      const step = () => {
        updateGeneratedHumanoidAnimations(built.ctx, 1 / 60, frame * (1000 / 60), camera, null);
        collect();
        frame += 1;
        return spine.position.distanceTo(rest);
      };
      let offset = 0;
      for (let i = 0; i < FRAMES; i += 1) offset = step();
      expect(offset, `${name}: not interrupted near the peak`).toBeGreaterThan(0.02);
      let largest = 0;
      for (const clip of next) {
        enqueueTracked({ actorId: "patient-1", movementId: "next", clip });
        for (let i = 0; i < 3; i += 1) largest = Math.max(largest, step());
      }
      for (let i = 0; i < 600 && !events.some((e) => e.playback === "finished"); i += 1) largest = Math.max(largest, step());
      expect(events.some((e) => e.playback === "finished"), name).toBe(true);
      expect(largest, `${name}: offsets stacked`).toBeLessThan(0.0305);
      expect(spine.position.distanceTo(rest), `${name}: chest left off its rest position`).toBeLessThan(1e-6);
    }
  });

  it("PHY14: an over-bound translation track is refused and a rotation-only clip never writes positions", () => {
    observeActorMovementSink([]);
    const built = buildSlot("seated");
    built.scene.updateMatrixWorld(true);
    drive(built, 3, 0);
    const spine = built.bones["spine03"] as THREE.Bone;
    const basePos = spine.position.clone();
    const tooFar = {
      frames: FRAMES,
      fps: 30,
      tracks: { spine03: Array.from({ length: FRAMES * 3 }, () => 0) },
      translations: { spine03: Array.from({ length: FRAMES }, () => [0, 0, 0.2]).flat() },
    };
    expect(enqueueTracked({ actorId: "patient-1", movementId: "deep-breath", clip: tooFar })).toEqual({
      playback: "refused",
      reason: "invalid_clip",
    });
    expect(enqueueTracked({ actorId: "patient-1", movementId: "raise-right-arm", clip: armClip(0.9) }).playback).toBe(
      "playing",
    );
    drive(built, 60, 3);
    expect(spine.position.distanceTo(basePos), "rotation-only clip wrote a bone position").toBeLessThan(1e-9);
  });
});

function buildIdleHumanoid(): THREE.Object3D {
  const root = new THREE.Object3D();
  root.name = "humanoid_root";
  const upperArmL = new THREE.Object3D();
  upperArmL.name = "upper_armL";
  root.add(upperArmL);
  const forearmL = new THREE.Object3D();
  forearmL.name = "forearmL";
  upperArmL.add(forearmL);
  const upperArmR = new THREE.Object3D();
  upperArmR.name = "upper_armR";
  root.add(upperArmR);
  const forearmR = new THREE.Object3D();
  forearmR.name = "forearmR";
  upperArmR.add(forearmR);
  return root;
}

describe("clinical idle reads the declareOwnedChains weight (real idle code)", () => {
  it("weight 1: owned bones are not written at all, unowned neighbours still are", () => {
    const humanoid = buildIdleHumanoid();
    declareOwnedChains(humanoid, "phy11-test", ["upper_armL", "forearmL"], undefined, undefined, 1);
    const upperL = humanoid.getObjectByName("upper_armL") as THREE.Object3D;
    const foreL = humanoid.getObjectByName("forearmL") as THREE.Object3D;
    const upperR = humanoid.getObjectByName("upper_armR") as THREE.Object3D;
    upperL.rotation.set(0.5, 0.1, -0.3);
    foreL.rotation.set(-0.2, 0, 0.1);
    const ownedBefore = [upperL.quaternion.clone(), foreL.quaternion.clone()];
    const rightBefore = upperR.quaternion.clone();

    applyGeneratedHumanoidClinicalIdlePosture(humanoid);

    expect(sameQuatWithin(upperL.quaternion, ownedBefore[0] as THREE.Quaternion, 1e-9)).toBe(true);
    expect(sameQuatWithin(foreL.quaternion, ownedBefore[1] as THREE.Quaternion, 1e-9)).toBe(true);
    expect(upperR.quaternion.equals(rightBefore), "unowned neighbour was not written").toBe(false);
  });

  it("weight 0.5: owned bone slerps halfway toward the idle target the unowned path writes", () => {
    const control = buildIdleHumanoid();
    applyGeneratedHumanoidClinicalIdlePosture(control);
    const idleTarget = (control.getObjectByName("upper_armL") as THREE.Object3D).quaternion.clone();

    const humanoid = buildIdleHumanoid();
    const upperL = humanoid.getObjectByName("upper_armL") as THREE.Object3D;
    upperL.quaternion.setFromEuler(new THREE.Euler(0.9, 0.4, 0.7));
    const start = upperL.quaternion.clone();
    declareOwnedChains(humanoid, "phy11-test", ["upper_armL"], undefined, undefined, 0.5);

    applyGeneratedHumanoidClinicalIdlePosture(humanoid);

    const total = angleDeg(start, idleTarget);
    const remaining = angleDeg(upperL.quaternion, idleTarget);
    expect(total).toBeGreaterThan(10);
    expect(remaining, "weight 0.5 did not move the bone").toBeLessThan(total);
    expect(Math.abs(remaining - total / 2), "weight 0.5 is not the halfway slerp").toBeLessThan(3);
  });
});
