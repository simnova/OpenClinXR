/**
 * LAY2: measure a built room GLB's frame from its JSON chunk only.
 *
 * The interior centre is the centre of the room's own ceiling mesh
 * (`bedroom_0/0.ceiling`, the fixed-footprint builder's one room): that
 * mesh spans exactly the interior width × depth, so its centre is the
 * interior centre the plan coordinates are centred on. The all-centre is
 * the union AABB centre over every mesh node — the centre the runtime
 * re-centres on load (positionInfinigenRoom). Accessor min/max plus node
 * transforms only, so meshopt-compressed chain GLBs measure without
 * decoding geometry (the same evidence room-layout-measure.ts reads).
 */
import type { PlanPoint } from "./coordinates.js";

/** Measured frame: all-centre always; interior centre absent when the finish deleted the ceiling mesh (painted ceilings). */
export type RoomGlbFrameMeasured = {
  interiorCentreGlb: PlanPoint | undefined;
  allCentreGlb: PlanPoint;
};

type GlbJson = {
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
  nodes?: Array<{
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
    mesh?: number;
    children?: number[];
    name?: string;
  }>;
  meshes?: Array<{ name?: string; primitives?: Array<{ attributes?: { POSITION?: number } }> }>;
  accessors?: Array<{ min?: number[]; max?: number[] }>;
};

function parseGlbJson(bytes: Uint8Array): GlbJson | undefined {
  const head = new TextDecoder().decode(bytes.subarray(0, 4));
  if (head !== "glTF") {
    // A .gltf JSON document: parse the whole text.
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as GlbJson;
    } catch {
      return undefined;
    }
  }
  if (bytes.length < 20) return undefined;
  const jsonLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true);
  if (jsonLen <= 0 || 20 + jsonLen > bytes.length) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as GlbJson;
  } catch {
    return undefined;
  }
}

/** Column-major 4x4 multiply: out = a * b. */
function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += (a[k * 4 + row] as number) * (b[col * 4 + k] as number);
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function nodeMatrix(node: NonNullable<GlbJson["nodes"]>[number]): number[] {
  if (node.matrix !== undefined && node.matrix.length === 16) return node.matrix;
  const at = (values: number[] | undefined, index: number, fallback: number): number => values?.[index] ?? fallback;
  const tx = at(node.translation, 0, 0);
  const ty = at(node.translation, 1, 0);
  const tz = at(node.translation, 2, 0);
  const qx = at(node.rotation, 0, 0);
  const qy = at(node.rotation, 1, 0);
  const qz = at(node.rotation, 2, 0);
  const qw = at(node.rotation, 3, 1);
  const sx = at(node.scale, 0, 1);
  const sy = at(node.scale, 1, 1);
  const sz = at(node.scale, 2, 1);
  const x2 = qx * 2;
  const y2 = qy * 2;
  const z2 = qz * 2;
  const xx = qx * x2;
  const yy = qy * y2;
  const zz = qz * z2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yz = qy * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz - wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function transformPoint(m: number[], p: [number, number, number]): [number, number, number] {
  const [x, y, z] = p;
  const at = (index: number): number => m[index] ?? 0;
  const w = at(3) * x + at(7) * y + at(11) * z + at(15);
  const iw = w === 0 ? 1 : 1 / w;
  return [
    (at(0) * x + at(4) * y + at(8) * z + at(12)) * iw,
    (at(1) * x + at(5) * y + at(9) * z + at(13)) * iw,
    (at(2) * x + at(6) * y + at(10) * z + at(14)) * iw,
  ];
}

type Bounds = { min: [number, number, number]; max: [number, number, number] };

function expand(bounds: Bounds, p: [number, number, number]): void {
  for (let axis = 0; axis < 3; axis += 1) {
    const v = p[axis] as number;
    if (v < (bounds.min[axis] as number)) bounds.min[axis] = v;
    if (v > (bounds.max[axis] as number)) bounds.max[axis] = v;
  }
}

/**
 * Interior centre (ceiling mesh centre, x/z) and whole-room AABB centre
 * (x/z) of a room GLB, or undefined when the file carries no meshes.
 * Interior centre is undefined when no ceiling mesh survives (painted
 * ceiling finishes delete it); callers fall back to the measured +0.08 m
 * extract offset (coordinates.ts).
 */
export function measureRoomGlbFrame(bytes: Uint8Array): RoomGlbFrameMeasured | undefined {
  const doc = parseGlbJson(bytes);
  if (doc?.nodes === undefined || doc.accessors === undefined || doc.meshes === undefined) return undefined;
  const scene = doc.scenes?.[doc.scene ?? 0];
  const roots = scene?.nodes ?? doc.nodes.map((_, i) => i);
  const all: Bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  let interior: Bounds | undefined;
  const nodes = doc.nodes;
  const meshes = doc.meshes;
  const accessors = doc.accessors;
  const walk = (nodeIndex: number, parent: number[]): void => {
    const node = nodes[nodeIndex];
    if (node === undefined) return;
    const world = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      const mesh = meshes[node.mesh];
      const isCeiling = /(^|\/)0\.ceiling$|\.ceiling$/u.test(node.name ?? mesh?.name ?? "");
      for (const prim of mesh?.primitives ?? []) {
        const accIdx = prim.attributes?.POSITION;
        const acc = accIdx !== undefined ? accessors[accIdx] : undefined;
        if (acc?.min === undefined || acc.max === undefined) continue;
        const lo = [acc.min[0] ?? 0, acc.min[1] ?? 0, acc.min[2] ?? 0];
        const hi = [acc.max[0] ?? 0, acc.max[1] ?? 0, acc.max[2] ?? 0];
        for (const cx of [lo[0] as number, hi[0] as number]) {
          for (const cy of [lo[1] as number, hi[1] as number]) {
            for (const cz of [lo[2] as number, hi[2] as number]) {
              const p = transformPoint(world, [cx, cy, cz]);
              expand(all, p);
              if (isCeiling) {
                interior ??= { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
                expand(interior, p);
              }
            }
          }
        }
      }
    }
    for (const child of node.children ?? []) walk(child, world);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const root of roots) walk(root, identity);
  if (!Number.isFinite(all.min[0])) return undefined;
  return {
    interiorCentreGlb: interior === undefined
      ? undefined
      : {
          x: (interior.min[0] + interior.max[0]) / 2,
          z: (interior.min[2] + interior.max[2]) / 2,
        },
    allCentreGlb: {
      x: (all.min[0] + all.max[0]) / 2,
      z: (all.min[2] + all.max[2]) / 2,
    },
  };
}
