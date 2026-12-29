/**
 * MPFB2-rail seated leg fold (#447).
 *
 * The 137-joint MPFB2 GLBs (upperleg01/02.L, lowerleg01/02.L) carry a baked
 * non-identity rest — the 23-bone Anny-frame absolute eulers in seated-pose.ts
 * warp them into a crushed mass (measured 2026-08-19: skin 0.31..0.74 on
 * mpfb-street-adult-male.glb). On this rail the GLB's own rest renders the trunk
 * upright, so the seated fold touches only the leg and arm bones: each bone's world +Y
 * axis is aligned to a seated target (thigh ~4° above horizontal and 10° outward, shin straight
 * down). Targets are in the ACTOR's frame (the root's world rotation applied):
 * world +Z splayed a yawed actor's thighs 23° sideways and crossed the shins
 * (street man, clinic_knee_pain_return_to_play_v1).
 *
 * Shin tuck 0° (was 48°): the 48° tuck put the knee at 142° flexion, where the
 * skinned calf sinks 57-63 mm into the thigh (posed-body self-intersection,
 * 2026-12-16, street/partner/parent). At 0° the knee is ~94° and the crease
 * keeps 11 mm before the body's crease weights; see posed-body-self-intersection.test.ts. Composition is done in quaternion space via the
 * parent chain, so chain scale (slot 0.88, breathing 1.01) cannot corrupt the
 * extraction. Idempotent: once a bone's +Y points at its target the delta is
 * identity, so the per-frame re-apply in the runtime loop is a no-op.
 *
 * Calibration (live, mpfb-street-adult-male.glb, 2026-08-19): knee ≈ 0.45 m
 * (hip level), lowest skinned vertex ≈ 0.03-0.07 m (floor band), head ≈ 1.20 m,
 * mesh height ≈ 1.16-1.18 m — Δh vs the floor-standing family peer ≈ 0.28 m.
 *
 * claimScope: runtime seated leg placement on the MPFB2 rail only.
 * notEvidenceFor: clinical sitting realism, mocap quality, Quest readiness.
 */

import { SEATED_CLIP_NAME } from "@openclinxr/asset-registry/actor-posture";
import { type Object3D, Quaternion, Vector3 } from "three";
import { rigIndex } from "@xr-pose-lib/supine-support";

/** Seated shin tuck (radians) behind straight down; 0 keeps the knee at ~94° flexion. */
const MPFB2_SHIN_TUCK_RAD = 0;
/** Thigh rise above horizontal (radians) — keeps hip flexion ≈ 92°, under the 95° ceiling. */
const MPFB2_THIGH_RISE_RAD = (4 * Math.PI) / 180;

/**
 * Seated arms (2026-12-16, posed-body self-intersection). The fold used to leave the arms in the
 * standing idle hang, so a seated actor's hands hung straight down past the chair seat and the
 * parent's thumb tips sat 22 mm inside her own buttock. The arms now rest the hands on the thighs:
 * upper arm down and a little forward and outward, forearm forward and a little down and inward,
 * both as directions in the actor's frame (same idempotent alignment as the legs).
 */
const MPFB2_SEATED_UPPER_ARM_FORWARD_RAD = (10 * Math.PI) / 180;
const MPFB2_SEATED_UPPER_ARM_OUTWARD_RAD = (8 * Math.PI) / 180;
const MPFB2_SEATED_FOREARM_DROP_RAD = (10 * Math.PI) / 180;
const MPFB2_SEATED_FOREARM_INWARD_RAD = (10 * Math.PI) / 180;
/**
 * Knees apart: each thigh turned outward from straight ahead. With the thighs parallel the lower
 * flank folded 6.4 mm into the street man's right thigh at the ~92 deg seated hip; at 10 deg (with his
 * hip crease weights at 160 rounds) the live capture leaves 3.8 mm and the partner 0.0 mm (was 2.8).
 * Arm angles from the same sweep: forearm drop 20 deg put the street man's fingertips 15.9 mm into
 * his knees.
 */
const MPFB2_SEATED_THIGH_SPLAY_RAD = (10 * Math.PI) / 180;

/** Unit direction in the actor frame for a seated arm segment; `side` is +1 on the actor's +X side. */
function seatedArmDirection(segment: "upper" | "fore", side: number): Vector3 {
  if (segment === "upper") {
    const f = MPFB2_SEATED_UPPER_ARM_FORWARD_RAD, o = MPFB2_SEATED_UPPER_ARM_OUTWARD_RAD;
    return new Vector3(side * Math.sin(o), -Math.cos(f) * Math.cos(o), Math.sin(f) * Math.cos(o)).normalize();
  }
  const d = MPFB2_SEATED_FOREARM_DROP_RAD, i = MPFB2_SEATED_FOREARM_INWARD_RAD;
  return new Vector3(-side * Math.sin(i), -Math.sin(d), Math.cos(d) * Math.cos(i)).normalize();
}

