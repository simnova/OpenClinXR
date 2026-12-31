/**
 * guard-clip-geometry.ts — small vector/quaternion/matrix helpers and profile FK for the
 * guard-clip recipe (split from add-missing-guard-clips.ts; one job: shared arithmetic).
 * Validated by the recipe's bind-pose FK self-check before any clip is trusted.
 */

import type { FkJoint as ProfileJoint } from "../../../packages/openclinxr/motion-compiler-lib/region-anchors/src/region-anchors.js";

export type Vec3 = { x: number; y: number; z: number };
export type Quat = { x: number; y: number; z: number; w: number };
export type TrackIn = { boneName: string; times: readonly number[]; values: readonly (readonly number[])[] };
export type GuardClipToAppend = { clipName: string; tracks: readonly TrackIn[] };

// ---------------------------------------------------------------------------
// Small vector/quaternion helpers (matrix-free; validated by a bind-pose FK
// self-check against the deriver's bindFrame before any clip is trusted).
// ---------------------------------------------------------------------------

export const add3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale3 = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot3 = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
export const norm3 = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const unit3 = (a: Vec3): Vec3 => { const n = norm3(a) || 1; return { x: a.x / n, y: a.y / n, z: a.z / n }; };
export const dist3 = (a: Vec3, b: Vec3): number => norm3(sub3(a, b));
export const qMul = (a: Quat, b: Quat): Quat => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});
export const qNorm = (q: Quat): Quat => {
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  let r = { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
  if (r.w < 0) r = { x: -r.x, y: -r.y, z: -r.z, w: -r.w };
  return r;
};
export const qRotate = (q: Quat, v: Vec3): Vec3 => {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
};
export const angleBetweenQuats = (a: Quat, b: Quat): number => {
  const qa = qNorm(a); const qb = qNorm(b);
  return 2 * Math.acos(Math.min(1, Math.abs(qa.x * qb.x + qa.y * qb.y + qa.z * qb.z + qa.w * qb.w)));
};
export function slerp(q0: Quat, q1in: Quat, t: number): Quat {
  let q1 = q1in;
  const dot = q0.x * q1.x + q0.y * q1.y + q0.z * q1.z + q0.w * q1.w;
  if (dot < 0) { q1 = { x: -q1.x, y: -q1.y, z: -q1.z, w: -q1.w }; }
  const d = Math.abs(dot);
  if (d > 0.9995) {
    const r = { x: q0.x + t * (q1.x - q0.x), y: q0.y + t * (q1.y - q0.y), z: q0.z + t * (q1.z - q0.z), w: q0.w + t * (q1.w - q0.w) };
    const n = Math.hypot(r.x, r.y, r.z, r.w) || 1;
    return { x: r.x / n, y: r.y / n, z: r.z / n, w: r.w / n };
  }
  const th = Math.acos(Math.min(1, d));
  const s = Math.sin(th);
  const a = Math.sin((1 - t) * th) / s;
  const b = Math.sin(t * th) / s;
  return { x: a * q0.x + b * q1.x, y: a * q0.y + b * q1.y, z: a * q0.z + b * q1.z, w: a * q0.w + b * q1.w };
}
export const toTuple = (q: Quat): [number, number, number, number] => [q.x, q.y, q.z, q.w];
export const fromTuple = (v: readonly number[]): Quat => qNorm({ x: v[0] ?? 0, y: v[1] ?? 0, z: v[2] ?? 0, w: v[3] ?? 1 });

// Column-major 4x4 helpers for skinning (bind joint matrices from node hierarchy).
export type Mat4 = number[];
export const matIdentity = (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function matMul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let s = 0;
      for (let k = 0; k < 4; k += 1) s += a[k * 4 + row]! * b[col * 4 + k]!;
      out[col * 4 + row] = s;
    }
  }
  return out;
}
export function matFromQuatTrans(q: Quat, t: Vec3): Mat4 {
  const { x, y, z, w } = qNorm(q);
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    t.x, t.y, t.z, 1,
  ];
}
export const applyMat = (m: Mat4, v: Vec3): Vec3 => ({
  x: m[0]! * v.x + m[4]! * v.y + m[8]! * v.z + m[12]!,
  y: m[1]! * v.x + m[5]! * v.y + m[9]! * v.z + m[13]!,
  z: m[2]! * v.x + m[6]! * v.y + m[10]! * v.z + m[14]!,
});


export function fkPositions(
  joints: readonly ProfileJoint[],
  emitted: ReadonlyMap<string, Quat>,
  boneNames: readonly string[],
): Map<string, Vec3> {
  const byName = new Map(joints.map((j) => [j.boneName, j] as const));
  const out = new Map<string, Vec3>();
  for (const bone of boneNames) {
    const chain: ProfileJoint[] = [];
    let cur = byName.get(bone);
    while (cur) { chain.unshift(cur); cur = cur.parentBoneName !== undefined ? byName.get(cur.parentBoneName) : undefined; }
    let wp: Vec3 = { x: 0, y: 0, z: 0 };
    let wq: Quat = { x: 0, y: 0, z: 0, w: 1 };
    for (const j of chain) {
      const off = qRotate(wq, j.bindLocalPosition as Vec3);
      wp = add3(wp, off);
      wq = qNorm(qMul(wq, (emitted.get(j.boneName) ?? j.bindLocalQuaternion) as Quat));
    }
    out.set(bone, wp);
  }
  return out;
}

export function emittedAt(tracks: readonly TrackIn[], frameIndex: number): Map<string, Quat> {
  const m = new Map<string, Quat>();
  for (const t of tracks) {
    const v = t.values[Math.min(frameIndex, t.values.length - 1)]!;
    m.set(t.boneName, fromTuple(v));
  }
  return m;
}

export function trackValueAt(track: TrackIn, time: number): Quat {
  const times = track.times;
  if (time <= times[0]!) return fromTuple(track.values[0]!);
  if (time >= times[times.length - 1]!) return fromTuple(track.values[track.values.length - 1]!);
  let k = 0;
  while (k + 1 < times.length && times[k + 1]! < time) k += 1;
  const span = times[k + 1]! - times[k]!;
  const local = span > 0 ? (time - times[k]!) / span : 0;
  return slerp(fromTuple(track.values[k]!), fromTuple(track.values[k + 1]!), Math.min(1, Math.max(0, local)));
}
