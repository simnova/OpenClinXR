import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  applyMovementOnRestingPose,
  applyRestingPoseFrame,
  parseRestingPose,
} from "./resting-pose.js";

/**
 * PHY9 C/D: a saved (settled) pose is the rest pose, and one movement adds on
 * top of it. The rig here is the smallest honest chain: humanoid group ->
 * rig node -> root bone -> spine -> head, plus an upper-arm bone, all named
 * as the MPFB loader presents them (dots stripped).
 */
function buildHumanoid() {
  const humanoid = new THREE.Group();
  humanoid.name = "humanoid";
  const rig = new THREE.Group();
  rig.name = "standard_rig";
  humanoid.add(rig);
  const root = new THREE.Bone();
  root.name = "root";
  root.position.set(0, 0.887, -0.06);
  rig.add(root);
  const spine = new THREE.Bone();
  spine.name = "spine03";
  spine.position.set(0, 0.12, 0);
  root.add(spine);
  const head = new THREE.Bone();
  head.name = "head";
  head.position.set(0, 0.3, 0);
  spine.add(head);
  const upperArm = new THREE.Bone();
  upperArm.name = "upperarm01L";
  upperArm.position.set(0.16, 0.24, 0);
  spine.add(upperArm);
  return { humanoid, rig, root, spine, head, upperArm };
}

function quat(axis: THREE.Vector3, deg: number): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (deg * Math.PI) / 180);
  return [q.x, q.y, q.z, q.w];
}

function poseJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "openclinxr.settled-pose.v1",
    posture: "supine",
    support_kind: "bed",
    support_head_axis: "+x",
    root_position_support_frame: [0.1, 0.72, 0.05],
    bones: {
      root: quat(new THREE.Vector3(0, 0, 1), 90),
      spine03: quat(new THREE.Vector3(1, 0, 0), 10),
      head: quat(new THREE.Vector3(0, 1, 0), -8),
      "upperarm01.L": quat(new THREE.Vector3(0, 0, 1), 25),
    },
    measurements: {},
    failed_checks: ["head_gap_-60_10mm"],
    warnings: ["head_gap_-60_10mm"],
    ...overrides,
  };
}

function expectQuatExactly(actual: THREE.Quaternion, expected: readonly [number, number, number, number]): void {
  // The resting local as stored: the file's quat normalised the way three does it.
  const want = new THREE.Quaternion(expected[0], expected[1], expected[2], expected[3]).normalize();
  expect(actual.x).toBe(want.x);
  expect(actual.y).toBe(want.y);
  expect(actual.z).toBe(want.z);
  expect(actual.w).toBe(want.w);
}

describe("parseRestingPose", () => {
  it("accepts a settled pose and refuses malformed ones", () => {
    const pose = parseRestingPose(poseJson());
    expect(pose?.posture).toBe("supine");
    expect(pose?.supportKind).toBe("bed");
    expect(parseRestingPose(poseJson({ bones: { root: [0, 0, 0] } }))).toBeUndefined();
    expect(parseRestingPose(poseJson({ root_position_support_frame: [0, 1] }))).toBeUndefined();
    expect(parseRestingPose(poseJson({ posture: "standing" }))).toBeUndefined();
    expect(parseRestingPose(null)).toBeUndefined();
  });
});

describe("applyRestingPoseFrame", () => {
  it("sets bone locals from the pose and lands the root bone on the support frame", () => {
    const scene = new THREE.Scene();
    const slot = new THREE.Group();
    slot.position.set(2, 0, -1);
    slot.rotation.y = Math.PI / 2;
    scene.add(slot);
    const { humanoid, root, head } = buildHumanoid();
    slot.add(humanoid);

    // Support GLB root mounted yawed under a planned-support slot.
    const supportSlot = new THREE.Group();
    supportSlot.name = "openclinxr.planned-support.stretcher";
    supportSlot.position.set(2, 0, -1);
    supportSlot.userData["openClinXrPlannedSupport"] = true;
    supportSlot.userData["fixtureSlotId"] = "stretcher";
    const supportGlb = new THREE.Group();
    supportGlb.rotation.y = -Math.PI / 2;
    supportGlb.position.set(0.3, 0.02, -1.1);
    supportSlot.add(supportGlb);
    scene.add(supportSlot);
    slot.userData["openClinXrRequiredSupportInstanceId"] = "ob_triage_room_v1:stretcher";

    const pose = poseJson();
    humanoid.userData["openClinXrRestingPose"] = pose;
    const applied = applyRestingPoseFrame(humanoid);
    expect(applied?.posture).toBe("supine");
    scene.updateMatrixWorld(true);

    const bones = (pose["bones"] as Record<string, [number, number, number, number]>);
    expectQuatExactly(head.quaternion, bones["head"] as [number, number, number, number]);
    expect(root.position.toArray()).toEqual([0.1, 0.72, 0.05]);

    // Root bone world = supportWorld * poseRoot: measured here independently.
    const expectedPos = new THREE.Vector3(0.1, 0.72, 0.05).applyMatrix4(supportGlb.matrixWorld);
    const actualPos = root.getWorldPosition(new THREE.Vector3());
    expect(actualPos.distanceTo(expectedPos)).toBeLessThan(1e-9);
    const expectedQuat = supportGlb.getWorldQuaternion(new THREE.Quaternion())
      .multiply(new THREE.Quaternion(...(bones["root"] as [number, number, number, number])));
    const actualQuat = root.getWorldQuaternion(new THREE.Quaternion());
    const dot = Math.abs(actualQuat.dot(expectedQuat));
    expect(dot).toBeGreaterThan(1 - 1e-12);
  });

  it("returns undefined and writes nothing without a stamped pose", () => {
    const { humanoid, head } = buildHumanoid();
    const before = head.quaternion.clone();
    expect(applyRestingPoseFrame(humanoid)).toBeUndefined();
    expect(head.quaternion.equals(before)).toBe(true);
  });
});

