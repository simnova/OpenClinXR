/**
 * guard-clip-glb.ts — raw GLB access for the guard-clip recipe (split from
 * add-missing-guard-clips.ts; one job: parse, read accessors, skin meshes at bind or posed,
 * and measure points against torso triangles). Refuses container shapes it does not own.
 */

import { add3, applyMat, cross3, dist3, dot3, type Mat4, matFromQuatTrans, matIdentity, matMul, type Quat, qNorm, scale3, sub3, unit3, type Vec3 } from "./guard-clip-geometry.js";

export type GlbNode = { name?: string; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[]; mesh?: number };
export type GlbBuffer = { byteLength: number };
export type GlbBufferView = { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number };
export type GlbAccessor = { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] };
export type GlbSkin = { joints: number[]; inverseBindMatrices: number };
export type GlbMeshPrim = { attributes: Record<string, number>; indices?: number };
export type GlbMesh = { name?: string; primitives: GlbMeshPrim[] };
export type GlbAnimation = {
  name: string;
  channels: { sampler: number; target: { node: number; path: string } }[];
  samplers: { input: number; output: number; interpolation?: string }[];
};
export type GlbJson = {
  nodes: GlbNode[];
  skins: GlbSkin[];
  meshes: GlbMesh[];
  buffers: GlbBuffer[];
  bufferViews: GlbBufferView[];
  accessors: GlbAccessor[];
  animations?: GlbAnimation[];
  scenes?: unknown[];
  scene?: number;
  extensionsUsed?: string[];
  materials?: unknown[];
  [key: string]: unknown;
};

export function parseGlb(bytes: Uint8Array): { json: GlbJson; bin: Uint8Array; binStart: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("add-missing-guard-clips: not a GLB (bad magic)");
  let offset = 12;
  let json: GlbJson | undefined;
  let bin: Uint8Array | undefined;
  let binStart = -1;
  let chunks = 0;
  while (offset + 8 <= bytes.byteLength) {
    const len = view.getUint32(offset, true);
    const kind = view.getUint32(offset + 4, true);
    chunks += 1;
    if (kind === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + len))) as GlbJson;
    } else if (kind === 0x004e4942) {
      bin = bytes.subarray(offset + 8, offset + 8 + len);
      binStart = offset + 8;
    } else {
      throw new Error(`add-missing-guard-clips: unsupported GLB chunk kind 0x${kind.toString(16)} — refusing to rewrite a container shape this tool does not own`);
    }
    offset += 8 + len;
  }
  if (!json || !bin || chunks !== 2) throw new Error("add-missing-guard-clips: expected exactly a JSON and a BIN chunk");
  if (!Array.isArray(json.buffers) || json.buffers.length !== 1) throw new Error("add-missing-guard-clips: expected exactly one buffer");
  return { json, bin, binStart };
}

export function readAccessor(json: GlbJson, bin: Uint8Array, index: number): Float32Array | Uint32Array | Uint16Array | Uint8Array {
  const accessor = json["accessors"][index];
  const bv = json["bufferViews"][accessor["bufferView"]];
  const compSize = { 5126: 4, 5125: 4, 5123: 2, 5121: 1 }[accessor["componentType"] as number];
  if (compSize === undefined) throw new Error(`add-missing-guard-clips: unsupported accessor componentType ${accessor["componentType"]}`);
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[accessor["type"] as string];
  if (n === undefined) throw new Error(`add-missing-guard-clips: unsupported accessor type ${accessor["type"]}`);
  const base = (bv["byteOffset"] ?? 0) + (accessor["byteOffset"] ?? 0);
  const stride: number | undefined = bv["byteStride"];
  const make = (off: number): number => {
    const dv = new DataView(bin.buffer, bin.byteOffset + off, compSize);
    if (accessor["componentType"] === 5126) return dv.getFloat32(0, true);
    if (accessor["componentType"] === 5125) return dv.getUint32(0, true);
    if (accessor["componentType"] === 5123) return dv.getUint16(0, true);
    return dv.getUint8(0);
  };
  if (stride !== undefined && stride !== compSize * n) {
    const out = new Float32Array(accessor["count"] * n);
    for (let i = 0; i < accessor["count"] * n; i += 1) {
      out[i] = make(base + Math.floor(i / n) * stride + (i % n) * compSize);
    }
    return out;
  }
  const dv = new DataView(bin.buffer, bin.byteOffset + base, accessor["count"] * n * compSize);
  if (accessor["componentType"] === 5126) {
    const out = new Float32Array(accessor["count"] * n);
    for (let i = 0; i < out.length; i += 1) out[i] = dv.getFloat32(i * 4, true);
    return out;
  }
  if (accessor["componentType"] === 5125) {
    const out = new Uint32Array(accessor["count"] * n);
    for (let i = 0; i < out.length; i += 1) out[i] = dv.getUint32(i * 4, true);
    return out;
  }
  if (accessor["componentType"] === 5123) {
    const out = new Uint16Array(accessor["count"] * n);
    for (let i = 0; i < out.length; i += 1) out[i] = dv.getUint16(i * 2, true);
    return out;
  }
  const out = new Uint8Array(accessor["count"] * n);
  for (let i = 0; i < out.length; i += 1) out[i] = dv.getUint8(i);
  return out;
}

