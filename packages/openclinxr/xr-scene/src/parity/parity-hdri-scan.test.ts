/**
 * A23 S3/S5 regression: the HDRLoader buffer is RGBA (stride 4). A synthetic
 * buffer whose brightest texel is only found under stride-4 indexing must
 * resolve to that texel; stride-3 buffers are refused, not mis-read.
 */
import { DataUtils } from "three";
import { describe, expect, it } from "vitest";
import {
  brightestFromLuminance,
  buildEnvDirectionSamples,
  halton,
  hdrLuminanceHalfRgba,
  hdrRgbHalfRgba,
  keyLightFromLuminance,
} from "./parity-hdri-scan.js";
import { brightestDirection } from "./parity-hdri.js";
import { keyLightFromHdr } from "./parity-advanced-hair.js";

function rgbaHalfBuffer(width: number, height: number, brightIndex: number, bright = 100): Uint16Array {
  const data = new Uint16Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = i === brightIndex ? bright : 1;
    data[i * 4] = DataUtils.toHalfFloat(v);
    data[i * 4 + 1] = DataUtils.toHalfFloat(v);
    data[i * 4 + 2] = DataUtils.toHalfFloat(v);
    data[i * 4 + 3] = DataUtils.toHalfFloat(1);
  }
  return data;
}

describe("A23 HDRI RGBA stride-4 scan", () => {
  it("finds the brightest texel that stride-3 mis-indexing misses", () => {
    const w = 16, h = 8;
    // texel (col 11, rowTop 2): under stride 3 its channels land in other texels.
    const idx = 2 * w + 11;
    const data = rgbaHalfBuffer(w, h, idx);
    const bright = brightestDirection(data, w, h);
    expect(bright.col).toBe(11);
    expect(bright.rowTop).toBe(2);
    expect(bright.lum).toBeCloseTo(100, 3);
    // direction: u=(11.5)/16, theta=(u-0.5)*2pi; v=1-2.5/8, phi=(v-0.5)*pi
    const u = 11.5 / 16, v = 1 - 2.5 / 8;
    const theta = (u - 0.5) * Math.PI * 2, phi = (v - 0.5) * Math.PI;
    expect(bright.dir[0]).toBeCloseTo(Math.cos(phi) * Math.cos(theta), 10);
    expect(bright.dir[1]).toBeCloseTo(Math.sin(phi), 10);
    expect(bright.dir[2]).toBeCloseTo(Math.cos(phi) * Math.sin(theta), 10);
    // shared key-light scan agrees on the same buffer
    const key = keyLightFromHdr(data, w, h);
    expect(key.brightestCol).toBe(11);
    expect(key.brightestRowTop).toBe(2);
    expect(key.brightestLum).toBeCloseTo(100, 3);
    expect(key.intensity).toBeGreaterThan(0);
    expect(key.solidAngleSr).toBeGreaterThan(0);
  });

  it("refuses a stride-3-length buffer instead of misreading it", () => {
    const w = 8, h = 4;
    expect(() => hdrLuminanceHalfRgba(new Uint16Array(w * h * 3), w, h)).toThrow(/width\*height\*4/);
    expect(() => brightestDirection(new Uint16Array(w * h * 3), w, h)).toThrow(/refusing/);
    expect(() => keyLightFromHdr(new Uint16Array(10), w, h)).toThrow(/refusing/);
  });

  it("luminance helpers refuse mismatched lengths", () => {
    expect(() => brightestFromLuminance(new Float32Array(3), 2, 2)).toThrow(/refusing/);
    expect(() => keyLightFromLuminance(new Float32Array(3), 2, 2)).toThrow(/refusing/);
  });
});

