/**
 * Recipe stills: cached PNG thumbnails for GLB nodes.
 *
 * Cache layout: <storeDir>/<sha256 of glb bytes>/<view>.png
 *
 * J2: person pictures (Patient, Face, Hair, Clothes — every skinned GLB)
 * are made by the one browser capture that can draw strand hair: the
 * isolated-subject lab, full person for front/side/three-quarter views and
 * the derived head box for face/head_three_quarter, on one shared light
 * grey background. One capture batch per GLB writes every person view, so
 * concurrent picture requests for the same person share it. Non-person
 * GLBs (equipment, rooms) keep the Blender pack; `--interior` is passed
 * only for the interior (room) view. There is no Blender head fallback:
 * a person with no groom is captured in the browser without strands,
 * exactly as built.
 *
 * J2-1: a capture never writes under the repo. The person GLB, its groom
 * and a synthetic strand-hair index are served by this process's own
 * capture file server (token routes over checked, registered files — no
 * request path reaches the filesystem unchecked) while the ui-xr dev
 * server serves only the lab page. Killing the process mid-capture
 * leaves nothing to restore: no tracked file is ever touched.
 *
 * J2-2: the ui-xr dev server is managed (UiXrDevServerManager): a failed
 * spawn is not cached, a dead server is restarted, and the server is
 * closed when idle and at process exit.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STILL_VIEWS = [
  "front",
  "side",
  "three_quarter_left",
  "three_quarter_right",
  "interior",
  "face",
  "head_three_quarter",
] as const;
export type StillView = (typeof STILL_VIEWS)[number];

export function isStillView(v: string): v is StillView {
  return (STILL_VIEWS as readonly string[]).includes(v);
}

export type RenderStillFn = (glb: string, outDir: string, opts?: { interior?: boolean }) => Promise<void>;
/** One browser capture batch: writes every PERSON_STILL_VIEWS png into outDir. */
export type RenderPersonStillsFn = (glb: string, outDir: string) => Promise<void>;

/** J2-3: person views written by the browser capture, on PERSON_STILL_BACKGROUND. */
export const PERSON_STILL_VIEWS = [
  "front",
  "face",
  "head_three_quarter",
  "side",
  "three_quarter_left",
  "three_quarter_right",
] as const;
export type PersonStillView = (typeof PERSON_STILL_VIEWS)[number];
export const PERSON_STILL_BACKGROUND = "#dfe3e6";

const PERSON_VIEW_DEFS: Record<PersonStillView, { view: "front" | "side" | "three_quarter_left" | "three_quarter_right"; focus?: "head" }> = {
  front: { view: "front" },
  face: { view: "front", focus: "head" },
  head_three_quarter: { view: "three_quarter_left", focus: "head" },
  side: { view: "side" },
  three_quarter_left: { view: "three_quarter_left" },
  three_quarter_right: { view: "three_quarter_right" },
};

export const DEFAULT_STILLS_DIR = "/Volumes/files/openclinxr-assets/store/recipe-stills";
const RENDER_RESOLUTION = "384";
const PERSON_RENDER_SIZE = 512;
const PERSON_SETTLE_STEPS = 8;
const PERSON_SETTLE_STEP_MS = 250;

/**
 * J2-4: the capture lighting. Measured on the G1 person at the same camera
 * (store j2/exp): the lab's default rig renders strand hair near-black
 * (hair-mass mean 64/255, temple dark-pixel fraction 0.36) — the dark
 * jagged temple patch in the G2 Face/Hair stills. Hair self-shadow off,
 * body shadows off, longer settle (2 vs 48 steps) and 1024px all measured
 * pixel-identical (mean abs diff 0.04), so none of those is the cause.
 * The clinic product rig lifts the hair to mean 95 (temple dark 0.08) but
 * needs a room environment id the stills API does not carry; this
 * head-relative rig override (overhead key + frontal fill, ACES 0.9 —
 * the product rig's energies/positions in kind) reproduces it without
 * one: hair mean 88, temple dark 0.002, eyes normal. Hair shading itself
 * is untouched (frozen).
 */
export const PERSON_CAPTURE_RIG: Record<string, unknown> = {
  // K2-2: removeDefaultLights drops the lab's own ambient/key/fill (the old
  // rig was added on top of them, washing the forehead: cheek 206 vs the
  // clinic capture's 190). Energies retuned alone, measured on the same
  // person/camera (store k2/light): cheek-box mean 192.7 (clinic 190.3),
  // temple dark<60 fraction 0.002, forehead mean 190.6 with no clipped
  // pixels — hair readable, forehead not washed.
  removeDefaultLights: true,
  ambient: { color: "#dceee6", intensity: 1.0 },
  hemisphere: { skyColor: "#ffffff", groundColor: "#9a9a9a", intensity: 1.2 },
  directionals: [
    { color: "#fff1dd", intensity: 3.0, position: [0.2, 1.2, 0.6], relativeToHead: true },
    { color: "#ffffff", intensity: 2.6, position: [-0.2, 0.15, 1.4], relativeToHead: true },
    { color: "#eef2ff", intensity: 0.6, position: [2.5, 0.3, 0.2], relativeToHead: true },
  ],
  toneMapping: "ACESFilmic",
  exposure: 1.05,
};

function rendererScript(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "factory", "equipment-lane", "render-glb-multiview-pack.py");
}

function lastLines(text: string, n: number): string {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-n).join("\n");
}

export class StillRenderError extends Error {
  readonly status = 502;
  readonly stderr: string;
  constructor(stderrTail: string) {
    super(stderrTail.length > 0 ? stderrTail : "still render failed");
    this.name = "StillRenderError";
    this.stderr = stderrTail;
  }
}

function blenderBinary(): string {
  const env = process.env["OPENCLINXR_RECIPE_BLENDER"];
  if (env !== undefined && env.length > 0) return env;
  return "blender";
}

