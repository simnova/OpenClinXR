/**
 * Parse and validate `.cxrhair` strand-hair assets (docs/HAIR_FORMAT.md).
 *
 * Child record (24 bytes, little-endian): g0, g1, g2, widthScalePad uint16,
 * w0, w1 float32, seed uint32, lengthScale float32. `widthScalePad` is the
 * per-child strand width scale: 0 means 1.0 (every shipped v1 file), otherwise
 * width = pad / 32768, range (0, 65535/32768]. It multiplies the ribbon width
 * (baseWidth * LOD widthScale, tapered base to tip) for that child only, so
 * hairline baby hairs can be finer than the long hair at the same LOD.
 * Guide LODs have no child record and always render at scale 1.0.
 */

import {
  buildConservativeDensity,
  type ConservativeDensityStats,
} from "./hair-optical-depth.js";
import {
  identityTransportFrame,
  transformLocalPointToFrame,
  transportFrameFromMatrix4,
  type TransportFrame,
} from "./hair-transport-frame.js";

const MAGIC = "CXRH";
const VERSION = 1;
const HEADER_SIZE = 64;
const CHILD_SIZE = 24;
const LOD_SIZE = 24;
const SKULL_SIZE = 96;

const MAX_GUIDES = 65535;
const MAX_POINTS = 1024;
const MAX_LODS = 16;
const MAX_CHILDREN = 1 << 24;

/** One level of detail: which strands to draw and whether they are simulated. */
export type StrandHairLod = {
  source: 0 | 1;
  strands: number;
  segments: number;
  widthScale: number;
  maxDistance: number;
  physics: boolean;
  gravity: boolean;
};

/** Optional skull ellipsoid plus star-shaped head shell for collision. */
export type StrandHairSkull = {
  centre: [number, number, number];
  radii: [number, number, number];
  hairline: Float32Array;
  tint: number;
  shell: { nEl: number; nAz: number; k: Float32Array } | null;
};

/** Validated `.cxrhair` asset; guides is a view over the input buffer. */
export type StrandHairData = {
  guideCount: number;
  pointsPerGuide: number;
  childCount: number;
  baseWidth: number;
  tipWidth: number;
  clump: number;
  frizz: number;
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
  guides: Float32Array;
  childG0: Uint16Array;
  childG1: Uint16Array;
  childG2: Uint16Array;
  childW0: Float32Array;
  childW1: Float32Array;
  childSeed: Uint32Array;
  childLengthScale: Float32Array;
  childWidthScale: Float32Array;
  lods: StrandHairLod[];
  skull: StrandHairSkull | null;
};

function fail(message: string): never {
  throw new Error(`strand-hair: ${message}`);
}

function magicOf(view: DataView): string {
  return String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
}