export const sanitise = (name: string): string => name.replace(/\./gu, "");

/** Node world matrices at bind, or with per-node rotation overrides (quaternions [x,y,z,w]). */
export function nodeWorldMatrices(json: GlbJson, overrides?: ReadonlyMap<number, readonly number[]>): Mat4[] {
  const nodes = json.nodes;
  const parent = new Map<number, number>();
  nodes.forEach((node, i) => (node.children ?? []).forEach((c) => parent.set(c, i)));
  const localOf = (i: number): Mat4 => {
    const node = nodes[i]!;
    if (Array.isArray(node.matrix)) return [...node.matrix];
    const rot = overrides?.get(i) ?? node.rotation ?? [0, 0, 0, 1];
    const t = node.translation ?? [0, 0, 0];
    const s = node.scale ?? [1, 1, 1];
    const base = matFromQuatTrans({ x: rot[0] ?? 0, y: rot[1] ?? 0, z: rot[2] ?? 0, w: rot[3] ?? 1 }, { x: t[0] ?? 0, y: t[1] ?? 0, z: t[2] ?? 0 });
    const scaled = [...base];
    for (let col = 0; col < 3; col += 1) {
      const f = s[col] ?? 1;
      scaled[col * 4] = base[col * 4]! * f;
      scaled[col * 4 + 1] = base[col * 4 + 1]! * f;
      scaled[col * 4 + 2] = base[col * 4 + 2]! * f;
    }
    return scaled;
  };
  const worlds: Mat4[] = new Array(nodes.length);
  const visit = (i: number, parentWorld: Mat4): void => {
    worlds[i] = matMul(parentWorld, localOf(i));
    (nodes[i]!.children ?? []).forEach((c) => visit(c, worlds[i]!));
  };
  nodes.forEach((_, i) => { if (!parent.has(i)) visit(i, matIdentity()); });
  return worlds;
}

export type SkinnedMesh = {
  name: string;
  bindVerts: Vec3[];
  indices: Uint32Array;
  joints: Uint16Array;
  weights: Float32Array;
};

