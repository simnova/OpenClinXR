/**
 * THE SURFACE-AWARE CONTACT GEOMETRY — what a contact region's surface record adds to a point.
 *
 * Card tsk_ba168fa10b064fa3. The contact-window schedule (`src/contact/contact-window-schedule.ts`)
 * decides WHEN the effector holds WHICH contact point; this module is the surface half of the
 * geometry: it reads a profile's per-region `regionSurfaces` records — a surface point `S` and an
 * outward normal in `REGION_ANCHOR_SPACE` — and turns a contact that used to aim at the buried
 * region anchor into a contact the guard can HOLD against the surface: bounded penetration, the
 * effector ON the surface point, and the effector's own axis oriented to the outward normal.
 *
 * WHY A SURFACE AND NOT A POINT. The guard's arm solve reaches whatever point it is handed, and
 * the region anchor is a bind-frame proxy at the body's reference depth. Contact is made at the
 * SURFACE POINT; the depth between anchor and surface is exactly the penetration a point clamp
 * hides — the wrist rests on the buried proxy and nobody can tell it crossed the surface plane.
 * The surface record is what makes depth and facing checkable relationships instead of caller
 * summaries: `penetrationToleranceMeters` bounds the effector past the plane through `S`, and
 * `orientationToleranceRadians` bounds the effector's own axis against the outward normal.
 *
 * WHAT THIS MODULE OWNS:
 *   - refusing a contact whose region carries a wrong-facing or malformed surface record — a
 *     compile-time throw, never a silent clip that touches the far side of the surface;
 *   - the contact TARGET for each contact: the surface point when the region names a surface,
 *     the anchor otherwise (every pre-surface profile passes through untouched, so the guard
 *     plant and all earlier contracts keep their behaviour);
 *   - the free single-joint wrist rotation that orients the hand to the surface. A rotation
 *     about the wrist cannot move the wrist position — shoulder and elbow set position, wrist
 *     orientation is the decoupled remainder. On a rig that carries fingers under the wrist,
 *     the hand frame measured from the rig's own bind geometry (middle-fingertip direction
 *     plus the thumb-signed palm normal) is turned so the palm faces INTO the surface
 *     (palmar axis onto the inward normal) and the fingers lie tangent to it. On a rig
 *     without fingers the planted contract's arithmetic stands unchanged ("solve the arm to
 *     S ... then choose the wrist rotation so the wrist-local +Z maps onto outwardNormal in
 *     world space").
 *
 * A profile that carries NO `regionSurfaces` at all (every profile before this card) is passed
 * through unchanged: the anchor clamp remains the behaviour for regions with no surface record.
 * Surfaces are consulted ONLY for the region a contact names; a record for another region cannot
 * change this contact.
 *
 * notEvidenceFor: clinical_validity, biomechanical_validity, production_animation_quality,
 * exam_equivalence, scoring, learner_readiness. Whether surface records are right for non-torso
 * contacts, how they are DERIVED from shipped rig/mesh geometry (the producer, upstream of this
 * consumer), and per-surface tolerance values are deliberately outside this module.
 */

import { REGION_ANCHOR_SPACE } from "@motion-compiler-lib/regions";
import type { ChainJoint, Quat, SolvedArmPose, Vec3 } from "./ik/solve-chain.js";

const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };
/** The effector's own axis in its local frame at bind — the axis the fixture orients to the normal. */
const EFFECTOR_AXIS: Vec3 = { x: 0, y: 0, z: 1 };

function qMul(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function qConj(q: Quat): Quat {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

const dot3 = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross3 = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const norm3 = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);

function isFiniteVec3(v: unknown): v is Vec3 {
  if (typeof v !== "object" || v === null) return false;
  const p = v as { x?: unknown; y?: unknown; z?: unknown };
  return (
    typeof p.x === "number" && Number.isFinite(p.x) &&
    typeof p.y === "number" && Number.isFinite(p.y) &&
    typeof p.z === "number" && Number.isFinite(p.z)
  );
}

/** Unit vector along `v`, or undefined when `v` has no direction. */
function unitOrUndefined(v: Vec3): Vec3 | undefined {
  const n = norm3(v);
  return n > 1e-9 ? { x: v.x / n, y: v.y / n, z: v.z / n } : undefined;
}

function axisAngleQuat(axis: Vec3, angle: number): Quat {
  const half = angle / 2;
  const s = Math.sin(half);
  const c = Math.cos(half);
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: c };
}

