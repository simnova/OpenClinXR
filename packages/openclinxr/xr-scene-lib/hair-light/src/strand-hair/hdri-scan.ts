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

/** Decode an HDRLoader RGBA half-float buffer to per-texel RGB (stride 4). */
export function hdrRgbHalfRgba(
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
  const rgb = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const b = i * 4;
    rgb[i * 3] = DataUtils.fromHalfFloat(data[b] as number);
    rgb[i * 3 + 1] = DataUtils.fromHalfFloat(data[b + 1] as number);
    rgb[i * 3 + 2] = DataUtils.fromHalfFloat(data[b + 2] as number);
  }
  return rgb;
}

/** Deterministic Halton radical-inverse sequence. */
export function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = Math.max(1, index);
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

export type EnvDirectionSamples = {
  count: number;
  dirs: Float32Array;
  weightsRgb: Float32Array;
  totalLuminanceIntegral: number;
  clusterDirs: [number, number, number][];
  /** Stratified-sampler scramble seed actually used (A25 S2). */
  seed: number;
};

function dirFromUv(u: number, v: number): [number, number, number] {
  const theta = (u - 0.5) * Math.PI * 2;
  const phi = (v - 0.5) * Math.PI;
  const rc = Math.cos(phi);
  return [rc * Math.cos(theta), Math.sin(phi), rc * Math.sin(theta)];
}

/**
 * A24 S3 / A25 S2: deterministic stratified importance-sampled directional
 * representation of the HDRI. The luminance CDF is partitioned into
 * `count` equal-probability strata and exactly one jittered sample is
 * drawn per stratum (Halton jitter within the stratum, texel-jittered
 * direction), each carrying weight L_c/p/N per channel, so integrating
 * the fibre kernel against these samples conserves HDR energy and counts
 * every source exactly once (the A23 separate key-light term
 * double-counted the bright region; it is gone). A24 used a plain Halton
 * prefix through the CDF: doubling N merely extended the same prefix and
 * Robert's crown kept drifting (+11.9%, then +5.8% per doubling at
 * 64/128/256). Stratification removes the clustering that left whole
 * CDF intervals unsampled at small N; `seed` applies a Cranley-Patterson
 * rotation to the jitter for independent-scramble replicates at fixed N.
 * clusterDirs are deterministic dominant directions (bright + far greedy)
 * for per-incident-direction visibility clusters.
 */
export type EnvSampleOptions = {
  /** Deterministic scramble seed (Cranley-Patterson rotation of the
   *  stratified jitter). Same seed + count reproduces identical samples;
   *  a different seed is an independent scramble of the same strata. */
  seed?: number | undefined;
};

