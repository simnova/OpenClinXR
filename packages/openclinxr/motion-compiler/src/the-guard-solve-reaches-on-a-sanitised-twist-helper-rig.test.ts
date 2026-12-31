import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FkJoint } from "@motion-compiler-lib/region-anchors";
import { planMotionProgram } from "@openclinxr/motion-compiler";
import { compileMotionProgram, deriveSkeletonProfile, deriveSkeletonProfileFromRigAsset } from "@openclinxr/motion-compiler/compiler";
import { responseClipForBodyRegion } from "@openclinxr/scenario-fixtures/scenario-bank";
import { describe, expect, it } from "vitest";

/**
 * The guard solver on a REAL MPFB rig: derived profiles carry sanitised bone names
 * (`upperarm02R`, dots stripped) and non-identity bind rotations, with `*02` twist helpers
 * between the flex bones. A solve that walks the twist helpers as if they were the
 * shoulder/elbow, or returns delta rotations as if they were absolute node-local tracks,
 * puts the wrist decimetres from its target while every constructed-rig fixture passes.
 * This clause derives the profile from the shipped gown patient GLB and measures the
 * compiled clip's wrist by forward kinematics against a front-surface target.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");
const PATIENT_GLB = resolve(REPO_ROOT, "apps/ui-xr/public/generated-humanoids/mpfb-gown-adult-patient.glb");

type Vec3 = { x: number; y: number; z: number };
type Quat = { x: number; y: number; z: number; w: number };

const qMul = (a: Quat, b: Quat): Quat => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});
const qRotate = (q: Quat, v: Vec3): Vec3 => {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
};
const qNorm = (q: Quat): Quat => {
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
};

function fkWorld(joints: readonly FkJoint[], emitted: ReadonlyMap<string, Quat>, bone: string): Vec3 {
  const byName = new Map(joints.map((j) => [j.boneName as string, j] as const));
  const chain: FkJoint[] = [];
  let cur = byName.get(bone);
  while (cur) {
    chain.unshift(cur);
    cur = cur.parentBoneName !== undefined ? byName.get(cur.parentBoneName) : undefined;
  }
  let wp: Vec3 = { x: 0, y: 0, z: 0 };
  let wq: Quat = { x: 0, y: 0, z: 0, w: 1 };
  for (const j of chain) {
    const off = qRotate(wq, j.bindLocalPosition as Vec3);
    wp = { x: wp.x + off.x, y: wp.y + off.y, z: wp.z + off.z };
    wq = qNorm(qMul(wq, (emitted.get(j.boneName) ?? j.bindLocalQuaternion) as Quat));
  }
  return wp;
}

describe("the guard solve reaches on a sanitised twist-helper rig", () => {
  it("compiles the shipped patient's rlq guard to a front-surface target through the flex bones only", () => {
    const rig = deriveSkeletonProfileFromRigAsset(PATIENT_GLB, [
      "upper_armR", "forearmR", "handR", "upper_armL", "forearmL", "handL", "chest", "spine", "pelvis", "neck", "head",
    ]);
    const positions = Object.values(rig.bindFrame) as Vec3[];
    const ys = positions.map((p) => p.y);
    const bodyExtent = {
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
      halfWidth: Math.max(...positions.map((p) => Math.abs(p.x))),
      halfDepth: Math.max(...positions.map((p) => Math.abs(p.z))),
    };
    const produced = deriveSkeletonProfile(
      {
        rigFingerprint: rig.rigFingerprint,
        effectorBone: rig.landmarks.handR?.boneName ?? "handR",
        joints: rig.joints,
        bindFrame: rig.bindFrame,
        bodyExtent,
      },
      ["motion_guard_abdomen_rlq"],
    );
    // Front-surface target on the anatomical right lower belly (bind frame, metres):
    // in front of the torso, on the same side as the right arm that must reach it, and
    // inside that arm's measured reach (shoulder-to-target below the summed segment
    // lengths) so a correct solve can land on it exactly.
    const target: Vec3 = { x: -0.08, y: 0.98, z: 0.14 };
    const profile = {
      rigFingerprint: produced.rigFingerprint,
      jointNames: rig.jointNames,
      joints: produced.joints,
      bindFrame: produced.bindFrame,
      regionAnchorSpace: produced.regionAnchorSpace,
      regionAnchors: { motion_guard_abdomen_rlq: target },
    };
    const program = planMotionProgram({
      scenarioId: "guard1_regression_v1",
      actorId: "patient_robert_hayes_v1",
      touchResponses: [{
        region: "abdomen_rlq",
        responseKind: "guarding",
        forceThreshold: 0.32,
        emotionEventId: "guard_rlq_v1",
        emotion: "pain",
        responseClip: responseClipForBodyRegion("abdomen_rlq"),
        dialogueLine: "probe",
        traceTag: "clinical_touch_guard_rlq",
      }],
      placement: { supportSurface: "stretcher" },
    });
    const clip = compileMotionProgram({ program, skeletonProfile: profile });
    expect(clip.clipId).toBe("openclinxr_role_patient_guard_withdraw_rlq");
    expect(clip.checks.trackViolations).toEqual([]);

    const trackBones = clip.tracks.map((t) => t.boneName);
    expect(trackBones, "the solve must drive the flex bones, never the *02 twist helpers").toEqual(
      expect.arrayContaining(["upperarm01R", "lowerarm01R", "wristR"]),
    );
    expect(trackBones.some((b) => /02[RL]$/u.test(b)), `twist helper driven: ${trackBones.join(",")}`).toBe(false);

    const emitted = new Map<string, Quat>();
    for (const t of clip.tracks) {
      const v = t.values[1]!;
      emitted.set(t.boneName, qNorm({ x: v[0]!, y: v[1]!, z: v[2]!, w: v[3]! }));
    }
    const wristRigName = rig.landmarks.handR!.boneName;
    const wrist = fkWorld(profile.joints, emitted, wristRigName);
    const miss = Math.hypot(wrist.x - target.x, wrist.y - target.y, wrist.z - target.z);
    expect(miss, `wrist missed the front-surface target by ${miss.toFixed(4)} m`).toBeLessThanOrEqual(0.02);
  });
});