describe("applyMovementOnRestingPose (PHY9 D)", () => {
  const restingLocals: Record<string, [number, number, number, number]> = {
    root: quat(new THREE.Vector3(0, 0, 1), 90),
    "upperarm01.L": quat(new THREE.Vector3(0, 0, 1), 25),
    head: quat(new THREE.Vector3(0, 1, 0), -8),
  };
  // 1 s at 30 fps: rotvec about z ramping 0 -> 0.9 rad -> 0.
  const frames: Array<[number, number, number]> = Array.from({ length: 31 }, (_, i) => {
    const u = i / 30;
    return [0, 0, Math.sin(u * Math.PI) * 0.9];
  });
  const clip = { tracks: [{ bone: "upperarm01.L", frames }], fadeInSeconds: 0.2, fadeOutSeconds: 0.2 };

  it("composes resting * R(rotvec), claims the bone, and is exactly back after the clip", () => {
    const { humanoid, upperArm } = buildHumanoid();
    // Mid-clip: frame 15 (t=0.5 s), envelope 1, rotvec z = 0.9.
    expect(applyMovementOnRestingPose(humanoid, restingLocals, clip, 0.5)).toBe(true);
    const expected = new THREE.Quaternion(...restingLocals["upperarm01.L"] as [number, number, number, number])
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.9));
    expect(Math.abs(upperArm.quaternion.dot(expected))).toBeGreaterThan(1 - 1e-12);
    const owned = humanoid.userData["openClinXrOwnedBoneChains"] as Array<{ ownerId: string; boneNames: string[]; weight?: number }>;
    expect(owned).toHaveLength(1);
    expect(owned[0]?.boneNames).toContain("upperarm01L");
    expect(owned[0]?.weight).toBe(1);

    // At t=0 the envelope is 0: hand-over means exactly resting even though
    // the caller may arrive with any bone state.
    upperArm.quaternion.set(0.5, 0.5, 0.5, 0.5);
    upperArm.rotation.setFromQuaternion(upperArm.quaternion);
    expect(applyMovementOnRestingPose(humanoid, restingLocals, clip, 0)).toBe(false);
    expectQuatExactly(upperArm.quaternion, restingLocals["upperarm01.L"] as [number, number, number, number]);

    // After the clip (t = duration): exactly resting, claim released.
    expect(applyMovementOnRestingPose(humanoid, restingLocals, clip, 0.5)).toBe(true);
    expect(applyMovementOnRestingPose(humanoid, restingLocals, clip, 31 / 30)).toBe(false);
    expectQuatExactly(upperArm.quaternion, restingLocals["upperarm01.L"] as [number, number, number, number]);
    expect(humanoid.userData["openClinXrOwnedBoneChains"]).toBeUndefined();
  });

  it("nothing accumulates over 1000 frames past the end of the clip", () => {
    const { humanoid, upperArm } = buildHumanoid();
    for (let frame = 0; frame < 1000; frame += 1) {
      const t = frame / 30;
      applyMovementOnRestingPose(humanoid, restingLocals, clip, t);
      if (frame === 300) {
        // Scramble the bone mid-run: the next call must recompute from the
        // resting locals, never compose onto the scrambled state forever.
        upperArm.quaternion.set(0.2, -0.7, 0.4, 0.11).normalize();
      }
    }
    expectQuatExactly(upperArm.quaternion, restingLocals["upperarm01.L"] as [number, number, number, number]);
    expect(upperArm.position.toArray()).toEqual([0.16, 0.24, 0]);
  });
});