/** Parse and validate a `.cxrhair` buffer; throws on any malformed input. */
export function parseStrandHair(buffer: ArrayBuffer): StrandHairData {
  if (buffer.byteLength < HEADER_SIZE) fail(`too short (${buffer.byteLength} B)`);
  const view = new DataView(buffer);
  if (magicOf(view) !== MAGIC) fail("bad magic");
  if (view.getUint32(4, true) !== VERSION) fail(`unsupported version ${view.getUint32(4, true)}`);
  const guideCount = view.getUint32(8, true);
  const pointsPerGuide = view.getUint32(12, true);
  const childCount = view.getUint32(16, true);
  const lodCount = view.getUint32(20, true);
  if (guideCount === 0 || guideCount > MAX_GUIDES) fail(`guide count ${guideCount} out of range`);
  if (pointsPerGuide < 2 || pointsPerGuide > MAX_POINTS) {
    fail(`points per guide ${pointsPerGuide} out of range`);
  }
  if (lodCount === 0 || lodCount > MAX_LODS || childCount > MAX_CHILDREN) {
    fail("LOD or child count out of range");
  }
  const baseWidth = view.getFloat32(24, true);
  const tipWidth = view.getFloat32(28, true);
  const clump = view.getFloat32(32, true);
  const frizz = view.getFloat32(36, true);
  const boundsMin: [number, number, number] = [
    view.getFloat32(40, true), view.getFloat32(44, true), view.getFloat32(48, true)];
  const boundsMax: [number, number, number] = [
    view.getFloat32(52, true), view.getFloat32(56, true), view.getFloat32(60, true)];
  for (const v of [baseWidth, tipWidth, clump, frizz, ...boundsMin, ...boundsMax]) {
    if (!Number.isFinite(v)) fail("non-finite header value");
  }

  let offset = HEADER_SIZE;
  const guideFloats = guideCount * pointsPerGuide * 4;
  const guideBytes = guideFloats * 4;
  if (buffer.byteLength < offset + guideBytes) fail("truncated guides");
  const guides = new Float32Array(buffer, offset, guideFloats);
  for (let g = 0; g < guideCount; g++) {
    let prevW = 0;
    for (let i = 0; i < pointsPerGuide; i++) {
      const b = (g * pointsPerGuide + i) * 4;
      const x = guides[b] as number;
      const y = guides[b + 1] as number;
      const z = guides[b + 2] as number;
      const w = guides[b + 3] as number;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        fail(`guide ${g} point ${i} has non-finite position`);
      }
      if (!Number.isFinite(w) || w < 0 || w > 1) fail(`guide ${g} point ${i} has w ${w} outside [0,1]`);
      if (i === 0 && w !== 0) fail(`guide ${g} root has w ${w} (must be 0)`);
      if (w < prevW) fail(`guide ${g} w decreases at point ${i}`);
      prevW = w;
    }
  }
  offset += guideBytes;

  if (buffer.byteLength < offset + childCount * CHILD_SIZE) fail("truncated children");
  const childG0 = new Uint16Array(childCount);
  const childG1 = new Uint16Array(childCount);
  const childG2 = new Uint16Array(childCount);
  const childW0 = new Float32Array(childCount);
  const childW1 = new Float32Array(childCount);
  const childSeed = new Uint32Array(childCount);
  const childLengthScale = new Float32Array(childCount);
  const childWidthScale = new Float32Array(childCount);
  for (let c = 0; c < childCount; c++) {
    const b = offset + c * CHILD_SIZE;
    const g0 = view.getUint16(b, true);
    const g1 = view.getUint16(b + 2, true);
    const g2 = view.getUint16(b + 4, true);
    const w0 = view.getFloat32(b + 8, true);
    const w1 = view.getFloat32(b + 12, true);
    const seed = view.getUint32(b + 16, true);
    const lengthScale = view.getFloat32(b + 20, true);
    const widthPad = view.getUint16(b + 6, true);
    if (g0 >= guideCount || g1 >= guideCount || g2 >= guideCount) {
      fail(`child ${c} references guide out of range`);
    }
    if (!Number.isFinite(w0) || !Number.isFinite(w1) || !Number.isFinite(lengthScale)) {
      fail(`child ${c} has non-finite weights`);
    }
    if (w0 < -1e-6 || w1 < -1e-6 || w0 + w1 > 1 + 1e-6) fail(`child ${c} has invalid weights`);
    childG0[c] = g0;
    childG1[c] = g1;
    childG2[c] = g2;
    childW0[c] = w0;
    childW1[c] = w1;
    childSeed[c] = seed;
    childLengthScale[c] = lengthScale;
    childWidthScale[c] = widthPad === 0 ? 1 : widthPad / 32768;
  }
  offset += childCount * CHILD_SIZE;

  if (buffer.byteLength < offset + lodCount * LOD_SIZE) fail("truncated LODs");
  const lods: StrandHairLod[] = [];
  for (let l = 0; l < lodCount; l++) {
    const b = offset + l * LOD_SIZE;
    const source = view.getUint32(b, true);
    const strands = view.getUint32(b + 4, true);
    const segments = view.getUint32(b + 8, true);
    const widthScale = view.getFloat32(b + 12, true);
    const maxDistance = view.getFloat32(b + 16, true);
    const dynamics = view.getFloat32(b + 20, true);
    let physics = false;
    let gravity = false;
    if (dynamics === 0 || dynamics === 4) {
      physics = true;
      gravity = true;
    } else if (dynamics === 2) {
      physics = true;
    } else if (dynamics !== 1) {
      fail(`lod ${l} invalid dynamics ${dynamics}`);
    }
    if (source !== 0 && source !== 1) fail(`lod ${l} unknown source ${source}`);
    if (source === 0 && (strands === 0 || strands > childCount)) {
      fail(`lod ${l} strand count ${strands} out of range`);
    }
    if (source === 1 && strands !== guideCount) fail(`lod ${l} guide count mismatch`);
    if (segments === 0 || !(widthScale > 0)) fail(`lod ${l} invalid segments/width`);
    if (!Number.isFinite(maxDistance) && maxDistance !== Infinity) fail(`lod ${l} bad max distance`);
    if (l > 0 && maxDistance < (lods[l - 1] as StrandHairLod).maxDistance) {
      fail(`lod ${l} distances not ascending`);
    }
    lods.push({ source, strands, segments, widthScale, maxDistance, physics, gravity });
  }
  offset += lodCount * LOD_SIZE;
  if ((lods[lods.length - 1] as StrandHairLod).maxDistance !== Infinity) {
    fail("last lod must have +Inf max distance");
  }

  const skull = readSkull(view, buffer, offset);
  return {
    guideCount, pointsPerGuide, childCount, baseWidth, tipWidth, clump, frizz,
    boundsMin, boundsMax, guides,
    childG0, childG1, childG2, childW0, childW1, childSeed, childLengthScale, childWidthScale,
    lods, skull,
  };
}

function readSkull(view: DataView, buffer: ArrayBuffer, offset: number): StrandHairSkull | null {
  if (offset === buffer.byteLength) return null;
  if (buffer.byteLength < offset + SKULL_SIZE) fail("truncated skull chunk");
  if (magicOf4(view, offset) !== "SKUL") fail("unknown trailing data");
  const f = (i: number): number => view.getFloat32(offset + 4 + i * 4, true);
  const centre: [number, number, number] = [f(0), f(1), f(2)];
  const radii: [number, number, number] = [f(3), f(4), f(5)];
  const hairline = new Float32Array(16);
  for (let i = 0; i < 16; i++) hairline[i] = f(6 + i);
  const tint = view.getFloat32(offset + 92, true);
  for (const v of [...centre, ...radii, ...hairline, tint]) {
    if (!Number.isFinite(v)) fail("non-finite skull value");
  }
  for (const v of radii) {
    if (!(v > 0.01 && v < 1)) fail(`skull radius ${v} out of range`);
  }
  if (!(tint >= 0 && tint <= 1)) fail(`scalp tint ${tint} out of range`);
  offset += SKULL_SIZE;
  const shell = readShell(view, buffer, offset);
  return { centre, radii, hairline, tint, shell: shell.shell };
}

function readShell(
  view: DataView, buffer: ArrayBuffer, offset: number,
): { shell: StrandHairSkull["shell"]; end: number } {
  if (offset === buffer.byteLength) return { shell: null, end: offset };
  if (buffer.byteLength < offset + 12) fail("truncated shell chunk");
  if (magicOf4(view, offset) !== "SHEL") fail("unknown trailing data after skull chunk");
  const nEl = view.getUint32(offset + 4, true);
  const nAz = view.getUint32(offset + 8, true);
  if (nEl < 4 || nEl > 64 || nAz < 8 || nAz > 128) fail(`shell size ${nEl}x${nAz} out of range`);
  if (buffer.byteLength < offset + 12 + nEl * nAz * 4) fail("truncated shell chunk");
  const k = new Float32Array(nEl * nAz);
  for (let i = 0; i < nEl * nAz; i++) {
    const v = view.getFloat32(offset + 12 + i * 4, true);
    if (!(v >= 0.3 && v <= 2.0)) fail(`shell k ${v} out of range`);
    k[i] = v;
  }
  const end = offset + 12 + nEl * nAz * 4;
  if (end !== buffer.byteLength) fail("unknown trailing data after shell chunk");
  return { shell: { nEl, nAz, k }, end };
}

