// q72-wgpu-xr-colors.mjs — measured WebGPU orientation + transfer correction as a
// distinct opt-in live route. Base modules untouched; this module only ADDS.
//
// Measured evidence (coordinator physical runs, parity-tap ordinary targets):
//   seq2774 flipped MAE62+ | seq2772 orientation-only straight MAE11.18 |
//   seq2800 legacy-transfer ambiguous MAE91+ |
//   seq2799 orientation+encoded709 identity both passes (MAE1.42/1.34, q99 15.33/14.33),
//   matched geometry MAE1.47/1.51 but q99 17/16 (predeclared max16; one eye fails,
//   threshold NOT relaxed).
//
// Corrections applied here (exact):
//   (1) vertex top mapping vec2(p.x*0.5+0.5, 0.5+p.y*0.5) matching stock
//       (stock vs: v=p*0.5+0.5; base WGSL used 0.5-p.y*0.5 = flipped).
//   (2) encoded texture_external sample -> sdec -> bt709c, output to rgba8unorm
//       (the actual Quest native projector format; scored stock arm IS fs709
//       under ?outputBt709=1, so passthrough cannot claim parity).
// Stock shader precision note: GLSL mediump measured; the residual one-code
// q99 is explored via the narrower CPU diagnostic below (flat vs edge pixels),
// diagnostic-only — gates are unchanged.
//
// Format rule: rgba8unorm stays allowed (measured). srgb/bgra variants fail
// closed (unproven, not assumed). No per-frame GL calls, no readback, same
// shader symbols (vs/fs, bindings 0/1/2, mat3x3f H) and compute config as the
// base module, whose source is reused via subclassing (no WGSL copy there
// changes; base WGSL_VERT/WGSL_FRAG stay flipped/passthrough for the default
// scored path).
//
// Node-safe: no top-level browser/GPU/XR access. Device execution belongs to
// the coordinator's private runner. Pure helpers + the format gate are
// CPU-testable under node.

import { WgpuXrLive } from '../webgpu-xr/q72-wgpu-xr-live.mjs';

export const WGPU_XR_COLORS_FLAG = 'wgpuXrColors';

export function isWgpuXrColorsOptIn(search) {
  try {
    return new URLSearchParams(search || '').get(WGPU_XR_COLORS_FLAG) === '1';
  } catch { return false; }
}

// Predeclared gates: identical to the parity tap, NOT relaxed.
export const WGPU_XR_COLORS_GATES = Object.freeze({ tolMean: 4.0, tolP99: 16.0 });

export const WGPU_XR_COLORS_VARIANT = Object.freeze({
  orientation: 'stock-top', // uv.y = 0.5 + p.y*0.5, matching stock v = p*0.5+0.5
  transfer: 'encoded709-rgba8unorm', // sample(enc) -> sdec -> bt709c, rgba8unorm target
  format: 'rgba8unorm', // measured Quest native projector format; others fail closed
  stockPrecision: 'mediump', // measured stock GLSL precision (residual hypothesis only)
});

// Corrected vertex: top mapping matches stock exactly.
export const WGSL_VERT_CORRECTED = /* wgsl */ `
struct VSOut { @builtin(position) pos : vec4f, @location(0) uv : vec2f };
@vertex fn vs(@location(0) p : vec2f) -> VSOut {
  var o : VSOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv = vec2f(p.x * 0.5 + 0.5, 0.5 + p.y * 0.5);
  return o;
}`;

// Corrected fragment: same warp math + symbols as base, only the color chain
// changes: sRGB-encoded external sample -> decode -> 709 OETF, stored raw into
// rgba8unorm (no output-transfer override, mirroring the measured arm).
export const WGSL_FRAG_709_CORRECTED = /* wgsl */ `
@group(0) @binding(0) var extTex : texture_external;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var<uniform> H : mat3x3f;
fn sdec(C : f32) -> f32 { if (C <= 0.04045) { return C / 12.92; } return pow((C + 0.055) / 1.055, 2.4); }
fn bt709c(L : f32) -> f32 { if (L < 0.018) { return 4.5 * L; } return 1.099 * pow(L, 0.45) - 0.099; }
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let ndc = uv * 2.0 - 1.0;
  let c = H * vec3f(ndc, 1.0);
  if (!(c.z > 0.0)) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let capUV = c.xy / c.z * 0.5 + 0.5;
  if (capUV.x < 0.0 || capUV.x > 1.0 || capUV.y < 0.0 || capUV.y > 1.0) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  let enc = textureSampleBaseClampToEdge(extTex, samp, capUV);
  return vec4f(bt709c(sdec(enc.r)), bt709c(sdec(enc.g)), bt709c(sdec(enc.b)), enc.a);
}`;