/** Any unit vector perpendicular to `v`. */
function anyPerpendicular(v: Vec3): Vec3 {
  const ref = Math.abs(v.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const axis = cross3(v, ref);
  const n = norm3(axis);
  return n > 1e-9 ? { x: axis.x / n, y: axis.y / n, z: axis.z / n } : { x: 1, y: 0, z: 0 };
}

/**
 * The MINIMAL rotation sending `from` onto `to` (both unit). Identity when they already coincide;
 * a half-turn about an arbitrary perpendicular when they oppose.
 */
function quatFromTo(from: Vec3, to: Vec3): Quat {
  const axis = cross3(from, to);
  const axisNorm = norm3(axis);
  if (axisNorm > 1e-9) {
    const angle = Math.acos(Math.min(1, Math.max(-1, dot3(from, to))));
    return axisAngleQuat({ x: axis.x / axisNorm, y: axis.y / axisNorm, z: axis.z / axisNorm }, angle);
  }
  return dot3(from, to) >= 0 ? { ...IDENTITY } : axisAngleQuat(anyPerpendicular(from), Math.PI);
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale3 = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });

function qRotate(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

function qNorm(q: Quat): Quat {
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  return n > 1e-12 ? { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n } : { ...IDENTITY };
}

/** Quaternion of the rotation matrix with the given orthonormal columns (both bases right-handed). */
function quatFromBases(local: readonly [Vec3, Vec3, Vec3], world: readonly [Vec3, Vec3, Vec3]): Quat {
  // M = worldBasis * localBasis^T, as rows.
  const m: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const axes = (v: Vec3): readonly [number, number, number] => [v.x, v.y, v.z];
  for (let k = 0; k < 3; k += 1) {
    const w = axes(world[k]!);
    const l = axes(local[k]!);
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) m[r]![c] = m[r]![c]! + w[r]! * l[c]!;
    }
  }
  const trace = m[0]![0]! + m[1]![1]! + m[2]![2]!;
  let x: number;
  let y: number;
  let z: number;
  let w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = s / 4;
    x = (m[2]![1]! - m[1]![2]!) / s;
    y = (m[0]![2]! - m[2]![0]!) / s;
    z = (m[1]![0]! - m[0]![1]!) / s;
  } else if (m[0]![0]! > m[1]![1]! && m[0]![0]! > m[2]![2]!) {
    const s = Math.sqrt(1 + m[0]![0]! - m[1]![1]! - m[2]![2]!) * 2;
    w = (m[2]![1]! - m[1]![2]!) / s;
    x = s / 4;
    y = (m[0]![1]! + m[1]![0]!) / s;
    z = (m[0]![2]! + m[2]![0]!) / s;
  } else if (m[1]![1]! > m[2]![2]!) {
    const s = Math.sqrt(1 + m[1]![1]! - m[0]![0]! - m[2]![2]!) * 2;
    w = (m[0]![2]! - m[2]![0]!) / s;
    x = (m[0]![1]! + m[1]![0]!) / s;
    y = s / 4;
    z = (m[1]![2]! + m[2]![1]!) / s;
  } else {
    const s = Math.sqrt(1 + m[2]![2]! - m[0]![0]! - m[1]![1]!) * 2;
    w = (m[1]![0]! - m[0]![1]!) / s;
    x = (m[0]![2]! + m[2]![0]!) / s;
    y = (m[1]![2]! + m[2]![1]!) / s;
    z = s / 4;
  }
  return qNorm({ x, y, z, w });
}

/** Bind-world transform of one joint, accumulated root-first over its parent chain. */
function bindWorldOf(joints: readonly ChainJoint[], boneName: string): { pos: Vec3; quat: Quat } | undefined {
  const byName = new Map(joints.map((j) => [j.boneName, j]));
  const chain: ChainJoint[] = [];
  let cur = byName.get(boneName);
  const seen = new Set<string>();
  while (cur !== undefined) {
    if (seen.has(cur.boneName)) return undefined;
    seen.add(cur.boneName);
    chain.unshift(cur);
    cur = cur.parentBoneName === undefined ? undefined : byName.get(cur.parentBoneName);
  }
  if (chain.length === 0) return undefined;
  let pos: Vec3 = { x: 0, y: 0, z: 0 };
  let quat: Quat = { ...IDENTITY };
  for (const joint of chain) {
    pos = add3(pos, qRotate(quat, joint.bindLocalPosition));
    quat = qNorm(qMul(quat, joint.bindLocalQuaternion));
  }
  return { pos, quat };
}

