/**
 * A26 S1 / A30 S1: shared directional deep-opacity (optical depth) over frozen
 * fibre points, extracted from parity-canonical.ts so both the parity harness
 * and runtime-side diagnostics/tests consume one implementation. The production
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
 *
 * A30 conservation: the A29 integrator deposited half of each subinterval
 * weight at every sample including both endpoints, retaining only
 * (n+1)/(2n) of a segment's intended integral (64.34% for the nurse canonical
 * groom). The shared routine below uses midpoint quadrature per subinterval:
 * for a straight segment with linearly tapered diameter, the midpoint
 * diameters average exactly to (dA+dB)/2 for any subdivision count, so the
 * deposited integral equals len*(dA+dB)/2 (to floating-point roundoff)
 * regardless of how the segment is subdivided or represented. Lengths are
 * computed from the actual (optionally projected) endpoints. Deposits that
 * fall outside the grid are reported as escaped weight — never clamped into
 * boundary cells. Grids built here are padded around the point bounds.
 *
 * Coordinate system: points are consumed in the caller's physical metre
 * frame (canonical harness: three-space world metres; runtime raw grid:
 * groom/head-local metres). buildConservativeDensity's optional
 * projectPoint runs BEFORE length computation, so projected lengths are
 * what is deposited.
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

export type DensityGridSpec = {
  min: [number, number, number];
  cell: number;
  nx: number;
  ny: number;
  nz: number;
};

export type SegmentDepositResult = {
  rawWeight: number;
  depositedWeight: number;
  escapedWeight: number;
  /** Subintervals used for midpoint quadrature (0 for a degenerate segment). */
  steps: number;
};

export type ConservativeDensityStats = {
  rawWeight: number;
  depositedWeight: number;
  escapedWeight: number;
  segmentCount: number;
  subintervalCount: number;
  /** Children whose segments were all offered to the deposit (drawn count). */
  childrenDeposited: number;
};

export type ConservativeDensityField = {
  values: Float32Array;
  grid: DensityGridSpec;
  stats: ConservativeDensityStats;
};

function fail(message: string): never {
  throw new Error(`optical depth: ${message}`);
}

function assertFinitePoint(p: readonly number[], label: string): void {
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(p[i] as number)) fail(`${label}[${i}] is not finite (${String(p[i])})`);
  }
}

function assertGrid(grid: DensityGridSpec, valuesLength: number): void {
  assertFinitePoint(grid.min, "grid min");
  if (!Number.isFinite(grid.cell) || !(grid.cell > 0)) fail(`cell ${String(grid.cell)} must be positive finite`);
  for (const d of ["nx", "ny", "nz"] as const) {
    const v = grid[d];
    if (!Number.isInteger(v) || v < 1) fail(`grid ${d}=${String(v)} must be a positive integer`);
  }
  const need = grid.nx * grid.ny * grid.nz;
  if (valuesLength < need) fail(`values length ${valuesLength} < grid cells ${need}`);
}

/**
 * Conservatively deposit one straight segment into a density grid by
 * midpoint quadrature. `values` holds kappa-numerator weight per cell times
 * `valueScale` (default 1; use 1/cell^3 for a density grid storing
 * weight-per-volume). Returns physical accounting in m^2 (length*diameter):
 * deposited + escaped == raw == len*(dA+dB)/2 for every subdivision.
 */