/**
 * Production pack renderer: one Blender call writes the canonical views
 * into outDir. `--interior` (and only the interior view) is passed only
 * when `opts.interior` — rooms; every other pack is exterior-only (J2-6).
 */
/**
 * K2-6a: the real Blender-pack argument list `defaultRenderStill` runs.
 * `--interior` (with `--only-view interior.png`) is present only for the
 * room interior view; every other pack is exterior-only.
 */
export function buildRenderStillArgs(glb: string, outDir: string, opts?: { interior?: boolean }): string[] {
  const args = [
    "--background",
    "--python",
    rendererScript(),
    "--",
    "--glb",
    glb,
    "--out-dir",
    outDir,
    "--resolution",
    RENDER_RESOLUTION,
  ];
  if (opts?.interior === true) {
    args.push("--interior", "--only-view", "interior.png");
  }
  return args;
}

export function defaultRenderStill(glb: string, outDir: string, opts?: { interior?: boolean }): Promise<void> {
  const bin = blenderBinary();
  const args = buildRenderStillArgs(glb, outDir, opts);
  return new Promise((resolvePromise, reject) => {
    execFile(bin, args, { timeout: 300000, maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err !== null) {
        const tail = lastLines(String(stderr ?? ""), 20);
        const detail = tail.length > 0 ? tail : String((err as Error).message ?? err);
        reject(new StillRenderError(detail));
        return;
      }
      resolvePromise();
    });
  });
}

type GroomSidecar = { entry: { file: string; color?: string; headBone?: string; headLocalToBone?: number[] }; groomPath: string };

/** Strand-hair groom beside a finished GLB: ../strand_hair/strand-hair.json (supplied route) or the GLB's own dir. */
export function findGroomForGlb(glbPath: string): GroomSidecar | undefined {
  const dirs = [join(dirname(glbPath), "..", "strand_hair"), dirname(glbPath)];
  for (const dir of dirs) {
    const indexPath = join(dir, "strand-hair.json");
    if (!existsSync(indexPath)) continue;
    let index: Record<string, { file?: string }> | undefined;
    try {
      index = JSON.parse(readFileSync(indexPath, "utf8")) as Record<string, { file?: string }>;
    } catch {
      continue;
    }
    const entry = index[basename(glbPath)];
    if (entry?.file === undefined) continue;
    const groomPath = entry.file.startsWith("/") ? entry.file : join(dir, entry.file);
    if (existsSync(groomPath)) return { entry: entry as GroomSidecar["entry"], groomPath };
  }
  return undefined;
}

// ── CH2b child still guard ────────────────────────────────────────────────────
//
// The same rule as child_render_guard.py, server-side for the recipe
// still route: a child's GLB is refused (plain sentence, before any
// rendering) unless child-MARKED garments' faces cover chest, belly,
// hips and thighs at several heights with no uncovered band between
// them, and shoes are at the feet. A garment that is fully transparent
// (baseColorFactor alpha 0) or has no faces never counts. Marked
// fragments mirror MARKED_GARMENT_FRAGMENTS in child_render_guard.py,
// pinned to CHILD_GARMENT_MARKS by the agreement test there and by
// stills.test.ts below.

const MARKED_CHILD_FRAGMENTS: ReadonlyArray<{ fragment: string; kind: "upper" | "lower" | "shoe" }> = [
  { fragment: "toigo_t_shirt", kind: "upper" },
  { fragment: "fisherman_sweater", kind: "upper" },
  { fragment: "straight_leg_jeans", kind: "lower" },
  { fragment: "classic_jeans", kind: "lower" },
  { fragment: "cloth_shoes", kind: "shoe" },
];

type GlbPrimitivePoints = {
  name: string;
  kind: "upper" | "lower" | "shoe" | "body" | "other";
  points: Array<[number, number, number]>;
  faces: number;
  transparent: boolean;
  // CH2c (reviews/CH2b FIX 2): world-space triangle CENTROIDS of this
  // garment primitive, from its real indices (or sequential triples for
  // an unindexed primitive). Coverage is proved from these, never from
  // buffer positions alone.
  faceCentroids?: Array<[number, number, number]>;
};

type Mat4 = number[]; // row-major 4x4

function mat4Identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = sum;
    }
  }
  return out;
}

function mat4FromNode(node: Record<string, unknown>): Mat4 {
  const matrix = node["matrix"] as number[] | undefined;
  if (Array.isArray(matrix) && matrix.length === 16) {
    // glTF matrices are column-major; convert to row-major.
    const out = new Array<number>(16);
    for (let r = 0; r < 4; r += 1) {
      for (let c = 0; c < 4; c += 1) out[r * 4 + c] = matrix[c * 4 + r] ?? 0;
    }
    return out;
  }
  const t = (node["translation"] as number[] | undefined) ?? [0, 0, 0];
  const q = (node["rotation"] as number[] | undefined) ?? [0, 0, 0, 1];
  const s = (node["scale"] as number[] | undefined) ?? [1, 1, 1];
  const [x, y, z, w] = q;
  const rot: Mat4 = [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0,
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0,
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0,
    0, 0, 0, 1,
  ];
  const scl: Mat4 = [s[0] ?? 1, 0, 0, 0, 0, s[1] ?? 1, 0, 0, 0, 0, s[2] ?? 1, 0, 0, 0, 0, 1];
  const trn: Mat4 = [1, 0, 0, t[0] ?? 0, 0, 1, 0, t[1] ?? 0, 0, 0, 1, t[2] ?? 0, 0, 0, 0, 1];
  return mat4Multiply(trn, mat4Multiply(rot, scl));
}

function applyMat4(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];
}

interface GlbJson {
  meshes?: Array<{ name?: string; primitives?: Array<Record<string, unknown>> }>;
  nodes?: Array<Record<string, unknown>>;
  scenes?: Array<{ nodes?: number[] }>;
  materials?: Array<{ name?: string; alphaMode?: string; pbrMetallicRoughness?: { baseColorFactor?: number[] } }>;
  accessors?: Array<{ bufferView?: number; byteOffset?: number; componentType?: number; count?: number }>;
  bufferViews?: Array<{ byteOffset?: number; byteStride?: number }>;
}

