import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { motionBodyRegionForComplianceRegion } from "@motion-compiler-lib/program";
import { REGION_ANCHOR_SPACE } from "@motion-compiler-lib/regions";
import { compileMotionProgram, deriveSkeletonProfile, deriveSkeletonProfileFromRigAsset } from "@openclinxr/motion-compiler/compiler";
import { describe, expect, it } from "vitest";

/**
 * The guard hand RESTS on a contact surface on a rig that carries fingers: at the hold,
 * the palm faces into the surface (palm normal within 35 degrees of the inward normal)
 * and the palm centre plus the index, middle and ring fingertips lie on the surface
 * plane — never merely the middle fingertip, with the palm sideways and the fingers
 * pointing off the surface. Derived from the shipped gown patient GLB (sanitised joint
 * names, twist helpers in the chain), compiled through the published compiler entry.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");
const PATIENT_GLB = resolve(REPO_ROOT, "apps/ui-xr/public/generated-humanoids/mpfb-gown-adult-patient.glb");
const MOTION_REGION = motionBodyRegionForComplianceRegion("chest_R");

type Vec3 = { x: number; y: number; z: number };
type Quat = { x: number; y: number; z: number; w: number };

// Front chest surface point on the shipped adult patient, measured from its gown mesh:
// the chest is where the legacy single-axis wrist orientation demonstrably pointed the
// palm sideways (GUARD1 measured 148 degrees off), so this fixture cannot pass by luck.
const SURFACE_POINT: Vec3 = { x: -0.09, y: 1.29, z: 0.1468 };
const SURFACE_NORMAL: Vec3 = { x: -0.3847, y: 0.0304, z: 0.9225 };

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const unit = (v: Vec3): Vec3 => {
  const n = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / n, y: v.y / n, z: v.z / n };
};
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
function slerp(a: Quat, bIn: Quat, t: number): Quat {
  let b = bIn;
  if (a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0) b = { x: -b.x, y: -b.y, z: -b.z, w: -b.w };
  const d = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
  if (d > 0.9995) {
    return qNorm({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z), w: a.w + t * (b.w - a.w) });
  }
  const th = Math.acos(Math.min(1, d));
  const s = Math.sin(th);
  const u = Math.sin((1 - t) * th) / s;
  const v = Math.sin(t * th) / s;
  return { x: u * a.x + v * b.x, y: u * a.y + v * b.y, z: u * a.z + v * b.z, w: u * a.w + v * b.w };
}

type Joint = { boneName: string; parentBoneName?: string; bindLocalPosition: Vec3; bindLocalQuaternion: Quat };

function fkPositions(joints: readonly Joint[], emitted: ReadonlyMap<string, Quat>, bones: readonly string[]): Map<string, Vec3> {
  const byName = new Map(joints.map((j) => [j.boneName, j] as const));
  const out = new Map<string, Vec3>();
  for (const bone of bones) {
    const chain: Joint[] = [];
    let cur = byName.get(bone);
    while (cur) {
      chain.unshift(cur);
      cur = cur.parentBoneName !== undefined ? byName.get(cur.parentBoneName) : undefined;
    }
    let wp: Vec3 = { x: 0, y: 0, z: 0 };
    let wq: Quat = { x: 0, y: 0, z: 0, w: 1 };
    for (const j of chain) {
      const off = qRotate(wq, j.bindLocalPosition);
      wp = { x: wp.x + off.x, y: wp.y + off.y, z: wp.z + off.z };
      wq = qNorm(qMul(wq, emitted.get(j.boneName) ?? j.bindLocalQuaternion));
    }
    out.set(bone, wp);
  }
  return out;
}

describe("the guard hand rests on a contact surface", () => {
  it("holds palm, index, middle and ring on the surface plane with the palm facing into it", () => {
    const rig = deriveSkeletonProfileFromRigAsset(PATIENT_GLB, [
      "upper_armR", "forearmR", "handR", "upper_armL", "forearmL", "handL", "chest", "spine", "pelvis", "neck", "head",
    ]);
    const positions = Object.values(rig.bindFrame) as Vec3[];
    const ys = positions.map((p) => p.y);
    const produced = deriveSkeletonProfile(
      {
        rigFingerprint: rig.rigFingerprint,
        effectorBone: rig.landmarks.handR?.boneName ?? "handR",
        joints: rig.joints,
        bindFrame: rig.bindFrame,
        bodyExtent: {
          minY: Math.min(...ys),
          maxY: Math.max(...ys),
          halfWidth: Math.max(...positions.map((p) => Math.abs(p.x))),
          halfDepth: Math.max(...positions.map((p) => Math.abs(p.z))),
        },
      },
      [MOTION_REGION],
    );
    const wristRigName = rig.landmarks.handR!.boneName;
    const joints = produced.joints as readonly Joint[];
    expect(joints.some((j) => j.boneName === "finger3-3R"), "fixture rig carries no finger joints — the hand-frame clause would pass vacuously").toBe(true);

    const profile = {
      rigFingerprint: produced.rigFingerprint,
      jointNames: rig.jointNames,
      joints: produced.joints,
      bindFrame: produced.bindFrame,
      regionAnchorSpace: produced.regionAnchorSpace ?? REGION_ANCHOR_SPACE,
      regionAnchors: {
        [MOTION_REGION]: {
          x: SURFACE_POINT.x - SURFACE_NORMAL.x * 0.05,
          y: SURFACE_POINT.y - SURFACE_NORMAL.y * 0.05,
          z: SURFACE_POINT.z - SURFACE_NORMAL.z * 0.05,
        },
      },
      regionSurfaces: {
        [MOTION_REGION]: { point: SURFACE_POINT, outwardNormal: SURFACE_NORMAL },
      },
    };
    const program = {
      schemaVersion: "openclinxr.motion-program.v1",
      scenarioId: "guard_hand_rest_v1",
      actorId: "patient",
      baseline: { posture: "supine" },
      actions: [{
        actionId: "guard_hand_rest",
        primitiveId: "guard_body_region",
        trigger: { kind: "clinical_touch", ref: "guard_chest_v1" },
        timing: { durationMs: 1200 },
        intensity: 0.6,
        target: { kind: "body_region", id: MOTION_REGION },
        effector: "handR",
        constraints: [{
          kind: "contact",
          effector: "handR",
          target: { kind: "body_region", id: MOTION_REGION },
          positionToleranceMeters: 0.03,
          penetrationToleranceMeters: 0.01,
          orientationToleranceRadians: 0.61,
          startFraction: 0.4,
          endFraction: 0.72,
          preserveWhileActive: true,
        }],
      }],
      provenance: { sourceKind: "deterministic_plan", sourceRefs: ["touch:chest_R"] },
    };
    const clip = compileMotionProgram({ program, skeletonProfile: profile });
    expect(clip.checks.trackViolations).toEqual([]);

    const handBones = [wristRigName, "finger2-1R", "finger3-1R", "finger4-1R", "finger2-3R", "finger3-3R", "finger4-3R", "finger1-3R"];
    const duration = clip.durationSeconds;
    for (const fraction of [0.45, 0.56, 0.7]) {
      const t = fraction * duration;
      const emitted = new Map<string, Quat>();
      for (const track of clip.tracks) {
        const times = track.times as readonly number[];
        const values = track.values as readonly (readonly number[])[];
        let k = 0;
        while (k + 1 < times.length && times[k + 1]! < t) k += 1;
        const span = times[k + 1]! === undefined ? 0 : times[k + 1]! - times[k]!;
        const local = span > 0 ? Math.min(1, Math.max(0, (t - times[k]!) / span)) : 0;
        const a = values[k]!;
        const b = values[Math.min(k + 1, values.length - 1)]!;
        emitted.set(track.boneName, slerp(
          { x: a[0]!, y: a[1]!, z: a[2]!, w: a[3]! },
          { x: b[0]!, y: b[1]!, z: b[2]!, w: b[3]! },
          local,
        ));
      }
      const pos = fkPositions(joints, emitted, handBones);
      const wrist = pos.get(wristRigName)!;
      const palmCentre = scaleAverage([wrist, pos.get("finger2-1R")!, pos.get("finger3-1R")!, pos.get("finger4-1R")!]);
      const planeDist = (p: Vec3): number => Math.abs(dot(sub(p, SURFACE_POINT), SURFACE_NORMAL));
      for (const [label, p] of [
        ["palm centre", palmCentre],
        ["index fingertip", pos.get("finger2-3R")!],
        ["middle fingertip", pos.get("finger3-3R")!],
        ["ring fingertip", pos.get("finger4-3R")!],
      ] as const) {
        expect(planeDist(p), `t=${t.toFixed(3)}s: ${label} is ${planeDist(p).toFixed(4)} m off the surface plane (limit 0.03 m)`).toBeLessThanOrEqual(0.03);
        expect(dot(sub(p, SURFACE_POINT), SURFACE_NORMAL), `t=${t.toFixed(3)}s: ${label} is deeper than the surface plane`).toBeGreaterThanOrEqual(-0.01);
      }
      const fingerDir = unit(sub(pos.get("finger3-3R")!, wrist));
      const latRaw = sub(pos.get("finger4-1R")!, pos.get("finger2-1R")!);
      const latDir = unit(sub(latRaw, { x: fingerDir.x * dot(latRaw, fingerDir), y: fingerDir.y * dot(latRaw, fingerDir), z: fingerDir.z * dot(latRaw, fingerDir) }));
      // Right-hand chirality: cross(finger, index-to-ring) is the palmar direction.
      const palmNormal = unit(cross(fingerDir, latDir));
      const inward: Vec3 = { x: -SURFACE_NORMAL.x, y: -SURFACE_NORMAL.y, z: -SURFACE_NORMAL.z };
      const angleDeg = (Math.acos(Math.min(1, Math.max(-1, dot(palmNormal, inward)))) * 180) / Math.PI;
      expect(angleDeg, `t=${t.toFixed(3)}s: palm normal is ${angleDeg.toFixed(1)} deg off the inward normal (limit 35 deg)`).toBeLessThanOrEqual(35);
    }
  });
});

function scaleAverage(points: readonly Vec3[]): Vec3 {
  const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y, z: acc.z + p.z }), { x: 0, y: 0, z: 0 });
  const n = points.length;
  return { x: sum.x / n, y: sum.y / n, z: sum.z / n };
}
