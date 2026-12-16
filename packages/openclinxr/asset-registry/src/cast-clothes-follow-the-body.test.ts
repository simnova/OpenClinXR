import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Clothes keep the shape their MakeClothes fit gives them on this body, and shoulders slope when the arms come down.
 *
 * Shell: `cloth_offset` once snapped every garment vertex to its nearest body vertex plus a fixed 15 mm, which threw
 * the garment's own shape away and left trousers floating at one distance all over. That shows in the bind pose as a
 * spike in the distance from each garment vertex to the nearest body surface: 41 to 75% of the vertices of the snapped
 * trousers sat within 0.1 mm of their median (pre-31e21089a bytes, remeasured 2026-12-15). A garment fitted by its
 * library file spreads out: at most 14% across the shipped cast and the two age-corrected nurse bakes. Surface distance
 * is deliberate: nearest-vertex distance changes when the same body surface is exported at a different resolution.
 * Counterweight: a garment pulled onto the skin also spreads out, so its median stays at least GAP_M (4 mm,
 * garment_refit.py), the clearance the refit keeps from the skin.
 *
 * Shoulders: the app lowers the arms from the bind A-pose by turning only the upper arm, so a top-of-shoulder vertex
 * that follows the upper arm swings outwards and squares the shoulder; the shirt follows it. Shipped, the vertex 4 cm
 * above the upper-arm joint followed the upper arm with weight 0.63 to 0.66; after garment_refit.py's SHOULDER ramp,
 * 0.15 to 0.19. Counterweight: the middle of the upper arm still follows the arm (shipped and refit both 1.0).
 */
const HERE = fileURLToPath(new URL(".", import.meta.url));
const DIR = process.env["OPENCLINXR_CAST_DIR"] ?? join(HERE, "../../../../apps/ui-xr/public/generated-humanoids");
const MOTION_BIND = join(HERE, "../../../../apps/ui-xr/public/xr-assets/humanoids/candidates/mpfb-peds-parent-aisha.motion-bind.glb");
const SPIKE = 0.25; // between 14% (known-good) and 41% (least snapped shell, historical Kevin trousers)
const SPIKE_BAND_MM = 0.1;
const GAP_MM = 4; // garment_refit.py GAP_M
const TOP_OF_SHOULDER = 0.4; // between 0.19 (refit) and 0.63 (shipped)
const MID_ARM = 0.9; // the upper arm's middle stays with the upper arm (1.0 shipped and refit)

type Accessor = { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string };
type Primitive = { attributes: Record<string, number>; indices: number; material: number };
type Gltf = {
  accessors: Accessor[];
  bufferViews: Array<{ byteOffset?: number; byteStride?: number }>;
  meshes: Array<{ name: string; primitives: Primitive[] }>;
  nodes: Array<{ name: string; mesh?: number; skin?: number }>;
  skins: Array<{ joints: number[]; inverseBindMatrices: number }>;
};
type Vec = [number, number, number];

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
    return Array.from({ length: a.count }, (_row, r) => Array.from({ length: width }, (_col, c) => read(start + r * stride + c * item)));
  };
  return { gltf, rows };
}

function vertices(rows: (i: number) => number[][], primitives: Primitive[]) {
  const position: Vec[] = [];
  const joints: number[][] = [];
  const weights: number[][] = [];
  for (const p of primitives) {
    position.push(...(rows(p.attributes["POSITION"] as number) as Vec[]));
    joints.push(...rows(p.attributes["JOINTS_0"] as number));
    weights.push(...rows(p.attributes["WEIGHTS_0"] as number));
  }
  return { position, joints, weights };
}

/** Squared distance to a triangle (Ericson 5.1.5). */
function triangleDistance2(p: Vec, a: Vec, b: Vec, c: Vec): number {
  const sub = (u: Vec, rhs: Vec): Vec => [u[0] - rhs[0], u[1] - rhs[1], u[2] - rhs[2]];
  const dot = (u: Vec, rhs: Vec): number => u[0] * rhs[0] + u[1] * rhs[1] + u[2] * rhs[2];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return dot(ap, ap);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dot(bp, bp);
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dot(cp, cp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3), q: Vec = [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]];
    const e = sub(p, q); return dot(e, e);
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6), q: Vec = [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]];
    const e = sub(p, q); return dot(e, e);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 >= d3 && d5 >= d6) {
    const w = (d4 - d3) / (d4 - d3 + d5 - d6), q: Vec = [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])];
    const e = sub(p, q); return dot(e, e);
  }
  const den = 1 / (va + vb + vc), bv = vb * den, bw = vc * den;
  const q: Vec = [a[0] + ab[0] * bv + ac[0] * bw, a[1] + ab[1] * bv + ac[1] * bw, a[2] + ab[2] * bv + ac[2] * bw];
  const e = sub(p, q); return dot(e, e);
}

