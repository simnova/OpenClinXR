import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Bones and body under every garment of a shipped humanoid GLB.
 *
 * Ports checks (a), rest-(c), (d) and (e) of
 * tools/openclinxr/asset-pipeline/makeclothes/cast_bind_check.py to TypeScript
 * so CI (no Python, no MPFB data) guards them on every shipped humanoid.
 *
 * (a) skin: every garment is skinned to the body's skin and its node sits at
 *     the body node's world transform; each inverse bind is the inverse of its
 *     joint's rest world matrix (a stage that moves a joint without its
 *     inverse bind fails A2 here).
 * (c) rest: linear-blend skinning at rest is identity on every garment vertex
 *     (drift over 0.1 mm fails C1).
 * (d) weights: every garment vertex's significant joints (normalised weight >
 *     0.05) are carried (weight > 0.01) by at least one of the 64 nearest body
 *     vertices (bind positions).
 */
const HERE = fileURLToPath(new URL(".", import.meta.url));
const DIR = process.env["OPENCLINXR_CAST_DIR"] ?? join(HERE, "../../../../apps/ui-xr/public/generated-humanoids");
const MOTION_BIND = join(HERE, "../../../../apps/ui-xr/public/xr-assets/humanoids/candidates/mpfb-peds-parent-aisha.motion-bind.glb");

const SKIP = ["hair", "eye", "teeth", "tongue", "brow", "lash", "_body", "declared"];
const NEAR_K = 64;
const IBM_TOL = 1e-3; // m; float32 round-trip of a 4x4 is ~1e-6
const REST_TOL = 1e-4; // m; 0.1 mm
const NODE_TOL = 1e-6;

// MPFB default rig names (rigs/standard/rig.default.json keys); CI has no MPFB.
const RIG = [
  "breast.L", "breast.R", "clavicle.L", "clavicle.R", "eye.L", "eye.R",
  "finger1-1.L", "finger1-1.R", "finger1-2.L", "finger1-2.R", "finger1-3.L", "finger1-3.R",
  "finger2-1.L", "finger2-1.R", "finger2-2.L", "finger2-2.R", "finger2-3.L", "finger2-3.R",
  "finger3-1.L", "finger3-1.R", "finger3-2.L", "finger3-2.R", "finger3-3.L", "finger3-3.R",
  "finger4-1.L", "finger4-1.R", "finger4-2.L", "finger4-2.R", "finger4-3.L", "finger4-3.R",
  "finger5-1.L", "finger5-1.R", "finger5-2.L", "finger5-2.R", "finger5-3.L", "finger5-3.R",
  "foot.L", "foot.R", "head", "jaw",
  "levator02.L", "levator02.R", "levator03.L", "levator03.R", "levator04.L", "levator04.R",
  "levator05.L", "levator05.R", "levator06.L", "levator06.R",
  "lowerarm01.L", "lowerarm01.R", "lowerarm02.L", "lowerarm02.R",
  "lowerleg01.L", "lowerleg01.R", "lowerleg02.L", "lowerleg02.R",
  "metacarpal1.L", "metacarpal1.R", "metacarpal2.L", "metacarpal2.R",
  "metacarpal3.L", "metacarpal3.R", "metacarpal4.L", "metacarpal4.R",
  "neck01", "neck02", "neck03",
  "oculi01.L", "oculi01.R", "oculi02.L", "oculi02.R",
  "orbicularis03.L", "orbicularis03.R", "orbicularis04.L", "orbicularis04.R",
  "oris01", "oris02", "oris03.L", "oris03.R", "oris04.L", "oris04.R",
  "oris05", "oris06", "oris06.L", "oris06.R", "oris07.L", "oris07.R",
  "pelvis.L", "pelvis.R",
  "risorius02.L", "risorius02.R", "risorius03.L", "risorius03.R",
  "root", "shoulder01.L", "shoulder01.R",
  "special01", "special03", "special04",
  "special05.L", "special05.R", "special06.L", "special06.R",
  "spine01", "spine02", "spine03", "spine04", "spine05",
  "temporalis01.L", "temporalis01.R", "temporalis02.L", "temporalis02.R",
  "toe1-1.L", "toe1-1.R", "toe1-2.L", "toe1-2.R",
  "toe2-1.L", "toe2-1.R", "toe2-2.L", "toe2-2.R", "toe2-3.L", "toe2-3.R",
  "toe3-1.L", "toe3-1.R", "toe3-2.L", "toe3-2.R", "toe3-3.L", "toe3-3.R",
  "toe4-1.L", "toe4-1.R", "toe4-2.L", "toe4-2.R", "toe4-3.L", "toe4-3.R",
  "toe5-1.L", "toe5-1.R", "toe5-2.L", "toe5-2.R", "toe5-3.L", "toe5-3.R",
  "tongue00", "tongue01", "tongue02", "tongue03", "tongue04",
  "tongue05.L", "tongue05.R", "tongue06.L", "tongue06.R", "tongue07.L", "tongue07.R",
  "upperarm01.L", "upperarm01.R", "upperarm02.L", "upperarm02.R",
  "upperleg01.L", "upperleg01.R", "upperleg02.L", "upperleg02.R",
  "wrist.L", "wrist.R",
];
const RIG_SET = new Set(RIG);

