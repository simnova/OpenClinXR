/**
 * LAY1 size measurement: real bounds from each room item's own GLB.
 *
 * Reads the GLB JSON chunk only (POSITION accessor min/max per primitive,
 * transformed by the node hierarchy above it — TRS or matrix), the same
 * accessor evidence mount-bundle-declared-content.ts relies on. No Blender,
 * no renderer: the numbers are the shipped bytes' own bounds.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { roomLayoutCoordinates } from "@openclinxr/factory-stations/room-layout";

const { ITEM_FRONT_LOCAL_AXIS, SUPPORT_HEAD_LOCAL_AXIS } = roomLayoutCoordinates;

export type GlbBounds = { min: [number, number, number]; max: [number, number, number] };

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
  }>;
  meshes?: Array<{ primitives?: Array<{ attributes?: { POSITION?: number } }> }>;
  accessors?: Array<{ min?: number[]; max?: number[] }>;
};

function readGlbJson(absPath: string): GlbJson | undefined {
  let head: Buffer;
  try {
    head = readFileSync(absPath, { encoding: null }).subarray(0, 1024 * 1024);
  } catch {
    return undefined;
  }
  if (head.length < 20 || head.toString("utf8", 0, 4) !== "glTF") return undefined;
  const jsonLen = head.readUInt32LE(12);
  if (jsonLen <= 0 || 20 + jsonLen > head.length) {
    // JSON chunk larger than the probe head: read exactly the chunk.
    try {
      const full = readFileSync(absPath);
      return JSON.parse(full.subarray(20, 20 + jsonLen).toString("utf8")) as GlbJson;
    } catch {
      return undefined;
    }
  }
  try {
    return JSON.parse(head.subarray(20, 20 + jsonLen).toString("utf8")) as GlbJson;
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
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;
  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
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

/** World bounds of every POSITION accessor in the default scene. Undefined when unmeasurable. */
export function measureGlbBounds(absPath: string): GlbBounds | undefined {
  const doc = readGlbJson(absPath);
  if (doc?.nodes === undefined || doc.accessors === undefined || doc.meshes === undefined) return undefined;
  const scene = doc.scenes?.[doc.scene ?? 0];
  const roots = scene?.nodes ?? doc.nodes.map((_, i) => i);
  const min: [number, number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max: [number, number, number] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  let measured = false;
  const nodes = doc.nodes;
  const meshes = doc.meshes;
  const accessors = doc.accessors;
  const walk = (nodeIndex: number, parent: number[]): void => {
    const node = nodes[nodeIndex];
    if (node === undefined) return;
    const world = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      const mesh = meshes[node.mesh];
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
              for (let axis = 0; axis < 3; axis += 1) {
                const v = p[axis] as number;
                if (v < (min[axis] as number)) min[axis] = v;
                if (v > (max[axis] as number)) max[axis] = v;
              }
              measured = true;
            }
          }
        }
      }
    }
    for (const child of node.children ?? []) walk(child, world);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const root of roots) walk(root, identity);
  return measured ? { min, max } : undefined;
}

const cache = new Map<string, { stamp: string; size: { widthM: number; depthM: number } | undefined }>();

/** Cached measured floor size (x extent × z extent) for one GLB path. */
export function measureGlbFloorSize(absPath: string): { widthM: number; depthM: number } | undefined {
  let stamp = "";
  try {
    const st = statSync(absPath);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {
    return undefined;
  }
  const hit = cache.get(absPath);
  if (hit?.stamp === stamp) return hit.size;
  const bounds = measureGlbBounds(absPath);
  const size =
    bounds === undefined
      ? undefined
      : {
          widthM: Math.round((bounds.max[0] - bounds.min[0]) * 1000) / 1000,
          depthM: Math.round((bounds.max[2] - bounds.min[2]) * 1000) / 1000,
        };
  cache.set(absPath, { stamp, size });
  return size;
}

/** Shipped GLB (repo-relative) per room-layout size key. */
export const ROOM_LAYOUT_GLB_PATHS: Readonly<Record<string, string>> = {
  bed: "apps/ui-xr/public/xr-assets/medical-equipment/hospital-bed-sketchfab-ccby.glb",
  stretcher: "apps/ui-xr/public/xr-assets/medical-equipment/stretcher-sketchfab-ccby.glb",
  exam_table: "apps/ui-xr/public/xr-assets/medical-equipment/exam-table-sketchfab-ccby.glb",
  chair: "apps/ui-xr/public/xr-assets/medical-equipment/clinic-chair-kenney-cc0.glb",
  "bedside-monitor": "apps/ui-xr/public/xr-assets/medical-equipment/bedside-monitor-generated.glb",
  "ecg-cart": "apps/ui-xr/public/xr-assets/medical-equipment/ecg-cart-12-lead.glb",
  "iv-pole": "apps/ui-xr/public/xr-assets/medical-equipment/iv-pole-with-pump.glb",
};

/**
 * LAY2: measured size plus the GLB's head/front local axis, recorded beside
 * the size it was measured from. The axis record itself lives once in
 * factory-stations' room_layout/coordinates.ts (from renders of these
 * GLBs: bed head +x, stretcher head −z, exam head −x; chair/monitor/ecg/iv
 * fronts +z); this only attaches it where the size is measured.
 */
export type RoomLayoutMeasuredSize = {
  widthM: number;
  depthM: number;
  source: string;
  glbPath?: string;
  headLocalAxis?: "+x" | "-x" | "+z" | "-z";
  frontLocalAxis?: "+x" | "-x" | "+z" | "-z";
};

/**
 * Measured sizes for one compile: every mappable support/equipment GLB that
 * exists, plus a built person's own GLB under the run dir when present
 * (per actor, key person-<actorId>). Missing/unmeasurable GLBs are simply
 * absent — the planner then shows that item missing, never invented.
 */
export function measureRoomLayoutSizes(
  repoRoot: string,
  runDir: string,
  actorStems: ReadonlyArray<{ actorId: string; stem: string }>,
): Record<string, RoomLayoutMeasuredSize> {
  const out: Record<string, RoomLayoutMeasuredSize> = {};
  for (const [key, rel] of Object.entries(ROOM_LAYOUT_GLB_PATHS)) {
    const abs = join(repoRoot, rel);
    if (!existsSync(abs)) continue;
    const size = measureGlbFloorSize(abs);
    if (size !== undefined && size.widthM > 0 && size.depthM > 0) {
      const supportAxis = SUPPORT_HEAD_LOCAL_AXIS[key as keyof typeof SUPPORT_HEAD_LOCAL_AXIS];
      const frontAxis = ITEM_FRONT_LOCAL_AXIS[key];
      out[key] = {
        ...size,
        source: `Measured from ${rel}`,
        glbPath: rel,
        ...(supportAxis !== undefined ? { headLocalAxis: supportAxis } : {}),
        ...(frontAxis !== undefined ? { frontLocalAxis: frontAxis } : {}),
      };
    }
  }
  for (const { actorId, stem } of actorStems) {
    const abs = join(runDir, stem, "eye_texture", `${stem}.glb`);
    if (!existsSync(abs)) continue;
    const size = measureGlbFloorSize(abs);
    if (size !== undefined && size.widthM > 0 && size.depthM > 0) {
      out[`person-${actorId}`] = { ...size, source: `Measured from the built person GLB (${stem})` };
    }
  }
  return out;
}
