/**
 * A26 S1: shared directional deep-opacity (optical depth) over frozen fibre
 * points, extracted from parity-canonical.ts so both the parity harness and
 * runtime-side diagnostics/tests consume one implementation. The production
 * advanced shader itself reads the baked groom-density grid
 * (strand-hair-file.ts bakeHairOcclusion) per fragment; this CPU raymarch
 * is the reference computation the parity per-vertex cluster OD and the
 * production grid both approximate, and the source of the recorded OD
 * statistics in evidence.
 *
 * OD accumulates fibre length density * diameter (extinction coefficient
 * kappa, 1/m) in a 3D grid, then raymarches each point toward lightDir
 * (unit, FROM point TOWARD light). OD is monotone non-decreasing along any
 * straight line through the volume (tested in parity-canonical.test).
 */
export type OpticalDepthSettings = {
  cellM: number;
  qext: number;
  stepFraction: number;
  maxSteps: number;
};

export const DEFAULT_OPTICAL_DEPTH: OpticalDepthSettings = {
  cellM: 0.005, qext: 1.0, stepFraction: 1.0, maxSteps: 160,
};

export type PointOpticalDepthResult = {
  od: Float32Array;
  settings: OpticalDepthSettings & { effectiveCellM: number };
  odMin: number;
  odMax: number;
  odMean: number;
};

/**
 * @param points xyz interleaved, child-major: index (child*pointsPerChild + j)*3.
 * @param diameters per-point fibre diameter (2*radius), same ordering.
 */
export function computePointOpticalDepth(args: {
  childCount: number;
  pointsPerChild: number;
  points: Float32Array;
  diameters: Float32Array;
  lightDir: readonly [number, number, number];
  settings?: OpticalDepthSettings;
}): PointOpticalDepthResult {
  const settings = args.settings ?? DEFAULT_OPTICAL_DEPTH;
  const { childCount, pointsPerChild, points: rec } = args;
  const nPts = childCount * pointsPerChild;
  const L = Math.hypot(args.lightDir[0], args.lightDir[1], args.lightDir[2]);
  if (!(L > 0)) throw new Error("optical depth: zero light direction");
  const ld: [number, number, number] = [args.lightDir[0] / L, args.lightDir[1] / L, args.lightDir[2] / L];
  let cell = settings.cellM;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < nPts; i++) {
    const b = i * 3;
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
  const kappaNum = new Float32Array(nx * ny * nz);
  const sampleStep = cell * 0.5;
  const addSample = (x: number, y: number, z: number, w: number): void => {
    const ix = Math.floor((x - minX) / cell), iy = Math.floor((y - minY) / cell), iz = Math.floor((z - minZ) / cell);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) return;
    kappaNum[(iz * ny + iy) * nx + ix] = (kappaNum[(iz * ny + iy) * nx + ix] as number) + w;
  };
  for (let c = 0; c < childCount; c++) {
    for (let j = 0; j < pointsPerChild - 1; j++) {
      const a = (c * pointsPerChild + j) * 3;
      const b = a + 3;
      const ax = rec[a] as number, ay = rec[a + 1] as number, az = rec[a + 2] as number;
      const bx = rec[b] as number, by = rec[b + 1] as number, bz = rec[b + 2] as number;
      const len = Math.hypot(bx - ax, by - ay, bz - az);
      const steps = Math.max(1, Math.ceil(len / sampleStep));
      // Average diameter * sample length (matches the parity canonical form
      // (r_a + r_b) * len / steps with r = diameter/2).
      const w = (((args.diameters[c * pointsPerChild + j] as number) + (args.diameters[c * pointsPerChild + j + 1] as number)) / 2) * len / steps;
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
    const b = i * 3;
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