type Accessor = { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string };
type Primitive = { attributes: Record<string, number>; indices?: number; material?: number };
type Gltf = {
  accessors: Accessor[];
  bufferViews: Array<{ byteOffset?: number; byteStride?: number }>;
  meshes: Array<{ name: string; primitives: Primitive[] }>;
  nodes: Array<{ name?: string; mesh?: number; skin?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }>;
  skins: Array<{ joints: number[]; inverseBindMatrices: number }>;
};
type Vec = [number, number, number];
type Mat = number[]; // 16 numbers, row-major

function load(path: string) {
  const bytes = readFileSync(path);
  const size = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + size)) as Gltf;
  const rows = (index: number): number[][] => {
    const a = gltf.accessors[index] as Accessor;
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type] ?? 1;
    const view = gltf.bufferViews[a.bufferView];
    const item = a.componentType === 5121 || a.componentType === 5120 ? 1 : a.componentType === 5123 || a.componentType === 5122 ? 2 : 4;
    const start = 28 + size + (view?.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const stride = view?.byteStride ?? item * width;
    const read = (at: number): number => {
      if (a.componentType === 5126) return bytes.readFloatLE(at);
      if (a.componentType === 5125) return bytes.readUInt32LE(at);
      if (a.componentType === 5120) return bytes.readInt8(at);
      if (a.componentType === 5122) return bytes.readInt16LE(at);
      return item === 1 ? bytes.readUInt8(at) : item === 2 ? bytes.readUInt16LE(at) : bytes.readUInt32LE(at);
    };
    return Array.from({ length: a.count }, (_row, r) => Array.from({ length: width }, (_col, c) => read(start + r * stride + c * item)));
  };
  return { gltf, rows };
}

function mul(a: Mat, b: Mat): Mat {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4]! * b[c]! + a[r * 4 + 1]! * b[4 + c]! + a[r * 4 + 2]! * b[8 + c]! + a[r * 4 + 3]! * b[12 + c]!;
  return o as Mat;
}

/** Node local matrix, row-major (glTF `matrix` is column-major; TRS mirrors cast_bind_check.py). */
function localOf(n: Gltf["nodes"][number]): Mat {
  if (n.matrix) {
    const raw = n.matrix;
    return Array.from({ length: 16 }, (_, i) => raw[Math.floor(i / 4) + (i % 4) * 4]!) as Mat;
  }
  const t = n.translation ?? [0, 0, 0];
  const [x, y, z, w] = (n.rotation ?? [0, 0, 0, 1]) as [number, number, number, number];
  const s = n.scale ?? [1, 1, 1];
  const r = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  return [
    r[0]![0]! * s[0]!, r[0]![1]! * s[1]!, r[0]![2]! * s[2]!, t[0]!,
    r[1]![0]! * s[0]!, r[1]![1]! * s[1]!, r[1]![2]! * s[2]!, t[1]!,
    r[2]![0]! * s[0]!, r[2]![1]! * s[1]!, r[2]![2]! * s[2]!, t[2]!,
    0, 0, 0, 1,
  ] as Mat;
}

/** Column-major MAT4 file order -> row-major math. */
function ibmOf(raw: number[]): Mat {
  return Array.from({ length: 16 }, (_, i) => raw[Math.floor(i / 4) + (i % 4) * 4]!) as Mat;
}