function magicOf4(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
}

function pcgHash(v: number): number {  v = (Math.imul(v, 747796405) + 2891336453) >>> 0;
  const word = Math.imul((((v >>> ((v >>> 28) + 4)) ^ v) >>> 0), 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

function rand01(seed: number, k: number): number {
  return pcgHash((seed ^ Math.imul(k, 0x9E3779B9)) >>> 0) / 4294967296;
}

function guideAt(data: StrandHairData, guide: number, s: number, guidesOverride?: Float32Array): [number, number, number] {
  const p = data.pointsPerGuide;
  const x = Math.min(Math.max(s, 0), 1) * (p - 1);
  const i = Math.min(Math.floor(x), p - 2);
  const f = x - i;
  const base = (guide * p + i) * 4;
  const g = guidesOverride ?? data.guides;
  return [
    (g[base] as number) * (1 - f) + (g[base + 4] as number) * f,
    (g[base + 1] as number) * (1 - f) + (g[base + 5] as number) * f,
    (g[base + 2] as number) * (1 - f) + (g[base + 6] as number) * f,
  ];
}

/**
 * A30: hairline density of a child root (mirror of strand-hair.ts
 * hairlineDensity, which owns the shader length attribute). Computed from
 * the REST guide roots, exactly as the shipped lenAttr and
 * build_canonical.py's hairline_density do.
 */
export function childHairlineDensity(data: StrandHairData, child: number): number {
  const skull = data.skull;
  if (!skull) return 1;
  const w0 = data.childW0[child] as number;
  const w1 = data.childW1[child] as number;
  const w2 = 1 - w0 - w1;
  const rootAt = (g: number, axis: number): number =>
    data.guides[(g * data.pointsPerGuide + 0) * 4 + axis] as number;
  const root: [number, number, number] = [0, 1, 2].map((axis) =>
    w0 * rootAt(data.childG0[child] as number, axis)
    + w1 * rootAt(data.childG1[child] as number, axis)
    + w2 * rootAt(data.childG2[child] as number, axis)) as [number, number, number];
  const unit = root.map((v, axis) => (v - (skull.centre[axis] as number)) / (skull.radii[axis] as number));
  const [x, y, z] = unit as [number, number, number];
  if (z <= 0) return 1;
  const bin = ((Math.atan2(x, z) + Math.PI) / (2 * Math.PI)) * 16 - 0.5;
  const low = Math.floor(bin);
  const line = (skull.hairline[(low + 16) % 16] as number) * (1 - bin + low)
    + (skull.hairline[(low + 17) % 16] as number) * (bin - low);
  const above = (y / (Math.hypot(x, y, z) || 1) - line - 0.02) / 0.16;
  return Math.min(Math.max(above, 0.1), 1);
}

/**
 * A30: the length scale actually drawn for a child (the shader's aLen):
 * full lengthScale with probability hairlineDensity (by seed), else the
 * 0.06 short baby-hair length. The A29 raw bake used childPoint directly
 * (always full length), depositing baby hairs the renderer never draws.
 */
export function effectiveChildLengthScale(data: StrandHairData, child: number): number {
  if (!Number.isInteger(child) || child < 0 || child >= data.childCount) fail(`child ${child} out of range`);
  // A30: hairline density depends only on immutable rest roots/skull/seed, so
  // cache the per-child array once per parsed asset (bakes evaluate every
  // drawn point of every child — recomputing atan2 per point is pure waste).
  let cached = effectiveLengthCache.get(data);
  if (!cached || cached.length !== data.childCount) {
    cached = new Float32Array(data.childCount);
    for (let c = 0; c < data.childCount; c++) {
      const seed01 = (data.childSeed[c] as number) / 2 ** 32;
      cached[c] = seed01 < childHairlineDensity(data, c) ? (data.childLengthScale[c] as number) : 0.06;
    }
    effectiveLengthCache.set(data, cached);
  }
  return cached[child] as number;
}

const effectiveLengthCache = new WeakMap<StrandHairData, Float32Array>();

function childPointWithLength(data: StrandHairData, child: number, t: number, lengthScale: number, guidesOverride?: Float32Array): [number, number, number] {
  if (!Number.isInteger(child) || child < 0 || child >= data.childCount) fail(`child ${child} out of range`);
  const w0 = data.childW0[child] as number;
  const w1 = data.childW1[child] as number;
  const w2 = 1 - w0 - w1;
  const s = t * lengthScale;
  const guides = [
    data.childG0[child] as number, data.childG1[child] as number, data.childG2[child] as number];
  const weights = [w0, w1, w2];
  const gp0 = guideAt(data, guides[0] as number, s, guidesOverride);
  const gp1 = guideAt(data, guides[1] as number, s, guidesOverride);
  const gp2 = guideAt(data, guides[2] as number, s, guidesOverride);
  const gps = [gp0, gp1, gp2];
  const p: [number, number, number] = [0, 0, 0];
  for (let j = 0; j < 3; j++) {
    const gp = gps[j] as [number, number, number];
    const w = weights[j] as number;
    p[0] += w * (gp[0] as number);
    p[1] += w * (gp[1] as number);
    p[2] += w * (gp[2] as number);
  }
  const clumpT = data.clump * t;
  p[0] += ((gp0[0] as number) - (p[0] as number)) * clumpT;
  p[1] += ((gp0[1] as number) - (p[1] as number)) * clumpT;
  p[2] += ((gp0[2] as number) - (p[2] as number)) * clumpT;
  if (data.frizz > 0) {
    const seed = data.childSeed[child] as number;
    const freq = 2 + 3 * rand01(seed, 8);
    const sa = Math.sin(2 * Math.PI * (freq * t + rand01(seed, 0)));
    const cb = Math.cos(2 * Math.PI * (freq * t + rand01(seed, 1)));
    const amp = data.frizz * t;
    for (let a = 0; a < 3; a++) {
      const av = rand01(seed, 2 + a) * 2 - 1;
      const bv = rand01(seed, 5 + a) * 2 - 1;
      (p as number[])[a] = (p[a] as number) + amp * (sa * av + cb * bv);
    }
  }
  return p;
}

/**
 * Reference reconstruction of child `c` at `t` in [0,1] at full lengthScale;
 * mirrors internal/hair.ChildPoint. The legacy coarse occlusion bake keeps
 * using this (A30: legacy bake preserved independently).
 */
export function childPoint(data: StrandHairData, child: number, t: number, guidesOverride?: Float32Array): [number, number, number] {
  if (!Number.isInteger(child) || child < 0 || child >= data.childCount) fail(`child ${child} out of range`);
  return childPointWithLength(data, child, t, data.childLengthScale[child] as number, guidesOverride);
}

/**
 * A30: reconstruction of the strand as actually DRAWN (shader aLen =
 * effectiveChildLengthScale). The advanced raw density grid deposits this
 * geometry, matching build_canonical.py's keepLen and the ribbon vertices.
 */
export function childPointDrawn(data: StrandHairData, child: number, t: number, guidesOverride?: Float32Array): [number, number, number] {
  return childPointWithLength(data, child, t, effectiveChildLengthScale(data, child), guidesOverride);
}

/** Least-squares sphere through the guide roots (fallback skull when no chunk). */
export function fitSphere(
  guides: Float32Array, g: number, p: number,
): { centre: [number, number, number]; radius: number } {
  const a: number[][] = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]];
  for (let guide = 0; guide < g; guide++) {
    const b = (guide * p) * 4;
    const x = guides[b] as number;
    const y = guides[b + 1] as number;
    const z = guides[b + 2] as number;
    const row = [2 * x, 2 * y, 2 * z, 1];
    const rhs = x * x + y * y + z * z;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        (a[r] as number[])[c] = ((a[r] as number[])[c] as number) + (row[r] as number) * (row[c] as number);
      }
      (a[r] as number[])[4] = ((a[r] as number[])[4] as number) + (row[r] as number) * rhs;
    }
  }
  for (let col = 0; col < 4; col++) {
    let piv = col;
    for (let r = col + 1; r < 4; r++) {
      if (Math.abs((a[r] as number[])[col] as number) > Math.abs((a[piv] as number[])[col] as number)) piv = r;
    }
    const tmp = a[col] as number[];
    a[col] = a[piv] as number[];
    a[piv] = tmp;
    const div = (a[col] as number[])[col] as number;
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = ((a[r] as number[])[col] as number) / div;
      for (let c = col; c < 5; c++) {
        (a[r] as number[])[c] = ((a[r] as number[])[c] as number) - f * ((a[col] as number[])[c] as number);
      }
    }
  }
  const cx = ((a[0] as number[])[4] as number) / ((a[0] as number[])[0] as number);
  const cy = ((a[1] as number[])[4] as number) / ((a[1] as number[])[1] as number);
  const cz = ((a[2] as number[])[4] as number) / ((a[2] as number[])[2] as number);
  const kk = ((a[3] as number[])[4] as number) / ((a[3] as number[])[3] as number);
  return { centre: [cx, cy, cz], radius: Math.sqrt(Math.max(kk + cx * cx + cy * cy + cz * cz, 1e-8)) };
}