/** Distance to the nearest body triangle, indexed into 2 cm cells (farther counts as 6 cm). */
function nearestSurface(rows: (i: number) => number[][], primitives: Primitive[]): (p: Vec) => number {
  const cell = 0.02;
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const triangles: Array<[Vec, Vec, Vec]> = [];
  const grid = new Map<string, number[]>();
  for (const primitive of primitives) {
    const points = rows(primitive.attributes["POSITION"] as number) as Vec[];
    const indices = rows(primitive.indices).flat();
    for (let i = 0; i < indices.length; i += 3) {
      const tri = [points[indices[i] as number], points[indices[i + 1] as number], points[indices[i + 2] as number]] as [Vec, Vec, Vec];
      const id = triangles.push(tri) - 1;
      const lo = [0, 1, 2].map((axis) => Math.floor(Math.min(...tri.map((q) => q[axis] as number)) / cell));
      const hi = [0, 1, 2].map((axis) => Math.floor(Math.max(...tri.map((q) => q[axis] as number)) / cell));
      for (let x = lo[0] as number; x <= (hi[0] as number); x++) for (let y = lo[1] as number; y <= (hi[1] as number); y++)
        for (let z = lo[2] as number; z <= (hi[2] as number); z++) {
          const k = key(x, y, z);
          const bucket = grid.get(k) ?? [];
          bucket.push(id);
          grid.set(k, bucket);
        }
    }
  }
  return (p) => {
    let best = 0.06 ** 2;
    const [cx, cy, cz] = p.map((v) => Math.floor(v / cell)) as Vec;
    const seen = new Set<number>();
    for (let x = cx - 4; x <= cx + 4; x++) for (let y = cy - 4; y <= cy + 4; y++) for (let z = cz - 4; z <= cz + 4; z++)
      for (const id of grid.get(key(x, y, z)) ?? []) if (!seen.has(id)) { seen.add(id); const t = triangles[id] as [Vec, Vec, Vec]; best = Math.min(best, triangleDistance2(p, t[0], t[1], t[2])); }
    return Math.sqrt(best);
  };
}

function cast(path: string) {
  const { gltf, rows } = load(path);
  const node = gltf.nodes.find((n) => n.mesh !== undefined && gltf.meshes[n.mesh]?.name.endsWith("_body"));
  const body = vertices(rows, gltf.meshes[node?.mesh as number]?.primitives ?? []);
  const skin = gltf.skins[node?.skin as number] as Gltf["skins"][number];
  const names = skin.joints.map((j) => (gltf.nodes[j]?.name ?? "").replace(".", ""));
  const head = (name: string): Vec => {
    const m = rows(skin.inverseBindMatrices)[names.indexOf(name)] as number[]; // column-major inverse bind
    // joint position = -R^T t for an inverse bind [R | t]
    return [0, 1, 2].map((i) => -(m[i * 4]! * m[12]! + m[i * 4 + 1]! * m[13]! + m[i * 4 + 2]! * m[14]!)) as Vec;
  };
  const garments = gltf.meshes
    .filter((m) => /garment|makeclothes_library/.test(m.name) && !/footwear|hair|declared|eye|teeth|tongue|brow|lash/.test(m.name))
    .map((m) => ({ name: m.name, position: m.primitives.flatMap((p) => rows(p.attributes["POSITION"] as number) as Vec[]) }));
  return { body, names, head, garments, gltf, rows };
}

function armWeight(body: ReturnType<typeof cast>["body"], names: string[], at: Vec, side: string): number {
  let best = 0;
  let far = Infinity;
  body.position.forEach((p, i) => {
    const d = Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]);
    if (d < far) [far, best] = [d, i];
  });
  const arm = new Set([names.indexOf(`upperarm01${side}`), names.indexOf(`upperarm02${side}`)]);
  const w = body.weights[best] as number[];
  const all = w.reduce((a, b) => a + b, 0);
  return (body.joints[best] as number[]).reduce((a, j, k) => a + (arm.has(j) ? (w[k] as number) : 0), 0) / all;
}

const files = [
  ...readdirSync(DIR).filter((f) => /^mpfb-.*\.glb$/.test(f)).map((f) => join(DIR, f)),
  ...(existsSync(MOTION_BIND) && !process.env["OPENCLINXR_CAST_DIR"] ? [MOTION_BIND] : []),
];

describe("cast clothes follow the body", () => {
  for (const file of files) {
    it(file.split("/").pop() as string, () => {
      const { body, names, head, garments, gltf, rows } = cast(file);
      const bodyMesh = gltf.meshes.find((m) => m.name.endsWith("_body"));
      const to = nearestSurface(rows, bodyMesh?.primitives ?? []);
      for (const g of garments) {
        const seen = new Set<string>();
        const d = g.position
          .filter((p) => !seen.has(p.map((v) => v.toFixed(5)).join()) && Boolean(seen.add(p.map((v) => v.toFixed(5)).join())))
          .map((p) => to(p) * 1000)
          .sort((a, b) => a - b);
        const median = d[Math.floor(d.length / 2)] as number;
        const spike = d.filter((x) => Math.abs(x - median) < SPIKE_BAND_MM).length / d.length;
        expect(spike, `${g.name}: ${(spike * 100).toFixed(0)}% of its vertices sit ${median.toFixed(1)} mm from the body, a snapped shell`).toBeLessThan(SPIKE);
        expect(median, `${g.name} is pulled onto the skin`).toBeGreaterThan(GAP_MM);
      }
      for (const side of ["L", "R"]) {
        const joint = head(`upperarm01${side}`);
        const elbow = head(`lowerarm01${side}`);
        const top = armWeight(body, names, [joint[0], joint[1] + 0.04, joint[2]], side);
        const mid = armWeight(body, names, joint.map((v, i) => (v + (elbow[i] as number)) / 2) as Vec, side);
        expect(top, `top of the ${side} shoulder follows the upper arm and squares when the arm comes down`).toBeLessThan(TOP_OF_SHOULDER);
        expect(mid, `the middle of the ${side} upper arm no longer follows the arm`).toBeGreaterThan(MID_ARM);
      }
    }, 120_000); // surface distance over the ~200k-vertex rebuilt bodies takes ~7 s alone
  }
});