const FINGER_JOINT = /^finger([1-5])-([1-3])(?:[./]?[RL]?)$/u;

/**
 * The hand frame of the wrist's own fingers at bind, in wrist-local coordinates: the finger
 * direction (wrist to middle fingertip) and the palmar normal (the side the thumb tip sits
 * on, measured off the plane of the finger direction and the index-to-ring line). Undefined
 * when the rig carries no finger joints under this wrist, or the thumb sign is degenerate —
 * the caller then keeps the legacy single-axis orientation.
 */
function handFrameLocal(
  joints: readonly ChainJoint[],
  wristBone: string,
): { finger: Vec3; palmar: Vec3; fingerLocals: Readonly<Record<string, Quat>> } | undefined {
  const byName = new Map(joints.map((j) => [j.boneName, j]));
  const isDescendantOfWrist = (boneName: string): boolean => {
    let cur = byName.get(boneName)?.parentBoneName === undefined ? undefined : byName.get(byName.get(boneName)!.parentBoneName!);
    const seen = new Set<string>();
    while (cur !== undefined) {
      if (cur.boneName === wristBone) return true;
      if (seen.has(cur.boneName)) return false;
      seen.add(cur.boneName);
      cur = cur.parentBoneName === undefined ? undefined : byName.get(cur.parentBoneName);
    }
    return false;
  };
  const tipByDigit = new Map<number, string>();
  const baseByDigit = new Map<number, string>();
  for (const joint of joints) {
    const match = FINGER_JOINT.exec(joint.boneName);
    if (match === null) continue;
    if (!isDescendantOfWrist(joint.boneName)) continue;
    const digit = Number(match[1]);
    const segment = Number(match[2]);
    if (segment === 1) baseByDigit.set(digit, joint.boneName);
    const prev = tipByDigit.get(digit);
    if (prev === undefined || segment > Number(FINGER_JOINT.exec(prev)?.[2])) tipByDigit.set(digit, joint.boneName);
  }
  const wristBind = bindWorldOf(joints, wristBone);
  const middleTip = tipByDigit.get(3);
  const thumbTip = tipByDigit.get(1);
  const indexBase = baseByDigit.get(2);
  const middleBase = baseByDigit.get(3);
  const ringBase = baseByDigit.get(4);
  if (
    wristBind === undefined || middleTip === undefined || thumbTip === undefined ||
    indexBase === undefined || middleBase === undefined || ringBase === undefined
  ) {
    return undefined;
  }
  const at = (bone: string): Vec3 | undefined => bindWorldOf(joints, bone)?.pos;
  const w = wristBind.pos;
  const midPos = at(middleTip);
  const thumbPos = at(thumbTip);
  const indexPos = at(indexBase);
  const middleBasePos = at(middleBase);
  const ringPos = at(ringBase);
  if (midPos === undefined || thumbPos === undefined || indexPos === undefined || middleBasePos === undefined || ringPos === undefined) return undefined;
  const finger = unitOrUndefined(sub3(midPos, w));
  if (finger === undefined) return undefined;
  const latRaw = sub3(ringPos, indexPos);
  const lat = unitOrUndefined(sub3(latRaw, scale3(finger, dot3(latRaw, finger))));
  if (lat === undefined) return undefined;
  let palmar = unitOrUndefined(cross3(finger, lat));
  if (palmar === undefined) return undefined;
  const thumbVec = sub3(thumbPos, w);
  const thumbResid = sub3(
    sub3(thumbVec, scale3(finger, dot3(thumbVec, finger))),
    scale3(lat, dot3(thumbVec, lat)),
  );
  if (norm3(thumbResid) < 1e-4) return undefined;
  if (dot3(thumbResid, palmar) < 0) palmar = scale3(palmar, -1);
  // FINGER FLATTENING: the bind hand carries a natural curl cascade (each fingertip sits
  // palmar of the palm-centre plane, the opposed thumb most of all), so a rigid flat palm
  // would drive the thumb — or, rolled the other way, the pinky — into the surface. For
  // each finger base under this wrist, rotate the base joint about the axis perpendicular
  // to its own bind direction and the palmar axis by the angle, derived from the rig's
  // bind geometry alone, that brings its tip joint to 10 mm palmar of the palm-centre plane
  // (the pad mesh beyond the joint then sits at skin level; index/middle/ring already sit
  // near that level at bind and barely move, the opposed thumb and curled pinky are the
  // ones that come up). Angles are solved per finger (Newton
  // steps on the rotated tip), clamped
  // to 35 degrees; a finger already at the target gets no track.
  const palmCentreBind = scale3(add3(add3(w, indexPos), add3(middleBasePos, ringPos)), 0.25);
  const FINGER_TARGET_PALMAR_M = 0.01;
  const FINGER_ANGLE_CAP_RAD = (35 * Math.PI) / 180;
  const fingerLocals: Record<string, Quat> = {};
  for (const [digit, baseBone] of [...baseByDigit.entries()].sort((a, b) => a[0] - b[0])) {
    const tipBone = tipByDigit.get(digit);
    if (tipBone === undefined) continue;
    const baseBind = bindWorldOf(joints, baseBone);
    const basePos = at(baseBone);
    const tipPos = at(tipBone);
    if (baseBind === undefined || basePos === undefined || tipPos === undefined) continue;
    const v = sub3(tipPos, basePos);
    const vLen = norm3(v);
    if (vLen < 1e-6) continue;
    const vHat = scale3(v, 1 / vLen);
    const axisRaw = cross3(palmar, vHat);
    const axisLen = norm3(axisRaw);
    if (axisLen < 1e-6) continue;
    const axis = scale3(axisRaw, 1 / axisLen);
    const palmarOfTip = (angle: number): number => {
      const rotated = qRotate(axisAngleQuat(axis, angle), v);
      return dot3(add3(basePos, rotated), palmar) - dot3(palmCentreBind, palmar);
    };
    let theta = 0;
    const slope = -vLen * axisLen;
    for (let step = 0; step < 3; step += 1) {
      theta += (FINGER_TARGET_PALMAR_M - palmarOfTip(theta)) / slope;
      theta = Math.min(FINGER_ANGLE_CAP_RAD, Math.max(-FINGER_ANGLE_CAP_RAD, theta));
    }
    if (Math.abs(theta) < 1e-4) continue;
    const parentBone = byName.get(baseBone)?.parentBoneName;
    const parentBind = parentBone === undefined ? undefined : bindWorldOf(joints, parentBone);
    if (parentBind === undefined) continue;
    const newWorldQ = qNorm(qMul(axisAngleQuat(axis, theta), baseBind.quat));
    const flattened = qNorm(qMul(qConj(parentBind.quat), newWorldQ));
    const bindLocal = byName.get(baseBone)!.bindLocalQuaternion;
    const aligned = flattened.x * bindLocal.x + flattened.y * bindLocal.y + flattened.z * bindLocal.z + flattened.w * bindLocal.w < 0
      ? { x: -flattened.x, y: -flattened.y, z: -flattened.z, w: -flattened.w }
      : flattened;
    fingerLocals[baseBone] = aligned;
  }
  const invBind = qConj(wristBind.quat);
  return {
    finger: qRotate(invBind, finger),
    palmar: qRotate(invBind, palmar),
    fingerLocals,
  };
}

