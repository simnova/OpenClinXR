/**
 * A23 S3: shared HDRLoader buffer scan for the studio HDRI.
 *
 * The installed three.js HDRLoader returns RGBA data (stride 4 per texel,
 * HalfFloatType by default — see RGBEByteToRGBHalf in HDRLoader.js, which
 * writes 4 components per pixel). The A22 scans indexed with stride 3,
 * which mis-reads every texel after the first and put the brightest
 * direction 27.16 degrees off. This module is the single implementation
 * both parity-hdri.ts (brightestDirection) and parity-advanced-hair.ts
 * (keyLightFromHdr) delegate to; it validates the buffer length/format
 * instead of silently mis-striding.
 */
import { DataUtils } from "three";

/** Decode an HDRLoader RGBA half-float buffer to per-texel luminance (stride 4). */
export function hdrLuminanceHalfRgba(
  data: Uint16Array,
  width: number,
  height: number,
): Float32Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`hdri scan: bad dimensions ${width}x${height} — refusing`);
  }
  const expected = width * height * 4;
  if (data.length !== expected) {
    throw new Error(
      `hdri scan: buffer length ${data.length} != width*height*4 (${expected}) for ${width}x${height} RGBA — refusing (stride-3 RGB buffers are not HDRLoader output)`,
    );
  }
  const lums = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const b = i * 4;
    const r = DataUtils.fromHalfFloat(data[b] as number);
    const g = DataUtils.fromHalfFloat(data[b + 1] as number);
    const bl = DataUtils.fromHalfFloat(data[b + 2] as number);
    lums[i] = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  }
  return lums;
}

export type HdriBrightest = {
  uv: [number, number];
  dir: [number, number, number];
  lum: number;
  col: number;
  /** Top-origin row (file row 0 = top), matching HDRLoader flipY memory layout rows. */
  rowTop: number;
};

/**
 * Brightest equirect texel -> three-space direction, inverting three's
 * equirectUv (u = atan(z,x)/2pi + 0.5, v = asin(y)/pi + 0.5) with the
 * HDRLoader layout (flipY=true, file rows run top-to-bottom in memory
 * order as returned: row 0 of the buffer is the file top).
 */
export function brightestFromLuminance(
  lums: Float32Array,
  width: number,
  height: number,
): HdriBrightest {
  if (lums.length !== width * height) {
    throw new Error(`hdri scan: luminance length ${lums.length} != ${width}*${height} — refusing`);
  }
  let best = -1;
  let bestLum = -Infinity;
  for (let i = 0; i < lums.length; i++) {
    const lum = lums[i] as number;
    if (lum > bestLum) { bestLum = lum; best = i; }
  }
  const col = best % width;
  const row = Math.floor(best / width);
  const u = (col + 0.5) / width;
  const v = 1 - (row + 0.5) / height;
  const theta = (u - 0.5) * Math.PI * 2;
  const phi = (v - 0.5) * Math.PI;
  const y = Math.sin(phi);
  const rc = Math.cos(phi);
  return {
    uv: [u, v],
    dir: [rc * Math.cos(theta), y, rc * Math.sin(theta)],
    lum: bestLum,
    col,
    rowTop: row,
  };
}

/** Bright-region integrated key intensity (radiance x solid angle) from texel luminances. */
export function keyLightFromLuminance(
  lums: Float32Array,
  width: number,
  height: number,
): { intensity: number; solidAngleSr: number; brightestLum: number } {
  if (lums.length !== width * height) {
    throw new Error(`hdri scan: luminance length ${lums.length} != ${width}*${height} — refusing`);
  }
  let maxLum = 0;
  for (const lum of lums) if (lum > maxLum) maxLum = lum;
  const thresh = 0.25 * maxLum;
  let sa = 0;
  let weighted = 0;
  const dLon = (2 * Math.PI) / width;
  const dLat = Math.PI / height;
  for (let row = 0; row < height; row++) {
    const lat = Math.PI / 2 - ((row + 0.5) / height) * Math.PI;
    const texelSa = dLon * dLat * Math.max(Math.cos(lat), 0);
    for (let col = 0; col < width; col++) {
      const lum = lums[row * width + col] as number;
      if (lum > thresh) { sa += texelSa; weighted += lum * texelSa; }
    }
  }
  return { intensity: sa > 0 ? weighted : maxLum * 0.05, solidAngleSr: sa, brightestLum: maxLum };
}