describe("A24 deterministic HDRI directional samples", () => {
  function uniformRgb(width: number, height: number, r: number, g: number, b: number): Float32Array {
    const rgb = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
    }
    return rgb;
  }

  it("halton sequence is deterministic and in (0,1)", () => {
    expect(halton(1, 2)).toBeCloseTo(0.5, 12);
    expect(halton(2, 2)).toBeCloseTo(0.25, 12);
    expect(halton(3, 2)).toBeCloseTo(0.75, 12);
    for (let i = 1; i < 200; i++) {
      const v = halton(i, 3);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("uniform env: per-channel weight sums conserve the integrated radiance", () => {
    const w = 64, h = 32;
    const rgb = uniformRgb(w, h, 2, 1, 0.5);
    const samples = buildEnvDirectionSamples(rgb, w, h, 32, 4);
    expect(samples.count).toBe(32);
    expect(samples.clusterDirs).toHaveLength(4);
    // Solid-angle sum over texel rows is ~4pi; per-channel integrals:
    // sum_s weights = integral_c (importance estimator with L_c/L_lum ratio).
    const dLon = (2 * Math.PI) / w, dLat = Math.PI / h;
    let saTotal = 0;
    for (let row = 0; row < h; row++) {
      const lat = Math.PI / 2 - ((row + 0.5) / h) * Math.PI;
      saTotal += w * dLon * dLat * Math.max(Math.cos(lat), 0);
    }
    const want = [2, 1, 0.5].map((c) => c * saTotal);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let s = 0; s < samples.count; s++) sum += samples.weightsRgb[s * 3 + c] as number;
      expect(sum / (want[c] as number)).toBeCloseTo(1, 1);
    }
    for (let s = 0; s < samples.count; s++) {
      const len = Math.hypot(samples.dirs[s * 3] as number, samples.dirs[s * 3 + 1] as number, samples.dirs[s * 3 + 2] as number);
      expect(len).toBeCloseTo(1, 5);
    }
    for (const d of samples.clusterDirs) {
      expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 5);
    }
  });

  it("A25 stratified sampler: deterministic at fixed seed, independent scramble at another seed, counts beyond 256", () => {
    const w = 64, h = 32;
    const rgb = uniformRgb(w, h, 2, 1, 0.5);
    const a1 = buildEnvDirectionSamples(rgb, w, h, 64, 4, { seed: 0 });
    const a2 = buildEnvDirectionSamples(rgb, w, h, 64, 4, { seed: 0 });
    expect(Array.from(a1.dirs)).toEqual(Array.from(a2.dirs));
    expect(Array.from(a1.weightsRgb)).toEqual(Array.from(a2.weightsRgb));
    const b = buildEnvDirectionSamples(rgb, w, h, 64, 4, { seed: 7 });
    expect(b.seed).toBe(7);
    let maxDiff = 0;
    for (let i = 0; i < a1.dirs.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs((a1.dirs[i] as number) - (b.dirs[i] as number)));
    }
    expect(maxDiff).toBeGreaterThan(1e-4);
    // Not a reused prefix: the N=64 sequence is not the N=32 sequence extended.
    const small = buildEnvDirectionSamples(rgb, w, h, 32, 4, { seed: 0 });
    let prefixEqual = true;
    for (let i = 0; i < small.dirs.length; i++) {
      if (small.dirs[i] !== a1.dirs[i]) { prefixEqual = false; break; }
    }
    expect(prefixEqual).toBe(false);
    // Counts beyond the old 256 cap build finite unit directions.
    const big = buildEnvDirectionSamples(rgb, w, h, 1024, 4, { seed: 3 });
    expect(big.count).toBe(1024);
    for (let i = 0; i < big.dirs.length; i++) expect(Number.isFinite(big.dirs[i] as number)).toBe(true);
    for (let s = 0; s < big.count; s += 257) {
      const len = Math.hypot(big.dirs[s * 3] as number, big.dirs[s * 3 + 1] as number, big.dirs[s * 3 + 2] as number);
      expect(len).toBeCloseTo(1, 5);
    }
    expect(() => buildEnvDirectionSamples(rgb, w, h, 16, 4, { seed: -1 })).toThrow(/bad seed/);
  });

  it("rgb decode validates stride-4 length like the luminance scan", () => {
    expect(() => hdrRgbHalfRgba(new Uint16Array(12), 2, 2)).toThrow(/refusing/);
    const ok = hdrRgbHalfRgba(new Uint16Array(2 * 2 * 4), 2, 2);
    expect(ok).toHaveLength(12);
  });
});