export function buildEnvDirectionSamples(
  rgb: Float32Array,
  width: number,
  height: number,
  count: number,
  clusterCount = 4,
  opts?: EnvSampleOptions,
): EnvDirectionSamples {
  if (rgb.length !== width * height * 3) {
    throw new Error(`hdri samples: rgb length ${rgb.length} != ${width}*${height}*3 — refusing`);
  }
  if (!Number.isInteger(count) || count <= 0) throw new Error(`hdri samples: bad count ${count} — refusing`);
  const nTex = width * height;
  const texelWeight = new Float64Array(nTex);
  const dLon = (2 * Math.PI) / width;
  const dLat = Math.PI / height;
  let total = 0;
  for (let row = 0; row < height; row++) {
    const lat = Math.PI / 2 - ((row + 0.5) / height) * Math.PI;
    const sa = dLon * dLat * Math.max(Math.cos(lat), 0);
    for (let col = 0; col < width; col++) {
      const i = row * width + col;
      const lum = 0.2126 * (rgb[i * 3] as number) + 0.7152 * (rgb[i * 3 + 1] as number) + 0.0722 * (rgb[i * 3 + 2] as number);
      const w = Math.max(lum, 0) * sa;
      texelWeight[i] = w;
      total += w;
    }
  }
  if (!(total > 0)) throw new Error("hdri samples: zero total luminance integral — refusing");
  const cdf = new Float64Array(nTex);
  let acc = 0;
  for (let i = 0; i < nTex; i++) {
    acc += texelWeight[i] as number;
    cdf[i] = acc / total;
  }
  const seed = opts?.seed ?? 0;
  if (!Number.isInteger(seed) || seed < 0) throw new Error(`hdri samples: bad seed ${String(seed)} — refusing`);
  const frac = (x: number): number => x - Math.floor(x);
  const shiftU = seed === 0 ? 0 : frac(halton(seed + 1, 11) + seed * 0.6180339887498949);
  const shiftJu = seed === 0 ? 0 : frac(halton(seed + 1, 13) + seed * 0.3819660112501051);
  const shiftJv = seed === 0 ? 0 : frac(halton(seed + 1, 17) + seed * 0.7548776662466927);
  const dirs = new Float32Array(count * 3);
  const weightsRgb = new Float32Array(count * 3);
  for (let s = 0; s < count; s++) {
    // One sample per equal-probability CDF stratum (strata are repartitioned
    // at each N; samples are never a reused prefix masquerading as more
    // integration).
    const u = (s + frac(halton(s + 1, 2) + shiftU)) / count;
    let lo = 0;
    let hi = nTex - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((cdf[mid] as number) < u) lo = mid + 1; else hi = mid;
    }
    const tex = lo;
    const col = tex % width;
    const row = Math.floor(tex / width);
    const ju = frac(halton(s + 1, 5) + shiftJu) - 0.5;
    const jv = frac(halton(s + 1, 7) + shiftJv) - 0.5;
    const d = dirFromUv((col + 0.5 + ju) / width, 1 - (row + 0.5 + jv) / height);
    dirs[s * 3] = d[0]; dirs[s * 3 + 1] = d[1]; dirs[s * 3 + 2] = d[2];
    const r = rgb[tex * 3] as number, g = rgb[tex * 3 + 1] as number, b = rgb[tex * 3 + 2] as number;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const scale = lum > 0 ? total / (lum * count) : 0;
    weightsRgb[s * 3] = r * scale;
    weightsRgb[s * 3 + 1] = g * scale;
    weightsRgb[s * 3 + 2] = b * scale;
  }
  const lums = new Float32Array(nTex);
  let maxLum = 0;
  for (let i = 0; i < nTex; i++) {
    const lum = 0.2126 * (rgb[i * 3] as number) + 0.7152 * (rgb[i * 3 + 1] as number) + 0.0722 * (rgb[i * 3 + 2] as number);
    lums[i] = lum;
    if (lum > maxLum) maxLum = lum;
  }
  const texDir = (i: number): [number, number, number] => {
    const col = i % width;
    const row = Math.floor(i / width);
    return dirFromUv((col + 0.5) / width, 1 - (row + 0.5) / height);
  };
  const chosen: number[] = [];
  let bestTex = 0;
  for (let i = 0; i < nTex; i++) if ((lums[i] as number) > (lums[bestTex] as number)) bestTex = i;
  chosen.push(bestTex);
  while (chosen.length < clusterCount) {
    let bestScore = -Infinity;
    let bestI = -1;
    for (let i = 0; i < nTex; i++) {
      const lum = lums[i] as number;
      if (lum < 0.05 * maxLum) continue;
      const d = texDir(i);
      let maxDot = -Infinity;
      for (const c of chosen) {
        const cd = texDir(c);
        const dot = d[0] * cd[0] + d[1] * cd[1] + d[2] * cd[2];
        if (dot > maxDot) maxDot = dot;
      }
      const score = lum * (1 - maxDot);
      if (score > bestScore) { bestScore = score; bestI = i; }
    }
    if (bestI < 0) break;
    chosen.push(bestI);
  }
  return { count, dirs, weightsRgb, totalLuminanceIntegral: total, clusterDirs: chosen.map((i) => texDir(i)), seed };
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

/**
 * Brightest equirect texel -> three-space direction. A23: delegates to the
 * shared RGBA-stride-4 scan (parity-hdri-scan.ts); the A22 stride-3 indexing
 * here was wrong for HDRLoader's RGBA output and is gone.
 */
export function brightestDirection(
  data: Uint16Array,
  width: number,
  height: number,
): { uv: [number, number]; dir: [number, number, number]; lum: number; col: number; rowTop: number } {
  return brightestFromLuminance(hdrLuminanceHalfRgba(data, width, height), width, height);
}