/** Baked head-local occlusion volume: per-cell transmittance to the groom boundary. */
export type HairOcclusion = {
  nx: number;
  ny: number;
  nz: number;
  min: [number, number, number];
  cell: number;
  /** RGBA float: +x/+y/+z transmittance in RGB, 1 in A. */
  plus: Float32Array;
  /** RGBA float: -x/-y/-z transmittance in RGB, 1 in A. */
  minus: Float32Array;
  /**
   * A27: same six-axis transmittances EXCLUDING the centre cell's own density
   * (prefix accumulated before adding the sampled cell). The advanced physical
   * path samples these so a fibre's own cell does not self-extinguish its
   * reflection lobe — the inclusive grids above remain the legacy path's.
   */
  plusExcl: Float32Array;
  minusExcl: Float32Array;
  /**
   * A27: raw (unblurred, nearest-cell) length-density per cell, for the
   * advanced native directional raymarch. The blurred density behind
   * plus/minus spreads a ~2-cell halo outside the groom surface, which makes
   * every outward ray look optically thick; the raw grid keeps the surface
   * where the strands actually are (the Cycles/harness shadow-ray analogue).
   */
  densityRaw: Float32Array;
  /**
   * A34 S1: fine raymarch grid geometry IN THE SHARED PHYSICAL TRANSPORT
   * FRAME (hair-transport-frame.ts): bounds are the padded bbox of the
   * actual projected drawn points after the local->frame transform, cell
   * is physical metres, kappa is deposited weight / frame cell volume.
   * The world integral is sum(densityRaw)*cell^3 (no determinant factor —
   * the frame already carries the groom's physical scale/rotation).
   * Deposits outside the asset bounds are never clamped into boundary
   * cells (escaped weight is reported in densityRawStats).
   */
  densityNx: number;
  densityNy: number;
  densityNz: number;
  densityCell: number;
  densityMin: [number, number, number];
  /** A30: conservative accounting for the raw grid (m^2 length*diameter). */
  densityRawStats: ConservativeDensityStats;
  /**
   * A34: the transport frame this bake deposited into (identity when no
   * groom transform was supplied — the legacy local bake).
   */
  transportFrame: TransportFrame;
  /**
   * Informational |det(groom 3x3)| of the supplied groom matrix (1 for a
   * frame-less bake). Retained for diagnostics only; A34 accounting does
   * NOT multiply by it (frame coordinates are already physical).
   */
  densityWorldDet: number;
};

