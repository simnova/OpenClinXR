/**
 * A22 S1/S2: canonical frozen child centreline binary (CXRC v1) shared by the
 * advanced three.js harness and the Cycles reference, plus the directional
 * deep-opacity (optical depth) computation over those points.
 *
 * Layout (little-endian, metres): 128-byte header (magic CXRC, version,
 * childCount, pointsPerChild, segments, flags, baseWidth, tipWidth,
 * lod0WidthScale, clump, frizz), then childCount * pointsPerChild records of
 * 5 x f32: x, y, z (three-space WORLD), radius, bodyOcc. Built offline by
 * tools/openclinxr/asset-pipeline/hair/render-parity/build_canonical.py.
 * A26 S1: canonical-file parsing and capture layout stay parity-only here;
 * the deep-opacity raymarch itself is the shared runtime-owned
 * strand-hair/hair-optical-depth.ts (computeOpticalDepth below delegates).
 */
import { computePointOpticalDepth, type OpticalDepthSettings } from "../strand-hair/hair-optical-depth.js";

export type CanonicalHair = {
  childCount: number;
  pointsPerChild: number;
  segments: number;
  bodyProjectionApplied: boolean;
  baseWidth: number;
  tipWidth: number;
  lod0WidthScale: number;
  clump: number;
  frizz: number;
  /** childCount * pointsPerChild * 5: [x,y,z,radius,bodyOcc] per point. */
  records: Float32Array;
};

const HEADER = 128;
const STRIDE = 5;

export function parseCanonicalHair(buffer: ArrayBuffer): CanonicalHair {
  if (buffer.byteLength < HEADER) throw new Error(`canonical hair: too short (${buffer.byteLength} B)`);
  const view = new DataView(buffer);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "CXRC") throw new Error(`canonical hair: bad magic ${magic}`);
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`canonical hair: unsupported version ${version}`);
  const childCount = view.getUint32(8, true);
  const pointsPerChild = view.getUint32(12, true);
  const segments = view.getUint32(16, true);
  const flags = view.getUint32(20, true);
  const expected = HEADER + childCount * pointsPerChild * STRIDE * 4;
  if (buffer.byteLength !== expected) {
    throw new Error(`canonical hair: byteLength ${buffer.byteLength} != expected ${expected} (${childCount}x${pointsPerChild})`);
  }
  if (segments !== pointsPerChild - 1) throw new Error(`canonical hair: segments ${segments} != points-1`);
  const records = new Float32Array(buffer, HEADER, childCount * pointsPerChild * STRIDE);
  for (let i = 0; i < records.length; i += STRIDE) {
    const x = records[i] as number, y = records[i + 1] as number, z = records[i + 2] as number;
    const r = records[i + 3] as number, occ = records[i + 4] as number;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`canonical hair: non-finite point at record ${i / STRIDE}`);
    }
    if (!(r > 0) || !Number.isFinite(r)) throw new Error(`canonical hair: bad radius at record ${i / STRIDE}`);
    if (!(occ > 0 && occ <= 1)) throw new Error(`canonical hair: bad bodyOcc at record ${i / STRIDE}`);
  }
  return {
    childCount, pointsPerChild, segments,
    bodyProjectionApplied: (flags & 1) !== 0,
    baseWidth: view.getFloat32(24, true), tipWidth: view.getFloat32(28, true),
    lod0WidthScale: view.getFloat32(32, true), clump: view.getFloat32(36, true),
    frizz: view.getFloat32(40, true),
    records,
  };
}

/** Physical fibre radius (m) at strand parameter t — the shipped ribbon width formula halved. */
export function physicalRadiusM(
  baseWidth: number, lodWidthScale: number, childWidthScale: number, tipWidth: number, t: number,
): number {
  return 0.5 * baseWidth * lodWidthScale * childWidthScale * ((1 - t) + t * tipWidth);
}

/** three-space (x,y,z) -> Blender space (x,-z,y), matching the canonical manifest. */
export function threeToBlenderPoint(p: readonly [number, number, number]): [number, number, number] {
  return [p[0] as number, -(p[2] as number), p[1] as number];
}

export type { OpticalDepthSettings, PointOpticalDepthResult as OpticalDepthResult } from "../strand-hair/hair-optical-depth.js";
export { DEFAULT_OPTICAL_DEPTH } from "../strand-hair/hair-optical-depth.js";

/**
 * Directional deep opacity over the frozen canonical points. Delegates to
 * the shared runtime-owned raymarch (strand-hair/hair-optical-depth.ts);
 * the stride-5 canonical records are unpacked to points + diameters here.
 * Transmittance = exp(-OD).
 */
export function computeOpticalDepth(
  hair: CanonicalHair, lightDir: readonly [number, number, number],
  settings: OpticalDepthSettings = { cellM: 0.005, qext: 1.0, stepFraction: 1.0, maxSteps: 160 },
): { od: Float32Array; settings: OpticalDepthSettings & { effectiveCellM: number }; odMin: number; odMax: number; odMean: number } {
  const nPts = hair.childCount * hair.pointsPerChild;
  const points = new Float32Array(nPts * 3);
  const diameters = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * STRIDE;
    points[i * 3] = hair.records[b] as number;
    points[i * 3 + 1] = hair.records[b + 1] as number;
    points[i * 3 + 2] = hair.records[b + 2] as number;
    diameters[i] = 2 * (hair.records[b + 3] as number);
  }
  return computePointOpticalDepth({
    childCount: hair.childCount, pointsPerChild: hair.pointsPerChild,
    points, diameters, lightDir, settings,
  });
}

/** Beer-Lambert transmittance from an optical-depth array. */
export function transmittanceFromOd(od: Float32Array, scale = 1): Float32Array {
  const out = new Float32Array(od.length);
  for (let i = 0; i < od.length; i++) out[i] = Math.exp(-(od[i] as number) * scale);
  return out;
}