type BoneLike = Object3D & { isBone?: boolean; type?: string };

function isBoneNode(object: Object3D): boolean {
  return (object as BoneLike).isBone === true || (object as BoneLike).type === "Bone";
}

/**
 * MPFB2 rail detection: the 137-joint rig names its leg chains upperleg01/02.L and
 * lowerleg01/02.L (sanitised upperleg01L / lowerleg01L after three.js strips dots —
 * the trailing L keeps its case, matching the asset-registry alias table).
 */
export function isMpfb2Rig(jointNames: ReadonlySet<string>): boolean {
  return jointNames.has("upperleg01L") || jointNames.has("lowerleg01L");
}

/**
 * Fold the MPFB2 rail's legs into a seated configuration. The trunk is NOT touched —
 * the baked rest already renders it upright. Writes both the scene-graph bones and
 * skeleton.bones so the skinned meshes see the fold either way the loader attached them.
 */
export function applyMpfb2SeatedFold(humanoidRoot: Object3D, bonesTouched: string[]): void {
  humanoidRoot.updateWorldMatrix?.(true, false);
  const facing = humanoidRoot.getWorldQuaternion(new Quaternion());
  const shinTarget = new Vector3(0, -Math.cos(MPFB2_SHIN_TUCK_RAD), -Math.sin(MPFB2_SHIN_TUCK_RAD)).applyQuaternion(facing);

  /** World quaternion of a bone by composing the live parent chain (no matrices). */
  const worldQuat = (object: Object3D): Quaternion => {
    if (object.parent) {
      return worldQuat(object.parent).multiply(object.quaternion);
    }
    return object.quaternion.clone();
  };

  const align = (bone: Object3D, target: Vector3): void => {
    const worldQ = worldQuat(bone);
    const currentY = new Vector3(0, 1, 0).applyQuaternion(worldQ).normalize();
    const delta = new Quaternion().setFromUnitVectors(currentY, target);
    if (delta.lengthSq() < 1e-12) return;
    const newWorldQ = delta.multiply(worldQ);
    const parentQ = bone.parent ? worldQuat(bone.parent) : new Quaternion();
    bone.quaternion.copy(parentQ.invert().multiply(newWorldQ)).normalize();
    bone.userData["openClinXrSeatedPose"] = SEATED_CLIP_NAME;
    if (!bonesTouched.includes(bone.name)) bonesTouched.push(bone.name);
  };

  /** Actor-frame side of a bone (+1 on the root's +X side), from its live world position. */
  const inverseRoot = humanoidRoot.matrixWorld.clone().invert();
  const sideOf = (bone: Object3D): number => {
    const p = bone.getWorldPosition(new Vector3()).applyMatrix4(inverseRoot);
    return p.x >= 0 ? 1 : -1;
  };
  const thighTarget = (side: number): Vector3 => new Vector3(
    side * Math.sin(MPFB2_SEATED_THIGH_SPLAY_RAD) * Math.cos(MPFB2_THIGH_RISE_RAD),
    Math.sin(MPFB2_THIGH_RISE_RAD),
    Math.cos(MPFB2_SEATED_THIGH_SPLAY_RAD) * Math.cos(MPFB2_THIGH_RISE_RAD),
  ).applyQuaternion(facing);
  const targetFor = (lower: string, bone: Object3D): Vector3 | null => {
    if (lower.startsWith("upperleg01") || lower.startsWith("upperleg02")) return thighTarget(sideOf(bone));
    if (lower.startsWith("lowerleg01") || lower.startsWith("lowerleg02")) return shinTarget;
    if (lower.startsWith("upperarm01")) return seatedArmDirection("upper", sideOf(bone)).applyQuaternion(facing);
    if (lower.startsWith("lowerarm01")) return seatedArmDirection("fore", sideOf(bone)).applyQuaternion(facing);
    return null;
  };

  const foldIndex = rigIndex(humanoidRoot);
  // Parents before children: an arm's forearm target is set after its upper arm moved the elbow.
  for (const object of foldIndex.nodes) {
    if (!isBoneNode(object)) continue;
    const target = targetFor((object.name ?? "").toLowerCase(), object);
    if (target) {
      align(object, target);
      object.updateWorldMatrix(false, true);
    }
  }

  // Mirror onto skeleton.bones in case the skinned mesh holds the authoritative list.
  for (const skinned of foldIndex.skinnedMeshes) {
    const bones = skinned.skeleton?.bones;
    if (!bones) continue;
    for (const bone of bones) {
      const target = targetFor((bone.name ?? "").toLowerCase(), bone);
      if (target) {
        align(bone, target);
        bone.updateWorldMatrix(false, true);
      }
    }
    skinned.skeleton.update?.();
  }
}
