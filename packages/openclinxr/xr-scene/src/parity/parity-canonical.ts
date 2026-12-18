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
 * This module is parity-capture-only; nothing here touches production
 * strand shading.
 */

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

export type OpticalDepthSettings = {
  /** Density-grid cell edge (m). */
  cellM: number;
  /** Extinction efficiency multiplier on geometric projected area (1 = cylinders block their diameter). */
  qext: number;
  /** Raymarch step divisor: step = cellM * stepFraction. */
  stepFraction: number;
  /** Hard cap on raymarch steps per point (bbox exit usually stops earlier). */
  maxSteps: number;
};

export const DEFAULT_OPTICAL_DEPTH: OpticalDepthSettings = {
  cellM: 0.005, qext: 1.0, stepFraction: 1.0, maxSteps: 160,
};

export type OpticalDepthResult = {
  /** Per-point optical depth toward the light direction (>= 0). */
  od: Float32Array;
  settings: OpticalDepthSettings & { effectiveCellM: number };
  odMin: number; odMax: number; odMean: number;
};

/**
 * Directional deep opacity: accumulate fibre length density * diameter
 * (extinction coefficient kappa, 1/m) in a 3D grid over the frozen points,
 * then raymarch each point toward `lightDir` (unit, pointing FROM the point
 * TOWARD the light). OD is a sum of non-negative terms along the ray, so it
 * is monotone non-decreasing as the sample moves away from the light along
 * any straight line through the volume (tested). Transmittance = exp(-OD).
 */
export function computeOpticalDepth(
  hair: CanonicalHair, lightDir: readonly [number, number, number],
  settings: OpticalDepthSettings = DEFAULT_OPTICAL_DEPTH,
): OpticalDepthResult {
  const rec = hair.records;
  const nPts = hair.childCount * hair.pointsPerChild;
  const L = Math.hypot(lightDir[0], lightDir[1], lightDir[2]);
  if (!(L > 0)) throw new Error("optical depth: zero light direction");
  const ld: [number, number, number] = [lightDir[0] / L, lightDir[1] / L, lightDir[2] / L];
  let cell = settings.cellM;
  // bbox
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < nPts; i++) {
    const b = i * STRIDE;
    minX = Math.min(minX, rec[b] as number); maxX = Math.max(maxX, rec[b] as number);
    minY = Math.min(minY, rec[b + 1] as number); maxY = Math.max(maxY, rec[b + 1] as number);
    minZ = Math.min(minZ, rec[b + 2] as number); maxZ = Math.max(maxZ, rec[b + 2] as number);
  }
  let nx = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
  let ny = Math.max(1, Math.ceil((maxY - minY) / cell) + 1);
  let nz = Math.max(1, Math.ceil((maxZ - minZ) / cell) + 1);
  while (nx * ny * nz > 4_000_000) {
    cell *= 1.25;
    nx = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
    ny = Math.max(1, Math.ceil((maxY - minY) / cell) + 1);
    nz = Math.max(1, Math.ceil((maxZ - minZ) / cell) + 1);
  }
  const cellVol = cell * cell * cell;
  // kappa numerator per cell: sum over fibre samples of (2*radius * sampleLength)
  const kappaNum = new Float32Array(nx * ny * nz);
  const sampleStep = cell * 0.5;
  const addSample = (x: number, y: number, z: number, w: number): void => {
    const ix = Math.floor((x - minX) / cell), iy = Math.floor((y - minY) / cell), iz = Math.floor((z - minZ) / cell);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) return;
    kappaNum[(iz * ny + iy) * nx + ix] = (kappaNum[(iz * ny + iy) * nx + ix] as number) + w;
  };
  for (let c = 0; c < hair.childCount; c++) {
    for (let j = 0; j < hair.pointsPerChild - 1; j++) {
      const a = (c * hair.pointsPerChild + j) * STRIDE;
      const b = a + STRIDE;
      const ax = rec[a] as number, ay = rec[a + 1] as number, az = rec[a + 2] as number;
      const bx = rec[b] as number, by = rec[b + 1] as number, bz = rec[b + 2] as number;
      const len = Math.hypot(bx - ax, by - ay, bz - az);
      const steps = Math.max(1, Math.ceil(len / sampleStep));
      const w = ((rec[a + 3] as number) + (rec[b + 3] as number)) * len / steps; // diameter * sample length (x2r * ds)
      for (let s = 0; s <= steps; s++) {
        const f = s / steps;
        addSample(ax + (bx - ax) * f, ay + (by - ay) * f, az + (bz - az) * f, w * 0.5);
      }
    }
  }
  const stepLen = cell * settings.stepFraction;
  const od = new Float32Array(nPts);
  let odMin = Infinity, odMax = -Infinity, odSum = 0;
  for (let i = 0; i < nPts; i++) {
    const b = i * STRIDE;
    let x = rec[b] as number, y = rec[b + 1] as number, z = rec[b + 2] as number;
    let acc = 0;
    for (let s = 0; s < settings.maxSteps; s++) {
      x += (ld[0] as number) * stepLen; y += (ld[1] as number) * stepLen; z += (ld[2] as number) * stepLen;
      const ix = Math.floor((x - minX) / cell), iy = Math.floor((y - minY) / cell), iz = Math.floor((z - minZ) / cell);
      if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) break;
      const idx = (iz * ny + iy) * nx + ix;
      acc += ((kappaNum[idx] as number) / cellVol) * settings.qext * stepLen;
    }
    od[i] = acc;
    odMin = Math.min(odMin, acc); odMax = Math.max(odMax, acc); odSum += acc;
  }
  return {
    od,
    settings: { ...settings, effectiveCellM: cell },
    odMin: odMin === Infinity ? 0 : odMin, odMax, odMean: odSum / Math.max(nPts, 1),
  };
}

/** Beer-Lambert transmittance from an optical-depth array. */
export function transmittanceFromOd(od: Float32Array, scale = 1): Float32Array {
  const out = new Float32Array(od.length);
  for (let i = 0; i < od.length; i++) out[i] = Math.exp(-(od[i] as number) * scale);
  return out;
}
