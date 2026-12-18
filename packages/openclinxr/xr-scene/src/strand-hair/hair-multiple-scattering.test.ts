/** A31 S2: bounded inter-fibre multiple scattering (energy accounting, limits). */
import { describe, expect, it } from "vitest";
import { DataUtils } from "three";
import {
  binDirectionalSamplesToAxes,
  coarsenKappaField,
  parseTransportReconstructionMode,
  PHASE8_SHIFTS_M,
  regridKappaField,
  sampleSharedTransportAt,
  sampleTransportMeanAt,
  singleScatteringAlbedo,
  solveMultipleScattering,
  solveSharedTransportField,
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
    // A33 B1: +X is a direction TOWARD its source, so it enters at max X and
    // its retained EXIT radiance at min X equals exp(-total OD along the row);
    // at max X (first cell) the exit is exp(-tau) only.
    const nx = 6;
    const exitIdx = ((3 * nx + 3) * nx + 0) * 3;
    const firstIdx = ((3 * nx + 3) * nx + (nx - 1)) * 3;
    const expected = Math.exp(-6 * 0.5 * 0.01);
    expect(f.directionalUncollided?.[0]?.[exitIdx]).toBeCloseTo(expected, 6);
    expect(f.directionalUncollided?.[0]?.[exitIdx + 1]).toBeCloseTo(expected, 6);
    expect(f.directionalUncollided?.[0]?.[firstIdx]).toBeCloseTo(Math.exp(-0.5 * 0.01), 6);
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

describe("A33 B1 mirrored slab propagation (directions toward sources)", () => {
  // kappa=100/m, h=0.01m => tau=1. For cell j counted from the illuminated
  // face: directional CELL MEAN = exp(-j)*(1-exp(-1)); six-direction mean is
  // that /6. Retained directionalUncollided is EXIT radiance exp(-(j+1)),
  // not the cell average — the two must not be conflated.
  const slab = (axis: 0 | 1 | 2, litDir: number) => {
    const n = 5;
    const dims: [number, number, number] = [1, 1, 1];
    dims[axis] = n;
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.01, nx: dims[0], ny: dims[1], nz: dims[2] };
    const kappa = new Float32Array(n).fill(100);
    const boundary: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    (boundary[litDir] as number[])[0] = 1; (boundary[litDir] as number[])[1] = 1; (boundary[litDir] as number[])[2] = 1;
    const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: boundary, albedo: [0, 0, 0], orders: 0, retainDirections: true });
    const idxAt = (coord: number): number => {
      const c = [0, 0, 0]; c[axis] = coord;
      return (((c[2] as number) * (dims[1] as number) + (c[1] as number)) * (dims[0] as number) + (c[0] as number)) * 3;
    };
    // Positive axes (+X,+Y,+Z = dirs 0,2,4) enter at max index; negative at min.
    const fromFace = (coord: number): number => litDir % 2 === 0 ? (n - 1 - coord) : coord;
    for (let coord = 0; coord < n; coord++) {
      const j = fromFace(coord);
      const dirMean = Math.exp(-j) * (1 - Math.exp(-1));
      for (let ch = 0; ch < 3; ch++) {
        expect(Math.abs((f.uncollidedMean[idxAt(coord) + ch] as number) - dirMean / 6)).toBeLessThanOrEqual(1e-5);
        expect(Math.abs((f.directionalUncollided?.[litDir]?.[idxAt(coord) + ch] as number) - Math.exp(-(j + 1)))).toBeLessThanOrEqual(1e-6);
      }
      // every unlit direction is exactly zero at this cell
      for (let d = 0; d < 6; d++) {
        if (d === litDir) continue;
        expect(f.directionalUncollided?.[d]?.[idxAt(coord)]).toBe(0);
      }
    }
    // energy imbalance <= 1% per channel (injected is nonzero: one lit face)
    for (let ch = 0; ch < 3; ch++) {
      const inj = f.energy.injected[ch] as number;
      expect(inj).toBeGreaterThan(0);
      expect(Math.abs((f.energy.residual[ch] as number) / inj)).toBeLessThanOrEqual(0.01);
    }
    expect([...f.indirectMean].every((v) => v === 0)).toBe(true);
    return f;
  };
  it("positive-X source peaks at maximum X (tau=1 slab)", () => { slab(0, 0); });
  it("negative-X source peaks at minimum X", () => { slab(0, 1); });
  it("positive-Y source peaks at maximum Y", () => { slab(1, 2); });
  it("negative-Y source peaks at minimum Y", () => { slab(1, 3); });
  it("positive-Z source peaks at maximum Z", () => { slab(2, 4); });
  it("negative-Z source peaks at minimum Z", () => { slab(2, 5); });

  it("independently injected contributions sum to the combined solve (one route per source)", () => {
    const { kappa, grid } = boxField(4, 80);
    const mk = (axes: [number, number, number][]) => solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: axes, albedo: [0.6, 0.6, 0.6], orders: 4 });
    const axA: [number, number, number][] = [[2, 1, 0.5], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const axB: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0.25, 1.5, 0.75], [0, 0, 0], [0, 0, 0], [1, 0.2, 0.1]];
    const axAB = axA.map((a, i) => [a[0] + (axB[i]?.[0] ?? 0), a[1] + (axB[i]?.[1] ?? 0), a[2] + (axB[i]?.[2] ?? 0)] as [number, number, number]);
    const fa = mk(axA), fb = mk(axB), fab = mk(axAB);
    let maxAbs = 0, maxComb = 0;
    for (let i = 0; i < fab.totalMean.length; i++) maxAbs = Math.max(maxAbs, Math.abs((fab.totalMean[i] as number) - (fa.totalMean[i] as number) - (fb.totalMean[i] as number)));
    for (const v of fab.totalMean) maxComb = Math.max(maxComb, v);
    expect(maxComb).toBeGreaterThan(0);
    expect(maxAbs / maxComb).toBeLessThanOrEqual(0.01);
    for (let ch = 0; ch < 3; ch++) {
      const injAB = fab.energy.injected[ch] as number;
      const injSum = (fa.energy.injected[ch] as number) + (fb.energy.injected[ch] as number);
      expect(Math.abs(injAB - injSum) / Math.max(1e-30, injAB)).toBeLessThanOrEqual(0.01);
    }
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

  it("A36 cache key changes with cell, origin shift and constant field (stale-field guard)", () => {
    const base = { guideSha1: "g1", materialHash: "m1", lightingSignature: "l1", transformSignature: "t1" };
    const k = transportFieldCacheKey(base);
    expect(transportFieldCacheKey({ ...base })).toBe(k);
    expect(transportFieldCacheKey({ ...base, cellM: 0.005 })).not.toBe(k);
    expect(transportFieldCacheKey({ ...base, originShiftM: [-0.005, 0, 0] as [number, number, number] })).not.toBe(k);
    expect(transportFieldCacheKey({ ...base, originShiftM: [0, -0.005, 0] as [number, number, number] })).not.toBe(k);
    expect(transportFieldCacheKey({ ...base, originShiftM: [0, 0, -0.005] as [number, number, number] })).not.toBe(k);
    expect(transportFieldCacheKey({ ...base, constantIndirectRgb: [0.1, 0.2, 0.3] as [number, number, number] })).not.toBe(k);
    expect(() => transportFieldCacheKey({ ...base, cellM: 0 })).toThrow(/cellM/);
    expect(() => transportFieldCacheKey({ ...base, originShiftM: [Number.NaN, 0, 0] as [number, number, number] })).toThrow(/originShiftM/);
  });
});