function glbPrimitives(data: Uint8Array): GlbPrimitivePoints[] | undefined {
  try {
    if (data.length < 20) return undefined;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a) return undefined;
    const jsonLength = view.getUint32(12, true);
    const gltf = JSON.parse(new TextDecoder().decode(data.subarray(20, 20 + jsonLength))) as GlbJson;
    const binStart = 20 + jsonLength + 8;
    const accessors = gltf.accessors ?? [];
    const bufferViews = gltf.bufferViews ?? [];

    const readPositions = (prim: Record<string, unknown>): Array<[number, number, number]> => {
      const attributes = prim["attributes"] as Record<string, number> | undefined;
      const accIdx = attributes?.["POSITION"];
      if (accIdx === undefined) return [];
      const acc = accessors[accIdx];
      if (acc === undefined || acc.bufferView === undefined || acc.componentType !== 5126) return [];
      const bv = bufferViews[acc.bufferView];
      if (bv === undefined) return [];
      const stride = bv.byteStride ?? 12;
      const off = binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const out: Array<[number, number, number]> = [];
      for (let i = 0; i < (acc.count ?? 0); i += 1) {
        out.push([dv.getFloat32(off + i * stride, true), dv.getFloat32(off + i * stride + 4, true), dv.getFloat32(off + i * stride + 8, true)]);
      }
      return out;
    };
    const faceCount = (prim: Record<string, unknown>): number => {
      const mode = typeof prim["mode"] === "number" ? (prim["mode"] as number) : 4;
      if (mode !== 4) return 0;
      const idx = prim["indices"] as number | undefined;
      if (idx === undefined) {
        const attributes = prim["attributes"] as Record<string, number> | undefined;
        const posAcc = attributes?.["POSITION"] === undefined ? undefined : accessors[attributes["POSITION"] as number];
        return Math.floor((posAcc?.count ?? 0) / 3);
      }
      const acc = accessors[idx];
      return Math.floor((acc?.count ?? 0) / 3);
    };

    const readIndices = (prim: Record<string, unknown>, vertexCount: number): Array<[number, number, number]> => {
      const mode = typeof prim["mode"] === "number" ? (prim["mode"] as number) : 4;
      if (mode !== 4) return [];
      const idx = prim["indices"] as number | undefined;
      if (idx === undefined) {
        const out: Array<[number, number, number]> = [];
        for (let i = 0; i + 2 < vertexCount; i += 3) out.push([i, i + 1, i + 2]);
        return out;
      }
      const acc = accessors[idx];
      const bv = acc?.bufferView === undefined ? undefined : bufferViews[acc.bufferView];
      if (acc === undefined || bv === undefined) return [];
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const off = binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
      const stride = bv.byteStride ?? (acc.componentType === 5121 ? 1 : acc.componentType === 5123 ? 2 : 4);
      const count = acc.count ?? 0;
      const readOne = (i: number): number => {
        const at = off + i * stride;
        if (acc.componentType === 5121) return dv.getUint8(at);
        if (acc.componentType === 5125) return dv.getUint32(at, true);
        return dv.getUint16(at, true);
      };
      const out: Array<[number, number, number]> = [];
      for (let i = 0; i + 2 < count; i += 3) {
        const a = readOne(i), b = readOne(i + 1), c = readOne(i + 2);
        if (a < vertexCount && b < vertexCount && c < vertexCount) out.push([a, b, c]);
      }
      return out;
    };

    const classify = (meshName: string, matName: string): GlbPrimitivePoints["kind"] => {
      const hay = `${meshName} ${matName}`.toLowerCase();
      for (const { fragment, kind } of MARKED_CHILD_FRAGMENTS) {
        if (hay.includes(fragment)) return kind;
      }
      if (/body_mesh|_body(_|$)/u.test(meshName.toLowerCase())) return "body";
      return "other";
    };

    const results: GlbPrimitivePoints[] = [];
    const nodes = gltf.nodes ?? [];
    const meshes = gltf.meshes ?? [];
    const visit = (nodeIdx: number, parent: Mat4, depth: number): void => {
      if (depth > 64) return;
      const node = nodes[nodeIdx];
      if (node === undefined) return;
      const world = mat4Multiply(parent, mat4FromNode(node));
      const meshIdx = node["mesh"] as number | undefined;
      if (meshIdx !== undefined && meshes[meshIdx] !== undefined) {
        const mesh = meshes[meshIdx] as { name?: string; primitives?: Array<Record<string, unknown>> };
        for (const prim of mesh.primitives ?? []) {
          const matIdx = prim["material"] as number | undefined;
          const mat = matIdx === undefined ? undefined : gltf.materials?.[matIdx];
          const matName = mat?.name ?? "";
          const meshName = mesh.name ?? (node["name"] as string | undefined) ?? "";
          const kind = classify(meshName, matName);
          if (kind === "other") continue;
          const alpha = mat?.pbrMetallicRoughness?.baseColorFactor?.[3];
          const points = readPositions(prim).map(([x, y, z]) => applyMat4(world, x, y, z));
          const faceCentroids =
            kind === "body"
              ? undefined
              : readIndices(prim, points.length).map(([a, b, c]) => {
                  const pa = points[a]!, pb = points[b]!, pc = points[c]!;
                  return [(pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3, (pa[2] + pb[2] + pc[2]) / 3] as [number, number, number];
                });
          results.push({ name: meshName || matName, kind, points, faces: faceCount(prim), transparent: alpha === 0, faceCentroids });
        }
      }
      for (const child of (node["children"] as number[] | undefined) ?? []) visit(child, world, depth + 1);
    };
    const sceneNodes = gltf.scenes?.[0]?.nodes ?? nodes.map((_, i) => i);
    for (const root of sceneNodes) visit(root, mat4Identity(), 0);
    return results;
  } catch {
    return undefined;
  }
}

