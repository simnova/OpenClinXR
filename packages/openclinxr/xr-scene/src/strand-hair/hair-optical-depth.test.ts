/** A30 S1: conservative fibre-density deposition (red-to-green). */
import { describe, expect, it } from "vitest";
import {
  buildConservativeDensity,
  computePointOpticalDepth,
  depositSegmentConservative,
  directExtinctionCacheKey,
  frameFinalDirection,
  integrateOpticalDepth,
  integrateOpticalDepthFrame,
  integrateOpticalDepthLocal,
  localFinalDirection,
  projectedSegmentWeight,
  projectedWeightFactor,
  rayExitDistance,
  sampleDensityTrilinear,
  SHARED_OD_GLSL,
  SHARED_OD_STEP_FRACTION,
  type DensityGridSpec,
} from "./hair-optical-depth.js";
import {
  applyMat3RowMajor,
  multiplyMat3RowMajor,
  transformWorldDirToFrame,
  transportFrameFromMat3,
  transportFrameFromMatrix4,
  type TransportFrame,
} from "./hair-transport-frame.js";

function straightFibre(pointsPerChild: number, len = 0.1): { points: Float32Array; diameters: Float32Array } {
  const points = new Float32Array(pointsPerChild * 3);
  const diameters = new Float32Array(pointsPerChild).fill(0.0002);
  for (let j = 0; j < pointsPerChild; j++) {
    points[j * 3] = (len * j) / Math.max(1, pointsPerChild - 1);
    points[j * 3 + 1] = 0;
    points[j * 3 + 2] = 0;
  }
  return { points, diameters };
}

function relErr(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(Math.abs(b), 1e-30);
}