/** Beer-Lambert extinction scale applied to the baked occlusion volume. */
export const OCCLUSION_K = 1.0;
/**
 * Grid cell edge in metres, the same for every groom so a long ponytail is not
 * baked coarser than a bob. 7 mm matches the 48-cell grid the shipped bobs used
 * (6.8-7.1 mm); finer cells resolve the gaps between crown strands and read as
 * bright rays.
 */
export const OCCLUSION_CELL_M = 0.007;
/** Longest grid side in cells; the cell grows past OCCLUSION_CELL_M only for oversize bounds. */
export const OCCLUSION_MAX_CELLS = 160;
/**
 * Uniform groom sample cap for the LEGACY coarse grids only. A30: the
 * advanced raw grid deposits every drawn LOD0 child (no cap, no rescale).
 */
export const OCCLUSION_SAMPLES = 12000;
/** A30: padding (fine cells) around the projected drawn-point bbox of the raw grid. */
/** A31 S1: padding is now ONE 5 mm cell, the shared convention with the harness density grid (cellM 0.005, pad 1). */
export const DENSITY_RAW_PAD_CELLS = 1;
/** A31 S1: shared raw density cell (m) in the consumer frame — harness and runtime identical. */
export const DENSITY_RAW_CELL_M = 0.005;
/** Segments sampled per strand when accumulating optical density. */
const OCCLUSION_STRAND_SAMPLES = 64;
/** Visual ribbons may be wider than a physical fibre; do not turn that styling width into extra extinction. */
export const OCCLUSION_FIBER_DIAMETER_M = 0.00014;
/** Low-pass the density itself so sub-cell sleek layers do not reappear as 7 mm lighting bands. */
export const OCCLUSION_DENSITY_BLUR_PASSES = 3;

function blurHairDensity(
  initial: Float64Array,
  nx: number,
  ny: number,
  nz: number,
): Float64Array {
  const at = (x: number, y: number, z: number): number => (z * ny + y) * nx + x;
  let source: Float64Array<ArrayBufferLike> = initial;
  let target: Float64Array<ArrayBufferLike> = new Float64Array(initial.length);
  const swap = (): void => {
    const previous = source;
    source = target;
    target = previous;
  };
  for (let pass = 0; pass < OCCLUSION_DENSITY_BLUR_PASSES; pass++) {
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      target[at(x, y, z)] = (
        (source[at(Math.max(0, x - 1), y, z)] as number)
        + 2 * (source[at(x, y, z)] as number)
        + (source[at(Math.min(nx - 1, x + 1), y, z)] as number)
      ) * 0.25;
    }
    swap();
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      target[at(x, y, z)] = (
        (source[at(x, Math.max(0, y - 1), z)] as number)
        + 2 * (source[at(x, y, z)] as number)
        + (source[at(x, Math.min(ny - 1, y + 1), z)] as number)
      ) * 0.25;
    }
    swap();
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      target[at(x, y, z)] = (
        (source[at(x, y, Math.max(0, z - 1))] as number)
        + 2 * (source[at(x, y, z)] as number)
        + (source[at(x, y, Math.min(nz - 1, z + 1))] as number)
      ) * 0.25;
    }
    swap();
  }
  return source;
}

/**
 * Bake an occlusion volume from the REST pose on the CPU: a head-local grid
 * over the groom bounds where each cell holds summed strand length times width
 * over cell volume. Skull self-shadow is evaluated analytically in the shader
 * so its hard surface cannot alias against thin, sleek hair layers. Density is converted to
 * transmittance exp(-k*depth) along six axes with prefix sums in linear time.
 */
/**
 * A29: optional body-capsule projection for the RAW (advanced-only) deposit.
 * The shader raymarches the raw grid from body-projected strand positions
 * (hairStrandPoint includes hairProjectBody) and the harness canonical
 * points are body-projected, so raw deposits land on the projected segment
 * midpoints. The coarse grids keep their historic unprojected deposits
 * (legacy path unchanged).
 */
export type HairOcclusionRawProjection = {
  capsulesPacked: ArrayLike<number>;
  enabled: boolean;
};

/**
 * Free-parameter width over which body-capsule projection ramps in (H7):
 * guide points with free `w == 0` are pinned to the scalp section and are
 * not moved by neck/body capsules at all; the projection blends in with a
 * smoothstep over `0 <= w <= HAIR_BODY_PROJECTION_FREE_WIDTH` and is full
 * beyond it. Mirrored in strand-hair.ts (strandGLSL) and the parity tools.
 */
export const HAIR_BODY_PROJECTION_FREE_WIDTH = 0.15;

