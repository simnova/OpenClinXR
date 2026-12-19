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
  /** A33 B2: density interpolation ("trilinear" shared default; "nearest" is the B0 control). */
  interpolation?: "trilinear" | "nearest" | undefined;
  /** A33 B2: ray integration ("midpoint" shared default; "forward" is the B0 control). */
  integration?: "midpoint" | "forward" | undefined;
};

/**
 * A33 B2 shared evaluator step: quarter of a density cell (midpoint
 * samples). Half-cell steps measured nurse P95 OD error 0.24 vs the
 * h/32 fine reference (gate 0.20); quarter-cell is the first rung that
 * satisfies the gate (diagnostic in $E/od-diagnostic.json). Grid
 * diagonals at this step fit the 512-step GLSL loop (asserted there).
 */
export const SHARED_OD_STEP_FRACTION = 0.25;
/** A33 B2: GLSL loop bound; CPU diagnostics assert grid diagonal/step fits. */
export const SHARED_OD_GLSL_MAX_STEPS = 512;

export const DEFAULT_OPTICAL_DEPTH: OpticalDepthSettings = {
  cellM: 0.005, qext: 1.0, stepFraction: SHARED_OD_STEP_FRACTION, maxSteps: 4096,
  interpolation: "trilinear", integration: "midpoint",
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
  /**
   * A38 projected4: one directional field per supplied projectedDir, in the
   * same grid/frame as `values`, holding deposited |v x w| * diameter_a
   * (kappa numerator, same units as `values`). Present iff the build was
   * given projectedDirs. Scalar `values` is unchanged (secondary transport
   * and the scalar direct control keep consuming it).
   */
  projectedValues?: Float32Array[] | undefined;
  projectedStats?: ConservativeDensityStats[] | undefined;
  /** Unit directions (normalised copies) the projected fields were built for, in order. */
  projectedDirs?: [number, number, number][] | undefined;
};

/**
 * A38 direct-extinction modes. `scalar` is the retained production/A35
 * path (weight |v| * davg). `projected4` is the opt-in four-cluster
 * diagnostic: weight |v x w| * davg per registered cluster direction.
 * The slender-fibre approximation counts only Lateral projected area and
 * omits end caps (a fibre pointing at the light still intercepts via its
 * tip disc in reality; that term is deliberately not modelled here).
 */
export type DirectExtinctionMode = "scalar" | "projected4";

export function parseDirectExtinctionMode(value: unknown): DirectExtinctionMode {
  if (value === "scalar" || value === "projected4") return value;
  throw new Error(`optical depth: direct extinction mode ${String(value)} unsupported (scalar|projected4) — refusing`);
}

/** Normalise a direction, failing closed on zero/non-finite. */
export function normalizeDirUnit(dir: readonly [number, number, number], label = "direction"): [number, number, number] {
  assertFinitePoint(dir, label);
  const l = Math.hypot(dir[0] as number, dir[1] as number, dir[2] as number);
  if (!(l > 0) || !Number.isFinite(l)) fail(`${label} is zero/non-finite — refusing`);
  return [(dir[0] as number) / l, (dir[1] as number) / l, (dir[2] as number) / l];
}

/**
 * A38 projected-area factor: |v x w| / |v| for unit w (= sin of the angle
 * between segment and ray). 0 parallel, 1 perpendicular, invariant under
 * direction reversal and joint rigid rotation. Returns 0 for a zero segment.
 */
export function projectedWeightFactor(
  v: readonly [number, number, number],
  w: readonly [number, number, number],
): number {
  assertFinitePoint(v, "segment vector");
  const u = normalizeDirUnit(w, "projected weight direction");
  const len = Math.hypot(v[0] as number, v[1] as number, v[2] as number);
  if (!(len > 0)) return 0;
  const cx = (v[1] as number) * u[2] - (v[2] as number) * u[1];
  const cy = (v[2] as number) * u[0] - (v[0] as number) * u[2];
  const cz = (v[0] as number) * u[1] - (v[1] as number) * u[0];
  const f = Math.hypot(cx, cy, cz) / len;
  return Math.min(1, Math.max(0, f));
}

