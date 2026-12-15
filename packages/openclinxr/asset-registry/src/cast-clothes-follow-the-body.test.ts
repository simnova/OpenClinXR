import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Clothes keep the shape their MakeClothes fit gives them on this body, and shoulders slope when the arms come down.
 *
 * Shell: `cloth_offset` once snapped every garment vertex to its nearest body vertex plus a fixed 15 mm, which threw
 * the garment's own shape away and left trousers floating at one distance all over. That shows in the bind pose as a
 * spike in the distance from each garment vertex to the nearest body vertex: 45 to 91% of the vertices of the snapped
 * trousers sat within 0.5 mm of their median (garment_refit.py, 2026-12-14). A garment fitted by its library file
 * spreads out: at most 23% (the nurse's refitted scrub trousers), 2 to 16% for every other garment of the cast.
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
const SPIKE = 0.3; // between 23% (known-good, refit nurse trousers) and 45% (the least snapped shell, Kevin's trousers)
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

/** Distance to the nearest point of a set, by 2 cm cells searched out to 6 cm (farther counts as 6 cm). */
function nearest(points: Vec[]): (p: Vec) => number {
  const cell = 0.02;
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const grid = new Map<string, Vec[]>();
  for (const p of points) {
    const k = key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell));
    grid.set(k, [...(grid.get(k) ?? []), p]);
  }
  return (p) => {
    let best = 0.06 ** 2;
    const [cx, cy, cz] = p.map((v) => Math.floor(v / cell)) as Vec;
    for (let x = cx - 3; x <= cx + 3; x++)
      for (let y = cy - 3; y <= cy + 3; y++)
        for (let z = cz - 3; z <= cz + 3; z++)
          for (const q of grid.get(key(x, y, z)) ?? []) best = Math.min(best, (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2);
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
  return { body, names, head, garments };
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
      const { body, names, head, garments } = cast(file);
      const to = nearest(body.position);
      for (const g of garments) {
        const seen = new Set<string>();
        const d = g.position
          .filter((p) => !seen.has(p.map((v) => v.toFixed(5)).join()) && Boolean(seen.add(p.map((v) => v.toFixed(5)).join())))
          .map((p) => to(p) * 1000)
          .sort((a, b) => a - b);
        const median = d[Math.floor(d.length / 2)] as number;
        const spike = d.filter((x) => Math.abs(x - median) < 0.5).length / d.length;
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
    });
  }
});
