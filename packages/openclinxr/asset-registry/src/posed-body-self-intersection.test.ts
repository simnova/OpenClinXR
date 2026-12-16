import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A posed MPFB body does not pass through itself: in bind and in every captured runtime pose
 * (cast-clothes-local-rotations.fixture.json), no skin vertex of one limb segment sits more than
 * MAX_DEPTH_MM inside another segment.
 *
 * Segments are the garment refit's limb groups (garment_refit.py limb_groups): torso, and each
 * upper arm, forearm (with the hand), thigh and shin by side. A vertex is inside when the ray along
 * its posed normal first meets the body leaving it (an exit face) within REACH_M; its depth is the
 * distance to the nearest triangle of any other segment.
 *
 * Measured 2026-12-16 before the fix: hands and forearms 15-58 mm inside the thighs and hips of
 * every standing actor (idle arm hang); the calf 57-63 mm inside the thigh at the 142 deg seated
 * knee (MPFB seated shin tuck 48 deg); a yawed actor's seated thighs splayed 23 deg into the lower
 * belly (57 mm, street man); the torso 13-31 mm inside the lowered upper arm (axilla crease).
 * Cloth cannot sit outside both skins where they overlap: garment_refit.py keeps GAP_M (4 mm) off
 * its own skin, so another segment deeper than that swallows it. Counterweight: bind is 0 mm on
 * every stem, and the supine gown actors 0 mm in every pose.
 */
const HERE = fileURLToPath(new URL(".", import.meta.url));
const DIR = process.env["OPENCLINXR_CAST_DIR"] ?? join(HERE, "../../../../apps/ui-xr/public/generated-humanoids");
const MOTION_BIND = join(HERE, "../../../../apps/ui-xr/public/xr-assets/humanoids/candidates/mpfb-peds-parent-aisha.motion-bind.glb");
const MAX_DEPTH_MM = 4; // garment_refit.py GAP_M
const REACH_M = 0.15;
const OFFSET_M = 0.0003;

type Vec = [number, number, number];
type Mat4 = number[];
type Quat = [number, number, number, number];
type Accessor = { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string };
type Primitive = { attributes: Record<string, number>; indices: number };
type Node = { name: string; mesh?: number; skin?: number; children?: number[]; matrix?: number[]; translation?: Vec; rotation?: Quat; scale?: Vec };
type Gltf = {
  accessors: Accessor[];
  bufferViews: Array<{ byteOffset?: number; byteStride?: number }>;
  meshes: Array<{ name: string; primitives: Primitive[] }>;
  nodes: Node[];
  skins: Array<{ joints: number[]; inverseBindMatrices: number }>;
};
type Fixture = { actors: Record<string, Array<{ scenario: string; sample: number; rotations: Record<string, Quat> }>> };

const FIXTURE = JSON.parse(readFileSync(join(HERE, "cast-clothes-local-rotations.fixture.json"), "utf8")) as Fixture;
const LIMB: Array<[RegExp, string]> = [
  [/upperarm/, "upperarm"], [/lowerarm|wrist|metacarpal|finger|thumb|hand/, "forearm"], [/upperleg/, "thigh"], [/lowerleg|foot|toe/, "shin"],
];

function load(path: string) {
  const bytes = readFileSync(path);
  const size = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + size)) as Gltf;
  const rows = (index: number): number[][] => {
    const a = gltf.accessors[index] as Accessor;
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type] ?? 1;
    const view = gltf.bufferViews[a.bufferView];
    const item = a.componentType === 5121 ? 1 : a.componentType === 5123 ? 2 : 4;
    const start = 28 + size + (view?.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const stride = view?.byteStride ?? item * width;
    const read = (at: number): number => {
      if (a.componentType === 5126) return bytes.readFloatLE(at);
      return item === 1 ? bytes.readUInt8(at) : item === 2 ? bytes.readUInt16LE(at) : bytes.readUInt32LE(at);
    };
    return Array.from({ length: a.count }, (_r, r) => Array.from({ length: width }, (_c, c) => read(start + r * stride + c * item)));
  };
  return { gltf, rows };
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] = (out[c * 4 + r] as number) + (a[k * 4 + r] as number) * (b[c * 4 + k] as number);
  return out;
}