/** A38 projected segment weight |v x w| * (dA+dB)/2 (scalar when w omitted via factor 1). */
export function projectedSegmentWeight(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  w: readonly [number, number, number],
  diameterA: number,
  diameterB: number,
): number {
  const v: [number, number, number] = [(b[0] as number) - (a[0] as number), (b[1] as number) - (a[1] as number), (b[2] as number) - (a[2] as number)];
  const len = Math.hypot(v[0], v[1], v[2]);
  return len * ((diameterA + diameterB) / 2) * projectedWeightFactor(v, w);
}

/**
 * A38 cache identity for a directional direct-extinction field. Mode,
 * direction ORDER (channels are positional), frame signature, guide
 * identity and density revision all participate; a permutation, a stale
 * direction set or a rebake under a new guide/frame changes the key.
 */
export function directExtinctionCacheKey(args: {
  mode: DirectExtinctionMode;
  dirsFrame?: ReadonlyArray<readonly [number, number, number]> | undefined;
  frameSignature?: string | undefined;
  guideSha1?: string | undefined;
  densityRevision?: number | undefined;
}): string {
  const mode = parseDirectExtinctionMode(args.mode);
  if (mode === "scalar") {
    return `a38-direct-v1:mode=scalar:frame=${args.frameSignature ?? "none"}:guide=${args.guideSha1 ?? "none"}:rev=${args.densityRevision ?? 0}`;
  }
  const dirs = args.dirsFrame ?? [];
  if (dirs.length !== 4) fail(`projected4 cache key needs exactly 4 cluster dirs (got ${dirs.length}) — refusing`);
  const norm = dirs.map((d, i) => normalizeDirUnit(d as [number, number, number], `cluster dir ${i}`));
  const dirStr = norm.map((d) => d.map((v) => v.toFixed(9)).join(",")).join(";");
  return `a38-direct-v1:mode=projected4:dirs=${dirStr}:frame=${args.frameSignature ?? "none"}:guide=${args.guideSha1 ?? "none"}:rev=${args.densityRevision ?? 0}`;
}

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
  opts?: { sampleStep?: number; valueScale?: number; projectedDir?: readonly [number, number, number] | undefined },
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
  // A38: optional orientation-aware fibre extinction. The factor is
  // constant along a straight segment, so tapered midpoint quadrature
  // preserves the projected integral exactly as in the scalar case.
  const projFactor = opts?.projectedDir !== undefined
    ? projectedWeightFactor([dx, dy, dz], opts.projectedDir)
    : 1;
  const rawWeight = len * ((diameterA + diameterB) / 2) * projFactor;
  const subLen = len / steps;
  let depositedWeight = 0;
  let escapedWeight = 0;
  const [minX, minY, minZ] = grid.min;
  for (let s = 0; s < steps; s++) {
    const f = (s + 0.5) / steps;
    const d = diameterA + (diameterB - diameterA) * f;
    const w = subLen * d * projFactor;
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
  /**
   * A38: optional directional (projected-area) fields, one per unit
   * direction, built in the SAME grid/frame with the SAME tapered
   * midpoint deposition as the scalar field. Directions are in the
   * caller's (projected-point) frame — both consumers pass physical-frame
   * cluster dirs with frame-space points.
   */
  projectedDirs?: ReadonlyArray<readonly [number, number, number]> | undefined;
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

  const projectedDirsNorm: [number, number, number][] | undefined = args.projectedDirs !== undefined
    ? args.projectedDirs.map((d, i) => normalizeDirUnit(d as [number, number, number], `projectedDirs[${i}]`))
    : undefined;
  if (projectedDirsNorm !== undefined && projectedDirsNorm.length === 0) {
    fail(`projectedDirs must be non-empty when supplied — refusing an empty directional field`);
  }

  if (nPts === 0 || pointsPerChild < 2) {
    const zeroStats: ConservativeDensityStats = { rawWeight: 0, depositedWeight: 0, escapedWeight: 0, segmentCount: 0, subintervalCount: 0, childrenDeposited: childCount };
    return {
      values: new Float32Array(1),
      grid: { min: [0, 0, 0], cell: args.cellM, nx: 1, ny: 1, nz: 1 },
      stats: zeroStats,
      ...(projectedDirsNorm !== undefined ? {
        projectedValues: projectedDirsNorm.map(() => new Float32Array(1)),
        projectedStats: projectedDirsNorm.map(() => ({ ...zeroStats })),
        projectedDirs: projectedDirsNorm,
      } : {}),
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
  // A38: directional arrays share the grid; the scalar loop below is the
  // reference path (bit-identical when no projectedDirs are supplied).
  const projectedValues: Float32Array[] | undefined = projectedDirsNorm !== undefined
    ? projectedDirsNorm.map(() => new Float32Array(nx * ny * nz)) : undefined;
  const projectedStatsAcc: { rawWeight: number; depositedWeight: number; escapedWeight: number }[] | undefined = projectedDirsNorm !== undefined
    ? projectedDirsNorm.map(() => ({ rawWeight: 0, depositedWeight: 0, escapedWeight: 0 })) : undefined;
  for (let c = 0; c < childCount; c++) {
    for (let j = 0; j < pointsPerChild - 1; j++) {
      const aIdx = (c * pointsPerChild + j) * 3;
      const bIdx = aIdx + 3;
      const aPt: [number, number, number] = [proj[aIdx] as number, proj[aIdx + 1] as number, proj[aIdx + 2] as number];
      const bPt: [number, number, number] = [proj[bIdx] as number, proj[bIdx + 1] as number, proj[bIdx + 2] as number];
      const dA = diameters[c * pointsPerChild + j] as number;
      const dB = diameters[c * pointsPerChild + j + 1] as number;
      const res = depositSegmentConservative(values, grid, aPt, bPt, dA, dB, { sampleStep });
      rawWeight += res.rawWeight;
      depositedWeight += res.depositedWeight;
      escapedWeight += res.escapedWeight;
      segmentCount += 1;
      subintervalCount += res.steps;
      if (projectedValues !== undefined && projectedStatsAcc !== undefined && projectedDirsNorm !== undefined) {
        for (let pIdx = 0; pIdx < projectedDirsNorm.length; pIdx++) {
          const pres = depositSegmentConservative(projectedValues[pIdx] as Float32Array, grid, aPt, bPt, dA, dB,
            { sampleStep, projectedDir: projectedDirsNorm[pIdx] as [number, number, number] });
          const acc = projectedStatsAcc[pIdx] as { rawWeight: number; depositedWeight: number; escapedWeight: number };
          acc.rawWeight += pres.rawWeight;
          acc.depositedWeight += pres.depositedWeight;
          acc.escapedWeight += pres.escapedWeight;
        }
      }
    }
  }
  return {
    values, grid,
    stats: { rawWeight, depositedWeight, escapedWeight, segmentCount, subintervalCount, childrenDeposited: childCount },
    ...(projectedValues !== undefined && projectedStatsAcc !== undefined && projectedDirsNorm !== undefined ? {
      projectedValues,
      projectedStats: projectedStatsAcc.map((acc) => ({
        rawWeight: acc.rawWeight, depositedWeight: acc.depositedWeight, escapedWeight: acc.escapedWeight,
        segmentCount, subintervalCount, childrenDeposited: childCount,
      })),
      projectedDirs: projectedDirsNorm,
    } : {}),
  };
}

/**
 * A33 B2 shared optical-depth evaluator (one definition, CPU + GLSL mirror).
 *
 * Grid convention (physical metres, grid frame): cell (i,j,k) occupies
 * [min + i*cell, min + (i+1)*cell) per axis; its centre is at
 * min + (i+0.5)*cell. `kappa` holds extinction per metre in the GRID frame
 * (deposited weight / cell volume, converted by callers under a groom
 * transform exactly as in bakeHairOcclusion). Trilinear sampling uses
 * centre coordinates c=(p-min)/cell-0.5 clamped to [0,n-1] per axis — the
 * same field GPU LinearFilter+ClampToEdge samples from uvw=(p-min)/size.
 * Ray: origin in grid frame, dir toward the light (any nonzero vector,
 * normalised internally). Integration partitions [0,tExit] into steps of
 * cell*stepFraction (shared default quarter-cell), samples each interval at its
 * midpoint, and the final interval is partial (length tExit - k*step,
 * sampled at its own midpoint) — bounded ray exit, no sample past the
 * grid faces. `worldStepScale` converts grid-frame step lengths to world
 * metres under a groom transform (runtime: |M*Lh| for unit local Lh;
 * harness world frame: 1). Self-bias: integration starts AT the shading
 * position (t=0), so the origin cell contributes its first half-step
 * interval; there is no 1-step skip. OD is multiplied by qext.
 * Truncation is reported, never silent: if maxSteps is below the steps
 * needed to reach tExit, integration stops and truncated=true.
 */
export type SharedOpticalDepthResult = {
  od: number;
  steps: number;
  truncated: boolean;
  tExitM: number;
  stepM: number;
};

export function sampleDensityTrilinear(kappa: Float32Array, grid: DensityGridSpec, p: readonly [number, number, number]): number {
  assertGrid(grid, kappa.length);
  const dims = [grid.nx, grid.ny, grid.nz];
  const c = [0, 1, 2].map((a) => {
    const v = ((p[a] as number) - (grid.min[a] as number)) / grid.cell - 0.5;
    return Math.min(Math.max(v, 0), (dims[a] as number) - 1);
  });
  const lo = c.map((v) => Math.floor(v));
  const frac = c.map((v, a) => ((dims[a] as number) > 1 ? v - (lo[a] as number) : 0));
  let out = 0;
  for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    const ix = Math.min((dims[0] as number) - 1, (lo[0] as number) + dx);
    const iy = Math.min((dims[1] as number) - 1, (lo[1] as number) + dy);
    const iz = Math.min((dims[2] as number) - 1, (lo[2] as number) + dz);
    const w = (dx ? (frac[0] as number) : 1 - (frac[0] as number))
      * (dy ? (frac[1] as number) : 1 - (frac[1] as number))
      * (dz ? (frac[2] as number) : 1 - (frac[2] as number));
    if (w > 0) out += w * (kappa[(iz * (dims[1] as number) + iy) * (dims[0] as number) + ix] as number);
  }
  return out;
}

export function sampleDensityNearest(kappa: Float32Array, grid: DensityGridSpec, p: readonly [number, number, number]): number {
  assertGrid(grid, kappa.length);
  const ix = Math.floor(((p[0] as number) - (grid.min[0] as number)) / grid.cell);
  const iy = Math.floor(((p[1] as number) - (grid.min[1] as number)) / grid.cell);
  const iz = Math.floor(((p[2] as number) - (grid.min[2] as number)) / grid.cell);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return 0;
  return kappa[(iz * grid.ny + iy) * grid.nx + ix] as number;
}

/** Distance from an in-grid origin to the grid faces along a unit dir (slab exit). */
export function rayExitDistance(grid: DensityGridSpec, origin: readonly [number, number, number], dirUnit: readonly [number, number, number]): number {
  const dims = [grid.nx, grid.ny, grid.nz];
  let tExit = Infinity;
  for (let a = 0; a < 3; a++) {
    const o = origin[a] as number;
    const lo = grid.min[a] as number;
    const hi = lo + (dims[a] as number) * grid.cell;
    if (o < lo || o > hi) return 0;
    const d = dirUnit[a] as number;
    if (Math.abs(d) < 1e-12) continue;
    const face = d > 0 ? hi : lo;
    tExit = Math.min(tExit, (face - o) / d);
  }
  return Number.isFinite(tExit) ? Math.max(tExit, 0) : 0;
}

/** Row-major 3x3 apply (local helper; mirrors hair-transport-frame applyMat3RowMajor). */
function applyMat3Local(m: readonly number[], v: readonly [number, number, number]): [number, number, number] {
  return [
    (m[0] as number) * v[0] + (m[1] as number) * v[1] + (m[2] as number) * v[2],
    (m[3] as number) * v[0] + (m[4] as number) * v[1] + (m[5] as number) * v[2],
    (m[6] as number) * v[0] + (m[7] as number) * v[1] + (m[8] as number) * v[2],
  ];
}

/** Normalised final direction for a direction ALREADY in the physical frame (no conversion). */
export function frameFinalDirection(dirFrame: readonly [number, number, number]): [number, number, number] {
  const l = Math.hypot(dirFrame[0], dirFrame[1], dirFrame[2]);
  if (!(l > 0) || !Number.isFinite(l)) fail("zero frame direction");
  return [(dirFrame[0] as number) / l, (dirFrame[1] as number) / l, (dirFrame[2] as number) / l];
}

/** Normalised final direction for a groom-local direction: L2F applied exactly once. */
export function localFinalDirection(
  dirLocal: readonly [number, number, number], localToFrame: readonly number[],
): [number, number, number] {
  if (localToFrame.length !== 9) fail(`localToFrame length ${localToFrame.length} != 9`);
  const d = applyMat3Local(localToFrame, dirLocal as [number, number, number]);
  const l = Math.hypot(d[0], d[1], d[2]);
  if (!(l > 0) || !Number.isFinite(l)) fail("zero local-to-frame direction");
  return [d[0] / l, d[1] / l, d[2] / l];
}

export type IntegrateOpticalDepthFrameArgs = {
  kappa: Float32Array;
  grid: DensityGridSpec;
  originFrame: readonly [number, number, number];
  dirFrame: readonly [number, number, number];
  stepFraction?: number | undefined;
  interpolation?: "trilinear" | "nearest" | undefined;
  integration?: "midpoint" | "forward" | undefined;
  qext?: number | undefined;
  worldStepScale?: number | undefined;
  maxSteps?: number | undefined;
};

/**
 * A35 S1 frame-space entry: origin and direction are ALREADY physical-frame
 * quantities. Performs NO further coordinate conversion (direction is only
 * normalised inside integrateOpticalDepth).
 */
export function integrateOpticalDepthFrame(args: IntegrateOpticalDepthFrameArgs): SharedOpticalDepthResult {
  return integrateOpticalDepth({
    kappa: args.kappa, grid: args.grid, origin: args.originFrame, dir: args.dirFrame,
    stepFraction: args.stepFraction, interpolation: args.interpolation, integration: args.integration,
    qext: args.qext, worldStepScale: args.worldStepScale, maxSteps: args.maxSteps,
  });
}

export type IntegrateOpticalDepthLocalArgs = Omit<IntegrateOpticalDepthFrameArgs, "originFrame" | "dirFrame"> & {
  originLocal: readonly [number, number, number];
  dirLocal: readonly [number, number, number];
  /** L2F = R^T * M3 (row-major 3x3), from hair-transport-frame.ts. */
  localToFrame: readonly number[];
};

/**
 * A35 S1 groom-local convenience wrapper: transforms origin AND direction
 * from groom-local to the physical frame exactly once, then delegates to
 * the frame-space entry. Passing an already-frame direction here is the
 * A34 defect (double conversion) and is covered by negative regressions.
 */
export function integrateOpticalDepthLocal(args: IntegrateOpticalDepthLocalArgs): SharedOpticalDepthResult {
  if (args.localToFrame.length !== 9) fail(`localToFrame length ${args.localToFrame.length} != 9`);
  const originFrame = applyMat3Local(args.localToFrame, args.originLocal as [number, number, number]);
  const dirFrame = localFinalDirection(args.dirLocal, args.localToFrame);
  return integrateOpticalDepthFrame({
    kappa: args.kappa, grid: args.grid, originFrame, dirFrame,
    stepFraction: args.stepFraction, interpolation: args.interpolation, integration: args.integration,
    qext: args.qext, worldStepScale: args.worldStepScale, maxSteps: args.maxSteps,
  });
}

export function integrateOpticalDepth(args: {
  kappa: Float32Array;
  grid: DensityGridSpec;
  origin: readonly [number, number, number];
  dir: readonly [number, number, number];
  stepFraction?: number | undefined;
  interpolation?: "trilinear" | "nearest" | undefined;
  integration?: "midpoint" | "forward" | undefined;
  qext?: number | undefined;
  worldStepScale?: number | undefined;
  maxSteps?: number | undefined;
}): SharedOpticalDepthResult {
  const { grid, kappa } = args;
  assertGrid(grid, kappa.length);
  assertFinitePoint(args.origin, "od origin");
  assertFinitePoint(args.dir, "od dir");
  const stepFraction = args.stepFraction ?? SHARED_OD_STEP_FRACTION;
  if (!Number.isFinite(stepFraction) || !(stepFraction > 0)) fail(`stepFraction ${String(stepFraction)} invalid`);
  const qext = args.qext ?? 1;
  if (!Number.isFinite(qext) || qext < 0) fail(`qext ${String(qext)} invalid`);
  const worldStepScale = args.worldStepScale ?? 1;
  if (!Number.isFinite(worldStepScale) || !(worldStepScale > 0)) fail(`worldStepScale ${String(worldStepScale)} invalid`);
  const interpolation = args.interpolation ?? "trilinear";
  const integration = args.integration ?? "midpoint";
  const L = Math.hypot(args.dir[0] as number, args.dir[1] as number, args.dir[2] as number);
  if (!(L > 0) || !Number.isFinite(L)) fail("zero optical-depth direction");
  const dir: [number, number, number] = [(args.dir[0] as number) / L, (args.dir[1] as number) / L, (args.dir[2] as number) / L];
  const sample = interpolation === "nearest"
    ? (p: readonly [number, number, number]): number => sampleDensityNearest(kappa, grid, p)
    : (p: readonly [number, number, number]): number => sampleDensityTrilinear(kappa, grid, p);
  const stepM = grid.cell * stepFraction;
  const tExit = rayExitDistance(grid, args.origin, dir);
  const maxSteps = args.maxSteps ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isInteger(maxSteps) || maxSteps < 0) fail(`maxSteps ${String(maxSteps)} invalid`);
  const at = (s: number): [number, number, number] => [
    (args.origin[0] as number) + (dir[0] as number) * s,
    (args.origin[1] as number) + (dir[1] as number) * s,
    (args.origin[2] as number) + (dir[2] as number) * s,
  ];
  let od = 0;
  let steps = 0;
  let truncated = false;
  if (integration === "midpoint") {
    const nFull = Math.floor(tExit / stepM);
    const rem = tExit - nFull * stepM;
    const needed = nFull + (rem > 1e-12 ? 1 : 0);
    const take = Math.min(needed, maxSteps);
    truncated = take < needed;
    for (let k = 0; k < take; k++) {
      const len = k < nFull ? stepM : rem;
      const s = k * stepM + len / 2;
      od += sample(at(s)) * len;
      steps++;
    }
  } else {
    // B0 control: sample at whole steps (s=stepM, 2*stepM, ... strictly
    // inside the grid), each contributing a full step length.
    for (let k = 1; ; k++) {
      if (steps >= maxSteps) { truncated = k * stepM < tExit; break; }
      const s = k * stepM;
      if (!(s < tExit)) break;
      od += sample(at(s)) * stepM;
      steps++;
    }
  }
  return { od: od * qext * worldStepScale, steps, truncated, tExitM: tExit, stepM };
}