/** The shape a profile's `regionSurfaces[region]` record must have. */
export type RegionSurfaceRecord = { point: Vec3; outwardNormal: Vec3 };

/**
 * The resolved contact target for one contact: the point the arm solve must reach, plus the
 * outward normal the effector's own axis must be oriented to when the region names a surface.
 */
export type SurfaceContactTarget = { point: Vec3; outwardNormal?: Vec3 };

export type SurfaceContactInput = {
  /** The profile's `regionSurfaces` map, when the profile carries one at all. */
  regionSurfaces: Readonly<Record<string, unknown>> | undefined;
  /** Per contact: the contacted region and the bind-frame anchor it already resolved to. */
  contacts: readonly { regionId: string; anchor: Vec3 }[];
};

/**
 * Resolve each contact to the point a surface-aware solve must reach.
 *
 * A region WITHOUT a surface record keeps its anchor — the point clamp is the pre-surface
 * contract, and every profile that predates this card passes through unchanged. A region WITH a
 * record is refused when the record is malformed or when the outward normal does not point from
 * the anchor toward the surface point: a wrong-facing surface would make the effector cross the
 * surface to touch its outside face, and a solver that compiled that has never read the surface.
 */
export function resolveSurfaceContactTargets(input: SurfaceContactInput): SurfaceContactTarget[] {
  const surfaces = input.regionSurfaces;
  return input.contacts.map((contact) => {
    const raw = surfaces?.[contact.regionId];
    if (raw === undefined) return { point: contact.anchor };
    if (typeof raw !== "object" || raw === null) {
      throw new Error(
        `contact surface: region "${contact.regionId}" carries a non-object surface record — a surface is a point plus an outward normal`,
      );
    }
    const record = raw as { point?: unknown; outwardNormal?: unknown };
    if (!isFiniteVec3(record.point)) {
      throw new Error(
        `contact surface: region "${contact.regionId}" carries a surface whose point is not a finite ${REGION_ANCHOR_SPACE} position`,
      );
    }
    if (!isFiniteVec3(record.outwardNormal)) {
      throw new Error(
        `contact surface: region "${contact.regionId}" carries a surface whose outward normal is not a finite vector`,
      );
    }
    const normal = unitOrUndefined(record.outwardNormal);
    if (normal === undefined) {
      throw new Error(
        `contact surface: region "${contact.regionId}" carries a zero outward normal — no face is declared`,
      );
    }
    // The outward normal must point from the buried anchor TOWARD the surface point (out of the
    // body). A normal pointing the other way faces INTO the body: the effector would have to
    // cross the surface to touch its outside face, so the compile is refused, never resolved.
    const toSurface = {
      x: record.point.x - contact.anchor.x,
      y: record.point.y - contact.anchor.y,
      z: record.point.z - contact.anchor.z,
    };
    if (dot3(normal, toSurface) <= 0) {
      throw new Error(
        `contact surface: region "${contact.regionId}" is wrong-facing — its outward normal does not point from the region anchor toward the surface point, so a clip could only touch it from the inside`,
      );
    }
    return { point: record.point, outwardNormal: normal };
  });
}