describe("A30 conservative deposition", () => {
  it("constant-diameter straight fibre: 1/2/4/16 intervals conserve integral", () => {
    const len = 0.1;
    const diam = 0.0002;
    const intended = len * diam;
    for (const nPts of [2, 3, 5, 17]) {
      const { points, diameters } = straightFibre(nPts, len);
      const r = buildConservativeDensity({
        childCount: 1, pointsPerChild: nPts, points, diameters, cellM: 0.005,
      });
      expect(relErr(r.stats.depositedWeight, intended)).toBeLessThanOrEqual(0.0001); // 0.01%
      expect(relErr(r.stats.rawWeight, intended)).toBeLessThanOrEqual(0.0001);
      expect(r.stats.escapedWeight).toBe(0);
      expect(r.stats.childrenDeposited).toBe(1);
    }
  });

  it("equivalent straight fibres with different point counts deposit identical weight", () => {
    const weights: number[] = [];
    for (const nPts of [2, 11, 32]) {
      const { points, diameters } = straightFibre(nPts, 0.23);
      const r = buildConservativeDensity({ childCount: 1, pointsPerChild: nPts, points, diameters, cellM: 0.005 });
      weights.push(r.stats.depositedWeight);
    }
    expect(relErr(weights[1] as number, weights[0] as number)).toBeLessThanOrEqual(0.0001);
    expect(relErr(weights[2] as number, weights[0] as number)).toBeLessThanOrEqual(0.0001);
  });

  it("tapered segment integral is len*(dA+dB)/2", () => {
    const len = 0.12;
    const dA = 0.001;
    const dB = 0.0002;
    const points = new Float32Array([0, 0, 0, len, 0.02, 0]);
    const diameters = new Float32Array([dA, dB]);
    const segLen = Math.hypot(len, 0.02);
    const intended = segLen * ((dA + dB) / 2);
    const r = buildConservativeDensity({ childCount: 1, pointsPerChild: 2, points, diameters, cellM: 0.004 });
    expect(relErr(r.stats.depositedWeight, intended)).toBeLessThanOrEqual(0.0001);
    expect(r.stats.escapedWeight).toBe(0);
  });

  it("diagonal segment crossing voxel boundaries conserves weight", () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0.09, 0.07, 0.05];
    const grid: DensityGridSpec = { min: [-0.01, -0.01, -0.01], cell: 0.01, nx: 12, ny: 10, nz: 8 };
    const values = new Float32Array(grid.nx * grid.ny * grid.nz);
    const diam = 0.0003;
    const intended = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * diam;
    const res = depositSegmentConservative(values, grid, a, b, diam, diam, { sampleStep: 0.003 });
    expect(relErr(res.depositedWeight, intended)).toBeLessThanOrEqual(0.0001);
    expect(res.escapedWeight).toBe(0);
    let sum = 0;
    for (const v of values) sum += v;
    expect(relErr(sum, intended)).toBeLessThanOrEqual(0.0001);
  });

  it("internal subdivision count (1/2/4/16) does not change deposited weight", () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0.08, 0, 0];
    const grid: DensityGridSpec = { min: [-0.01, -0.01, -0.01], cell: 0.005, nx: 20, ny: 4, nz: 4 };
    for (const steps of [1, 2, 4, 16]) {
      const values = new Float32Array(grid.nx * grid.ny * grid.nz);
      const res = depositSegmentConservative(values, grid, a, b, 0.0004, 0.0001, { sampleStep: 0.08 / steps });
      expect(res.steps).toBe(steps);
      expect(relErr(res.depositedWeight, 0.08 * ((0.0004 + 0.0001) / 2))).toBeLessThanOrEqual(0.0001);
    }
  });

  it("lengths are computed from projected endpoints when a projector is supplied", () => {
    const points = new Float32Array([0, 0, 0, 0.05, 0, 0]);
    const diameters = new Float32Array([0.001, 0.001]);
    const r = buildConservativeDensity({
      childCount: 1, pointsPerChild: 2, points, diameters, cellM: 0.005,
      projectPoint: (x, y, z) => [x * 2, y, z],
    });
    // Projected length 0.10, not the unprojected 0.05.
    expect(relErr(r.stats.depositedWeight, 0.1 * 0.001)).toBeLessThanOrEqual(0.0001);
  });

  it("out-of-domain deposits escape (reported, never clamped into boundary cells)", () => {
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.01, nx: 2, ny: 2, nz: 2 };
    const values = new Float32Array(8);
    const a: [number, number, number] = [-0.05, 0.005, 0.005];
    const b: [number, number, number] = [-0.03, 0.005, 0.005];
    const res = depositSegmentConservative(values, grid, a, b, 0.001, 0.001);
    expect(res.depositedWeight).toBe(0);
    expect(relErr(res.escapedWeight, res.rawWeight)).toBeLessThanOrEqual(1e-12);
    expect([...values].every((v) => v === 0)).toBe(true);
  });

  it("empty and degenerate inputs deposit zero without throwing", () => {
    const empty = buildConservativeDensity({
      childCount: 0, pointsPerChild: 2, points: new Float32Array(0), diameters: new Float32Array(0), cellM: 0.005,
    });
    expect(empty.stats.rawWeight).toBe(0);
    expect(empty.stats.depositedWeight).toBe(0);
    const degen = buildConservativeDensity({
      childCount: 1, pointsPerChild: 3,
      points: new Float32Array([0.01, 0, 0, 0.01, 0, 0, 0.01, 0, 0]),
      diameters: new Float32Array([0.001, 0.001, 0.001]), cellM: 0.005,
    });
    expect(degen.stats.rawWeight).toBe(0);
    const od = computePointOpticalDepth({
      childCount: 0, pointsPerChild: 2, points: new Float32Array(0), diameters: new Float32Array(0), lightDir: [1, 0, 0],
    });
    expect(od.od.length).toBe(0);
    expect(od.density.depositedWeight).toBe(0);
  });

  it("invalid inputs throw", () => {
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.01, nx: 2, ny: 2, nz: 2 };
    const values = new Float32Array(8);
    expect(() => depositSegmentConservative(values, grid, [NaN, 0, 0], [0.01, 0, 0], 0.001, 0.001)).toThrow();
    expect(() => depositSegmentConservative(values, grid, [0, 0, 0], [0.01, 0, 0], -0.001, 0.001)).toThrow();
    expect(() => depositSegmentConservative(values, { ...grid, cell: 0 }, [0, 0, 0], [0.01, 0, 0], 0.001, 0.001)).toThrow();
    expect(() => depositSegmentConservative(new Float32Array(3), grid, [0, 0, 0], [0.01, 0, 0], 0.001, 0.001)).toThrow();
    expect(() => buildConservativeDensity({
      childCount: 1, pointsPerChild: 2, points: new Float32Array([0, 0, NaN, 0.1, 0, 0]),
      diameters: new Float32Array([0.001, 0.001]), cellM: 0.005,
    })).toThrow();
    expect(() => buildConservativeDensity({
      childCount: 1, pointsPerChild: 2, points: new Float32Array([0, 0, 0]),
      diameters: new Float32Array([0.001, 0.001]), cellM: 0.005,
    })).toThrow();
    expect(() => computePointOpticalDepth({
      childCount: 1, pointsPerChild: 2, points: new Float32Array([0, 0, 0, 0.1, 0, 0]),
      diameters: new Float32Array([0.001, 0.001]), lightDir: [0, 0, 0],
    })).toThrow();
  });

  it("A33 shared evaluator: trilinear centres, uniform-field exactness, partial endpoint", () => {
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.01, nx: 4, ny: 3, nz: 2 };
    const kappa = new Float32Array(grid.nx * grid.ny * grid.nz);
    for (let i = 0; i < kappa.length; i++) kappa[i] = i + 1;
    // at a cell centre trilinear returns that cell's value exactly
    expect(sampleDensityTrilinear(kappa, grid, [0.015, 0.015, 0.015])).toBeCloseTo(kappa[(1 * 3 + 1) * 4 + 1] as number, 12);
    // uniform kappa: midpoint integration is exact incl. partial last interval
    const uni = new Float32Array(kappa.length).fill(37);
    const origin: [number, number, number] = [0.0037, 0.011, 0.005];
    const dir: [number, number, number] = [0.6, 0.48, 0.64]; // norm 1 (36+23.04+40.96=100 -> /10)
    const tExit = rayExitDistance(grid, origin, dir);
    expect(tExit).toBeGreaterThan(0);
    const r = integrateOpticalDepth({ kappa: uni, grid, origin, dir });
    expect(Math.abs(r.od - 37 * tExit)).toBeLessThanOrEqual(1e-9);
    expect(r.truncated).toBe(false);
    expect(r.stepM).toBeCloseTo(grid.cell * SHARED_OD_STEP_FRACTION, 15);
    // world step scale folds in exactly
    const r2 = integrateOpticalDepth({ kappa: uni, grid, origin, dir, worldStepScale: 2.5 });
    expect(r2.od).toBeCloseTo(r.od * 2.5, 9);
    // truncation is reported when maxSteps cannot reach the exit
    const rt = integrateOpticalDepth({ kappa: uni, grid, origin, dir, maxSteps: 2 });
    expect(rt.truncated).toBe(true);
    expect(rt.steps).toBe(2);
    expect(rt.od).toBeLessThan(r.od);
    // origin outside the grid integrates zero
    expect(integrateOpticalDepth({ kappa: uni, grid, origin: [-1, 0, 0], dir }).od).toBe(0);
  });

  it("A33 shared evaluator converges under step refinement on a non-uniform field", () => {
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.005, nx: 24, ny: 20, nz: 18 };
    const kappa = new Float32Array(grid.nx * grid.ny * grid.nz);
    for (let i = 0; i < kappa.length; i++) kappa[i] = 120 + 90 * Math.sin(i * 0.37) + 60 * Math.cos(i * 0.11);
    const origin: [number, number, number] = [0.02, 0.03, 0.015];
    const dir: [number, number, number] = [0.5, 0.7, 0.51];
    const fine16 = integrateOpticalDepth({ kappa, grid, origin, dir, stepFraction: 1 / 16 });
    const fine32 = integrateOpticalDepth({ kappa, grid, origin, dir, stepFraction: 1 / 32 });
    // successive refinement converged: h/16 vs h/32 agree tightly
    expect(Math.abs(fine16.od - fine32.od)).toBeLessThanOrEqual(0.02);
    const shared = integrateOpticalDepth({ kappa, grid, origin, dir });
    expect(Math.abs(shared.od - fine32.od)).toBeLessThanOrEqual(0.2);
    const coarseCell = integrateOpticalDepth({ kappa, grid, origin, dir, stepFraction: 1 });
    expect(Math.abs(coarseCell.od - fine32.od)).toBeGreaterThanOrEqual(Math.abs(shared.od - fine32.od) * 0.5);
  });

  it("computePointOpticalDepth reports conserved density accounting", () => {
    const { points, diameters } = straightFibre(17, 0.1);
    const r = computePointOpticalDepth({
      childCount: 1, pointsPerChild: 17, points, diameters, lightDir: [1, 0, 0],
      settings: { cellM: 0.005, qext: 1.0, stepFraction: 1.0, maxSteps: 160 },
    });
    expect(relErr(r.density.depositedWeight, 0.1 * 0.0002)).toBeLessThanOrEqual(0.0001);
    expect(r.density.escapedWeight).toBe(0);
    expect(r.grid.nx).toBeGreaterThan(1);
    expect(Number.isFinite(r.odMean)).toBe(true);
  });
});