export function depositSegmentConservative(
  values: Float32Array | Float64Array,
  grid: DensityGridSpec,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  diameterA: number,
  diameterB: number,
  opts?: { sampleStep?: number; valueScale?: number },
): SegmentDepositResult {
  assertGrid(grid, values.length);
  assertFinitePoint(a, "segment start");
  assertFinitePoint(b, "segment end");
  for (const [label, d] of [["diameterA", diameterA], ["diameterB", diameterB]] as const) {
    if (!Number.isFinite(d) || d < 0) fail(`${label} ${String(d)} must be finite and >= 0`);
  }
  const sampleStep = opts?.sampleStep ?? grid.cell * 0.5;
  if (!Number.isFinite(sampleStep) || !(sampleStep > 0)) fail(`sampleStep ${String(sampleStep)} must be positive finite`);
  const valueScale = opts?.valueScale ?? 1;
  if (!Number.isFinite(valueScale) || valueScale < 0) fail(`valueScale ${String(valueScale)} must be finite and >= 0`);
  const dx = (b[0] as number) - (a[0] as number);
  const dy = (b[1] as number) - (a[1] as number);
  const dz = (b[2] as number) - (a[2] as number);
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 0)) return { rawWeight: 0, depositedWeight: 0, escapedWeight: 0, steps: 0 };
  const steps = Math.max(1, Math.ceil(len / sampleStep));
  const rawWeight = len * ((diameterA + diameterB) / 2);
  const subLen = len / steps;
  let depositedWeight = 0;
  let escapedWeight = 0;
  const [minX, minY, minZ] = grid.min;
  for (let s = 0; s < steps; s++) {
    const f = (s + 0.5) / steps;
    const d = diameterA + (diameterB - diameterA) * f;
    const w = subLen * d;
    const x = (a[0] as number) + dx * f;
    const y = (a[1] as number) + dy * f;
    const z = (a[2] as number) + dz * f;
    const ix = Math.floor((x - minX) / grid.cell);
    const iy = Math.floor((y - minY) / grid.cell);
    const iz = Math.floor((z - minZ) / grid.cell);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) {
      escapedWeight += w;
      continue;
    }
    const idx = (iz * grid.ny + iy) * grid.nx + ix;
    values[idx] = (values[idx] as number) + w * valueScale;
    depositedWeight += w;
  }
  return { rawWeight, depositedWeight, escapedWeight, steps };
}

export type BuildConservativeDensityArgs = {
  childCount: number;
  pointsPerChild: number;
  points: Float32Array;
  diameters: Float32Array;
  cellM: number;
  /** Subinterval step (m); default effectiveCell*0.5 (grows with the cell). */
  sampleStepM?: number;
  /** Padding cells around the (projected) point bounds; default 1. */
  padCells?: number;
  maxCells?: number;
  /** Applied to every endpoint BEFORE length computation. */
  projectPoint?: (x: number, y: number, z: number) => [number, number, number];
};

/**
 * Build a padded conservative density field over interleaved child-major
 * points. Grid bounds cover the projected points plus padCells on every
 * side, so no in-domain segment can escape; the cell grows (x1.25) only to
 * respect maxCells. Throws on malformed/invalid input; empty/degenerate
 * input yields a zero field.
 */
export function buildConservativeDensity(args: BuildConservativeDensityArgs): ConservativeDensityField {
  const { childCount, pointsPerChild, points: rec, diameters } = args;
  if (!Number.isInteger(childCount) || childCount < 0) fail(`childCount ${String(childCount)} invalid`);
  if (!Number.isInteger(pointsPerChild) || pointsPerChild < 1) fail(`pointsPerChild ${String(pointsPerChild)} invalid`);
  if (!Number.isFinite(args.cellM) || !(args.cellM > 0)) fail(`cellM ${String(args.cellM)} must be positive finite`);
  const padCells = args.padCells ?? 1;
  if (!Number.isInteger(padCells) || padCells < 0) fail(`padCells ${String(padCells)} invalid`);
  const maxCells = args.maxCells ?? 4_000_000;
  const nPts = childCount * pointsPerChild;
  if (rec.length < nPts * 3) fail(`points length ${rec.length} < ${nPts * 3}`);
  if (diameters.length < nPts) fail(`diameters length ${diameters.length} < ${nPts}`);

  const project = args.projectPoint;
  const proj = new Float32Array(nPts * 3);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < nPts; i++) {
    const b = i * 3;
    const x0 = rec[b] as number, y0 = rec[b + 1] as number, z0 = rec[b + 2] as number;
    const d0 = diameters[i] as number;
    assertFinitePoint([x0, y0, z0], `point ${i}`);
    if (!Number.isFinite(d0) || d0 < 0) fail(`diameter ${i}=${String(d0)} must be finite and >= 0`);
    let x = x0, y = y0, z = z0;
    if (project) [x, y, z] = project(x0, y0, z0);
    assertFinitePoint([x, y, z], `projected point ${i}`);
    proj[b] = x; proj[b + 1] = y; proj[b + 2] = z;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  if (nPts === 0 || pointsPerChild < 2) {
    return {
      values: new Float32Array(1),
      grid: { min: [0, 0, 0], cell: args.cellM, nx: 1, ny: 1, nz: 1 },
      stats: { rawWeight: 0, depositedWeight: 0, escapedWeight: 0, segmentCount: 0, subintervalCount: 0, childrenDeposited: childCount },
    };
  }

  let cell = args.cellM;
  const dimsFor = (c: number): [number, number, number] => [
    Math.max(1, Math.ceil((maxX - minX) / c) + 1 + padCells * 2),
    Math.max(1, Math.ceil((maxY - minY) / c) + 1 + padCells * 2),
    Math.max(1, Math.ceil((maxZ - minZ) / c) + 1 + padCells * 2),
  ];
  let [nx, ny, nz] = dimsFor(cell);
  while (nx * ny * nz > maxCells) {
    cell *= 1.25;
    [nx, ny, nz] = dimsFor(cell);
  }
  const grid: DensityGridSpec = {
    min: [minX - padCells * cell, minY - padCells * cell, minZ - padCells * cell],
    cell, nx, ny, nz,
  };
  const values = new Float32Array(nx * ny * nz);
  const sampleStep = args.sampleStepM ?? cell * 0.5;
  if (!Number.isFinite(sampleStep) || !(sampleStep > 0)) fail(`sampleStepM ${String(sampleStep)} must be positive finite`);
  let rawWeight = 0, depositedWeight = 0, escapedWeight = 0;
  let segmentCount = 0, subintervalCount = 0;
  for (let c = 0; c < childCount; c++) {
    for (let j = 0; j < pointsPerChild - 1; j++) {
      const aIdx = (c * pointsPerChild + j) * 3;
      const bIdx = aIdx + 3;
      const res = depositSegmentConservative(values, grid,
        [proj[aIdx] as number, proj[aIdx + 1] as number, proj[aIdx + 2] as number],
        [proj[bIdx] as number, proj[bIdx + 1] as number, proj[bIdx + 2] as number],
        diameters[c * pointsPerChild + j] as number,
        diameters[c * pointsPerChild + j + 1] as number,
        { sampleStep });
      rawWeight += res.rawWeight;
      depositedWeight += res.depositedWeight;
      escapedWeight += res.escapedWeight;
      segmentCount += 1;
      subintervalCount += res.steps;
    }
  }
  return {
    values, grid,
    stats: { rawWeight, depositedWeight, escapedWeight, segmentCount, subintervalCount, childrenDeposited: childCount },
  };
}