type Parsed = {
  gltf: Gltf;
  bodyNode: number;
  bodySkin: number;
  joints: number[];
  names: string[];
  ibm: Mat[];
  rest: Mat[];
  worlds: Mat[];
  bodyPos: Vec[];
  bodyTris: number[];
  bodyJoints: number[][];
  bodyWeights: number[][];
  garments: Array<{ mesh: string; pos: Vec[]; joints: number[][]; weights: number[][] }>;
  used: Set<number>;
};

const cache = new Map<string, Parsed>();

function parsed(path: string): Parsed {
  const hit = cache.get(path);
  if (hit) return hit;
  const { gltf, rows } = load(path);
  const locals = gltf.nodes.map(localOf);
  const parent = new Map<number, number>();
  gltf.nodes.forEach((n, i) => { for (const c of n.children ?? []) parent.set(c, i); });
  const worlds: Mat[] = new Array(gltf.nodes.length);
  const world = (i: number): Mat => {
    if (!worlds[i]) worlds[i] = parent.has(i) ? mul(world(parent.get(i)!), locals[i]!) : locals[i]!;
    return worlds[i]!;
  };
  for (let i = 0; i < gltf.nodes.length; i++) world(i);
  const bodyNode = gltf.nodes.findIndex((n) => n.mesh !== undefined && (gltf.meshes[n.mesh]?.name ?? "").endsWith("_body"));
  if (bodyNode < 0) throw new Error("no *_body mesh node");
  const bodySkin = gltf.nodes[bodyNode]?.skin as number;
  const skin = gltf.skins[bodySkin]!;
  const joints = skin.joints;
  const names = joints.map((j) => gltf.nodes[j]?.name ?? "");
  const ibm = rows(skin.inverseBindMatrices).map(ibmOf);
  const rest = joints.map((j, k) => mul(worlds[j]!, ibm[k]!));
  const used = new Set<number>();
  const take = (meshIdx: number): { pos: Vec[]; indices: number[]; joints: number[][]; weights: number[][] } => {
    const pos: Vec[] = [];
    const indices: number[] = [];
    const jj: number[][] = [];
    const ww: number[][] = [];
    for (const p of gltf.meshes[meshIdx]?.primitives ?? []) {
      const offset = pos.length;
      const count = gltf.accessors[p.attributes["POSITION"] as number]?.count ?? 0;
      pos.push(...(rows(p.attributes["POSITION"] as number) as Vec[]));
      if (p.indices !== undefined) {
        for (const row of rows(p.indices)) for (const v of row) indices.push(offset + Math.floor(v));
      } else {
        for (let i = 0; i + 2 < count; i += 3) indices.push(offset + i, offset + i + 1, offset + i + 2);
      }
      const j = p.attributes["JOINTS_0"] !== undefined ? rows(p.attributes["JOINTS_0"]) : [];
      const w = p.attributes["WEIGHTS_0"] !== undefined ? rows(p.attributes["WEIGHTS_0"]) : [];
      for (let i = 0; i < count; i++) {
        jj.push((j[i] ?? [0, 0, 0, 0]).map(Math.floor));
        ww.push(w[i] ?? [0, 0, 0, 0]);
      }
    }
    return { pos, indices, joints: jj, weights: ww };
  };
  const body = take(gltf.nodes[bodyNode]?.mesh as number);
  for (const n of gltf.nodes) {
    if (n.mesh === undefined || n.skin === undefined) continue;
    for (const p of gltf.meshes[n.mesh]?.primitives ?? []) {
      if (p.attributes["JOINTS_0"] === undefined || p.attributes["WEIGHTS_0"] === undefined) continue;
      const j = rows(p.attributes["JOINTS_0"]);
      const w = rows(p.attributes["WEIGHTS_0"]);
      j.forEach((jj, i) => jj.forEach((v, s) => { if ((w[i]?.[s] as number) > 0) used.add(Math.floor(v)); }));
    }
  }
  const garments: Parsed["garments"] = [];
  gltf.nodes.forEach((n) => {
    if (n.mesh === undefined || n.skin === undefined) return;
    const mesh = gltf.meshes[n.mesh]?.name ?? "";
    if (SKIP.some((s) => mesh.toLowerCase().includes(s))) return;
    const g = take(n.mesh);
    garments.push({ mesh, ...g });
  });
  const out: Parsed = {
    gltf, bodyNode, bodySkin, joints, names, ibm, rest, worlds,
    bodyPos: body.pos, bodyTris: body.indices, bodyJoints: body.joints, bodyWeights: body.weights,
    garments, used,
  };
  cache.set(path, out);
  return out;
}

