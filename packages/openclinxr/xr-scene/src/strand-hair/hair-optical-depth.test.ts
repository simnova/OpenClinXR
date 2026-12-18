/** A30 S1: conservative fibre-density deposition (red-to-green). */
import { describe, expect, it } from "vitest";
import {
  buildConservativeDensity,
  computePointOpticalDepth,
  depositSegmentConservative,
  type DensityGridSpec,
} from "./hair-optical-depth.js";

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