export type PointOpticalDepthResult = {
  od: Float32Array;
  settings: OpticalDepthSettings & { effectiveCellM: number };
  odMin: number;
  odMax: number;
  odMean: number;
  /** A30: density-field accounting on the effective (possibly grown) cell. */
  density: ConservativeDensityStats;
  /** A30: effective grid geometry (min corner, cell, dimensions). */
  grid: DensityGridSpec;
  quantiles: {
    odP05: number; odP50: number; odP95: number;
    transmittanceP05: number; transmittanceP50: number; transmittanceP95: number;
  };
};

function quantile(sorted: number[], f: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(f * sorted.length) - 1));
  return sorted[idx] as number;
}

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
  if (!(L > 0) || !Number.isFinite(L)) throw new Error("optical depth: zero light direction");
  if (!Number.isFinite(settings.cellM) || !(settings.cellM > 0)) fail(`cellM ${String(settings.cellM)} invalid`);
  if (!Number.isFinite(settings.stepFraction) || !(settings.stepFraction > 0)) fail(`stepFraction ${String(settings.stepFraction)} invalid`);
  if (!Number.isInteger(settings.maxSteps) || settings.maxSteps < 0) fail(`maxSteps ${String(settings.maxSteps)} invalid`);
  const ld: [number, number, number] = [args.lightDir[0] / L, args.lightDir[1] / L, args.lightDir[2] / L];

  const built = buildConservativeDensity({
    childCount, pointsPerChild, points: rec, diameters: args.diameters, cellM: settings.cellM,
  });
  const { values: kappaNum, grid } = built;
  const cell = grid.cell;
  const [minX, minY, minZ] = grid.min;
  const { nx, ny, nz } = grid;
  const cellVol = cell * cell * cell;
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
  const sorted = [...od].sort((x, y) => x - y);
  const odP05 = quantile(sorted, 0.05), odP50 = quantile(sorted, 0.5), odP95 = quantile(sorted, 0.95);
  return {
    od,
    settings: { ...settings, effectiveCellM: cell },
    odMin: odMin === Infinity ? 0 : odMin, odMax: nPts === 0 ? 0 : odMax, odMean: odSum / Math.max(nPts, 1),
    density: built.stats,
    grid,
    quantiles: {
      odP05, odP50, odP95,
      transmittanceP05: Math.exp(-odP95), transmittanceP50: Math.exp(-odP50), transmittanceP95: Math.exp(-odP05),
    },
  };
}
