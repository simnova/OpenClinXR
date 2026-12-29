/** A30 S1: conservative fibre-density deposition (red-to-green). */
import { describe, expect, it } from "vitest";
import {
  buildConservativeDensity,
  computePointOpticalDepth,
  integrateOpticalDepth,
  SHARED_OD_STEP_FRACTION,
  type DensityGridSpec,
} from "@openclinxr/xr-strand-hair";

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
  it("refuses a density array smaller than its grid, and a grid without a cell size", () => {
    const ray = { origin: [0, 0, 0], dir: [1, 0, 0] } as const;
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.01, nx: 2, ny: 2, nz: 2 };
    expect(() => integrateOpticalDepth({ ...ray, grid, kappa: new Float32Array(3) })).toThrow(/values length/);
    expect(() => integrateOpticalDepth({ ...ray, grid: { ...grid, cell: 0 }, kappa: new Float32Array(8) })).toThrow(/cell/);
  });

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
    // Through the published builder (the segment-deposit primitive stays
    // unpublished): a diagonal fibre deposits its full integral into the
    // built field, whose values sum to the same weight.
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0.09, 0.07, 0.05];
    const diam = 0.0003;
    const intended = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * diam;
    const r = buildConservativeDensity({
      childCount: 1, pointsPerChild: 2,
      points: new Float32Array([...a, ...b]), diameters: new Float32Array([diam, diam]), cellM: 0.01,
    });
    expect(relErr(r.stats.depositedWeight, intended)).toBeLessThanOrEqual(0.0001);
    expect(r.stats.escapedWeight).toBe(0);
    let sum = 0;
    for (const v of r.values) sum += v;
    expect(relErr(sum, intended)).toBeLessThanOrEqual(0.0001);
  });

  it("internal subdivision count (1/2/4/16) does not change deposited weight", () => {
    for (const steps of [1, 2, 4, 16]) {
      const r = buildConservativeDensity({
        childCount: 1, pointsPerChild: 2,
        points: new Float32Array([0, 0, 0, 0.08, 0, 0]), diameters: new Float32Array([0.0004, 0.0001]),
        cellM: 0.005, sampleStepM: (0.08 / steps) * 1.01,
      });
      expect(r.stats.subintervalCount).toBe(steps);
      expect(relErr(r.stats.depositedWeight, 0.08 * ((0.0004 + 0.0001) / 2))).toBeLessThanOrEqual(0.0001);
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

  // The direct out-of-domain escape case (deposit a segment into a grid it
  // lies outside) is not reachable through the published builder, whose grid
  // is padded around the projected points by construction; escapedWeight is
  // still asserted 0 on every built field above.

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
    expect(() => buildConservativeDensity({
      childCount: 1, pointsPerChild: 2, points: new Float32Array([NaN, 0, 0, 0.01, 0, 0]),
      diameters: new Float32Array([0.001, 0.001]), cellM: 0.01,
    })).toThrow();
    expect(() => buildConservativeDensity({
      childCount: 1, pointsPerChild: 2, points: new Float32Array([0, 0, 0, 0.01, 0, 0]),
      diameters: new Float32Array([-0.001, 0.001]), cellM: 0.01,
    })).toThrow();
    expect(() => buildConservativeDensity({
      childCount: 1, pointsPerChild: 2, points: new Float32Array([0, 0, 0, 0.01, 0, 0]),
      diameters: new Float32Array([0.001, 0.001]), cellM: 0,
    })).toThrow();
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
    // At a cell centre trilinear returns that cell's value exactly, seen
    // through the published evaluator: one clamped step whose midpoint is
    // the centre of cell (1,1,1) contributes exactly that cell's kappa.
    const centreStep = integrateOpticalDepth({
      kappa, grid, origin: [0.01, 0.015, 0.015], dir: [1, 0, 0], stepFraction: 1, maxSteps: 1,
    });
    expect(centreStep.od).toBeCloseTo((kappa[(1 * 3 + 1) * 4 + 1] as number) * 0.01, 12);
    // uniform kappa: midpoint integration is exact incl. partial last interval
    const uni = new Float32Array(kappa.length).fill(37);
    const origin: [number, number, number] = [0.0037, 0.011, 0.005];
    const dir: [number, number, number] = [0.6, 0.48, 0.64]; // norm 1 (36+23.04+40.96=100 -> /10)
    const r = integrateOpticalDepth({ kappa: uni, grid, origin, dir });
    expect(r.tExitM).toBeGreaterThan(0);
    expect(Math.abs(r.od - 37 * r.tExitM)).toBeLessThanOrEqual(1e-9);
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
