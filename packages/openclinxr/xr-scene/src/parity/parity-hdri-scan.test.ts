/**
 * A23 S3/S5 regression: the HDRLoader buffer is RGBA (stride 4). A synthetic
 * buffer whose brightest texel is only found under stride-4 indexing must
 * resolve to that texel; stride-3 buffers are refused, not mis-read.
 */
import { DataUtils } from "three";
import { describe, expect, it } from "vitest";
import {
  brightestFromLuminance,
  hdrLuminanceHalfRgba,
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