export function skinMeshes(json: GlbJson, bin: Uint8Array, overrides?: ReadonlyMap<number, readonly number[]>): { meshes: Map<number, SkinnedMesh>; jointWorldMats: Mat4[] } {
  const worlds = nodeWorldMatrices(json, overrides);
  const skin = json.skins[0]!;
  const ibmRaw = readAccessor(json, bin, skin.inverseBindMatrices) as Float32Array;
  const jointWorldMats: Mat4[] = skin.joints.map((nodeIdx, k) => {
    const ibm = Array.from(ibmRaw.subarray(k * 16, k * 16 + 16));
    return matMul(worlds[nodeIdx]!, ibm);
  });
  const meshes = new Map<number, SkinnedMesh>();
  (json.meshes ?? []).forEach((mesh, mi) => {
    const prim = mesh.primitives[0];
    if (!prim?.attributes?.POSITION) return;
    const pos = readAccessor(json, bin, prim.attributes["POSITION"]!) as Float32Array;
    const joints = prim.attributes["JOINTS_0"] !== undefined ? (readAccessor(json, bin, prim.attributes["JOINTS_0"]!) as unknown as Uint16Array) : undefined;
    const weights = prim.attributes["WEIGHTS_0"] !== undefined ? (readAccessor(json, bin, prim.attributes["WEIGHTS_0"]!) as Float32Array) : undefined;
    const verts: Vec3[] = [];
    const count = pos.length / 3;
    for (let i = 0; i < count; i += 1) {
      const v: Vec3 = { x: pos[i * 3]!, y: pos[i * 3 + 1]!, z: pos[i * 3 + 2]! };
      if (!joints || !weights) {
        verts.push(v);
        continue;
      }
      let acc: Vec3 = { x: 0, y: 0, z: 0 };
      for (let c = 0; c < 4; c += 1) {
        const jm = jointWorldMats[joints[i * 4 + c]!]!;
        const tv = applyMat(jm, v);
        const w = weights[i * 4 + c]!;
        acc = { x: acc.x + tv.x * w, y: acc.y + tv.y * w, z: acc.z + tv.z * w };
      }
      verts.push(acc);
    }
    if (prim.indices === undefined) throw new Error(`add-missing-guard-clips: mesh "${mesh.name}" primitive is non-indexed — refusing to skin it`);
    const idxRaw = readAccessor(json, bin, prim.indices) as Uint32Array | Uint16Array | Uint8Array;
    const indices = idxRaw instanceof Uint32Array ? idxRaw : Uint32Array.from(idxRaw as ArrayLike<number>);
    meshes.set(mi, { name: String(mesh.name ?? `mesh-${mi}`), bindVerts: verts, indices, joints: joints ?? new Uint16Array(count * 4), weights: weights ?? new Float32Array(count * 4) });
  });
  return { meshes, jointWorldMats };
}

// ---------------------------------------------------------------------------
// Mesh surface helpers (bind pose; torso triangles are static under arm clips).
// ---------------------------------------------------------------------------

export function raycastSurface(
  verts: Vec3[],
  tris: Uint32Array,
  x: number,
  y: number,
  back: boolean,
): { point: Vec3; normal: Vec3 } | null {
  const dir: Vec3 = back ? { x: 0, y: 0, z: 1 } : { x: 0, y: 0, z: -1 };
  const origin: Vec3 = { x, y, z: back ? -10 : 10 };
  let bestT = Infinity;
  let best: { point: Vec3; normal: Vec3 } | null = null;
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const a = verts[tris[t]!]!; const b = verts[tris[t + 1]!]!; const c = verts[tris[t + 2]!]!;
    const e1 = sub3(b, a); const e2 = sub3(c, a);
    const p = cross3(dir, e2);
    const det = dot3(e1, p);
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tv = sub3(origin, a);
    const u = dot3(tv, p) * inv;
    if (u < 0 || u > 1) continue;
    const q = cross3(tv, e1);
    const v = dot3(dir, q) * inv;
    if (v < 0 || u + v > 1) continue;
    const tt = dot3(e2, q) * inv;
    if (tt <= 0 || tt >= bestT) continue;
    bestT = tt;
    let normal = unit3(cross3(e1, e2));
    // Outward = toward the ray origin side.
    if (dot3(normal, scale3(dir, -1)) < 0) normal = scale3(normal, -1);
    best = { point: { x: origin.x + dir.x * tt, y: origin.y + dir.y * tt, z: origin.z + dir.z * tt }, normal };
  }
  return best;
}

export function closestPointOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub3(b, a); const ac = sub3(c, a); const ap = sub3(p, a);
  const d1 = dot3(ab, ap); const d2 = dot3(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub3(p, b); const d3 = dot3(ab, bp); const d4 = dot3(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3 || 1); return add3(a, scale3(ab, v)); }
  const cp = sub3(p, c); const d5 = dot3(ab, cp); const d6 = dot3(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6 || 1); return add3(a, scale3(ac, w)); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6) || 1); return add3(b, scale3(sub3(c, b), w)); }
  const denom = 1 / (va + vb + vc || 1);
  return add3(a, add3(scale3(ab, vb * denom), scale3(ac, vc * denom)));
}