const CHILD_COVERAGE_BANDS: ReadonlyArray<{ part: string; fractions: number[]; kinds: Array<"upper" | "lower"> }> = [
  { part: "chest", fractions: [0.68, 0.72, 0.76], kinds: ["upper"] },
  { part: "belly", fractions: [0.54, 0.58, 0.62], kinds: ["upper", "lower"] },
  { part: "hips", fractions: [0.46, 0.5, 0.54], kinds: ["lower"] },
  { part: "thighs", fractions: [0.26, 0.32, 0.38], kinds: ["lower"] },
];
const CHILD_CONTINUITY_FRACTIONS = Array.from({ length: 11 }, (_, i) => 0.36 + 0.04 * i);
const CHILD_SLICE_HALF = 0.015;
const CHILD_MIN_SECTORS = 6;
const CHILD_MIN_SLICE_POINTS = 8;

function upperMedian(sorted: number[]): number {
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/**
 * CH2b: plain refusal sentence when this GLB does not prove a dressed
 * child (marked top + bottoms + shoes covering chest, belly, hips and
 * thighs at several heights, no uncovered band), else null. Unreadable
 * GLB bytes also refuse — coverage cannot be proved from numbers.
 */
export function childGlbGarmentRefusal(data: Uint8Array): string {
  const prims = glbPrimitives(data);
  const refuse = (detail: string): string =>
    `This child's picture is refused: ${detail}. Nothing was rendered.`;
  if (prims === undefined) {
    return refuse("the GLB cannot be read, so its clothes cannot be proved from numbers");
  }
  const countable = prims.filter((p) => p.faces > 0 && !p.transparent);
  const bodyPoints = countable.filter((p) => p.kind === "body").flatMap((p) => p.points);
  if (bodyPoints.length === 0) {
    return refuse("no body mesh is in the GLB, so coverage cannot be proved from numbers");
  }
  const heights = bodyPoints.map((p) => p[1]);
  const base = Math.min(...heights);
  const stature = Math.max(...heights) - base;
  if (!(stature > 0)) {
    return refuse("the body mesh has no measurable height");
  }
  const byKind = (kind: "upper" | "lower" | "shoe") =>
    countable.filter((p) => p.kind === kind).flatMap((p) => p.points);
  const upper = byKind("upper");
  const lower = byKind("lower");
  const shoe = byKind("shoe");
  // CH2c: slice coverage is proved from garment FACE centroids (real
  // indices), never from buffer positions alone.
  const byKindCentroids = (kind: "upper" | "lower") =>
    countable.filter((p) => p.kind === kind).flatMap((p) => p.faceCentroids ?? []);
  const upperC = byKindCentroids("upper");
  const lowerC = byKindCentroids("lower");

  const sliceHalf = CHILD_SLICE_HALF * stature;
  const sliceBody = (fraction: number) =>
    bodyPoints.filter((p) => Math.abs(p[1] - (base + fraction * stature)) <= sliceHalf);
  const torsoSlice = (fraction: number) => {
    const points = sliceBody(fraction);
    if (points.length === 0) return [];
    const xs = points.map((p) => p[0]);
    const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const widest = Math.max(...xs.map((x) => Math.abs(x - midX)));
    const torso = points.filter((p) => Math.abs(p[0] - midX) <= 0.6 * widest);
    return torso.length > 0 ? torso : points;
  };
  const medianOf = (values: number[]): number => upperMedian([...values].sort((a, b) => a - b));
  const torsoCentre = (fraction: number): [number, number] | undefined => {
    const raw = sliceBody(fraction);
    const torso = torsoSlice(fraction);
    if (raw.length === 0 || torso.length === 0) return undefined;
    const xs = raw.map((p) => p[0]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, medianOf(torso.map((p) => p[2]))];
  };
  const garmentSlice = (points: Array<[number, number, number]>, fraction: number) =>
    points.filter((p) => Math.abs(p[1] - (base + fraction * stature)) <= sliceHalf);
  const sectorsAround = (points: Array<[number, number, number]>, cx: number, cz: number): number => {
    const seen = new Set<number>();
    for (const [x, , z] of points) {
      const angle = Math.atan2(z - cz, x - cx);
      seen.add(Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 8) % 8);
    }
    return seen.size;
  };
  const sectorOk = (kinds: Array<"upper" | "lower">, fraction: number): boolean => {
    const centre = torsoCentre(fraction);
    if (centre === undefined) return false;
    const source = kinds.flatMap((k) => (k === "upper" ? upperC : lowerC));
    if (fraction < 0.44 && kinds.includes("lower")) {
      const torso = torsoSlice(fraction);
      for (const side of [0, 1] as const) {
        const legBody = torso.filter((p) => (p[0] < centre[0]) === (side === 0));
        const legGarment = garmentSlice(lowerC, fraction).filter((p) => (p[0] < centre[0]) === (side === 0));
        if (legBody.length < 4 || legGarment.length < CHILD_MIN_SLICE_POINTS) return false;
        const lc: [number, number] = [medianOf(legBody.map((p) => p[0])), medianOf(legBody.map((p) => p[2]))];
        if (sectorsAround(legGarment, lc[0], lc[1]) < CHILD_MIN_SECTORS) return false;
      }
      return true;
    }
    const points = garmentSlice(source, fraction);
    return points.length >= CHILD_MIN_SLICE_POINTS && sectorsAround(points, centre[0], centre[1]) >= CHILD_MIN_SECTORS;
  };

  const missing: string[] = [];
  if (upper.length === 0) missing.push("a visible top garment marked for children");
  if (lower.length === 0) missing.push("visible bottoms marked for children");
  if (shoe.length === 0) missing.push("visible shoes marked for children");
  for (const band of CHILD_COVERAGE_BANDS) {
    if (!band.fractions.every((f) => sectorOk(band.kinds, f))) {
      missing.push(`a garment covering the ${band.part} at several heights`);
    }
  }
  const uncovered = CHILD_CONTINUITY_FRACTIONS.filter((f) => !sectorOk(["upper", "lower"], f));
  if (uncovered.length > 0) {
    missing.push(`no uncovered band between the top and the bottoms (uncovered at ${uncovered.map((f) => f.toFixed(2)).join(", ")} of stature)`);
  }
  const shoeOk = shoe.length >= 4 && Math.max(...shoe.map((p) => p[1])) <= base + 0.12 * stature;
  if (shoe.length > 0 && !shoeOk) missing.push("shoes at the feet");
  if (missing.length > 0) {
    return refuse(`the GLB does not prove a dressed child (missing: ${missing.join("; ")})`);
  }
  return "";
}