/** Exact 64-nearest over body bind positions, ordered like a stable brute-force distance sort. */
function makeNear(bodyPos: Vec[]) {
  const n = bodyPos.length;
  const flat = new Float64Array(n * 3);
  bodyPos.forEach((p, i) => {
    flat[i * 3] = p[0];
    flat[i * 3 + 1] = p[1];
    flat[i * 3 + 2] = p[2];
  });
  const left = new Int32Array(n).fill(-1);
  const right = new Int32Array(n).fill(-1);
  const lower = new Float64Array(n * 3);
  const upper = new Float64Array(n * 3);
  const build = (indices: number[], depth: number): number => {
    if (!indices.length) return -1;
    const axis = depth % 3;
    indices.sort((a, b) => flat[a * 3 + axis]! - flat[b * 3 + axis]! || a - b);
    const mid = indices.length >> 1;
    const at = indices[mid]!;
    left[at] = build(indices.slice(0, mid), depth + 1);
    right[at] = build(indices.slice(mid + 1), depth + 1);
    for (let a = 0; a < 3; a++) {
      let lo = flat[at * 3 + a]!;
      let hi = lo;
      for (const child of [left[at]!, right[at]!]) {
        if (child < 0) continue;
        lo = Math.min(lo, lower[child * 3 + a]!);
        hi = Math.max(hi, upper[child * 3 + a]!);
      }
      lower[at * 3 + a] = lo;
      upper[at * 3 + a] = hi;
    }
    return at;
  };
  const root = build(Array.from({ length: n }, (_value, i) => i), 0);
  const dist2 = (i: number, x: number, y: number, z: number): number => {
    const dx = flat[i * 3]! - x;
    const dy = flat[i * 3 + 1]! - y;
    const dz = flat[i * 3 + 2]! - z;
    return dx * dx + dy * dy + dz * dz;
  };
  const heapIndex = new Int32Array(NEAR_K);
  const heapDistance = new Float64Array(NEAR_K);
  const worse = (aDistance: number, aIndex: number, bDistance: number, bIndex: number): boolean =>
    aDistance > bDistance || (aDistance === bDistance && aIndex > bIndex);
  return (g: Vec): number[] => {
    const x = g[0];
    const y = g[1];
    const z = g[2];
    let heapSize = 0;
    const offer = (index: number, distance: number): void => {
      if (heapSize < NEAR_K) {
        let at = heapSize++;
        while (at > 0) {
          const parent = (at - 1) >> 1;
          if (!worse(distance, index, heapDistance[parent]!, heapIndex[parent]!)) break;
          heapDistance[at] = heapDistance[parent]!;
          heapIndex[at] = heapIndex[parent]!;
          at = parent;
        }
        heapDistance[at] = distance;
        heapIndex[at] = index;
        return;
      }
      if (!worse(heapDistance[0]!, heapIndex[0]!, distance, index)) return;
      let at = 0;
      while (true) {
        const child = at * 2 + 1;
        if (child >= heapSize) break;
        const other = child + 1;
        const next = other < heapSize && worse(heapDistance[other]!, heapIndex[other]!, heapDistance[child]!, heapIndex[child]!) ? other : child;
        if (!worse(heapDistance[next]!, heapIndex[next]!, distance, index)) break;
        heapDistance[at] = heapDistance[next]!;
        heapIndex[at] = heapIndex[next]!;
        at = next;
      }
      heapDistance[at] = distance;
      heapIndex[at] = index;
    };
    const boxDistance = (at: number): number => {
      if (at < 0) return Number.POSITIVE_INFINITY;
      let sum = 0;
      for (let axis = 0; axis < 3; axis++) {
        const value = g[axis]!;
        const lo = lower[at * 3 + axis]!;
        const hi = upper[at * 3 + axis]!;
        const delta = value < lo ? lo - value : value > hi ? value - hi : 0;
        sum += delta * delta;
      }
      return sum;
    };
    const visit = (at: number): void => {
      if (at < 0) return;
      offer(at, dist2(at, x, y, z));
      const leftAt = left[at]!;
      const rightAt = right[at]!;
      const leftDistance = boxDistance(leftAt);
      const rightDistance = boxDistance(rightAt);
      const first = leftDistance <= rightDistance ? leftAt : rightAt;
      const second = leftDistance <= rightDistance ? rightAt : leftAt;
      const firstDistance = Math.min(leftDistance, rightDistance);
      const secondDistance = Math.max(leftDistance, rightDistance);
      if (heapSize < NEAR_K || firstDistance <= heapDistance[0]!) visit(first);
      if (heapSize < NEAR_K || secondDistance <= heapDistance[0]!) visit(second);
    };
    visit(root);
    return Array.from(heapIndex.slice(0, heapSize)).sort((a, b) => dist2(a, x, y, z) - dist2(b, x, y, z) || a - b);
  };
}

