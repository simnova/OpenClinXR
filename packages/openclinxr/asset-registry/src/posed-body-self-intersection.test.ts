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

function closest(p: Vec, a: Vec, b: Vec, c: Vec): number {
  const px = p[0] as number, py = p[1] as number, pz = p[2] as number;
  const ax = a[0] as number, ay = a[1] as number, az = a[2] as number;
  const bx = b[0] as number, by = b[1] as number, bz = b[2] as number;
  const cx = c[0] as number, cy = c[1] as number, cz = c[2] as number;
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  const at = (qx: number, qy: number, qz: number): number => Math.hypot(px - qx, py - qy, pz - qz);
  if (d1 <= 0 && d2 <= 0) return at(ax, ay, az);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const t = d1 / (d1 - d3);
    return at(ax + abx * t, ay + aby * t, az + abz * t);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const t = d2 / (d2 - d6);
    return at(ax + acx * t, ay + acy * t, az + acz * t);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return at(bx + (cx - bx) * t, by + (cy - by) * t, bz + (cz - bz) * t);
  }
  const den = 1 / (va + vb + vc);
  const tab = vb * den, tac = vc * den;
  return at(ax + abx * tab + acx * tac, ay + aby * tab + acy * tac, az + abz * tab + acz * tac);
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
  const normal = new Float64Array(P.length * 3);
  const faceN = new Float64Array(b.tri.length * 3);
  b.tri.forEach(([i, j, k], f) => {
    const pi = P[i] as Vec, pj = P[j] as Vec, pk = P[k] as Vec;
    const e1x = (pj[0] as number) - (pi[0] as number), e1y = (pj[1] as number) - (pi[1] as number), e1z = (pj[2] as number) - (pi[2] as number);
    const e2x = (pk[0] as number) - (pi[0] as number), e2y = (pk[1] as number) - (pi[1] as number), e2z = (pk[2] as number) - (pi[2] as number);
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    faceN[f * 3] = nx; faceN[f * 3 + 1] = ny; faceN[f * 3 + 2] = nz;
    normal[i * 3] = (normal[i * 3] as number) + nx; normal[i * 3 + 1] = (normal[i * 3 + 1] as number) + ny; normal[i * 3 + 2] = (normal[i * 3 + 2] as number) + nz;
    normal[j * 3] = (normal[j * 3] as number) + nx; normal[j * 3 + 1] = (normal[j * 3 + 1] as number) + ny; normal[j * 3 + 2] = (normal[j * 3 + 2] as number) + nz;
    normal[k * 3] = (normal[k * 3] as number) + nx; normal[k * 3 + 1] = (normal[k * 3 + 1] as number) + ny; normal[k * 3 + 2] = (normal[k * 3 + 2] as number) + nz;
  });
  const cell = 0.03;
  const grid = new Map<number, number[]>();
  const k3 = (x: number, y: number, z: number): number => (x + 2048) * 16777216 + (y + 2048) * 4096 + (z + 2048);
  b.tri.forEach(([i, j, k], f) => {
    const pa = P[i] as Vec, pb = P[j] as Vec, pc = P[k] as Vec;
    const loX = Math.floor(Math.min(pa[0] as number, pb[0] as number, pc[0] as number) / cell);
    const hiX = Math.floor(Math.max(pa[0] as number, pb[0] as number, pc[0] as number) / cell);
    const loY = Math.floor(Math.min(pa[1] as number, pb[1] as number, pc[1] as number) / cell);
    const hiY = Math.floor(Math.max(pa[1] as number, pb[1] as number, pc[1] as number) / cell);
    const loZ = Math.floor(Math.min(pa[2] as number, pb[2] as number, pc[2] as number) / cell);
    const hiZ = Math.floor(Math.max(pa[2] as number, pb[2] as number, pc[2] as number) / cell);
    for (let x = loX; x <= hiX; x++) for (let y = loY; y <= hiY; y++) for (let z = loZ; z <= hiZ; z++) {
      const key = k3(x, y, z); const bucket = grid.get(key); if (bucket) bucket.push(f); else grid.set(key, [f]);
    }
  });
  // Exact voxel walk (Amanatides-Woo) along the ray: sampling the ray at fixed steps skips the
  // cells it only clips at a corner, misses the true first face and reports a far exit face as
  // "inside" (nurse 0.1 vs 35 mm between two poses that differ by a breath).
  const seenStamp = new Int32Array(b.tri.length);
  let stampMark = 0;
  const firstFace = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number => {
    let best = REACH_M, face = -1;
    stampMark += 1;
    if (stampMark >= 2147483647) { seenStamp.fill(0); stampMark = 1; }
    let cx = Math.floor(ox / cell), cy = Math.floor(oy / cell), cz = Math.floor(oz / cell);
    const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0, sy = dy > 0 ? 1 : dy < 0 ? -1 : 0, sz = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    let t0 = sx === 0 ? Infinity : ((cx + (sx > 0 ? 1 : 0)) * cell - ox) / dx;
    let t1 = sy === 0 ? Infinity : ((cy + (sy > 0 ? 1 : 0)) * cell - oy) / dy;
    let t2 = sz === 0 ? Infinity : ((cz + (sz > 0 ? 1 : 0)) * cell - oz) / dz;
    const dt0 = sx === 0 ? Infinity : cell / Math.abs(dx);
    const dt1 = sy === 0 ? Infinity : cell / Math.abs(dy);
    const dt2 = sz === 0 ? Infinity : cell / Math.abs(dz);
    let entry = 0;
    while (entry <= best) {
      for (const f of grid.get(k3(cx, cy, cz)) ?? []) {
        if (seenStamp[f] === stampMark) continue;
        seenStamp[f] = stampMark;
        const [i, j, k] = b.tri[f] as [number, number, number];
        const a = P[i] as Vec, pj = P[j] as Vec, pk = P[k] as Vec;
        const e1x = (pj[0] as number) - (a[0] as number), e1y = (pj[1] as number) - (a[1] as number), e1z = (pj[2] as number) - (a[2] as number);
        const e2x = (pk[0] as number) - (a[0] as number), e2y = (pk[1] as number) - (a[1] as number), e2z = (pk[2] as number) - (a[2] as number);
        const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
        const det = e1x * hx + e1y * hy + e1z * hz;
        if (Math.abs(det) < 1e-14) continue;
        const svx = ox - (a[0] as number), svy = oy - (a[1] as number), svz = oz - (a[2] as number);
        const u = (svx * hx + svy * hy + svz * hz) / det;
        if (u < 0 || u > 1) continue;
        const qx = svy * e1z - svz * e1y, qy = svz * e1x - svx * e1z, qz = svx * e1y - svy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) / det;
        if (t > 0 && t < best) { best = t; face = f; }
      }
      if (t0 < t1) {
        if (t0 < t2) { entry = t0; cx += sx; t0 += dt0; } else { entry = t2; cz += sz; t2 += dt2; }
      } else if (t1 < t2) { entry = t1; cy += sy; t1 += dt1; } else { entry = t2; cz += sz; t2 += dt2; }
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
    const nx = normal[v * 3] as number, ny = normal[v * 3 + 1] as number, nz = normal[v * 3 + 2] as number;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) return;
    const dx = nx / len, dy = ny / len, dz = nz / len;
    const f = firstFace((p[0] as number) + dx * OFFSET_M, (p[1] as number) + dy * OFFSET_M, (p[2] as number) + dz * OFFSET_M, dx, dy, dz);
    if (f < 0 || (faceN[f * 3] as number) * dx + (faceN[f * 3 + 1] as number) * dy + (faceN[f * 3 + 2] as number) * dz <= 0) return;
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