/** A person GLB carries skins; equipment/room GLBs do not. Read from the GLB's own JSON chunk. */
export function isPersonGlbBytes(data: Uint8Array): boolean {
  try {
    if (data.length < 20) return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (view.getUint32(0, true) !== 0x46546c67) return false; // "glTF"
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a) return false; // JSON chunk
    const jsonText = new TextDecoder().decode(data.subarray(20, 20 + jsonLength));
    const json = JSON.parse(jsonText) as { skins?: unknown[] };
    return Array.isArray(json.skins) && json.skins.length > 0;
  } catch {
    return false;
  }
}

// ── Capture file server (J2-1) ────────────────────────────────────────────────

export interface CaptureFilesHandle {
  baseUrl: string;
  token: string;
  glbUrl: string;
  groomUrl?: string;
  indexUrl?: string;
  close(): Promise<void>;
}

function checkedServableFile(path: string, ext: string, what: string): string {
  const abs = isAbsolute(path) ? path : resolve(path);
  const st = statSync(abs, { throwIfNoEntry: false });
  if (st === undefined || !st.isFile()) {
    throw new StillRenderError(`capture file server: ${what} not found: ${path}`);
  }
  if (extname(abs).toLowerCase() !== ext) {
    throw new StillRenderError(`capture file server: ${what} must be a ${ext} file: ${path}`);
  }
  return abs;
}

const CAPTURE_CONTENT_TYPES: Record<string, string> = {
  ".glb": "model/gltf-binary",
  ".cxrhair": "application/octet-stream",
  ".json": "application/json",
};

/**
 * Serves exactly the files registered at start(), under /capture/<token>/.
 * A request can only ever name a registered file by its registered
 * basename — segments are map keys, never filesystem paths — so traversal,
 * absolute paths and unknown tokens all answer 404.
 */