/** Exact closest-point distance from p to triangle abc (Ericson's algorithm). */
function pointTriangleDistance(p: Vec, a: Vec, b: Vec, c: Vec): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as Vec;
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as Vec;
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]] as Vec;
  const d1 = ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2];
  const d2 = ac[0] * ap[0] + ac[1] * ap[1] + ac[2] * ap[2];
  let q: Vec;
  if (d1 <= 0 && d2 <= 0) {
    q = a;
  } else {
    const bp = [p[0] - b[0], p[1] - b[1], p[2] - b[2]] as Vec;
    const d3 = ab[0] * bp[0] + ab[1] * bp[1] + ab[2] * bp[2];
    const d4 = ac[0] * bp[0] + ac[1] * bp[1] + ac[2] * bp[2];
    if (d3 >= 0 && d4 <= d3) {
      q = b;
    } else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        q = [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]];
      } else {
        const cp = [p[0] - c[0], p[1] - c[1], p[2] - c[2]] as Vec;
        const d5 = ab[0] * cp[0] + ab[1] * cp[1] + ab[2] * cp[2];
        const d6 = ac[0] * cp[0] + ac[1] * cp[1] + ac[2] * cp[2];
        if (d6 >= 0 && d5 <= d6) {
          q = c;
        } else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            q = [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]];
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
              q = [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])];
            } else {
              const denom = 1 / (va + vb + vc);
              const v = vb * denom;
              const w = vc * denom;
              q = [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
            }
          }
        }
      }
    }
  }
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/**
 * Exact distance to a triangle surface (metres), J1-5: the same measure as
 * cast_bind_check.py (e) `closest_dist`, not distance to the nearest vertex.
 * A BVH over triangle AABBs prunes branches that cannot beat the best hit.
 */
