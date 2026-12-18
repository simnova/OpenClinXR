/** A31 S2: bounded inter-fibre multiple scattering (energy accounting, limits). */
import { describe, expect, it } from "vitest";
import {
  binDirectionalSamplesToAxes,
  coarsenKappaField,
  sampleTransportMeanAt,
  singleScatteringAlbedo,
  solveMultipleScattering,
  transportFieldCacheKey,
  type TransportField,
} from "./hair-multiple-scattering.js";
import type { DensityGridSpec } from "./hair-optical-depth.js";

const WHITE: [number, number, number][] = [
  [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1],
];

function boxField(n: number, kappaPerCell: number, cell = 0.01): { kappa: Float32Array; grid: DensityGridSpec } {
  const grid: DensityGridSpec = { min: [0, 0, 0], cell, nx: n, ny: n, nz: n };
  return { kappa: new Float32Array(n * n * n).fill(kappaPerCell), grid };
}

function fibreMaterial(sigma: [number, number, number]) {
  return {
    absorptionSigmaA: sigma, ior: 1.55, cuticleTiltRad: (2 * Math.PI) / 180,
    longitudinalVariance: 0.08461117447505347, azimuthalScale: 0.11715980556681707,
  };
}

describe("A31 single-scattering albedo", () => {
  it("white fibre (sigmaA=0) albedo is 1 per channel", () => {
    const a = singleScatteringAlbedo(fibreMaterial([0, 0, 0]));
    for (const v of a) expect(v).toBeCloseTo(1, 6);
  });
  it("increasing absorption reduces albedo; reflection-only is smaller", () => {
    const light = singleScatteringAlbedo(fibreMaterial([0.05, 0.08, 0.14]));
    const dark = singleScatteringAlbedo(fibreMaterial([1.5, 2.5, 5]));
    const refl = singleScatteringAlbedo(fibreMaterial([0.05, 0.08, 0.14]), { transmissionOn: false });
    for (let c = 0; c < 3; c++) {
      expect(dark[c] as number).toBeLessThan(light[c] as number);
      expect(refl[c] as number).toBeLessThan(light[c] as number);
      expect(light[c] as number).toBeGreaterThan(0);
      expect(light[c] as number).toBeLessThanOrEqual(1);
    }
    // nurse-like material: red scatters most, blue least (sigmaA ordering)
    expect(light[0] as number).toBeGreaterThan(light[2] as number);
  });
});