export class CaptureFileServer {
  static async start(input: {
    glbPath: string;
    groomPath?: string;
    groomEntry?: GroomSidecar["entry"];
  }): Promise<CaptureFilesHandle> {
    const glbAbs = checkedServableFile(input.glbPath, ".glb", "person GLB");
    const files = new Map<string, string>([["person.glb", glbAbs]]);
    let groomUrl: string | undefined;
    let indexUrl: string | undefined;
    let indexBody = "";
    if (input.groomPath !== undefined) {
      const groomAbs = checkedServableFile(input.groomPath, ".cxrhair", "strand groom");
      const groomName = basename(groomAbs);
      files.set(groomName, groomAbs);
      const entry = input.groomEntry ?? { file: groomName };
      indexBody = `${JSON.stringify({ [basename(glbAbs)]: { ...entry, file: groomName } }, null, 2)}\n`;
    }
    const token = randomBytes(16).toString("hex");
    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-methods", "GET, HEAD, OPTIONS");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const parts = url.pathname.split("/").filter((p) => p.length > 0);
      const name = parts.length === 3 && parts[0] === "capture" && parts[1] === token ? parts[2] : undefined;
      const isIndex = name === "strand-hair.json" && indexBody.length > 0;
      const file = name === undefined ? undefined : files.get(name);
      if (!isIndex && file === undefined) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "content-type": "text/plain" });
        res.end("method not allowed");
        return;
      }
      if (isIndex) {
        const body = Buffer.from(indexBody, "utf8");
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": String(body.length),
          "cache-control": "public, max-age=3600",
        });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      const abs = file as string;
      let size: number;
      try {
        size = statSync(abs).size;
      } catch {
        // The registered file was removed mid-capture (e.g. a concurrent
        // rebake): answer 404, never crash the capture process.
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      res.writeHead(200, {
        "content-type": CAPTURE_CONTENT_TYPES[extname(abs).toLowerCase()] ?? "application/octet-stream",
        "content-length": String(size),
        // Token routes are immutable for this capture session; caching is
        // what lets several views in one session load the person once.
        "cache-control": "public, max-age=3600",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = createReadStream(abs);
      stream.on("error", () => res.destroy());
      stream.pipe(res);
    });
    await new Promise<void>((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      server.close();
      throw new StillRenderError("capture file server: no bound address");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    if (input.groomPath !== undefined) {
      groomUrl = `${baseUrl}/capture/${token}/${basename(input.groomPath)}`;
      indexUrl = `${baseUrl}/capture/${token}/strand-hair.json`;
    }
    let closed = false;
    return {
      baseUrl,
      token,
      glbUrl: `${baseUrl}/capture/${token}/person.glb`,
      groomUrl,
      indexUrl,
      close: () =>
        closed
          ? Promise.resolve()
          : new Promise<void>((resolvePromise) => {
              closed = true;
              (server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
              server.close(() => resolvePromise());
            }),
    };
  }
}

// ── ui-xr dev server management (J2-2) ───────────────────────────────────────

export interface DevServerProcLike {
  pid?: number;
  exitCode?: number | null;
  signalCode?: string | null;
  kill: (signal?: string) => unknown;
  once?: (event: string, cb: () => void) => unknown;
  off?: (event: string, cb: () => void) => unknown;
}

export interface DevServerHandleLike {
  url: string;
  proc: DevServerProcLike;
  stop?: () => Promise<void> | void;
}

export type SpawnDevServerFn = () => Promise<DevServerHandleLike>;

const REPO_ROOT_FOR_STILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DEV_SERVER_IDLE_MS = 30_000;

function procAlive(proc: DevServerProcLike): boolean {
  return (proc.exitCode ?? null) === null && (proc.signalCode ?? null) === null;
}

/**
 * Owns the one ui-xr dev server the browser captures share.
 * - A rejected spawn is dropped, never cached: the next ensure() retries.
 * - A server whose process died is restarted on the next ensure().
 * - Idle for `idleMs` (default 30 s) closes it; close() stops it now;
 *   process exit kills the current child synchronously (best effort —
 *   an async group kill cannot run during exit; the portless orphan
 *   sweep reaps any wrapper left parented to init).
 */
export class UiXrDevServerManager {
  private current: Promise<DevServerHandleLike> | undefined;
  private handle: DevServerHandleLike | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private leases = 0;
  private exitArmed = false;
  private readonly onExit = (): void => {
    // Synchronous best effort at process exit: signal the child's whole
    // process group (the portless spawner leads its own group, wrapper +
    // Vite), falling back to the wrapper pid. The awaited group kill in
    // close()/idle cannot run during exit; the next spawn's orphan sweep
    // reaps any wrapper left parented to init.
    const proc = this.handle?.proc;
    if (proc === undefined) return;
    try {
      if (proc.pid !== undefined) {
        try {
          process.kill(-proc.pid, "SIGTERM");
          return;
        } catch {
          /* not a group leader — fall through to the pid */
        }
      }
      proc.kill("SIGTERM");
    } catch {
      /* the child dies with this process group anyway */
    }
  };

  constructor(private readonly opts: { spawn?: SpawnDevServerFn; idleMs?: number } = {}) {}

  private async defaultSpawn(): Promise<DevServerHandleLike> {
    const { spawnPortlessDevServer, stopPortlessDevServer } = (await import("../evidence/lib/portless-server.js")) as unknown as {
      spawnPortlessDevServer: (o: { filter: string; cwd: string; readyTimeoutMs: number }) => Promise<{
        url: string;
        proc: DevServerProcLike;
      }>;
      stopPortlessDevServer: (p: unknown) => Promise<void>;
    };
    const server = await spawnPortlessDevServer({
      filter: "@openclinxr/ui-xr",
      cwd: REPO_ROOT_FOR_STILLS,
      readyTimeoutMs: 180_000,
    });
    return {
      url: server.url,
      proc: server.proc,
      stop: async () => {
        await stopPortlessDevServer(server.proc);
      },
    };
  }

  private spawnFn(): Promise<DevServerHandleLike> {
    return this.opts.spawn !== undefined ? this.opts.spawn() : this.defaultSpawn();
  }

  private armExit(): void {
    if (this.exitArmed) return;
    this.exitArmed = true;
    process.once("exit", this.onExit);
  }

  private disarmExit(): void {
    if (!this.exitArmed) return;
    this.exitArmed = false;
    process.off("exit", this.onExit);
  }

  private watchExit(handle: DevServerHandleLike): void {
    handle.proc.once?.("exit", () => {
      if (this.handle === handle) {
        this.handle = undefined;
        this.current = undefined;
        if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
        this.idleTimer = undefined;
      }
    });
  }

  /**
   * Hold the server for a capture: idle close is suspended while any lease
   * is held (a multi-view batch routinely outlives the idle window).
   * Pair every acquire() with release().
   */
  async acquire(): Promise<DevServerHandleLike> {
    const handle = await this.ensure();
    this.leases += 1;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    return handle;
  }

  release(): void {
    this.leases = Math.max(0, this.leases - 1);
    if (this.leases === 0) this.touch();
  }

  /** Reset the idle clock (called on ensure and after each capture). No-op while leased. */
  touch(): void {
    if (this.leases > 0) return;
    const idleMs = this.opts.idleMs ?? DEV_SERVER_IDLE_MS;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (!(idleMs > 0)) return;
    this.idleTimer = setTimeout(() => {
      void this.close();
    }, idleMs);
    this.idleTimer.unref?.();
  }

  async ensure(): Promise<DevServerHandleLike> {
    this.armExit();
    if (this.current !== undefined) {
      let existing: DevServerHandleLike | undefined;
      let failed = false;
      try {
        existing = await this.current;
      } catch {
        failed = true;
      }
      if (!failed && existing !== undefined && procAlive(existing.proc)) {
        this.touch();
        return existing;
      }
      this.current = undefined;
      this.handle = undefined;
      if (existing !== undefined) {
        try {
          await existing.stop?.();
        } catch {
          /* already dead */
        }
      }
    }
    const pending = (async () => {
      const handle = await this.spawnFn();
      this.handle = handle;
      this.watchExit(handle);
      return handle;
    })();
    this.current = pending;
    // A rejection must never be cached: drop it so the next ensure retries.
    pending.catch(() => {
      if (this.current === pending) {
        this.current = undefined;
        this.handle = undefined;
      }
    });
    const handle = await pending;
    this.touch();
    return handle;
  }

  async close(): Promise<void> {
    this.leases = 0;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const pending = this.current;
    const handle = this.handle;
    this.current = undefined;
    this.handle = undefined;
    this.disarmExit();
    let stopTarget = handle;
    if (stopTarget === undefined && pending !== undefined) {
      try {
        stopTarget = await pending;
      } catch {
        return;
      }
    }
    if (stopTarget === undefined) return;
    try {
      if (stopTarget.stop !== undefined) {
        await stopTarget.stop();
      } else {
        stopTarget.proc.kill("SIGTERM");
      }
    } catch {
      /* already gone */
    }
  }
}

let sharedDevServerManager: UiXrDevServerManager | undefined;
function defaultDevServerManager(): UiXrDevServerManager {
  sharedDevServerManager ??= new UiXrDevServerManager();
  return sharedDevServerManager;
}

// ── Browser person capture (J2-3) ────────────────────────────────────────────

export interface PersonCaptureOptions {
  devServer?: UiXrDevServerManager;
  /** Injectable for tests; defaults to the slotted Playwright chromium. */
  launchBrowser?: () => Promise<unknown>;
  settleSteps?: number;
  renderSize?: number;
  background?: string;
  rigOverride?: Record<string, unknown>;
}

/**
 * K2-1: on macOS the headless browser draws on the GPU (the flags the rest
 * of this repo launches with); elsewhere the plain headless launch stands.
 * Software rendering (SwiftShader) made a person batch take minutes.
 */
export function personCaptureLaunchArgs(platform: string): string[] {
  return platform === "darwin" ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] : [];
}

/** K2-1: print the WebGL renderer actually used, so a proof shows GPU vs software. */
async function printWebglRenderer(page: CapturePageLike): Promise<void> {
  try {
    const renderer = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      if (!gl) return "no-webgl2";
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    });
    if (typeof renderer === "string" && renderer.length > 0) {
      console.log(`WEBGL_RENDERER ${renderer} args: ${personCaptureLaunchArgs(process.platform).join(" ") || "(none)"}`);
    }
  } catch {
    /* the capture itself reports any real rendering failure */
  }
}