function makeSurfaceDistance(tris: Vec[][]): (p: Vec) => number {
  const n = tris.length;
  const flat = new Float64Array(n * 9);
  tris.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      flat[i * 9 + k * 3] = t[k]![0];
      flat[i * 9 + k * 3 + 1] = t[k]![1];
      flat[i * 9 + k * 3 + 2] = t[k]![2];
    }
  });
  const order = Array.from({ length: n }, (_v, i) => i);
  type Node = { left: number; right: number; start: number; count: number; min: Vec; max: Vec };
  const nodes: Node[] = [];
  const centroid = (i: number, axis: number): number =>
    (flat[i * 9 + axis]! + flat[i * 9 + 3 + axis]! + flat[i * 9 + 6 + axis]!) / 3;
  const build = (start: number, count: number, depth: number): number => {
    const min: Vec = [Infinity, Infinity, Infinity];
    const max: Vec = [-Infinity, -Infinity, -Infinity];
    for (let s = start; s < start + count; s++) {
      const i = order[s]!;
      for (let k = 0; k < 9; k++) {
        const axis = k % 3;
        const v = flat[i * 9 + k]!;
        if (v < min[axis]!) min[axis] = v;
        if (v > max[axis]!) max[axis] = v;
      }
    }
    const at = nodes.length;
    nodes.push({ left: -1, right: -1, start, count, min, max });
    if (count <= 8) return at;
    const axis = depth % 3;
    const mid = start + (count >> 1);
    const slice = order.slice(start, start + count).sort((x, y) => centroid(x, axis) - centroid(y, axis) || x - y);
    order.splice(start, count, ...slice);
    nodes[at]!.left = build(start, mid - start, depth + 1);
    nodes[at]!.right = build(mid, start + count - mid, depth + 1);
    nodes[at]!.count = 0;
    return at;
  };
  if (n > 0) build(0, n, 0);
  const boxDist2 = (node: Node, p: Vec): number => {
    let sum = 0;
    for (let axis = 0; axis < 3; axis++) {
      const delta = p[axis]! < node.min[axis]! ? node.min[axis]! - p[axis]! : p[axis]! > node.max[axis]! ? p[axis]! - node.max[axis]! : 0;
      sum += delta * delta;
    }
    return sum;
  };
  return (p: Vec): number => {
    let best2 = Infinity;
    const stack = nodes.length ? [0] : [];
    while (stack.length) {
      const at = stack.pop()!;
      const node = nodes[at]!;
      if (boxDist2(node, p) >= best2) continue;
      if (node.left < 0) {
        for (let s = node.start; s < node.start + node.count; s++) {
          const i = order[s]!;
          const o = i * 9;
          const d = pointTriangleDistance(
            p,
            [flat[o]!, flat[o + 1]!, flat[o + 2]!],
            [flat[o + 3]!, flat[o + 4]!, flat[o + 5]!],
            [flat[o + 6]!, flat[o + 7]!, flat[o + 8]!],
          );
          if (d * d < best2) best2 = d * d;
        }
      } else {
        stack.push(node.left, node.right);
      }
    }
    return Math.sqrt(best2);
  };
}

const files = [
  ...readdirSync(DIR).filter((f) => /^mpfb-.*\.glb$/.test(f)).map((f) => join(DIR, f)),
  ...(existsSync(MOTION_BIND) && !process.env["OPENCLINXR_CAST_DIR"] ? [MOTION_BIND] : []),
];