describe("A36 regridKappaField grid-phase conservation", () => {
  const fine = (): { kappa: Float32Array; grid: DensityGridSpec } => {
    const grid: DensityGridSpec = { min: [-0.02, 0.01, -0.03], cell: 0.005, nx: 9, ny: 7, nz: 11 };
    const kappa = new Float32Array(grid.nx * grid.ny * grid.nz);
    for (let i = 0; i < kappa.length; i++) kappa[i] = ((i * 37) % 13) * 2.5 + (i % 3);
    return { kappa, grid };
  };
  const integrated = (kappa: Float32Array, cell: number): number => {
    let s = 0;
    for (const v of kappa) s += v;
    return s * cell ** 3;
  };

  it("shift-0 10mm regrid equals coarsenKappaField exactly", () => {
    const { kappa, grid } = fine();
    const a = regridKappaField(kappa, grid, 0.01);
    const b = coarsenKappaField(kappa, grid, 0.01);
    expect(a.grid).toEqual(b.grid);
    expect(Array.from(a.kappa)).toEqual(Array.from(b.kappa));
  });

  it("5mm identity regrid copies the fine field", () => {
    const { kappa, grid } = fine();
    const r = regridKappaField(kappa, grid, 0.005);
    expect(r.grid).toEqual(grid);
    expect(Array.from(r.kappa)).toEqual(Array.from(kappa));
  });

  it("conserves integrated extinction for every −5mm axis shift and xyz", () => {
    const { kappa, grid } = fine();
    const want = integrated(kappa, grid.cell);
    const shifts: [number, number, number][] = [
      [-0.005, 0, 0], [0, -0.005, 0], [0, 0, -0.005], [-0.005, -0.005, -0.005],
    ];
    for (const shift of shifts) {
      const r = regridKappaField(kappa, grid, 0.01, shift);
      expect(Math.abs(integrated(r.kappa, r.grid.cell) - want) / want).toBeLessThan(1e-5);
      expect(r.grid.min[0]).toBeCloseTo((grid.min[0] as number) + (shift[0] as number), 12);
      expect(r.grid.min[1]).toBeCloseTo((grid.min[1] as number) + (shift[1] as number), 12);
      expect(r.grid.min[2]).toBeCloseTo((grid.min[2] as number) + (shift[2] as number), 12);
      // padded domain covers every fine cell centre (no clamped drop)
      expect((r.grid.min[0] as number) + r.grid.nx * r.grid.cell)
        .toBeGreaterThanOrEqual((grid.min[0] as number) + grid.nx * grid.cell - 1e-12);
    }
  });

  it("refuses a shift that does not fit and non-finite shifts (no silent clamp)", () => {
    const { kappa, grid } = fine();
    expect(() => regridKappaField(kappa, grid, 0.01, [0.05, 0, 0])).toThrow(/does not fit/);
    // A positive shift can orphan leading fine centres: refused, never clamped.
    expect(() => regridKappaField(kappa, grid, 0.01, [0.005, 0, 0])).toThrow(/fell outside/);
    expect(() => regridKappaField(kappa, grid, 0.01, [Number.NaN, 0, 0])).toThrow(/origin shift/);
    expect(() => regridKappaField(kappa, grid, 0)).toThrow(/target cell/);
  });

  it("shifted solves still balance energy to roundoff", () => {
    const { kappa, grid } = fine();
    for (const shift of [[0, 0, 0], [-0.005, 0, 0], [-0.005, -0.005, -0.005]] as [number, number, number][]) {
      const coarse = regridKappaField(kappa, grid, 0.01, shift);
      const f = solveMultipleScattering({
        densityKappa: coarse.kappa, grid: coarse.grid, boundaryRadianceAxes: WHITE, albedo: [0.8, 0.7, 0.6], orders: 3,
      });
      for (let c = 0; c < 3; c++) {
        const inj = f.energy.injected[c] as number;
        expect(Math.abs(f.energy.residual[c] as number) / Math.max(Math.abs(inj), 1e-30)).toBeLessThan(1e-7);
      }
    }
  });
});