interface CapturePageLike {
  goto: (url: string, opts: { waitUntil: string; timeout: number }) => Promise<void>;
  evaluate: (fn: (arg: never) => unknown, arg?: unknown) => Promise<unknown>;
  waitForTimeout: (ms: number) => Promise<void>;
  locator: (sel: string) => { count: () => Promise<number>; screenshot: (opts: { path: string }) => Promise<void> };
  screenshot: (opts: { path: string }) => Promise<void>;
}

interface CaptureBrowserLike {
  newPage: (opts: { viewport: { width: number; height: number } }) => Promise<CapturePageLike>;
  close: () => Promise<void>;
}

/**
 * One browser capture batch for one person GLB: one browser, one page,
 * every person view in turn (the lab spec fixes the camera per load, so
 * views are sequential loads of the same page; the file server's cache
 * headers make the browser fetch the GLB/groom once). Strands attach
 * through the shipped lab-page hook (`__openClinXrLoadStrandHair`, the
 * same `loadStrandHair` the app uses) against this session's synthetic
 * hair index — never the tracked public index.
 */
export async function defaultRenderPersonStills(glb: string, outDir: string, opts: PersonCaptureOptions = {}): Promise<void> {
  const groom = findGroomForGlb(glb);
  let glbBytes: Buffer;
  try {
    glbBytes = readFileSync(glb);
  } catch {
    throw new StillRenderError(`person still: cannot read GLB ${glb}`);
  }
  const sha = createHash("sha256").update(glbBytes).digest("hex").slice(0, 8);
  const stem = `${basename(glb).replace(/\.glb$/i, "").replace(/[^A-Za-z0-9_-]+/g, "_")}-${sha}`;
  const renderSize = opts.renderSize ?? PERSON_RENDER_SIZE;
  const settleSteps = opts.settleSteps ?? PERSON_SETTLE_STEPS;
  const files = await CaptureFileServer.start({
    glbPath: glb,
    groomPath: groom?.groomPath,
    groomEntry: groom?.entry,
  });
  const manager = opts.devServer ?? defaultDevServerManager();
  let browser: CaptureBrowserLike | undefined;
  let leased = false;
  try {
    const server = await manager.acquire();
    leased = true;
    const launch =
      opts.launchBrowser ??
      (async () => {
        const { chromium } = (await import("../evidence/lib/slotted-playwright.js")) as unknown as {
          chromium: { launch: (o: { headless: boolean; args?: string[] }) => Promise<unknown> };
        };
        return chromium.launch({ headless: true, args: personCaptureLaunchArgs(process.platform) });
      });
    browser = (await launch()) as CaptureBrowserLike;
    const page = await browser.newPage({ viewport: { width: renderSize, height: renderSize } });
    await printWebglRenderer(page);
    mkdirSync(outDir, { recursive: true });
    for (const view of PERSON_STILL_VIEWS) {
      await capturePersonView(page, {
        serverUrl: server.url,
        files,
        groomPresent: groom !== undefined,
        actorFile: basename(glb),
        stem,
        view,
        outPath: join(outDir, `${view}.png`),
        renderSize,
        settleSteps,
        background: opts.background ?? PERSON_STILL_BACKGROUND,
        rigOverride: opts.rigOverride,
      });
    }
  } finally {
    await browser?.close().catch(() => undefined);
    await files.close().catch(() => undefined);
    if (leased) manager.release();
  }
}