describe("A31 discrete-ordinates transport", () => {
  it("empty density produces zero secondary radiance", () => {
    const { kappa, grid } = boxField(4, 0);
    const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.9, 0.9, 0.9], orders: 4 });
    for (const v of f.indirectMean) expect(v).toBe(0);
    // uncollided passes through untouched
    for (const v of f.uncollidedMean) expect(v).toBeCloseTo(1, 6);
  });

  it("zero incident radiance produces zero output", () => {
    const { kappa, grid } = boxField(4, 50);
    const zero: [number, number, number][] = WHITE.map(() => [0, 0, 0]);
    const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: zero, albedo: [0.9, 0.9, 0.9], orders: 4 });
    for (const v of f.totalMean) expect(v).toBe(0);
    for (const v of f.energy.injected) expect(v).toBe(0);
  });

  it("zero scattering albedo produces zero secondary radiance", () => {
    const { kappa, grid } = boxField(5, 80);
    const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0, 0, 0], orders: 4 });
    for (const v of f.indirectMean) expect(v).toBe(0);
    expect(f.orderStats.every((s) => s.meanRadiance.every((v) => v >= 0))).toBe(true);
  });

  it("sparse density approaches the geometric direct result", () => {
    const { kappa, grid } = boxField(6, 0.5, 0.01); // tau per cell 0.005, total ~0.03
    const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.85, 0.8, 0.7], orders: 8, retainDirections: true });
    // +X uncollided at the last cell equals exp(-total OD along the row)
    const nx = 6;
    const lastIdx = ((3 * nx + 3) * nx + (nx - 1)) * 3;
    const expected = Math.exp(-6 * 0.5 * 0.01);
    expect(f.directionalUncollided?.[0]?.[lastIdx]).toBeCloseTo(expected, 6);
    expect(f.directionalUncollided?.[0]?.[lastIdx + 1]).toBeCloseTo(expected, 6);
    // secondary is a small correction in the sparse limit
    let imax = 0;
    for (const v of f.indirectMean) imax = Math.max(imax, v);
    expect(imax).toBeLessThan(0.05);
  });

  it("increasing absorption (lower albedo) reduces secondary energy", () => {
    const { kappa, grid } = boxField(6, 120);
    const hi = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.95, 0.95, 0.95], orders: 8 });
    const lo = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.2, 0.2, 0.2], orders: 8 });
    expect(hi.stats.indirectMeanY).toBeGreaterThan(lo.stats.indirectMeanY * 2);
  });

  it("uniform white illumination conserves energy within 1% per channel", () => {
    for (const [kap, albedo] of [[120, [0.85, 0.8, 0.7]], [30, [1, 1, 1]], [400, [0.5, 0.5, 0.5]]] as const) {
      const { kappa, grid } = boxField(6, kap);
      const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [...albedo], orders: 8 });
      for (let c = 0; c < 3; c++) {
        const inj = f.energy.injected[c] as number;
        expect(inj).toBeGreaterThan(0);
        expect(Math.abs((f.energy.residual[c] as number) / inj)).toBeLessThanOrEqual(0.01);
        expect(f.energy.absorbed[c] as number).toBeGreaterThanOrEqual(0);
        expect(f.energy.escaped[c] as number).toBeGreaterThanOrEqual(0);
        expect(f.energy.remaining[c] as number).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("every order is finite and nonnegative; orders converge on the fixture", () => {
    const { kappa, grid } = boxField(6, 150);
    const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.85, 0.85, 0.85], orders: 8 });
    for (const s of f.orderStats) {
      for (const v of s.meanRadiance) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); }
      for (const v of s.maxRadiance) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); }
    }
    // order means decrease geometrically (source-iteration contraction)
    const means = f.orderStats.filter((s) => s.order >= 1).map((s) => s.meanRadiance[0] as number);
    for (let i = 1; i < means.length; i++) expect(means[i] as number).toBeLessThanOrEqual((means[i - 1] as number) + 1e-12);
    for (const v of f.indirectMean) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); }
  });

  it("repeated identical inputs produce identical results", () => {
    const { kappa, grid } = boxField(5, 90);
    const a = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.8, 0.75, 0.7], orders: 4 });
    const b = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.8, 0.75, 0.7], orders: 4 });
    expect([...a.indirectMean]).toEqual([...b.indirectMean]);
    expect(a.energy).toEqual(b.energy);
  });

  it("material-derived albedo path matches the explicit override path", () => {
    const { kappa, grid } = boxField(4, 60);
    const albedo = singleScatteringAlbedo(fibreMaterial([0.05, 0.08, 0.14]));
    const a = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, material: fibreMaterial([0.05, 0.08, 0.14]), orders: 2 });
    expect(a.albedo).toEqual(albedo);
  });

  it("refuses albedo > 1, negative kappa and malformed boundary", () => {
    const { kappa, grid } = boxField(3, 10);
    expect(() => solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [1.2, 1, 1] })).toThrow();
    const bad = Float32Array.from(kappa); bad[0] = -1;
    expect(() => solveMultipleScattering({ densityKappa: bad, grid, boundaryRadianceAxes: WHITE, albedo: [0.5, 0.5, 0.5] })).toThrow();
    expect(() => solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE.slice(0, 5), albedo: [0.5, 0.5, 0.5] })).toThrow();
  });

  it("sampleTransportMeanAt matches cell values and returns 0 outside", () => {
    const { kappa, grid } = boxField(3, 100, 0.01);
    const f: TransportField = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: WHITE, albedo: [0.9, 0.9, 0.9], orders: 2 });
    const centre = sampleTransportMeanAt(f, f.indirectMean, [0.015, 0.015, 0.015]);
    const cellCentreIdx = ((1 * 3 + 1) * 3 + 1) * 3;
    expect(centre[0]).toBeCloseTo(f.indirectMean[cellCentreIdx] as number, 5);
    expect(sampleTransportMeanAt(f, f.indirectMean, [1, 0, 0])).toEqual([0, 0, 0]);
  });
});

describe("A31 field coarsening and binning", () => {
  it("coarsening preserves the kappa integral", () => {
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.005, nx: 7, ny: 5, nz: 6 };
    const kappa = new Float32Array(7 * 5 * 6);
    for (let i = 0; i < kappa.length; i++) kappa[i] = (i % 13) * 3.7;
    const coarse = coarsenKappaField(kappa, grid, 0.01);
    const intOf = (k: Float32Array, cell: number): number => k.reduce((a, b) => a + b, 0) * cell ** 3;
    expect(intOf(coarse.kappa, coarse.grid.cell)).toBeCloseTo(intOf(kappa, grid.cell), 6);
    expect(coarse.grid.nx).toBe(4); // ceil(7*0.005/0.01)
  });

  it("binning env samples conserves the sphere integral", () => {
    const dirs = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, -1, -1, 0, 0]);
    const weights = new Float32Array([3, 2, 1, 0, 3, 0, 0, 0, 0, 1.5, 1.5, 1.5]);
    const bins = binDirectionalSamplesToAxes(dirs, weights, 4);
    const omega = (4 * Math.PI) / 6;
    const total = bins.reduce((a, b) => a + (b[0] as number) * omega, 0);
    expect(total).toBeCloseTo(4.5, 9);
    expect(bins[0]?.[0]).toBeCloseTo(3 / omega, 9);
    expect(bins[2]?.[0]).toBeCloseTo(0, 9);
    expect(bins[1]?.[0]).toBeCloseTo(1.5 / omega, 9);
  });

  it("cache key changes with guide, material, lighting or transform", () => {
    const base = { guideSha1: "g1", materialHash: "m1", lightingSignature: "l1", transformSignature: "t1" };
    const k = transportFieldCacheKey(base);
    expect(transportFieldCacheKey(base)).toBe(k);
    expect(transportFieldCacheKey({ ...base, guideSha1: "g2" })).not.toBe(k);
    expect(transportFieldCacheKey({ ...base, materialHash: "m2" })).not.toBe(k);
    expect(transportFieldCacheKey({ ...base, lightingSignature: "l2" })).not.toBe(k);
    expect(transportFieldCacheKey({ ...base, transformSignature: "t2" })).not.toBe(k);
  });
});