function trs(node: Node, rotation?: Quat): Mat4 {
  if (node.matrix && !rotation) return [...node.matrix];
  const m = node.matrix;
  const t = node.translation ?? (m ? [m[12], m[13], m[14]] as Vec : [0, 0, 0]);
  const s = node.scale ?? (m ? [Math.hypot(m[0] as number, m[1] as number, m[2] as number), Math.hypot(m[4] as number, m[5] as number, m[6] as number), Math.hypot(m[8] as number, m[9] as number, m[10] as number)] as Vec : [1, 1, 1]);
  const [x, y, z, w] = rotation ?? node.rotation ?? [0, 0, 0, 1];
  const x2 = x + x, y2 = y + y, z2 = z + z, xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - yy - zz) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - xx - zz) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - xx - yy) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function skinMatrices(gltf: Gltf, inverse: number[][], joints: number[], rotations: Record<string, Quat>): Mat4[] {
  const parent = new Map<number, number>();
  gltf.nodes.forEach((n, i) => n.children?.forEach((c) => parent.set(c, i)));
  const world: Array<Mat4 | undefined> = [];
  const at = (i: number): Mat4 => {
    if (world[i]) return world[i] as Mat4;
    const node = gltf.nodes[i] as Node;
    const local = trs(node, rotations[node.name.replace(".", "")]);
    world[i] = parent.has(i) ? multiply(at(parent.get(i) as number), local) : local;
    return world[i] as Mat4;
  };
  return joints.map((j, k) => multiply(at(j), inverse[k] as Mat4));
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function closest(p: Vec, a: Vec, b: Vec, c: Vec): number {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const at = (q: Vec) => Math.hypot(...sub(p, q));
  const lerp = (o: Vec, e: Vec, t: number): Vec => [o[0] + e[0] * t, o[1] + e[1] * t, o[2] + e[2] * t];
  if (d1 <= 0 && d2 <= 0) return at(a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(lerp(a, ab, d1 / (d1 - d3)));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(lerp(a, ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return at(lerp(b, sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
  const den = 1 / (va + vb + vc);
  return at(lerp(lerp(a, ab, vb * den), ac, vc * den));
}

type Body = { rest: Vec[]; joints: number[][]; weights: number[][]; tri: Array<[number, number, number]>; label: number[]; triLabel: number[] };

function body(path: string) {
  const { gltf, rows } = load(path);
  const mesh = gltf.meshes.find((m) => m.name.endsWith("_body"));
  if (!mesh) throw new Error(`${path}: no _body mesh`);
  const meshIndex = gltf.meshes.indexOf(mesh);
  const node = gltf.nodes.find((n) => n.mesh === meshIndex) as Node;
  const skin = gltf.skins[node.skin as number] as Gltf["skins"][number];
  const names = skin.joints.map((j) => (gltf.nodes[j] as Node).name.replace(".", ""));
  const group = names.map((n) => {
    const hit = LIMB.find(([re]) => re.test(n.toLowerCase()));
    return hit ? `${hit[1]}${n.endsWith("L") ? "L" : "R"}` : "torso";
  });
  const kinds = [...new Set(group)].sort();
  // weld by position: seams split vertices that must share a normal
  const key = new Map<string, number>();
  const out: Body = { rest: [], joints: [], weights: [], tri: [], label: [], triLabel: [] };
  for (const p of mesh.primitives) {
    const pos = rows(p.attributes["POSITION"] as number) as Vec[];
    const jo = rows(p.attributes["JOINTS_0"] as number), we = rows(p.attributes["WEIGHTS_0"] as number);
    const id = pos.map((q, i) => {
      const k = q.map((v) => v.toFixed(5)).join();
      if (!key.has(k)) {
        key.set(k, out.rest.length);
        out.rest.push(q); out.joints.push(jo[i] as number[]); out.weights.push(we[i] as number[]);
        const sum = new Map<string, number>();
        (jo[i] as number[]).forEach((j, c) => sum.set(group[j] as string, (sum.get(group[j] as string) ?? 0) + ((we[i] as number[])[c] as number)));
        out.label.push(kinds.indexOf([...sum.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? "torso"));
      }
      return key.get(k) as number;
    });
    const index = rows(p.indices).flat();
    for (let i = 0; i < index.length; i += 3) {
      const t: [number, number, number] = [id[index[i] as number] as number, id[index[i + 1] as number] as number, id[index[i + 2] as number] as number];
      if (t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]) out.tri.push(t);
    }
  }
  out.triLabel = out.tri.map((t) => {
    const c = t.map((v) => out.label[v] as number);
    return c[1] === c[2] ? (c[1] as number) : (c[0] as number);
  });
  const inverse = rows(skin.inverseBindMatrices);
  return { gltf, skin, inverse, out };
}

function posed(b: Body, m: Mat4[]): Vec[] {
  return b.rest.map((p, i) => {
    const o: Vec = [0, 0, 0];
    const w = b.weights[i] as number[];
    const total = w.reduce((x, y) => x + y, 0) || 1;
    (b.joints[i] as number[]).forEach((j, k) => {
      const a = m[j] as Mat4, s = (w[k] as number) / total;
      o[0] += s * ((a[0] as number) * p[0] + (a[4] as number) * p[1] + (a[8] as number) * p[2] + (a[12] as number));
      o[1] += s * ((a[1] as number) * p[0] + (a[5] as number) * p[1] + (a[9] as number) * p[2] + (a[13] as number));
      o[2] += s * ((a[2] as number) * p[0] + (a[6] as number) * p[1] + (a[10] as number) * p[2] + (a[14] as number));
    });
    return o;
  });
}

/** Deepest vertex of one segment inside another, in mm, and the segment pair. */
function deepest(b: Body, P: Vec[]): { mm: number; pair: string } {
  const normal: Vec[] = P.map(() => [0, 0, 0]);
  const faceN = b.tri.map(([i, j, k]) => cross(sub(P[j] as Vec, P[i] as Vec), sub(P[k] as Vec, P[i] as Vec)));
  b.tri.forEach((t, f) => t.forEach((v) => { const n = normal[v] as Vec, q = faceN[f] as Vec; n[0] += q[0]; n[1] += q[1]; n[2] += q[2]; }));
  const cell = 0.03;
  const grid = new Map<string, number[]>();
  const k3 = (x: number, y: number, z: number) => `${x},${y},${z}`;
  b.tri.forEach((t, f) => {
    const q = t.map((v) => P[v] as Vec);
    const lo = [0, 1, 2].map((a) => Math.floor(Math.min(...q.map((r) => r[a] as number)) / cell));
    const hi = [0, 1, 2].map((a) => Math.floor(Math.max(...q.map((r) => r[a] as number)) / cell));
    for (let x = lo[0] as number; x <= (hi[0] as number); x++) for (let y = lo[1] as number; y <= (hi[1] as number); y++) for (let z = lo[2] as number; z <= (hi[2] as number); z++) {
      const key = k3(x, y, z); const bucket = grid.get(key); if (bucket) bucket.push(f); else grid.set(key, [f]);
    }
  });
  // Exact voxel walk (Amanatides-Woo) along the ray: sampling the ray at fixed steps skips the
  // cells it only clips at a corner, misses the true first face and reports a far exit face as
  // "inside" (nurse 0.1 vs 35 mm between two poses that differ by a breath).
  const firstFace = (o: Vec, d: Vec): number => {
    let best = REACH_M, face = -1;
    const seen = new Set<number>();
    const c = o.map((v) => Math.floor(v / cell)) as Vec;
    const step = d.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0)) as Vec;
    const tMax = [0, 1, 2].map((a) => (step[a] === 0 ? Infinity : (((c[a] as number) + ((step[a] as number) > 0 ? 1 : 0)) * cell - (o[a] as number)) / (d[a] as number)));
    const tDelta = [0, 1, 2].map((a) => (step[a] === 0 ? Infinity : cell / Math.abs(d[a] as number)));
    let entry = 0;
    while (entry <= best) {
      for (const f of grid.get(k3(c[0], c[1], c[2])) ?? []) {
        if (seen.has(f)) continue;
        seen.add(f);
        const [i, j, k] = b.tri[f] as [number, number, number];
        const a = P[i] as Vec, e1 = sub(P[j] as Vec, a), e2 = sub(P[k] as Vec, a);
        const h = cross(d, e2), det = dot(e1, h);
        if (Math.abs(det) < 1e-14) continue;
        const sv = sub(o, a), u = dot(sv, h) / det;
        if (u < 0 || u > 1) continue;
        const qv = cross(sv, e1), v = dot(d, qv) / det;
        if (v < 0 || u + v > 1) continue;
        const t = dot(e2, qv) / det;
        if (t > 0 && t < best) { best = t; face = f; }
      }
      const axis = (tMax[0] as number) < (tMax[1] as number) ? ((tMax[0] as number) < (tMax[2] as number) ? 0 : 2) : ((tMax[1] as number) < (tMax[2] as number) ? 1 : 2);
      entry = tMax[axis] as number;
      c[axis] = (c[axis] as number) + (step[axis] as number);
      tMax[axis] = (tMax[axis] as number) + (tDelta[axis] as number);
    }
    return face;
  };
  const nearOther = (p: Vec, own: number): number => {
    const [cx, cy, cz] = p.map((v) => Math.floor(v / cell)) as Vec;
    let best = Infinity;
    for (let ring = 0; ring <= 6; ring++) {
      for (let x = cx - ring; x <= cx + ring; x++) for (let y = cy - ring; y <= cy + ring; y++) for (let z = cz - ring; z <= cz + ring; z++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz)) !== ring) continue;
        for (const f of grid.get(k3(x, y, z)) ?? []) {
          if (b.triLabel[f] === own) continue;
          const [i, j, k] = b.tri[f] as [number, number, number];
          best = Math.min(best, closest(p, P[i] as Vec, P[j] as Vec, P[k] as Vec));
        }
      }
      if (best < (ring - 1) * cell) break;
    }
    return best;
  };
  let worst = { mm: 0, pair: "" };
  P.forEach((p, v) => {
    const n = normal[v] as Vec, len = Math.hypot(...n);
    if (len < 1e-12) return;
    const d: Vec = [n[0] / len, n[1] / len, n[2] / len];
    const f = firstFace([p[0] + d[0] * OFFSET_M, p[1] + d[1] * OFFSET_M, p[2] + d[2] * OFFSET_M], d);
    if (f < 0 || dot(faceN[f] as Vec, d) <= 0) return;
    const own = b.label[v] as number;
    if (b.triLabel[f] === own) return;
    const mm = nearOther(p, own) * 1000;
    if (mm > worst.mm) worst = { mm, pair: `${own}>${b.triLabel[f]}` };
  });
  return worst;
}

const STEMS = Object.keys(FIXTURE.actors).sort();

describe("posed MPFB bodies do not pass through themselves", () => {
  for (const stem of STEMS) {
    it(`${stem}: bind and every captured pose stay within ${MAX_DEPTH_MM} mm`, () => {
      const path = stem === "mpfb-peds-parent-aisha.motion-bind.glb" ? MOTION_BIND : join(DIR, stem);
      const { gltf, skin, inverse, out } = body(path);
      const poses: Array<[string, Record<string, Quat>]> = [["bind", {}], ...(FIXTURE.actors[stem] ?? []).map((r, i) => [`#${i} ${r.scenario}/${r.sample}`, r.rotations] as [string, Record<string, Quat>])];
      const found = poses.map(([tag, rotations]) => {
        const m = tag === "bind" ? skin.joints.map(() => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) : skinMatrices(gltf, inverse, skin.joints, rotations);
        const w = deepest(out, posed(out, m));
        return `${tag} ${w.mm.toFixed(1)} mm ${w.pair}`;
      });
      const over = found.filter((line) => Number(line.split(" mm")[0]?.split(" ").pop()) > MAX_DEPTH_MM);
      expect(over, found.join("\n")).toEqual([]);
    }, 300_000);
  }
});