async function capturePersonView(
  page: CapturePageLike,
  input: {
    serverUrl: string;
    files: CaptureFilesHandle;
    groomPresent: boolean;
    actorFile: string;
    stem: string;
    view: PersonStillView;
    outPath: string;
    renderSize: number;
    settleSteps: number;
    background: string;
    rigOverride?: Record<string, unknown>;
  },
): Promise<void> {
  const def = PERSON_VIEW_DEFS[input.view];
  const spec = {
    subjectId: input.stem,
    subjectKind: "glb",
    bodyGlb: input.files.glbUrl,
    view: def.view,
    ...(def.focus !== undefined ? { focus: def.focus } : {}),
    subjectOnly: true,
    renderSize: input.renderSize,
    label: `${input.stem}-${input.view}`,
    rigOverride: input.rigOverride ?? PERSON_CAPTURE_RIG,
  };
  const params = new URLSearchParams({
    subject: JSON.stringify(spec),
    hair: "strand",
    openclinxrDeterministicCapture: "1",
  });
  const url = `${input.serverUrl}isolated-subject.html?${params.toString()}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180_000 });
  // Wait for the lab evidence, but surface a lab refusal immediately
  // instead of timing out (the lab renders its error into #app).
  const deadline = Date.now() + 300_000;
  for (;;) {
    const state = (await page.evaluate(() => {
      const w = globalThis as unknown as { __openClinXrIsolatedSubjectEvidence?: { meshCount?: number } };
      const appText = document.querySelector("#app")?.textContent ?? "";
      return {
        ready: (w.__openClinXrIsolatedSubjectEvidence?.meshCount ?? 0) > 0,
        appText: appText.includes("Isolated subject lab error") ? appText.slice(0, 400) : "",
      };
    })) as { ready: boolean; appText: string };
    if (state.ready) break;
    if (state.appText) throw new StillRenderError(state.appText);
    if (Date.now() > deadline) throw new StillRenderError(`person still ${input.view}: lab evidence timed out`);
    await page.waitForTimeout(500);
  }
  if (input.groomPresent) {
    const attached = await page.evaluate(
      async (a: { assetPath: string; indexUrl?: string }) => {
        const w = globalThis as unknown as {
          __openClinXrLoadStrandHair?: (assetPath: string, options?: { indexUrl?: string }) => Promise<boolean>;
        };
        if (typeof w.__openClinXrLoadStrandHair !== "function") {
          throw new Error("strand hair hook absent from lab page");
        }
        return w.__openClinXrLoadStrandHair(a.assetPath, a.indexUrl !== undefined ? { indexUrl: a.indexUrl } : undefined);
      },
      { assetPath: input.actorFile, indexUrl: input.files.indexUrl },
    );
    if (attached !== true) {
      throw new StillRenderError(`person still ${input.view}: strand attach returned ${String(attached)}`);
    }
  }
  // Shared light-grey background for every person picture: the pinned lab
  // has no background spec field, so the capture sets scene.background
  // (its clear colour) before the screenshot.
  await page.evaluate(
    (bg: string) => {
      const g = globalThis as unknown as {
        __openClinXrIsolatedSceneRoot?: { parent?: { background?: { set?: (c: string) => void } | null } | null };
        __openClinXrIsolatedRenderFrame?: () => void;
      };
      const scene = g.__openClinXrIsolatedSceneRoot?.parent;
      if (scene?.background && typeof scene.background.set === "function") scene.background.set(bg);
      g.__openClinXrIsolatedRenderFrame?.();
    },
    input.background,
  );
  // Settle the strands through real frames (each render steps the sim),
  // then capture.
  for (let i = 0; i < input.settleSteps; i += 1) {
    await page.evaluate(() => {
      (globalThis as unknown as { __openClinXrIsolatedRenderFrame?: () => void }).__openClinXrIsolatedRenderFrame?.();
    });
    await page.waitForTimeout(PERSON_SETTLE_STEP_MS);
  }
  const canvas = page.locator("#isolated-subject-capture-canvas");
  if (await canvas.count()) {
    await canvas.screenshot({ path: input.outPath });
  } else {
    await page.screenshot({ path: input.outPath });
  }
}

export interface StillStoreOptions {
  storeDir?: string;
  renderStill?: RenderStillFn;
  renderPersonStills?: RenderPersonStillsFn;
}

export class StillStore {
  private readonly storeDir: string;
  private readonly renderStill: RenderStillFn;
  private readonly renderPersonStills: RenderPersonStillsFn;
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(opts: StillStoreOptions = {}) {
    this.storeDir = opts.storeDir ?? DEFAULT_STILLS_DIR;
    this.renderStill = opts.renderStill ?? defaultRenderStill;
    this.renderPersonStills = opts.renderPersonStills ?? defaultRenderPersonStills;
  }

  async getStill(glbPath: string, view: StillView): Promise<{ bytes: Buffer; filePath: string; sha: string }> {
    const data = await readFile(glbPath).catch(() => undefined);
    if (data === undefined) {
      const e = new Error(`not found: ${glbPath}`) as Error & { status: number };
      (e as { status: number }).status = 404;
      throw e;
    }
    const sha = createHash("sha256").update(data).digest("hex");
    const dir = join(this.storeDir, sha);
    // Cache layout is versioned by capture method: person views live under
    // <sha>/person/ and the room interior under <sha>/interior/, so a warm
    // cache from the pre-J2 pack renderer (bald Blender fronts, corner
    // interior) can never be served for pictures the new capture owns.
    const person = isPersonGlbBytes(data) && (PERSON_STILL_VIEWS as readonly string[]).includes(view);
    const methodDir = view === "interior" ? join(dir, "interior") : person ? join(dir, "person") : dir;
    const filePath = join(methodDir, `${view}.png`);
    const hit = await stat(filePath)
      .then((s) => s.isFile())
      .catch(() => false);
    if (hit) {
      return { bytes: await readFile(filePath), filePath, sha };
    }
    const renderKey =
      view === "interior" ? `${sha}:interior` : person ? `${sha}:person` : `${sha}:canonical`;
    let pending = this.inflight.get(renderKey);
    if (pending === undefined) {
      pending = (async () => {
        // A concurrent batch for this sha may have finished (and its
        // inflight entry been dropped) between our cache check above and
        // here; serve its files instead of rendering a second time.
        const raced = await stat(filePath)
          .then((s) => s.isFile())
          .catch(() => false);
        if (raced) return;
        mkdirSync(methodDir, { recursive: true });
        if (view === "interior") {
          await this.renderStill(glbPath, methodDir, { interior: true });
        } else if (person) {
          await this.renderPersonStills(glbPath, methodDir);
        } else {
          await this.renderStill(glbPath, methodDir, { interior: false });
        }
      })();
      this.inflight.set(renderKey, pending);
      // Drop the entry once settled so failures retry and successes hit disk.
      void pending.then(
        () => {
          this.inflight.delete(renderKey);
        },
        () => {
          this.inflight.delete(renderKey);
        },
      );
    }
    await pending;
    const rendered = await stat(filePath)
      .then((s) => s.isFile())
      .catch(() => false);
    if (!rendered) {
      throw new StillRenderError(`renderer did not write ${view}.png`);
    }
    return { bytes: await readFile(filePath), filePath, sha };
  }
}