/**
 * Shared GLSL mirror of integrateOpticalDepth (midpoint, partial endpoint,
 * slab-bounded exit). Consumers declare their sampler/uniforms first and
 * texture the density with LinearFilter+ClampToEdge (trilinear). Loop bound
 * is SHARED_OD_GLSL_MAX_STEPS full steps; diagnostics assert the groom
 * grids' diagonal/step fits so no ray truncates silently.
 * Signature: sharedOdIntegrate(tex, origin, dirUnit, gridMin, gridSize,
 * cell, stepFraction, worldStepScale) -> od (qext folded into stored kappa
 * by the caller convention of both consumers, qext=1).
 */
export const SHARED_OD_GLSL = /* glsl */ `
float sharedOdRayExit(vec3 origin, vec3 dirUnit, vec3 gridMin, vec3 gridSize) {
  vec3 hi = gridMin + gridSize;
  if (any(lessThan(origin, gridMin)) || any(greaterThan(origin, hi))) return 0.0;
  float tExit = 1e9;
  if (abs(dirUnit.x) > 1e-12) tExit = min(tExit, ((dirUnit.x > 0.0 ? hi.x : gridMin.x) - origin.x) / dirUnit.x);
  if (abs(dirUnit.y) > 1e-12) tExit = min(tExit, ((dirUnit.y > 0.0 ? hi.y : gridMin.y) - origin.y) / dirUnit.y);
  if (abs(dirUnit.z) > 1e-12) tExit = min(tExit, ((dirUnit.z > 0.0 ? hi.z : gridMin.z) - origin.z) / dirUnit.z);
  return max(tExit, 0.0);
}
float sharedOdIntegrate(sampler3D tex, vec3 origin, vec3 dirUnit, vec3 gridMin, vec3 gridSize, float cell, float stepFraction, float worldStepScale) {
  float tExit = sharedOdRayExit(origin, dirUnit, gridMin, gridSize);
  if (!(tExit > 0.0)) return 0.0;
  float stepM = max(cell * stepFraction, 1e-6);
  float nFullF = floor(tExit / stepM);
  float rem = tExit - nFullF * stepM;
  int nFull = int(nFullF);
  float od = 0.0;
  for (int k = 0; k < ${SHARED_OD_GLSL_MAX_STEPS}; k++) {
    bool isPartial = (k == nFull);
    if (k > nFull) break;
    if (isPartial && !(rem > 1e-12)) break;
    float len = isPartial ? rem : stepM;
    float s = float(k) * stepM + len * 0.5;
    vec3 p = origin + dirUnit * s;
    vec3 uvw = (p - gridMin) / gridSize;
    od += texture(tex, uvw).r * len;
  }
  return od * worldStepScale;
}
// A35 S1 coordinate ownership: frame entry takes an already-frame direction
// (normalise only, NO conversion); local entry transforms a groom-local
// direction AND origin exactly once (originLocal in, frame origin inside).
// Consumers must use the frame entry for frame-space cluster dirs — feeding
// a frame dir to the local entry double-applies the stretch (A34 defect).
vec3 sharedOdDirFrame(vec3 dirFrame) {
  return normalize(dirFrame);
}
vec3 sharedOdDirLocal(vec3 dirLocal, mat3 localToFrame) {
  return normalize(localToFrame * dirLocal);
}
float sharedOdIntegrateFrame(sampler3D tex, vec3 originFrame, vec3 dirFrame, vec3 gridMin, vec3 gridSize, float cell, float stepFraction, float worldStepScale) {
  return sharedOdIntegrate(tex, originFrame, sharedOdDirFrame(dirFrame), gridMin, gridSize, cell, stepFraction, worldStepScale);
}
// A38 projected4: RGBA texels pack the four directional kappa fields
// (channel = cluster index, in registered order). Same quarter-cell
// midpoint / slab-exit integration as sharedOdIntegrate, selecting one
// channel per step. Channel must be 0..3.
float sharedOdChannel(vec4 v, int channel) {
  if (channel == 0) return v.r;
  if (channel == 1) return v.g;
  if (channel == 2) return v.b;
  return v.a;
}
float sharedOdIntegrateProjected(sampler3D tex, vec3 origin, vec3 dirUnit, vec3 gridMin, vec3 gridSize, float cell, float stepFraction, float worldStepScale, int channel) {
  float tExit = sharedOdRayExit(origin, dirUnit, gridMin, gridSize);
  if (!(tExit > 0.0)) return 0.0;
  float stepM = max(cell * stepFraction, 1e-6);
  float nFullF = floor(tExit / stepM);
  float rem = tExit - nFullF * stepM;
  int nFull = int(nFullF);
  float od = 0.0;
  for (int k = 0; k < ${SHARED_OD_GLSL_MAX_STEPS}; k++) {
    bool isPartial = (k == nFull);
    if (k > nFull) break;
    if (isPartial && !(rem > 1e-12)) break;
    float len = isPartial ? rem : stepM;
    float s = float(k) * stepM + len * 0.5;
    vec3 p = origin + dirUnit * s;
    vec3 uvw = (p - gridMin) / gridSize;
    od += sharedOdChannel(texture(tex, uvw), channel) * len;
  }
  return od * worldStepScale;
}
float sharedOdIntegrateProjectedFrame(sampler3D tex, vec3 originFrame, vec3 dirFrame, vec3 gridMin, vec3 gridSize, float cell, float stepFraction, float worldStepScale, int channel) {
  return sharedOdIntegrateProjected(tex, originFrame, sharedOdDirFrame(dirFrame), gridMin, gridSize, cell, stepFraction, worldStepScale, channel);
}
float sharedOdIntegrateLocal(sampler3D tex, vec3 originLocal, vec3 dirLocal, mat3 localToFrame, vec3 gridMin, vec3 gridSize, float cell, float stepFraction, float worldStepScale) {
  vec3 originFrame = localToFrame * originLocal;
  return sharedOdIntegrate(tex, originFrame, sharedOdDirLocal(dirLocal, localToFrame), gridMin, gridSize, cell, stepFraction, worldStepScale);
}
// A39: range-restricted integration over [tStart, min(tEnd,tExit)] on the SAME
// step lattice (intervals [k*step,(k+1)*step] from the origin, midpoint samples,
// partial final interval at tExit). With tStart a multiple of step (the A39
// split at one density cell = 4 quarter-cell steps), near+far sums to the full
// integrator up to float addition order.
float sharedOdIntegrateRange(sampler3D tex, vec3 origin, vec3 dirUnit, vec3 gridMin, vec3 gridSize, float cell, float stepFraction, float worldStepScale, float tStart, float tEnd) {
  float tExit = sharedOdRayExit(origin, dirUnit, gridMin, gridSize);
  float t1 = min(tEnd, tExit);
  if (!(t1 > tStart)) return 0.0;
  float stepM = max(cell * stepFraction, 1e-6);
  float od = 0.0;
  for (int k = 0; k < ${SHARED_OD_GLSL_MAX_STEPS}; k++) {
    float s0 = float(k) * stepM;
    if (s0 >= t1) break;
    float len = min(stepM, t1 - s0);
    if (s0 + len <= tStart) continue;
    float s = s0 + len * 0.5;
    if (s < tStart) s = tStart + (s0 + len - tStart) * 0.5;
    vec3 p = origin + dirUnit * s;
    vec3 uvw = (p - gridMin) / gridSize;
    od += texture(tex, uvw).r * len;
  }
  return od * worldStepScale;
}
float sharedOdIntegrateRangeFrame(sampler3D tex, vec3 originFrame, vec3 dirFrame, vec3 gridMin, vec3 gridSize, float cell, float stepFraction, float worldStepScale, float tStart, float tEnd) {
  return sharedOdIntegrateRange(tex, originFrame, sharedOdDirFrame(dirFrame), gridMin, gridSize, cell, stepFraction, worldStepScale, tStart, tEnd);
}
`;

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
  /** A33 B2: rays truncated by maxSteps (must be 0 for gate-grade runs). */
  odTruncatedCount: number;
  /** A33 B2: largest step count any ray needed to reach its grid exit. */
  odMaxStepsRequired: number;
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
  const cellVol = cell * cell * cell;
  // A33 B2: evaluate through the shared evaluator on kappa = weight/volume.
  // Default settings are trilinear+midpoint at quarter-cell steps; the B0
  // control passes interpolation:"nearest", integration:"forward".
  const kappa = new Float32Array(kappaNum.length);
  for (let i = 0; i < kappaNum.length; i++) kappa[i] = (kappaNum[i] as number) / cellVol;
  const od = new Float32Array(nPts);
  let odMin = Infinity, odMax = -Infinity, odSum = 0;
  let odTruncatedCount = 0, odMaxStepsRequired = 0;
  for (let i = 0; i < nPts; i++) {
    const b = i * 3;
    const origin: [number, number, number] = [rec[b] as number, rec[b + 1] as number, rec[b + 2] as number];
    const r = integrateOpticalDepth({
      kappa, grid, origin, dir: ld,
      stepFraction: settings.stepFraction, interpolation: settings.interpolation ?? "trilinear",
      integration: settings.integration ?? "midpoint", qext: settings.qext,
      maxSteps: settings.maxSteps,
    });
    const acc = r.od;
    if (r.truncated) odTruncatedCount++;
    if (r.steps > odMaxStepsRequired) odMaxStepsRequired = r.steps;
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
    odTruncatedCount, odMaxStepsRequired,
  };
}