// A38 S2: orientation-aware projected fibre extinction.
describe("A38 projected fibre extinction", () => {
  const grid: DensityGridSpec = { min: [-0.02, -0.02, -0.02], cell: 0.005, nx: 24, ny: 16, nz: 16 };
  it("parallel segment gives zero lateral projected weight; perpendicular reproduces scalar", () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0.08, 0, 0];
    expect(projectedSegmentWeight(a, b, [1, 0, 0], 0.0004, 0.0004)).toBeCloseTo(0, 15);
    expect(projectedSegmentWeight(a, b, [0, 1, 0], 0.0004, 0.0004)).toBeCloseTo(0.08 * 0.0004, 15);
    expect(projectedWeightFactor([0.08, 0, 0], [1, 0, 0])).toBeCloseTo(0, 15);
    expect(projectedWeightFactor([0.08, 0, 0], [0, 1, 0])).toBeCloseTo(1, 15);
  });
  it("oblique segment matches analytical cross product; reversal and rigid rotation preserve weight", () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0.06, 0.08, 0];
    const w: [number, number, number] = [0.6, 0, 0.8];
    const expected = Math.hypot(0.08 * 0.8 - 0 * 0, 0 * 0.6 - 0.06 * 0.8, 0 * 0 - 0.08 * 0.6) * 0.0003;
    expect(projectedSegmentWeight(a, b, w, 0.0003, 0.0003)).toBeCloseTo(expected, 15);
    expect(projectedSegmentWeight(b, a, w, 0.0003, 0.0003)).toBeCloseTo(expected, 15);
    expect(projectedSegmentWeight(a, b, [-0.6, 0, -0.8], 0.0003, 0.0003)).toBeCloseTo(expected, 15);
    // Joint rotation by 90deg about Z: (x,y,z)->(-y,x,z) for segment and direction.
    const rot = (p: readonly number[]): [number, number, number] => [-(p[1] as number), p[0] as number, p[2] as number];
    expect(projectedSegmentWeight(rot(a), rot(b), rot(w), 0.0003, 0.0003)).toBeCloseTo(expected, 15);
  });
  it("tapered subdivision preserves projected integral; deposit conserves; escaped zero in-domain", () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0.07, 0.03, 0.01];
    const w: [number, number, number] = [0.2, 0.3, 0.9327379053088174];
    const expected = projectedSegmentWeight(a, b, w, 0.001, 0.0002);
    for (const steps of [1, 2, 4, 16]) {
      const values = new Float32Array(grid.nx * grid.ny * grid.nz);
      const res = depositSegmentConservative(values, grid, a, b, 0.001, 0.0002, { sampleStep: Math.hypot(0.07, 0.03, 0.01) / steps, projectedDir: w });
      expect(relErr(res.depositedWeight, expected)).toBeLessThanOrEqual(0.001);
      expect(res.escapedWeight).toBe(0);
      let sum = 0; for (const v of values) sum += v;
      expect(relErr(sum, expected)).toBeLessThanOrEqual(0.001);
    }
  });
  it("buildConservativeDensity projected fields are nonnegative and bounded by scalar cellwise", () => {
    const pts = new Float32Array([0, 0, 0, 0.05, 0.02, 0.01, 0.09, 0.05, 0.02]);
    const diams = new Float32Array([0.001, 0.0007, 0.0004]);
    const dirs: [number, number, number][] = [[1, 0, 0], [0.6, 0.48, 0.64], [0, 1, 0], [0.3, -0.5, 0.8124038404635961]];
    const r = buildConservativeDensity({ childCount: 1, pointsPerChild: 3, points: pts, diameters: diams, cellM: 0.005, projectedDirs: dirs });
    expect(r.projectedValues?.length).toBe(4);
    expect(r.projectedStats?.length).toBe(4);
    for (let p = 0; p < 4; p++) {
      const pv = r.projectedValues![p] as Float32Array;
      let sum = 0;
      for (let i = 0; i < pv.length; i++) {
        expect(pv[i] as number).toBeGreaterThanOrEqual(0);
        expect(pv[i] as number).toBeLessThanOrEqual((r.values[i] as number) * (1 + 1e-6) + 1e-30);
        sum += pv[i] as number;
      }
      expect(relErr(sum, (r.projectedStats![p] as { depositedWeight: number }).depositedWeight)).toBeLessThanOrEqual(0.001);
      expect((r.projectedStats![p] as { escapedWeight: number }).escapedWeight).toBe(0);
      expect((r.projectedStats![p] as { depositedWeight: number }).depositedWeight)
        .toBeLessThanOrEqual(r.stats.depositedWeight * (1 + 1e-9));
    }
    // Parallel-to-X first segment dips the X field below scalar.
    expect((r.projectedStats![0] as { depositedWeight: number }).depositedWeight).toBeLessThan(r.stats.depositedWeight);
  });
  it("cache key: mode, direction order, frame, guide and revision participate (permutation negative control)", () => {
    const dirs: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0]];
    const base = { mode: "projected4" as const, dirsFrame: dirs, frameSignature: "f1", guideSha1: "g1", densityRevision: 3 };
    const k = directExtinctionCacheKey(base);
    expect(directExtinctionCacheKey(base)).toBe(k);
    expect(directExtinctionCacheKey({ ...base, dirsFrame: [dirs[1]!, dirs[0]!, dirs[2]!, dirs[3]!] })).not.toBe(k);
    expect(directExtinctionCacheKey({ ...base, frameSignature: "f2" })).not.toBe(k);
    expect(directExtinctionCacheKey({ ...base, guideSha1: "g2" })).not.toBe(k);
    expect(directExtinctionCacheKey({ ...base, densityRevision: 4 })).not.toBe(k);
    expect(directExtinctionCacheKey({ mode: "scalar", frameSignature: "f1", guideSha1: "g1", densityRevision: 3 })).not.toBe(k);
    expect(() => directExtinctionCacheKey({ mode: "projected4", dirsFrame: dirs.slice(0, 3) })).toThrow(/exactly 4/);
    expect(() => buildConservativeDensity({
      childCount: 1, pointsPerChild: 2, points: new Float32Array([0, 0, 0, 0.05, 0, 0]),
      diameters: new Float32Array([0.001, 0.001]), cellM: 0.005, projectedDirs: [[0, 0, 0]],
    })).toThrow();
  });
  it("GLSL projected integrator is present with channel selection", () => {
    expect(SHARED_OD_GLSL).toContain("sharedOdIntegrateProjectedFrame");
    expect(SHARED_OD_GLSL).toContain("sharedOdChannel");
  });
});