describe("cast bones bind the body", () => {
  it("E1 surface distance measures to the triangle, not the nearest vertex", () => {
    // J1-5 (reviews/G2): cast_bind_check.py (e) measures garment vertices to
    // the body SURFACE. A point 2 mm off the middle of a large triangle and
    // ~50 mm from the nearest corner must read 2 mm, not ~50 mm.
    const tri = [[-0.05, 0, 0], [0.05, 0, 0], [0, 0.08, 0]] as Vec[];
    const surface = makeSurfaceDistance([tri]);
    expect(surface([0, 0.02, 0.002])).toBeCloseTo(0.002, 6);
    expect(surface([0, 0.02, 0.05])).toBeCloseTo(0.05, 6);
    // a point past an edge measures to that edge's closest point (here the
    // corner itself, since the projection falls outside the segment)
    expect(surface([0.09, 0.01, 0])).toBeCloseTo(Math.hypot(0.04, 0.01), 6);
  });

  it("D1 nearest-body search matches brute-force results and tie order", () => {
    const points = [
      ...Array.from({ length: NEAR_K + 1 }, () => [0, 0, 0] as Vec),
      ...Array.from({ length: 75 }, (_value, i) => [(i % 5) / 10, (Math.floor(i / 5) % 5) / 10, Math.floor(i / 25) / 10] as Vec),
    ];
    const near = makeNear(points);
    const brute = (query: Vec): number[] => points
      .map((point, index) => ({
        index,
        distance: (point[0] - query[0]) ** 2 + (point[1] - query[1]) ** 2 + (point[2] - query[2]) ** 2,
      }))
      .sort((a, b) => a.distance - b.distance || a.index - b.index)
      .slice(0, NEAR_K)
      .map(({ index }) => index);
    for (const query of [[0, 0, 0], [0.19, 0.23, 0.11], [0.6, -0.2, 0.4]] as Vec[]) {
      expect(near(query)).toEqual(brute(query));
    }
  });

  for (const file of files) {
    const base = file.split("/").pop() as string;

    it(`A1 ${base} garments share the body skin and node transform`, () => {
      const p = parsed(file);
      const bad: string[] = [];
      p.gltf.nodes.forEach((n, i) => {
        if (n.mesh === undefined) return;
        const hasJoints = (p.gltf.meshes[n.mesh]?.primitives ?? []).some((pr) => pr.attributes["JOINTS_0"] !== undefined);
        if (!hasJoints) return;
        if (n.skin !== p.bodySkin) bad.push(`${p.gltf.meshes[n.mesh]?.name}: other skin`);
        const d = Math.max(...p.worlds[i]!.map((v, k) => Math.abs((v as number) - ((p.worlds[p.bodyNode] as number[])[k] as number))));
        if (d > NODE_TOL) bad.push(`${p.gltf.meshes[n.mesh]?.name}: node transform differs from body`);
      });
      expect(bad, bad.join("; ")).toEqual([]);
    });

    it(`A2 ${base} inverse binds invert the rest joint worlds`, () => {
      const p = parsed(file);
      let worst = 0;
      const bad: string[] = [];
      p.joints.forEach((j, k) => {
        const e = mul(p.ibm[k]!, p.worlds[j]!);
        const err = Math.max(...e.slice(0, 12).map((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0))));
        worst = Math.max(worst, err);
        if (err > IBM_TOL) bad.push(p.names[k]!);
      });
      expect(bad, `${bad.slice(0, 8).join(", ")} max ${(worst * 1000).toFixed(1)} mm`).toEqual([]);
    });

    it(`A3 ${base} joints are MPFB default rig joints`, () => {
      const p = parsed(file);
      const extra = [...new Set(p.names)].filter((n) => !RIG_SET.has(n));
      const excused = extra.filter((n) => n === "neutral_bone" && !p.used.has(p.names.indexOf(n)));
      const fail = extra.filter((n) => !excused.includes(n));
      expect(fail, `joints outside MPFB's default rig ${fail.slice(0, 5).join(", ")}`).toEqual([]);
    });

    it(`C1 ${base} rest skinning leaves garments in place`, () => {
      const p = parsed(file);
      let worst = 0;
      let where = "";
      for (const g of p.garments) {
        g.pos.forEach((v, i) => {
          const w = g.weights[i]!;
          const s = w[0]! + w[1]! + w[2]! + w[3]!;
          const n = Math.max(s, 1e-12);
          let x = 0;
          let y = 0;
          let z = 0;
          for (let s2 = 0; s2 < 4; s2++) {
            const m = p.rest[g.joints[i]![s2]!]!;
            const a = (w[s2] as number) / n;
            x += a * (m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2] + m[3]!);
            y += a * (m[4]! * v[0] + m[5]! * v[1] + m[6]! * v[2] + m[7]!);
            z += a * (m[8]! * v[0] + m[9]! * v[1] + m[10]! * v[2] + m[11]!);
          }
          const d = Math.max(Math.abs(x - v[0]), Math.abs(y - v[1]), Math.abs(z - v[2]));
          if (d > worst) {
            worst = d;
            where = `${g.mesh} vertex ${i}`;
          }
        });
      }
      expect(worst, `rest skinning moves ${where} ${(worst * 1000).toFixed(1)} mm`).toBeLessThanOrEqual(REST_TOL);
    });

    it(`D1 ${base} garment weights ride bones nearby body vertices carry`, () => {
      const p = parsed(file);
      // Weld body vertices split at UV seams (position to 1 µm, as cast_bind_check.py does): one surface point, the
      // union of the bones its copies carry. Unwelded, seam copies crowd the 64 nearest and push real neighbours out.
      const welded = new Map<string, { pos: (typeof p.bodyPos)[number]; carry: Set<number> }>();
      p.bodyPos.forEach((v, i) => {
        const k = [0, 1, 2].map((a) => Math.round((v[a] as number) * 1e6)).join();
        const at = welded.get(k) ?? { pos: v, carry: new Set<number>() };
        welded.set(k, at);
        const w = p.bodyWeights[i]!;
        const n = Math.max(w[0]! + w[1]! + w[2]! + w[3]!, 1e-12);
        for (let s2 = 0; s2 < 4; s2++) if ((w[s2] as number) / n > 0.01) at.carry.add(Math.floor(p.bodyJoints[i]![s2]!));
      });
      const points = [...welded.values()];
      const near = makeNear(points.map((x) => x.pos));
      const bodyCarry: number[][] = points.map((x) => [...x.carry]);
      let far = 0;
      const examples: string[] = [];
      for (const g of p.garments) {
        g.pos.forEach((v, i) => {
          const w = g.weights[i]!;
          const s = w[0]! + w[1]! + w[2]! + w[3]!;
          const n = Math.max(s, 1e-12);
          const sig: number[] = [];
          for (let s2 = 0; s2 < 4; s2++) {
            const j = Math.floor(g.joints[i]![s2]!);
            if ((w[s2] as number) / n > 0.05 && j < p.joints.length) sig.push(j);
          }
          if (!sig.length) return;
          const nb = near(v);
          for (const j of sig) {
            let ok = false;
            for (const b of nb) if (bodyCarry[b]!.includes(j)) {
              ok = true;
              break;
            }
            if (!ok) {
              far++;
              if (examples.length < 5) examples.push(`${g.mesh} vertex ${i} ${p.names[j]}`);
              break;
            }
          }
        });
      }
      expect(far, `${far} verts weighted to a bone no nearby body vertex carries: ${examples.join("; ")}`).toBe(0);
    }, 30000);

    it(`E1 ${base} no garment vertex spikes off the body beyond its segment drape`, () => {
      // G2-4 port of cast_bind_check.py (e): per dominant-joint segment, the
      // farthest garment vertex measured to the body SURFACE (J1-5: the same
      // measure as the Python check, previously nearest welded vertex, which
      // over-read on large triangles) must stay within the segment p95 + 25 mm
      // and 3x p95. Historical reference (cast_bind_check.py spike_segments,
      // the G2 torn sweater measured by the Python check): a cuff vertex
      // past both bounds while (a)-(d) passed. K1 cross-checks this TS
      // surface measure against cast_bind_check.py (e) on one torn GLB and
      // records both outputs in its RESULT.
      const p = parsed(file);
      const tris: Vec[][] = [];
      for (let i = 0; i + 2 < p.bodyTris.length; i += 3) {
        tris.push([p.bodyPos[p.bodyTris[i]!]!, p.bodyPos[p.bodyTris[i + 1]!]!, p.bodyPos[p.bodyTris[i + 2]!]!]);
      }
      const surfaceDist = makeSurfaceDistance(tris);
      const segmentOf = (name: string): string => {
        const low = name.toLowerCase();
        const kind = /upperarm/.test(low)
          ? "upperarm"
          : /lowerarm|wrist|metacarpal|finger|thumb|hand/.test(low)
            ? "forearm"
            : /upperleg/.test(low)
              ? "thigh"
              : /lowerleg|foot|toe/.test(low)
                ? "shin"
                : "torso";
        return kind === "torso" ? "torso" : kind + (name.endsWith("L") ? "L" : name.endsWith("R") ? "R" : "");
      };
      const bySegment = new Map<string, number[]>();
      for (const g of p.garments) {
        g.pos.forEach((v, i) => {
          const w = g.weights[i]!;
          const domSlot = w.indexOf(Math.max(w[0]!, w[1]!, w[2]!, w[3]!));
          const jointName = p.names[Math.floor(g.joints[i]![domSlot]!)] ?? "";
          const seg = `${g.mesh} ${segmentOf(jointName)}`;
          const d = surfaceDist(v) * 1000;
          const list = bySegment.get(seg) ?? [];
          list.push(d);
          bySegment.set(seg, list);
        });
      }
      const bad: string[] = [];
      for (const [seg, ds] of bySegment) {
        if (ds.length < 24) continue;
        const sorted = [...ds].sort((a, b) => a - b);
        const rank = 0.95 * (sorted.length - 1);
        const lo = Math.floor(rank);
        const p95 = sorted[lo]! + (rank - lo) * (sorted[lo + 1]! - sorted[lo]!);
        const max = sorted[sorted.length - 1]!;
        if (max > p95 + 25 && max > 3 * Math.max(p95, 1e-9)) {
          bad.push(`${seg}: max ${max.toFixed(1)} mm vs p95 ${p95.toFixed(1)} mm`);
        }
      }
      expect(bad, `${bad.length} spiked segment(s): ${bad.join("; ")}`).toEqual([]);
    }, 60000);
  }
});
