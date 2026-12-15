import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Bones and body under every garment of a shipped humanoid GLB.
 *
 * Ports checks (a), rest-(c) and (d) of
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
  const take = (meshIdx: number): { pos: Vec[]; joints: number[][]; weights: number[][] } => {
    const pos: Vec[] = [];
    const jj: number[][] = [];
    const ww: number[][] = [];
    for (const p of gltf.meshes[meshIdx]?.primitives ?? []) {
      pos.push(...(rows(p.attributes["POSITION"] as number) as Vec[]));
      const j = p.attributes["JOINTS_0"] !== undefined ? rows(p.attributes["JOINTS_0"]) : [];
      const w = p.attributes["WEIGHTS_0"] !== undefined ? rows(p.attributes["WEIGHTS_0"]) : [];
      for (let i = 0; i < (gltf.accessors[p.attributes["POSITION"] as number]?.count ?? 0); i++) {
        jj.push((j[i] ?? [0, 0, 0, 0]).map(Math.floor));
        ww.push(w[i] ?? [0, 0, 0, 0]);
      }
    }
    return { pos, joints: jj, weights: ww };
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
    bodyPos: body.pos, bodyJoints: body.joints, bodyWeights: body.weights,
    garments, used,
  };
  cache.set(path, out);
  return out;
}

/** Uniform-grid 64-nearest over body bind positions (cell 2 cm, exact: the sphere holds 64). */
function makeNear(bodyPos: Vec[]) {
  const cell = 0.02;
  const n = bodyPos.length;
  const flat = new Float64Array(n * 3);
  bodyPos.forEach((p, i) => {
    flat[i * 3] = p[0];
    flat[i * 3 + 1] = p[1];
    flat[i * 3 + 2] = p[2];
  });
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number, z: number): number => (x + 1024) * 16777216 + (y + 1024) * 4096 + (z + 1024);
  for (let i = 0; i < n; i++) {
    const k = key(Math.floor(flat[i * 3]! / cell), Math.floor(flat[i * 3 + 1]! / cell), Math.floor(flat[i * 3 + 2]! / cell));
    const arr = grid.get(k);
    if (arr) arr.push(i);
    else grid.set(k, [i]);
  }
  const dist2 = (i: number, x: number, y: number, z: number): number => {
    const dx = flat[i * 3]! - x;
    const dy = flat[i * 3 + 1]! - y;
    const dz = flat[i * 3 + 2]! - z;
    return dx * dx + dy * dy + dz * dz;
  };
  // Distances (cd) and body indices (ci) by candidate position; select() puts the NEAR_K smallest first.
  const cd: number[] = [];
  const ci: number[] = [];
  const select = (len: number): void => {
    const k = Math.min(NEAR_K, len);
    let lo = 0;
    let hi = len - 1;
    while (lo < hi) {
      const pivot = cd[(lo + hi) >> 1]!;
      let a = lo;
      let b = hi;
      while (a <= b) {
        while (cd[a]! < pivot) a++;
        while (cd[b]! > pivot) b--;
        if (a <= b) {
          const td = cd[a]!;
          cd[a] = cd[b]!;
          cd[b] = td;
          const ti = ci[a]!;
          ci[a] = ci[b]!;
          ci[b] = ti;
          a++;
          b--;
        }
      }
      if (b < k - 1) lo = a;
      else if (a > k - 1) hi = b;
      else break;
    }
  };
  const brute = (x: number, y: number, z: number): number[] => {
    cd.length = 0;
    ci.length = 0;
    for (let i = 0; i < n; i++) {
      ci.push(i);
      cd.push(dist2(i, x, y, z));
    }
    select(n);
    return ci.slice(0, NEAR_K);
  };
  return (g: Vec): number[] => {
    const x = g[0];
    const y = g[1];
    const z = g[2];
    let r = 2;
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const cz = Math.floor(z / cell);
    while (true) {
      if (r > 8) return brute(x, y, z);
      cd.length = 0;
      ci.length = 0;
      for (let ix = cx - r; ix <= cx + r; ix++)
        for (let iy = cy - r; iy <= cy + r; iy++)
          for (let iz = cz - r; iz <= cz + r; iz++) {
            const arr = grid.get(key(ix, iy, iz));
            if (arr) for (let q = 0; q < arr.length; q++) ci.push(arr[q]!);
          }
      const r2 = (r * cell) ** 2;
      let inside = 0;
      for (let i = 0; i < ci.length; i++) {
        const dd = dist2(ci[i]!, x, y, z);
        cd.push(dd);
        if (dd <= r2) inside++;
      }
      if (inside >= NEAR_K) {
        select(ci.length);
        return ci.slice(0, NEAR_K);
      }
      r *= 2;
    }
  };
}

const files = [
  ...readdirSync(DIR).filter((f) => /^mpfb-.*\.glb$/.test(f)).map((f) => join(DIR, f)),
  ...(existsSync(MOTION_BIND) && !process.env["OPENCLINXR_CAST_DIR"] ? [MOTION_BIND] : []),
];

describe("cast bones bind the body", () => {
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
  }
});