describe("A37 phase8 shared reconstruction", () => {
  const fineFixture = (): { kappa: Float32Array; grid: DensityGridSpec } => {
    const grid: DensityGridSpec = { min: [-0.02, 0.01, -0.03], cell: 0.005, nx: 9, ny: 7, nz: 11 };
    const kappa = new Float32Array(grid.nx * grid.ny * grid.nz);
    for (let i = 0; i < kappa.length; i++) kappa[i] = ((i * 37) % 13) * 8 + (i % 5) * 3;
    return { kappa, grid };
  };
  const BOUNDARY: [number, number, number][] = [
    [1.2, 0.9, 0.6], [0.4, 0.5, 0.7], [0.8, 1.1, 0.5], [0.2, 0.3, 0.9], [1.0, 0.7, 0.4], [0.6, 0.8, 1.0],
  ];

  it("phase list is the eight unique Cartesian 0/-5mm shifts; mode parser fails closed", () => {
    expect(PHASE8_SHIFTS_M).toHaveLength(8);
    expect(new Set(PHASE8_SHIFTS_M.map((s) => s.join(","))).size).toBe(8);
    expect(parseTransportReconstructionMode("phase8")).toBe("phase8");
    expect(() => parseTransportReconstructionMode("phase9")).toThrow(/refusing/);
    expect(() => parseTransportReconstructionMode(undefined)).toThrow(/refusing/);
  });

  it("single10/single5 shared solves are byte-identical to the direct regrid+solve path", () => {
    const { kappa, grid } = fineFixture();
    for (const [mode, cell] of [["single10", 0.01], ["single5", 0.005]] as const) {
      const shared = solveSharedTransportField({
        densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], orders: 3, reconstructionMode: mode,
      });
      const coarse = regridKappaField(kappa, grid, cell, [0, 0, 0]);
      const direct = solveMultipleScattering({
        densityKappa: coarse.kappa, grid: coarse.grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], orders: 3,
      });
      expect(Array.from(shared.indirectMean)).toEqual(Array.from(direct.indirectMean));
      expect(shared.grid).toEqual(direct.grid);
      expect(shared.phases).toHaveLength(1);
    }
  });

  it("packed phase8 equals the independent eight-field mean (float and half-float), conserves kappa/energy per phase", () => {
    const { kappa, grid } = fineFixture();
    const shared = solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], orders: 3, reconstructionMode: "phase8",
    });
    // Reconstruction lattice identity (incorrect-origin negative control).
    expect(shared.grid.cell).toBeCloseTo(0.005, 12);
    expect(shared.grid.nx).toBe(grid.nx + 1);
    expect(shared.grid.ny).toBe(grid.ny + 1);
    expect(shared.grid.nz).toBe(grid.nz + 1);
    for (let a = 0; a < 3; a++) expect((shared.grid.min[a] as number)).toBeCloseTo((grid.min[a] as number) - 0.0025, 12);
    expect(shared.phases).toHaveLength(8);
    expect(new Set(shared.phases.map((p) => p.shiftM.join(","))).size).toBe(8);
    for (const ph of shared.phases) {
      expect(ph.integratedKappaRelErrVsFine).toBeLessThanOrEqual(1e-5);
      expect(ph.energyImbalanceMaxRel).toBeLessThanOrEqual(0.01);
    }
    // Independent direct eight-field solves (duplicate/missing phase would show here).
    const fields = PHASE8_SHIFTS_M.map((shift) => {
      const coarse = regridKappaField(kappa, grid, 0.01, [...shift] as [number, number, number]);
      return solveMultipleScattering({
        densityKappa: coarse.kappa, grid: coarse.grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], orders: 3,
      });
    });
    // Deterministic samples: lattice centres interior + LCG interior points.
    const points: [number, number, number][] = [];
    let seed = 123456789;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const lo = grid.min, hi = [lo[0]! + grid.nx * grid.cell, lo[1]! + grid.ny * grid.cell, lo[2]! + grid.nz * grid.cell] as [number, number, number];
    for (let i = 0; i < 12000; i++) {
      points.push([lo[0]! + rnd() * (hi[0]! - lo[0]!), lo[1]! + rnd() * (hi[1]! - lo[1]!), lo[2]! + rnd() * (hi[2]! - lo[2]!)]);
    }
    const halfPacked = Float32Array.from(shared.indirectMean, (v) => DataUtils.fromHalfFloat(DataUtils.toHalfFloat(v)));
    const halfShared = { ...shared, indirectMean: halfPacked };
    const num = [0, 0, 0], den = [0, 0, 0], numH = [0, 0, 0];
    let maxAbsFloat = 0;
    for (const pos of points) {
      const direct: [number, number, number] = [0, 0, 0];
      for (const f of fields) {
        const s = sampleTransportMeanAt(f, f.indirectMean, pos);
        for (let c = 0; c < 3; c++) direct[c] = (direct[c] as number) + (s[c] as number) / 8;
      }
      const packed = sampleSharedTransportAt(shared, pos);
      const packedH = sampleSharedTransportAt(halfShared as typeof shared, pos);
      for (let c = 0; c < 3; c++) {
        const d = Math.abs((packed[c] as number) - (direct[c] as number));
        maxAbsFloat = Math.max(maxAbsFloat, d);
        (num[c] as number) += d; (den[c] as number) += Math.abs(direct[c] as number);
        (numH[c] as number) += Math.abs((packedH[c] as number) - (direct[c] as number));
      }
    }
    for (let c = 0; c < 3; c++) {
      expect((num[c] as number) / Math.max(den[c] as number, 1e-30)).toBeLessThanOrEqual(0.001);
      expect((numH[c] as number) / Math.max(den[c] as number, 1e-30)).toBeLessThanOrEqual(0.002);
    }
    expect(maxAbsFloat).toBeLessThan(1e-6);
    // Out-of-domain convention preserved outside the reconstruction rect.
    expect(sampleSharedTransportAt(shared, [10, 10, 10])).toEqual([0, 0, 0]);
  });

  it("uniform empty field preserves constant RGB (packed uncollided = boundary mean, indirect = 0)", () => {
    const grid: DensityGridSpec = { min: [0, 0, 0], cell: 0.005, nx: 8, ny: 8, nz: 8 };
    const kappa = new Float32Array(8 * 8 * 8);
    const shared = solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.9, 0.9, 0.9], orders: 2, reconstructionMode: "phase8",
    });
    for (const v of shared.indirectMean) expect(v).toBe(0);
    const mean = [0, 0, 0].map((_, c) => BOUNDARY.reduce((a, b) => a + (b[c] as number), 0) / 6);
    for (let i = 0; i < shared.uncollidedMean.length; i += 3) {
      for (let c = 0; c < 3; c++) expect(shared.uncollidedMean[i + c]).toBeCloseTo(mean[c] as number, 6);
    }
  });

  it("anchor -5mm permutes the family: interior packed radiance equal within tolerance", () => {
    const { kappa, grid } = fineFixture();
    const base = solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], orders: 3, reconstructionMode: "phase8",
    });
    const anchored = solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], orders: 3,
      reconstructionMode: "phase8", originShiftM: [-0.005, -0.005, -0.005],
    });
    expect(anchored.grid).toEqual(base.grid);
    // Exclude the outer fine-cell shell (padding convention zone).
    let maxDiff = 0;
    const { nx, ny, nz } = base.grid;
    for (let z = 2; z < nz - 2; z++) for (let y = 2; y < ny - 2; y++) for (let x = 2; x < nx - 2; x++) {
      const i = ((z * ny + y) * nx + x) * 3;
      for (let c = 0; c < 3; c++) maxDiff = Math.max(maxDiff, Math.abs((anchored.indirectMean[i + c] as number) - (base.indirectMean[i + c] as number)));
    }
    expect(maxDiff).toBeLessThan(1e-6);
  });

  it("refuses wrong fine cell, misnamed cell, bad anchor and stale cache identities", () => {
    const { kappa, grid } = fineFixture();
    const badGrid: DensityGridSpec = { ...grid, cell: 0.01 };
    const badKappa = new Float32Array(grid.nx * grid.ny * grid.nz);
    expect(() => solveSharedTransportField({
      densityKappa: badKappa, grid: badGrid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], reconstructionMode: "phase8",
    })).toThrow(/5 mm fine/);
    expect(() => solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], reconstructionMode: "phase8", cellM: 0.005,
    })).toThrow(/cellM/);
    expect(() => solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], reconstructionMode: "single10", cellM: 0.005,
    })).toThrow(/misnamed/);
    expect(() => solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], reconstructionMode: "phase8", originShiftM: [0.005, 0, 0],
    })).toThrow(/anchor/);
    expect(() => solveSharedTransportField({
      densityKappa: kappa, grid, boundaryRadianceAxes: BOUNDARY, albedo: [0.8, 0.7, 0.6], reconstructionMode: "phase8", originShiftM: [-0.007, 0, 0],
    })).toThrow(/anchor/);
    const base = { guideSha1: "g1", materialHash: "m1", lightingSignature: "l1", transformSignature: "t1" };
    const k10 = transportFieldCacheKey({ ...base, reconstructionMode: "single10" });
    expect(transportFieldCacheKey({ ...base, reconstructionMode: "single10" })).toBe(k10);
    expect(transportFieldCacheKey({ ...base, reconstructionMode: "single5", cellM: 0.005 })).not.toBe(k10);
    expect(transportFieldCacheKey({ ...base, reconstructionMode: "phase8" })).not.toBe(k10);
    expect(transportFieldCacheKey({ ...base, reconstructionMode: "phase8", phaseAnchorShiftM: [-0.005, 0, 0] }))
      .not.toBe(transportFieldCacheKey({ ...base, reconstructionMode: "phase8" }));
    expect(k10).toContain("recon=single10");
  });
});