// A35 S1: frame/local coordinate ownership of the shared OD entry points.
describe("A35 OD coordinate ownership", () => {
  // Sharp slab+blob density so a ~1deg direction error moves OD measurably.
  function sharpField(): { kappa: Float32Array; grid: DensityGridSpec } {
    const grid: DensityGridSpec = { min: [-0.06, -0.06, -0.06], cell: 0.005, nx: 28, ny: 28, nz: 28 };
    const kappa = new Float32Array(grid.nx * grid.ny * grid.nz);
    for (let z = 0; z < grid.nz; z++) for (let y = 0; y < grid.ny; y++) for (let x = 0; x < grid.nx; x++) {
      const cx = -0.06 + (x + 0.5) * 0.005, cy = -0.06 + (y + 0.5) * 0.005, cz = -0.06 + (z + 0.5) * 0.005;
      let v = 2600 * Math.exp(-((cx * cx) / (2 * 0.012 * 0.012) + (cy * cy) / (2 * 0.03 * 0.03) + (cz * cz) / (2 * 0.02 * 0.02)));
      if (Math.abs(cx - 0.004 * Math.sin(cy * 40)) < 0.0025) v += 1800;
      if (Math.abs(cy - 0.01) < 0.0025) v += 1200;
      kappa[(z * grid.ny + y) * grid.nx + x] = v;
    }
    return { kappa, grid };
  }
  const angleDeg = (a: readonly number[], b: readonly number[]): number => {
    const d = Math.min(1, Math.max(-1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!));
    return (Math.acos(d) * 180) / Math.PI;
  };
  const medianP95 = (xs: number[]): { median: number; p95: number } => {
    const s = [...xs].sort((a, b) => a - b);
    const q = (f: number): number => s[Math.min(s.length - 1, Math.max(0, Math.ceil(f * s.length) - 1))] as number;
    return { median: q(0.5), p95: q(0.95) };
  };
  function exercise(frame: TransportFrame, label: string, expectWrongLarge: boolean): void {
    const { kappa, grid } = sharpField();
    const l2f = frame.localToFrame;
    const dirsWorld: [number, number, number][] = [
      [-0.82, 0.26, -0.51], [0.3, 0.9, 0.31], [0.85, -0.2, 0.49], [-0.15, -0.7, 0.7],
    ].map((d) => { const l = Math.hypot(d[0] as number, d[1] as number, d[2] as number) || 1; return [(d[0] as number) / l, (d[1] as number) / l, (d[2] as number) / l] as [number, number, number]; });
    const originsLocal: [number, number, number][] = [];
    for (let i = 0; i < 12; i++) originsLocal.push([-0.03 + (i % 4) * 0.02, -0.025 + Math.floor(i / 4) * 0.025, -0.02 + (i % 3) * 0.02]);
    const correctFrameErr: number[] = [];
    const doubleConvErr: number[] = [];
    const omittedConvErr: number[] = [];
    const doubleAngle: number[] = [];
    for (const originLocal of originsLocal) {
      const originFrame = applyMat3RowMajor(l2f, originLocal);
      for (const dirWorld of dirsWorld) {
        const dirFrame = transformWorldDirToFrame(frame, dirWorld);
        const ref = integrateOpticalDepthFrame({ kappa, grid, originFrame, dirFrame: frameFinalDirection(dirFrame) }).od;
        // Genuine groom-local direction whose frame image is dirFrame: dL = L2F^-1 * dirFrame.
        const inv = invertMat3(l2f);
        const dLraw = applyMat3RowMajor(inv, dirFrame);
        const dLl = Math.hypot(...dLraw) || 1;
        const dLocal: [number, number, number] = [dLraw[0] / dLl, dLraw[1] / dLl, dLraw[2] / dLl];
        const localOd = integrateOpticalDepthLocal({ kappa, grid, originLocal, dirLocal: dLocal, localToFrame: l2f }).od;
        correctFrameErr.push(Math.abs(localOd - ref));
        // A34 defect: frame dir fed to the local entry (double conversion).
        const doubleOd = integrateOpticalDepthLocal({ kappa, grid, originLocal, dirLocal: frameFinalDirection(dirFrame), localToFrame: l2f }).od;
        doubleConvErr.push(Math.abs(doubleOd - ref));
        doubleAngle.push(angleDeg(localFinalDirection(frameFinalDirection(dirFrame), l2f), frameFinalDirection(dirFrame)));
        // Omitted conversion: genuine local dir fed to the frame entry.
        const omitOd = integrateOpticalDepthFrame({ kappa, grid, originFrame, dirFrame: dLocal }).od;
        omittedConvErr.push(Math.abs(omitOd - ref));
      }
    }
    const c = medianP95(correctFrameErr);
    const dErr = medianP95(doubleConvErr);
    const oErr = medianP95(omittedConvErr);
    const ang = medianP95(doubleAngle);
    // Correct ownership must match the frame reference tightly in every fixture.
    expect(c.median, `${label} correct median`).toBeLessThanOrEqual(0.05);
    expect(c.p95, `${label} correct p95`).toBeLessThanOrEqual(0.20);
    if (expectWrongLarge) {
      expect(dErr.p95, `${label} double-conversion P95 must fail the .20 gate`).toBeGreaterThan(0.20);
      expect(ang.median, `${label} double-conversion angle median`).toBeGreaterThan(0.01);
      expect(oErr.p95, `${label} omitted-conversion P95 must fail`).toBeGreaterThan(0.20);
    } else {
      // Uniform-scale control: stretch is isotropic, both misuses collapse.
      expect(ang.median, `${label} uniform double-conversion angle`).toBeLessThanOrEqual(0.01);
      expect(dErr.p95, `${label} uniform double-conversion P95`).toBeLessThanOrEqual(0.20);
    }
  }
  function invertMat3(m: readonly number[]): number[] {
    const [a, b, c, d, e, f, g, h, i] = m as unknown as number[];
    const A = e! * i! - f! * h!, B = -(d! * i! - f! * g!), C = d! * h! - e! * g!;
    const det = a! * A + b! * B + c! * C;
    const s = 1 / det!;
    return [
      A! * s, (-(b! * i! - c! * h!)) * s, (b! * f! - c! * e!) * s,
      B! * s, (a! * i! - c! * g!) * s, (-(a! * f! - c! * d!)) * s,
      C! * s, (-(a! * h! - b! * g!)) * s, (a! * e! - b! * d!) * s,
    ];
  }

  it("frozen anisotropic nurse transform: correct ownership passes, double/omitted fail", () => {
    const elements = [
      0.4475255718142124, -0.05123107849657077, -0.7728577930117064, 0,
      -0.10548234515086771, 0.9196050106422053, -0.11648329860337019, 0,
      0.7671668426954993, 0.1563669755595839, 0.43482958671402444, 0,
      -0.917960068609677, 1.5621687117281542, -1.3848560070733307, 1,
    ];
    exercise(transportFrameFromMatrix4(elements), "nurse-frozen", true);
  });

  it("uniform robert-like transform: double conversion is invisible (control)", () => {
    const a = 0.9, b = 0.4;
    const rot = multiplyMat3RowMajor(
      [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1],
      [Math.cos(b), 0, Math.sin(b), 0, 1, 0, -Math.sin(b), 0, Math.cos(b)],
    ).map((v) => v * 0.82);
    exercise(transportFrameFromMat3(rot, [0.2, 1.4, -0.3]), "robert-uniform", false);
  });

  it("nonuniform scale with shear: correct ownership passes, misuses fail", () => {
    const rz = (x: number): number[] => [Math.cos(x), -Math.sin(x), 0, Math.sin(x), Math.cos(x), 0, 0, 0, 1];
    const shear = [1, 0.28, 0.05, 0, 1, -0.18, 0, 0, 1];
    const m = multiplyMat3RowMajor(rz(0.7), multiplyMat3RowMajor([0.93, 0, 0, 0, 0.89, 0, 0, 0, 0.90], shear));
    exercise(transportFrameFromMat3(m, [1, 2, 3]), "shear-synthetic", true);
  });

  it("rigid groom rotation with rotated lighting leaves frame OD invariant", () => {
    const elements = [
      0.4475255718142124, -0.05123107849657077, -0.7728577930117064, 0,
      -0.10548234515086771, 0.9196050106422053, -0.11648329860337019, 0,
      0.7671668426954993, 0.1563669755595839, 0.43482958671402444, 0,
      -0.917960068609677, 1.5621687117281542, -1.3848560070733307, 1,
    ];
    const f1 = transportFrameFromMatrix4(elements);
    const rot = multiplyMat3RowMajor(
      [Math.cos(0.7), -Math.sin(0.7), 0, Math.sin(0.7), Math.cos(0.7), 0, 0, 0, 1],
      [1, 0, 0, 0, Math.cos(0.3), -Math.sin(0.3), 0, Math.sin(0.3), Math.cos(0.3)],
    );
    const m1 = multiplyMat3RowMajor(f1.rotation, f1.localToFrame);
    const m2 = multiplyMat3RowMajor(rot, m1);
    const f2 = transportFrameFromMat3(m2, [5, -3, 2]);
    expect(f2.signature).toBe(f1.signature);
    const { kappa, grid } = sharpField();
    const originLocal: [number, number, number] = [0.01, -0.02, 0.015];
    const dirWorld: [number, number, number] = [-0.82, 0.26, -0.51];
    const l = Math.hypot(...dirWorld); const dw: [number, number, number] = [dirWorld[0] / l, dirWorld[1] / l, dirWorld[2] / l];
    const dw2raw = applyMat3RowMajor(rot, dw);
    const r1 = integrateOpticalDepthFrame({ kappa, grid, originFrame: applyMat3RowMajor(f1.localToFrame, originLocal), dirFrame: transformWorldDirToFrame(f1, dw) }).od;
    const r2 = integrateOpticalDepthFrame({ kappa, grid, originFrame: applyMat3RowMajor(f2.localToFrame, originLocal), dirFrame: transformWorldDirToFrame(f2, dw2raw) }).od;
    expect(Math.abs(r2 - r1)).toBeLessThanOrEqual(1e-9);
  });
});