/**
 * Add the surface orientation to a solved arm pose: replace the wrist rotation with the free
 * single-joint rotation that orients the hand to `outwardNormal` in world space — the palm
 * onto the inward normal with fingers tangent when the rig carries fingers, otherwise the
 * effector's own axis (wrist-local +Z) onto `outwardNormal`.
 *
 * Position was fixed by shoulder + elbow before this call and a wrist rotation cannot move the
 * wrist, so the replacement never disturbs the reach. The world frame the wrist completes is the
 * accumulation a clip consumer walks: the bind rotations of the shoulder's ancestors, then the
 * emitted ABSOLUTE node-local rotations at shoulder and elbow (which replace those bones' bind
 * rotations per `rotationAbsoluteNodeLocal`), then the wrist.
 */
export function orientWristToSurfaceNormal(
  pose: SolvedArmPose,
  joints: readonly ChainJoint[],
  outwardNormal: Vec3,
): SolvedArmPose {
  const normal = unitOrUndefined(outwardNormal);
  if (normal === undefined) {
    throw new Error("contact surface: cannot orient an effector to a zero outward normal");
  }
  const byName = new Map(joints.map((j) => [j.boneName, j]));
  const wrist = byName.get(pose.wristBone);
  if (wrist === undefined) {
    throw new Error(`contact surface: solved pose names wrist "${pose.wristBone}" but the rig has no such joint`);
  }

  // The wrist's parent frame at the SOLVED pose, walked root-first to the wrist's parent:
  // bind rotations everywhere except the driven shoulder/elbow, whose ABSOLUTE locals replace
  // their binds. Twist helpers between shoulder, elbow and wrist keep their bind rotations —
  // omitting them (shoulder × elbow only) misframes the wrist on every MPFB rig by those
  // helpers' bind twist.
  const chain: ChainJoint[] = [];
  let cursor: ChainJoint | undefined = wrist.parentBoneName === undefined ? undefined : byName.get(wrist.parentBoneName);
  const seen = new Set<string>();
  while (cursor !== undefined) {
    if (seen.has(cursor.boneName)) throw new Error(`contact surface: the rig chain above "${pose.wristBone}" cycles at "${cursor.boneName}"`);
    seen.add(cursor.boneName);
    chain.unshift(cursor);
    cursor = cursor.parentBoneName === undefined ? undefined : byName.get(cursor.parentBoneName);
  }
  let worldQ: Quat = IDENTITY;
  let worldP: Vec3 = { x: 0, y: 0, z: 0 };
  let elbowPos: Vec3 | undefined;
  for (const joint of chain) {
    const local =
      joint.boneName === pose.shoulderBone
        ? pose.shoulderLocal
        : joint.boneName === pose.elbowBone
          ? pose.elbowLocal
          : joint.bindLocalQuaternion;
    worldP = add3(worldP, qRotate(worldQ, joint.bindLocalPosition));
    if (joint.boneName === pose.elbowBone) elbowPos = { ...worldP };
    worldQ = qMul(worldQ, local);
  }
  const wristPos = add3(worldP, qRotate(worldQ, wrist.bindLocalPosition));

  // HAND FRAME (rigs carrying fingers under the wrist): turn the wrist so the palm faces
  // into the surface and the fingers lie tangent to it. The desired finger direction is
  // the tangent direction closest to the solved hand's own finger direction (the direction
  // the shoulder/elbow solve plus the solver's pronation already produced — self-consistent
  // with the reach, so the wrist target the recipe iterates on stays reachable), falling
  // back to the forearm's tangent direction when the fingers already point along the
  // normal. The returned pose also carries the finger-flattening locals (see
  // handFrameLocal): each finger base is turned by its geometry-derived angle so every
  // fingertip rests at pad level in the palm plane instead of the bind curl cascade
  // driving the thumb or pinky into the surface. A wrist rotation still cannot move the
  // wrist position, so the reach is untouched.
  const hand = handFrameLocal(joints, pose.wristBone);
  if (hand !== undefined) {
    const fingerUnit = unitOrUndefined(hand.finger);
    const palmarUnit = unitOrUndefined(hand.palmar);
    if (fingerUnit !== undefined && palmarUnit !== undefined) {
      const solvedWristQ = qNorm(qMul(worldQ, pose.wristLocal));
      const fingerNow = qRotate(solvedWristQ, fingerUnit);
      const tangentOf = (v: Vec3): Vec3 => sub3(v, scale3(normal, dot3(v, normal)));
      let fingerTangent = tangentOf(fingerNow);
      if (norm3(fingerTangent) < 0.35 && elbowPos !== undefined) {
        fingerTangent = tangentOf(sub3(wristPos, elbowPos));
      }
      const fingerDesired = norm3(fingerTangent) >= 0.35 ? unitOrUndefined(fingerTangent) : anyPerpendicular(normal);
      if (fingerDesired !== undefined) {
        const e1 = fingerUnit;
        const e2raw = sub3(palmarUnit, scale3(e1, dot3(palmarUnit, e1)));
        const e2 = unitOrUndefined(e2raw);
        if (e2 !== undefined) {
          const e3 = unitOrUndefined(cross3(e1, e2));
          if (e3 !== undefined) {
            const inward = scale3(normal, -1);
            const desiredQ = quatFromBases([e1, e2, e3], [fingerDesired, inward, cross3(fingerDesired, inward)]);
            return {
              ...pose,
              wristLocal: qNorm(qMul(qConj(worldQ), desiredQ)),
              ...(Object.keys(hand.fingerLocals).length > 0 ? { fingerLocals: hand.fingerLocals } : {}),
            };
          }
        }
      }
    }
  }

  // Choose the wrist rotation that completes the chain to the minimal rotation sending the
  // effector's own +Z axis onto the outward normal in world space.
  const desired = quatFromTo(EFFECTOR_AXIS, normal);
  const wristLocal = qMul(qConj(worldQ), desired);
  return { ...pose, wristLocal };
}