/** Blend weight (0..1) of body-capsule projection for a guide free parameter. */
export function hairBodyProjectionWeight(free: number): number {
  const t = Math.min(Math.max(free / HAIR_BODY_PROJECTION_FREE_WIDTH, 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Tied-flat groom (H8): a majority of guides pin at least a quarter of
 * their arc at w == 0 (root to tie). Loose grooms pin only the root point
 * (pinned arc 0); gathered grooms pin the whole scalp section.
 */
export function hasTiedFlatSection(data: StrandHairData): boolean {
  const p = data.pointsPerGuide;
  if (data.guideCount <= 0 || p < 2) return false;
  let tiedGuides = 0;
  for (let g = 0; g < data.guideCount; g++) {
    let total = 0;
    let pinned = 0;
    for (let i = 1; i < p; i++) {
      const b = (g * p + i) * 4;
      const len = Math.hypot(
        (data.guides[b] as number) - (data.guides[b - 4] as number),
        (data.guides[b + 1] as number) - (data.guides[b - 3] as number),
        (data.guides[b + 2] as number) - (data.guides[b - 2] as number),
      );
      total += len;
      if ((data.guides[b - 1] as number) <= 0 && (data.guides[b + 3] as number) <= 0) pinned += len;
    }
    if (total > 0 && pinned / total > 0.25) tiedGuides++;
  }
  return tiedGuides * 2 > data.guideCount;
}

/** Mirror of the shader's hairProjectBody (two passes over <=6 capsules).
 * With `free` given, the displacement is scaled by hairBodyProjectionWeight:
 * pinned points (free 0) do not move, free points move fully. */
export function projectPointOutOfCapsules(
  p: [number, number, number],
  capsulesPacked: ArrayLike<number>,
  free?: number,
): [number, number, number] {
  const orig: [number, number, number] = [p[0], p[1], p[2]];
  let [x, y, z] = p;
  const count = Math.min(6, Math.floor(capsulesPacked.length / 7));
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < count; i++) {
      const o = i * 7;
      const ax = capsulesPacked[o] as number, ay = capsulesPacked[o + 1] as number, az = capsulesPacked[o + 2] as number;
      const bx = capsulesPacked[o + 3] as number, by = capsulesPacked[o + 4] as number, bz = capsulesPacked[o + 5] as number;
      const radius = capsulesPacked[o + 6] as number;
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const ab2 = abx * abx + aby * aby + abz * abz;
      const u = ab2 > 1e-12
        ? Math.min(Math.max(((x - ax) * abx + (y - ay) * aby + (z - az) * abz) / ab2, 0), 1) : 0;
      const qx = ax + abx * u, qy = ay + aby * u, qz = az + abz * u;
      let dx = x - qx, dy = y - qy, dz = z - qz;
      let dl = Math.hypot(dx, dy, dz);
      if (dl < radius) {
        if (dl < 1e-8) {
          if (Math.abs(abx) < Math.abs(aby)) { dx = 0; dy = -abz; dz = aby; }
          else { dx = -abz; dy = 0; dz = abx; }
          dl = Math.max(Math.hypot(dx, dy, dz), 1);
        }
        x = qx + dx * (radius / dl);
        y = qy + dy * (radius / dl);
        z = qz + dz * (radius / dl);
      }
    }
  }
  if (free !== undefined) {
    const w = hairBodyProjectionWeight(free);
    if (w <= 0) return orig;
    if (w < 1) return [orig[0] + (x - orig[0]) * w, orig[1] + (y - orig[1]) * w, orig[2] + (z - orig[2]) * w];
  }
  return [x, y, z];
}

/** Guide free parameter at normalized arclength s (mirror of the .w channel of the shader's hairGuideAt4). */
export function guideFreeAt(
  data: StrandHairData, guide: number, s: number, guidesOverride?: Float32Array,
): number {
  const p = data.pointsPerGuide;
  const x = Math.min(Math.max(s, 0), 1) * (p - 1);
  const i = Math.min(Math.floor(x), p - 2);
  const f = x - i;
  const base = (guide * p + i) * 4;
  const g = guidesOverride ?? data.guides;
  return (g[base + 3] as number) * (1 - f) + (g[base + 7] as number) * f;
}

/** Child free parameter at t: the parent-weight blend of the guides' w at
 * s=t*aLen, where aLen is the drawn (effective) length scale the vertex
 * shader samples its guides at. */
export function childFreeParameter(
  data: StrandHairData, child: number, t: number, guidesOverride?: Float32Array,
): number {
  if (!Number.isInteger(child) || child < 0 || child >= data.childCount) fail(`child ${child} out of range`);
  const w0 = data.childW0[child] as number;
  const w1 = data.childW1[child] as number;
  const s = t * effectiveChildLengthScale(data, child);
  return w0 * guideFreeAt(data, data.childG0[child] as number, s, guidesOverride)
    + w1 * guideFreeAt(data, data.childG1[child] as number, s, guidesOverride)
    + (1 - w0 - w1) * guideFreeAt(data, data.childG2[child] as number, s, guidesOverride);
}

export function bakeHairOcclusion(
  data: StrandHairData,
  guidesOverride?: Float32Array,
  rawProjection?: HairOcclusionRawProjection,
  opts?: {
    groomMatrixWorld?: ArrayLike<number> | undefined;
    /** A34: explicit shared transport frame (takes precedence over groomMatrixWorld). */
    transportFrame?: TransportFrame | undefined;
  },
): HairOcclusion {
  if (guidesOverride && guidesOverride.length !== data.guides.length) {
    fail(`guides override length ${guidesOverride.length} != guide floats ${data.guides.length}`);
  }
  const min: [number, number, number] = [data.boundsMin[0], data.boundsMin[1], data.boundsMin[2]];
  const ext = [0, 1, 2].map((d) => Math.max(1e-6, data.boundsMax[d] as number - (min[d] as number)));
  const longest = Math.max(ext[0] as number, ext[1] as number, ext[2] as number);
  const cell = Math.max(OCCLUSION_CELL_M, longest / OCCLUSION_MAX_CELLS);
  const nx = Math.max(1, Math.ceil((ext[0] as number) / cell));
  const ny = Math.max(1, Math.ceil((ext[1] as number) / cell));
  const nz = Math.max(1, Math.ceil((ext[2] as number) / cell));
  const rho = new Float64Array(nx * ny * nz);
  // A27 fine raymarch density grid (cell/3): the coarse 7mm grid smears the
  // groom surface over a full cell under trilinear sampling, spuriously
  // extinguishing surface strands; the fine grid keeps the surface honest.
  // A30: the raw grid is filled by a SEPARATE pass below (conservative
  // deposition of every drawn strand at its LOD0 nodes, projected endpoints,
  // padded bbox) — the legacy coarse deposit here is unchanged.
  // A31 S1: the raw grid now uses the SHARED 5 mm convention (harness
  // computePointOpticalDepth cellM) instead of cell/3, so both consumers
  // raymarch the same cell/step/origin/filter field. `cell` above remains
  // the legacy coarse-grid cell only.
  let densityCell = DENSITY_RAW_CELL_M;
  const vol = cell * cell * cell;
  let volFine = densityCell * densityCell * densityCell;
  const at = (x: number, y: number, z: number): number => (z * ny + y) * nx + x;
  const deposit = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number): void => {
    const len = Math.hypot(bx - ax, by - ay, bz - az);
    if (!(len > 0)) return;
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const mz = (az + bz) / 2;
    // Trilinear splat about cell centres: nearest-cell binning of segments
    // thinner than a cell aliases into concentric light/dark bands on a sleek
    // layer (pony-d2 ring amplitude 0.0026 -> 0.0002 offline).
    const fx = (mx - (min[0] as number)) / cell - 0.5;
    const fy = (my - (min[1] as number)) / cell - 0.5;
    const fz = (mz - (min[2] as number)) / cell - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const ty = fy - y0;
    const tz = fz - z0;
    const d = (len * w) / vol;
    for (let k = 0; k < 8; k++) {
      const dx = k & 1;
      const dy = (k >> 1) & 1;
      const dz = (k >> 2) & 1;
      const share = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz);
      const ix = Math.min(nx - 1, Math.max(0, x0 + dx));
      const iy = Math.min(ny - 1, Math.max(0, y0 + dy));
      const iz = Math.min(nz - 1, Math.max(0, z0 + dz));
      rho[at(ix, iy, iz)] = (rho[at(ix, iy, iz)] as number) + d * share;
    }
  };

  const lod0 = data.lods[0];
  const width = Math.min(
    data.baseWidth * (lod0 ? lod0.widthScale : 1),
    OCCLUSION_FIBER_DIAMETER_M,
  );
  const garr = guidesOverride ?? data.guides;
  if (!lod0 || lod0.source === 1) {
    const total = data.guideCount;
    const n = Math.min(total, OCCLUSION_SAMPLES);
    const scale = total / Math.max(n, 1);
    const step = Math.max(1, Math.floor(data.pointsPerGuide / 32));
    for (let s = 0; s < n; s++) {
      const g = Math.min(total - 1, Math.floor((s * total) / n));
      let px = 0;
      let py = 0;
      let pz = 0;
      let first = true;
      for (let i = 0; i < data.pointsPerGuide; i += step) {
        const b = (g * data.pointsPerGuide + i) * 4;
        const x = garr[b] as number;
        const y = garr[b + 1] as number;
        const z = garr[b + 2] as number;
        if (!first) {
          deposit(px, py, pz, x, y, z, width * scale);
        }
        px = x;
        py = y;
        pz = z;
        first = false;
      }
      const b = (g * data.pointsPerGuide + data.pointsPerGuide - 1) * 4;
      deposit(px, py, pz, garr[b] as number, garr[b + 1] as number, garr[b + 2] as number, width * scale);
    }
  } else {
    const total = lod0.strands;
    const n = Math.min(data.childCount, OCCLUSION_SAMPLES);
    const scale = total / Math.max(n, 1);
    for (let s = 0; s < n; s++) {
      const c = Math.min(data.childCount - 1, Math.floor((s * data.childCount) / n));
      const childW = data.childWidthScale?.[c] ?? 1;
      let prev = childPoint(data, c, 0, guidesOverride);
      for (let i = 1; i <= OCCLUSION_STRAND_SAMPLES; i++) {
        const cur = childPoint(data, c, i / OCCLUSION_STRAND_SAMPLES, guidesOverride);
        // Per-child width scales deposits: finer baby hairs extinct less.
        deposit(prev[0], prev[1], prev[2], cur[0], cur[1], cur[2],
          width * scale * childW);
        prev = cur;
      }
    }
  }

  // A30 raw (advanced-only) grid: every DRAWN LOD0 strand, at its drawn
  // segment nodes (lod0.segments; nurse 31 / robert 9), with the drawn
  // length override (childPointDrawn) and harness-canonical tapered
  // diameter (baseWidth*lod0WidthScale*childWidthScale*taper). Endpoints are
  // body-projected BEFORE lengths are computed when rawProjection is enabled
  // (matching the shader's hairProjectBody sample positions and the canonical
  // geometry). Deposition is the shared conservative midpoint routine on a
  // grid padded around the projected-point bbox — nothing is clamped into
  // boundary cells and escaped weight is reported in densityRawStats.
  let rawStats: ConservativeDensityStats = {
    rawWeight: 0, depositedWeight: 0, escapedWeight: 0,
    segmentCount: 0, subintervalCount: 0, childrenDeposited: 0,
  };
  let rhoRaw = new Float32Array(1);
  let densityMin: [number, number, number] = [min[0] as number, min[1] as number, min[2] as number];
  let fnx = 1, fny = 1, fnz = 1;
  let densityWorldDet = 1;
  // A34 S1: resolve the shared physical transport frame. An explicit frame
  // wins; a supplied groom matrix derives its polar frame (validating
  // handedness/degeneracy); neither means the identity (local) frame.
  const transportFrame: TransportFrame = opts?.transportFrame
    ?? (opts?.groomMatrixWorld ? transportFrameFromMatrix4(opts.groomMatrixWorld) : identityTransportFrame());
  densityWorldDet = Math.abs(transportFrame.det);
  {
    const guideSource = !lod0 || lod0.source === 1;
    const rawStrands = guideSource ? data.guideCount : lod0.strands;
    const rawSegments = guideSource
      ? (lod0?.segments ?? Math.max(1, data.pointsPerGuide - 1))
      : lod0.segments;
    const rawBase = data.baseWidth * (lod0 ? lod0.widthScale : 1);
    const projectRaw = (p: [number, number, number], free: number): [number, number, number] =>
      rawProjection?.enabled ? projectPointOutOfCapsules(p, rawProjection.capsulesPacked, free) : p;
    const diameterAt = (c: number, t: number): number => {
      const childW = guideSource ? 1 : (data.childWidthScale?.[c] ?? 1);
      return rawBase * childW * (1 + (data.tipWidth - 1) * t);
    };
    if (rawStrands > 0 && rawSegments > 0) {
      const ptsPer = rawSegments + 1;
      // A34: cache FRAME points (body projection in groom-local space first,
      // then local->frame; physical diameters are applied exactly once by
      // the shared builder — no segment-ratio or determinant rescaling).
      const frameCache = new Float32Array(rawStrands * ptsPer * 3);
      const frameDiameters = new Float32Array(rawStrands * ptsPer);
      for (let c = 0; c < rawStrands; c++) {
        for (let k = 0; k < ptsPer; k++) {
          const t = k / rawSegments;
          const raw = guideSource
            ? guideAt(data, c, t, guidesOverride)
            : childPointDrawn(data, c, t, guidesOverride);
          const freeRaw = guideSource
            ? guideFreeAt(data, c, t, guidesOverride)
            : childFreeParameter(data, c, t, guidesOverride);
          const p = projectRaw(raw, freeRaw);
          for (const v of p) if (!Number.isFinite(v)) fail(`raw density point child ${c} k ${k} is not finite`);
          const pf = transformLocalPointToFrame(transportFrame, p);
          const o = (c * ptsPer + k) * 3;
          frameCache[o] = pf[0]; frameCache[o + 1] = pf[1]; frameCache[o + 2] = pf[2];
          frameDiameters[c * ptsPer + k] = diameterAt(c, t);
        }
      }
      // A34: ONE shared bounds/padding/origin/subdivision/deposition
      // implementation (buildConservativeDensity) over the frame points —
      // the same builder the harness uses on frame-transformed canonical
      // curves. Cell grows (x1.25) only to respect the 4M-cell cap.
      const built = buildConservativeDensity({
        childCount: rawStrands, pointsPerChild: ptsPer,
        points: frameCache, diameters: frameDiameters,
        cellM: densityCell, padCells: DENSITY_RAW_PAD_CELLS, maxCells: 4_000_000,
      });
      densityCell = built.grid.cell;
      densityMin = [...built.grid.min] as [number, number, number];
      fnx = built.grid.nx; fny = built.grid.ny; fnz = built.grid.nz;
      volFine = densityCell * densityCell * densityCell;
      rhoRaw = new Float32Array(fnx * fny * fnz);
      for (let i = 0; i < built.values.length; i++) rhoRaw[i] = (built.values[i] as number) / volFine;
      rawStats = built.stats;
    }
  }

  const density = blurHairDensity(rho, nx, ny, nz);
  const count = nx * ny * nz;
  const plus = new Float32Array(count * 4);
  const minus = new Float32Array(count * 4);
  const plusExcl = new Float32Array(count * 4);
  const minusExcl = new Float32Array(count * 4);
  const transmit = (acc: number): number => Math.min(1, Math.exp(-OCCLUSION_K * acc));
  for (let i = 0; i < count; i++) {
    plus[i * 4 + 3] = 1;
    minus[i * 4 + 3] = 1;
    plusExcl[i * 4 + 3] = 1;
    minusExcl[i * 4 + 3] = 1;
  }
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      let acc = 0;
      for (let x = nx - 1; x >= 0; x--) {
        plusExcl[at(x, y, z) * 4] = transmit(acc);
        acc += (density[at(x, y, z)] as number) * cell;
        plus[at(x, y, z) * 4] = transmit(acc);
      }
      acc = 0;
      for (let x = 0; x < nx; x++) {
        minusExcl[at(x, y, z) * 4] = transmit(acc);
        acc += (density[at(x, y, z)] as number) * cell;
        minus[at(x, y, z) * 4] = transmit(acc);
      }
    }
  }
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      let acc = 0;
      for (let y = ny - 1; y >= 0; y--) {
        plusExcl[at(x, y, z) * 4 + 1] = transmit(acc);
        acc += (density[at(x, y, z)] as number) * cell;
        plus[at(x, y, z) * 4 + 1] = transmit(acc);
      }
      acc = 0;
      for (let y = 0; y < ny; y++) {
        minusExcl[at(x, y, z) * 4 + 1] = transmit(acc);
        acc += (density[at(x, y, z)] as number) * cell;
        minus[at(x, y, z) * 4 + 1] = transmit(acc);
      }
    }
  }
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      let acc = 0;
      for (let z = nz - 1; z >= 0; z--) {
        plusExcl[at(x, y, z) * 4 + 2] = transmit(acc);
        acc += (density[at(x, y, z)] as number) * cell;
        plus[at(x, y, z) * 4 + 2] = transmit(acc);
      }
      acc = 0;
      for (let z = 0; z < nz; z++) {
        minusExcl[at(x, y, z) * 4 + 2] = transmit(acc);
        acc += (density[at(x, y, z)] as number) * cell;
        minus[at(x, y, z) * 4 + 2] = transmit(acc);
      }
    }
  }
  return { nx, ny, nz, min, cell, plus, minus, plusExcl, minusExcl, densityRaw: rhoRaw,
    densityNx: fnx, densityNy: fny, densityNz: fnz, densityCell, densityMin, densityRawStats: rawStats,
    transportFrame, densityWorldDet };
}