type TorsoGrid = { cell: number; grid: Map<string, number[]> };
const torsoGridCache = new WeakMap<Uint32Array, TorsoGrid>();

function torsoGridFor(verts: Vec3[], tris: Uint32Array): TorsoGrid {
  const cached = torsoGridCache.get(tris);
  if (cached !== undefined) return cached;
  const cell = 0.06;
  const grid = new Map<string, number[]>();
  const keyOf = (v: Vec3): string => `${Math.floor(v.x / cell)},${Math.floor(v.y / cell)},${Math.floor(v.z / cell)}`;
  const triCount = tris.length / 3;
  for (let t = 0; t < triCount; t += 1) {
    const a = verts[tris[t * 3]!]!; const b = verts[tris[t * 3 + 1]!]!; const c = verts[tris[t * 3 + 2]!]!;
    const cen: Vec3 = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3, z: (a.z + b.z + c.z) / 3 };
    const k = keyOf(cen);
    const list = grid.get(k) ?? [];
    list.push(t);
    grid.set(k, list);
  }
  const built = { cell, grid };
  torsoGridCache.set(tris, built);
  return built;
}

/** Signed (negative = inside the torso volume) and unsigned distance of points to torso triangles. */
export function torsoDistances(points: Vec3[], verts: Vec3[], tris: Uint32Array): { signed: number; unsigned: number }[] {
  // Uniform grid over triangle centroids for candidate lookup, cached per torso triangle set
  // (the bind torso is static under arm clips, so the grid is built once per patient).
  const { cell, grid } = torsoGridFor(verts, tris);
  const out: { signed: number; unsigned: number }[] = [];
  for (const p of points) {
    let bestD = Infinity;
    let bestPoint: Vec3 | null = null;
    let bestNormal: Vec3 | null = null;
    const cx = Math.floor(p.x / cell); const cy = Math.floor(p.y / cell); const cz = Math.floor(p.z / cell);
    // Ring 0 is the point's own cell: without it the closest triangle (often the very
    // triangle the point rests on, centroid in the same cell) is never tested and
    // near-surface distances read long by up to a cell.
    for (let ring = 0; ring <= 6; ring += 1) {
      // Earlier rings cover every triangle whose centroid is within (ring-1)*cell of the
      // point's cell; once that exceeds the current best distance plus a cell, no later ring
      // can contain a closer surface point.
      if (bestPoint !== null && (ring - 1) * cell > bestD + cell) break;
      for (let dx = -ring; dx <= ring; dx += 1) {
        for (let dy = -ring; dy <= ring; dy += 1) {
          for (let dz = -ring; dz <= ring; dz += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== ring) continue;
            const list = grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? [];
            for (const t of list) {
              const a = verts[tris[t * 3]!]!; const b = verts[tris[t * 3 + 1]!]!; const c = verts[tris[t * 3 + 2]!]!;
              const cp = closestPointOnTriangle(p, a, b, c);
              const d = dist3(p, cp);
              if (d < bestD) {
                bestD = d;
                bestPoint = cp;
                let n = unit3(cross3(sub3(b, a), sub3(c, a)));
                const axisPoint: Vec3 = { x: 0, y: cp.y, z: 0 };
                if (dot3(n, sub3(cp, axisPoint)) < 0) n = scale3(n, -1);
                bestNormal = n;
              }
            }
          }
        }
      }
    }
    if (bestPoint === null || bestNormal === null) { out.push({ signed: Infinity, unsigned: Infinity }); continue; }
    out.push({ signed: dot3(sub3(p, bestPoint), bestNormal), unsigned: bestD });
  }
  return out;
}

/** Signed distances only, for callers that never read the unsigned reach. */
export function signedDistancesToTorso(points: Vec3[], verts: Vec3[], tris: Uint32Array): number[] {
  return torsoDistances(points, verts, tris).map((d) => d.signed);
}