export function assertCorrectedWgsl(vert, frag) {
  if (typeof vert !== 'string' || typeof frag !== 'string') {
    throw new Error('wgpuXrColors: corrected WGSL strings required');
  }
  if (!vert.includes('0.5 + p.y * 0.5')) {
    throw new Error('wgpuXrColors: vertex drift (stock-top mapping 0.5 + p.y*0.5 missing)');
  }
  if (vert.includes('0.5 - p.y * 0.5')) {
    throw new Error('wgpuXrColors: vertex still carries the flipped mapping');
  }
  for (const m of ['textureSampleBaseClampToEdge', 'bt709c(sdec(']) {
    if (!frag.includes(m)) throw new Error(`wgpuXrColors: fragment drift, marker missing ${m}`);
  }
  if (/OUTPUT_BT709|sinv\(/.test(frag)) {
    throw new Error('wgpuXrColors: fragment carries a foreign transfer chain (legacy sinv/OUTPUT_BT709 refused)');
  }
}

// Distinct opt-in live route: same symbols + compute config as the base class,
// only the pipeline program is the corrected pair. Format gated to the single
// measured value; anything else throws (fail closed, never silent fallback).
export class WgpuXrLiveCorrected extends WgpuXrLive {
  constructor(opts = {}) {
    if (opts?.colorFormat !== WGPU_XR_COLORS_VARIANT.format) {
      throw new Error(
        `wgpuXrColors: preferred ${String(opts?.colorFormat)} unproven ` +
        `(measured ${WGPU_XR_COLORS_VARIANT.format} only; fail closed)`,
      );
    }
    super(opts);
    this.correctedOrientation = WGPU_XR_COLORS_VARIANT.orientation;
    this.correctedTransfer = WGPU_XR_COLORS_VARIANT.transfer;
  }
  ensurePipeline() {
    if (this.ready) return;
    assertCorrectedWgsl(WGSL_VERT_CORRECTED, WGSL_FRAG_709_CORRECTED);
    const d = this.device;
    const U = globalThis.GPUBufferUsage ?? { VERTEX: 32, COPY_DST: 8, UNIFORM: 64 };
    const mod = d.createShaderModule({ code: WGSL_VERT_CORRECTED + WGSL_FRAG_709_CORRECTED });
    this.pipeline = d.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod, entryPoint: 'vs',
        buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }],
      },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: this.colorFormat }] },
      primitive: { topology: 'triangle-list' },
    });
    this.bindLayout = this.pipeline.getBindGroupLayout(0);
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.vbo = d.createBuffer({ size: 24, usage: U.VERTEX | U.COPY_DST });
    d.queue.writeBuffer(this.vbo, 0, new Float32Array([-1, -1, 3, -1, -1, 3]));
    this.hUniforms = [0, 1].map(() =>
      d.createBuffer({ size: 64, usage: U.UNIFORM | U.COPY_DST }));
    this.ready = true;
  }
  metrics() {
    return {
      ...super.metrics(),
      corrected: true,
      correctedOrientation: this.correctedOrientation,
      correctedTransfer: this.correctedTransfer,
    };
  }
}

export function attachWgpuXrColorsState(viewer, search) {
  viewer.wgpuXrColors = isWgpuXrColorsOptIn(search);
  return viewer.wgpuXrColors;
}

// Receipt signature: specific flags + format feedback for the coordinator row.
// Default-inert: false/nulls when the flag is absent.
export function wgpuXrColorsMetricsSummary(viewer) {
  const on = !!viewer?.wgpuXrColors;
  return {
    wgpuXrColors: on,
    wgpuXrColorsRoute: on && viewer?.wgpuXr ? 'corrected-live' : (on ? 'flag-without-wgpuXr(stocks)' : 'stock'),
    wgpuXrColorsVariant: on ? { ...WGPU_XR_COLORS_VARIANT } : null,
    wgpuXrColorsGates: { ...WGPU_XR_COLORS_GATES },
    wgpuXrColorsCorrected: !!(on && viewer?.wgpuXrLive?.corrected),
  };
}

// --- Pure CPU mirrors (formula-identical to stock fs709; audited markers) ---
function sdec709(C) { return C <= 0.04045 ? C / 12.92 : Math.pow((C + 0.055) / 1.055, 2.4); }
function bt709c709(L) { return L < 0.018 ? 4.5 * L : 1.099 * Math.pow(L, 0.45) - 0.099; }

// Corrected live chain: encoded sample -> sdec -> bt709c (one channel).
export function correctedChain01(enc01) {
  const lin = sdec709(Math.min(1, Math.max(0, enc01)));
  return Math.min(1, Math.max(0, bt709c709(lin)));
}

export function correctedCpuPixel(r, g, b) {
  return [r, g, b].map((v) => Math.round(correctedChain01(v / 255) * 255));
}

// Narrower residual diagnostic (CPU-only, NOT a gate change): simulate stock
// mediump by quantizing the linear intermediate to a 10-bit mantissa, then
// compare against the exact chain. Reports flat-region vs edge-region error
// separately to test the high-contrast filter/precision hypothesis.
export function quantizeMantissa10(x) {
  if (!Number.isFinite(x) || x === 0) return 0;
  const ax = Math.abs(x);
  const e = Math.floor(Math.log2(ax));
  const step = Math.pow(2, e - 10);
  return Math.round(x / step) * step;
}

export function correctedCpuPixelMediump(r, g, b) {
  return [r, g, b].map((v) => {
    const lin = quantizeMantissa10(sdec709(Math.min(1, Math.max(0, v / 255))));
    return Math.round(Math.min(1, Math.max(0, bt709c709(lin))) * 255);
  });
}

// Contrast mask for the narrow diagnostic: per-pixel local contrast of a
// grayscale code buffer (max neighbor abs diff), edge = high contrast.
export function contrastMask(codes, w, h, edgeAt = 24) {
  const isEdge = new Uint8Array(w * h);
  const at = (x, y) => codes[(Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x)))];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = at(x, y);
      const m = Math.max(
        Math.abs(c - at(x + 1, y)), Math.abs(c - at(x - 1, y)),
        Math.abs(c - at(x, y + 1)), Math.abs(c - at(x, y - 1)),
      );
      isEdge[y * w + x] = m >= edgeAt ? 1 : 0;
    }
  }
  return isEdge;
}
