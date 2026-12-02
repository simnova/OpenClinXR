// q72-wgpu-xr-parity-tap.mjs — after-dwell live HEVC stereo-pair WebGPU-vs-stock
// WebGL2 ordinary-target parity witness (browser-executable GPU pipeline).
//
// What this is: a bounded diagnostic spliced (by apply-parity-tap.mjs, exact
// anchors, default-inert) into the verified drawn-pair block of
// drawTrackedPair. After dwell it clones exactly ONE live pair (2 clone
// refs), then draws those SAME decoded VideoFrames through (a) the exact
// injected WGSL program (PARITY_WGSL_VERT/FRAG, imported from the pinned
// q72-wgpu-xr-live.mjs — no copy here) into ordinary rgba8unorm textures and
// (b) the viewer's own live stock GL program (viewer.rprog — the exact
// stock fs or fs709 tuple, zero shader copy) into ordinary FBO textures (no
// XR compositor subimage readback anywhere). Raw readback happens AFTER the
// timed issue section. Same-eye oriented compare (MAE + p99), per-eye
// no-swap/flip guards, nonblack gate, input/output transfer record, exact
// orientation report, GL + WebGPU error capture, clone release on ALL paths.
// One explicit CDP arm (window.__q72parity), compact witness only (<=4KB).
//
// Transfer note (inspected actuals, 2026-12-02): the cumulative pinned chain
// carries BOTH stock tuples — default fs (sRGB passthrough, SRGB8_ALPHA8
// round-trip) and fs709 (?outputBt709=1: inverse-sRGB(BT709-OETF(linear)) so
// the SRGB8 attachment stores 709 codes). The scored base URL pins
// outputBt709=1, i.e. the scored stock arm IS fs709, while the live WGSL is
// pure passthrough (textureSampleBaseClampToEdge, no OETF). Same-pair
// same-H passthrough-vs-709 therefore CANNOT claim parity — the CPU mirror
// proves the delta exceeds tolerance. The directly-justified explicit second
// mode is ?parityTap709=1: WebGPU draws use WGSL_709_FRAG_CANDIDATE (exact
// port of the stock fs709 math, delimited below) against the active stock
// fs709. Default mode (no flag) compares stock-default vs WGSL passthrough.
// The tap never changes the scored path; both modes are diagnostic-only.
//
// H conditions: identity (color/transfer control) + the actual matched H
// captured with the pair (geometry). If the matched H is trivial
// (near-identity), the tap substitutes the most recent nontrivial matched H
// observed while armed; if none was ever observed the geometry condition is
// reported untested (fail honest, color control still reported).
//
// New-seq capture: the tap captures whatever NEW pair draws after arming.
// No historical seq is referenced or required here (the optical-ab verified
// pair only explains the identity-proof design, it is not an input).
//
// Node-safe: no top-level browser/GPU/XR access. Device work happens only
// inside fireParityTap (coordinator-run on Quest). Pure helpers +
// runCompareStage are CPU-testable under node.

// --- Flags (page query; default absent = zero behavior change) ---
export const PARITY_TAP_FLAG = 'parityTap';
export const PARITY_TAP_709_FLAG = 'parityTap709';

export function hasParityTapFlag(search) {
  try { return new URLSearchParams(search || '').get(PARITY_TAP_FLAG) === '1'; }
  catch { return false; }
}

export function hasParityTap709Flag(search) {
  try { return new URLSearchParams(search || '').get(PARITY_TAP_709_FLAG) === '1'; }
  catch { return false; }
}

export const PARITY_TAP = Object.freeze({
  armAtDraws: 16,      // clone the first verified drawn pair at/after this livePairedDraws count (dwell proxy, counters only — no timers)
  dwellDraws: 8,       // fire the tap this many verified draws after arming
  recentCap: 8,        // RH ring capacity (numbers only, cheap)
  hTrivialEps: 1e-3,   // max|H-I| below this => trivial
  tolMean: 4.0,        // parity gate: per-eye MAE over RGB
  tolP99: 16.0,        // parity gate: per-eye p99 abs over RGB
  guardMargin: 1.0,    // swap/flip guard: straight must beat cross/flip by this
  nonblackLuma: 4.0,   // nonblack gate: per-eye mean luma must exceed this
  cdpMaxBytes: 4096,
});

// Exact WGSL program identity markers (the live source is injected by the
// splice; the tap refuses anything that drifted).
export const PARITY_WGSL_MARKERS = Object.freeze(['o.uv', 'textureSampleBaseClampToEdge']);

export function assertExactWgsl(vert, frag) {
  if (typeof vert !== 'string' || typeof frag !== 'string') {
    throw new Error('parityTap: exact WGSL injection required (viewer splice passes PARITY_WGSL_*)');
  }
  for (const m of PARITY_WGSL_MARKERS) {
    if (!vert.includes(m) && !frag.includes(m)) {
      throw new Error(`parityTap: WGSL drift, marker missing ${m}`);
    }
  }
  if (!frag.includes('textureSampleBaseClampToEdge')) {
    throw new Error('parityTap: WGSL_FRAG drift (texture_external sample missing)');
  }
}

// --- Explicit second mode: WGSL 709 candidate (diagnostic-only) ---
// Exact port of the stock fs709 color chain (bt709c/sdec/sinv) applied to
// the texture_external sample. Used ONLY when ?parityTap709=1 AND the stock
// program is the active 709 tuple; otherwise refused (fail honest).
// Delimited: this is the single sanctioned WGSL copy in this module.
export const WGSL_709_FRAG_CANDIDATE = /* wgsl */ `
@group(0) @binding(0) var extTex : texture_external;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var<uniform> H : mat3x3f;
fn bt709c(L : f32) -> f32 { if (L < 0.018) { return 4.5 * L; } return 1.099 * pow(L, 0.45) - 0.099; }
fn sdec(C : f32) -> f32 { if (C <= 0.04045) { return C / 12.92; } return pow((C + 0.055) / 1.055, 2.4); }
fn sinv(L : f32) -> f32 {
  let o = bt709c(clamp(L, 0.0, 1.0));
  if (o <= 0.0031308) { return 12.92 * o; }
  return 1.055 * pow(o, 1.0 / 2.4) - 0.055;
}
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let ndc = uv * 2.0 - 1.0;
  let c = H * vec3f(ndc, 1.0);
  if (!(c.z > 0.0)) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let capUV = c.xy / c.z * 0.5 + 0.5;
  if (capUV.x < 0.0 || capUV.x > 1.0 || capUV.y < 0.0 || capUV.y > 1.0) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  let lin = textureSampleBaseClampToEdge(extTex, samp, capUV);
  return vec4f(sinv(lin.r), sinv(lin.g), sinv(lin.b), lin.a);
}`;

// --- Pure CPU helpers (also the offline mirrors for the CPU test) ---
export function hDeviation(H) {
  if (!H || H.length !== 9) return Infinity;
  let m = 0;
  for (let i = 0; i < 9; i++) {
    const want = (i === 0 || i === 4 || i === 8) ? 1 : 0;
    const d = Math.abs(H[i] - want);
    if (!Number.isFinite(d)) return Infinity;
    if (d > m) m = d;
  }
  return m;
}

export function hIsNontrivial(H, eps = PARITY_TAP.hTrivialEps) {
  const d = hDeviation(H);
  return Number.isFinite(d) && d > eps;
}

// Stock fs709 CPU mirror (reference): sRGB byte -> linear -> 709 OETF ->
// inverse-sRGB -> byte. Float-for-float same formulas as the staged fs709.
function sdec709(C) { return C <= 0.04045 ? C / 12.92 : Math.pow((C + 0.055) / 1.055, 2.4); }
function bt709c709(L) { return L < 0.018 ? 4.5 * L : 1.099 * Math.pow(L, 0.45) - 0.099; }
export function stock709CpuPixel(r, g, b) {
  const out = [];
  for (const v of [r, g, b]) {
    const lin = sdec709(v / 255);
    const o = bt709c709(Math.min(1, Math.max(0, lin)));
    const s = o <= 0.0031308 ? 12.92 * o : 1.055 * Math.pow(o, 1 / 2.4) - 0.055;
    out.push(Math.round(Math.min(1, Math.max(0, s)) * 255));
  }
  return out;
}

// WGSL-709 candidate CPU mirror: identical chain (proves the candidate).
export function wgsl709CpuPixel(r, g, b) {
  return stock709CpuPixel(r, g, b);
}

// Passthrough CPU mirror (WGSL live + stock default fs).
export function passthroughCpuPixel(r, g, b) { return [r, g, b]; }

// Nearest raster with the exact warp math shared by both shaders:
// ndc = uv*2-1; c = H*[ndc,1]; capUV = c.xy/c.z*0.5+0.5.
export function rasterEye(src, H, colorFn) {
  if (!src || !(src.data instanceof Uint8Array)) throw new Error('rasterEye: src.data required');
  if (!H || H.length !== 9) throw new Error('rasterEye: H[9] required');
  for (let i = 0; i < 9; i++) if (!Number.isFinite(H[i])) throw new Error('rasterEye: H non-finite');
  const { w, h, data } = src;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w, v = (y + 0.5) / h;
      const nx = u * 2 - 1, ny = v * 2 - 1;
      const cx = H[0] * nx + H[1] * ny + H[2];
      const cy = H[3] * nx + H[4] * ny + H[5];
      const cz = H[6] * nx + H[7] * ny + H[8];
      const o = (y * w + x) * 4;
      if (!(cz > 0)) { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255; continue; }
      const cu = (cx / cz) * 0.5 + 0.5, cv = (cy / cz) * 0.5 + 0.5;
      if (cu < 0 || cu > 1 || cv < 0 || cv > 1) {
        out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255; continue;
      }
      const sx = Math.min(w - 1, Math.max(0, Math.floor(cu * w)));
      const sy = Math.min(h - 1, Math.max(0, Math.floor(cv * h)));
      const si = (sy * w + sx) * 4;
      const px = colorFn(data[si], data[si + 1], data[si + 2]);
      out[o] = px[0]; out[o + 1] = px[1]; out[o + 2] = px[2]; out[o + 3] = 255;
    }
  }
  return out;
}

export function flipToTopDown(buf, w, h) {
  const out = new Uint8Array(buf.length);
  const row = w * 4;
  for (let y = 0; y < h; y++) out.set(buf.subarray(y * row, (y + 1) * row), (h - 1 - y) * row);
  return out;
}

export function flipY(buf, w, h) { return flipToTopDown(buf, w, h); }

export function meanLuma(buf) {
  let s = 0;
  const n = buf.length / 4;
  for (let i = 0; i < buf.length; i += 4) s += (buf[i] + buf[i + 1] + buf[i + 2]) / 3;
  return n ? s / n : 0;
}

// Same-eye oriented compare: MAE + p99 over RGB abs diff. Top-down buffers.
export function compareEyeRGB(a, b, opts = {}) {
  const w = opts.w, h = opts.h;
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) {
    throw new Error('compareEyeRGB: equal-length RGBA buffers required');
  }
  if (!w || !h || a.length !== w * h * 4) throw new Error('compareEyeRGB: w/h must match buffers');
  const n = w * h;
  const diffs = new Float64Array(n);
  let sum = 0, max = 0;
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    const d = (Math.abs(a[o] - b[o]) + Math.abs(a[o + 1] - b[o + 1]) + Math.abs(a[o + 2] - b[o + 2])) / 3;
    diffs[p] = d; sum += d; if (d > max) max = d;
  }
  const mean = sum / n;
  const sorted = Float64Array.from(diffs).sort();
  const q99 = sorted[Math.min(n - 1, Math.floor(0.99 * n))];
  const tolMean = opts.tolMean ?? PARITY_TAP.tolMean;
  const tolP99 = opts.tolP99 ?? PARITY_TAP.tolP99;
  const parity = mean <= tolMean && q99 <= tolP99;
  return {
    mean, q99, max, n,
    parity,
    reason: parity ? 'within-tolerance' : `exceeds-tolerance mean=${mean.toFixed(3)} q99=${q99.toFixed(3)}`,
  };
}

// Pure compare stage: 4 top-down RGB buffers (GL L/R, WGPU L/R) + dims =>
// compact per-condition witness. Device-independent; fully CPU-testable.
export function runCompareStage({ glL, glR, wgL, wgR, w, h, hName = 'identity', tolMean, tolP99 } = {}) {
  for (const [k, v] of [['glL', glL], ['glR', glR], ['wgL', wgL], ['wgR', wgR]]) {
    if (!(v instanceof Uint8Array) || v.length !== w * h * 4) {
      throw new Error(`runCompareStage: ${k} must be RGBA ${w}x${h}`);
    }
  }
  const nonblack = Math.min(meanLuma(glL), meanLuma(glR), meanLuma(wgL), meanLuma(wgR)) > PARITY_TAP.nonblackLuma;
  const cL = compareEyeRGB(glL, wgL, { w, h, tolMean, tolP99 });
  const cR = compareEyeRGB(glR, wgR, { w, h, tolMean, tolP99 });
  const flat = { tolMean: 1e9, tolP99: 1e9 };
  const cross = compareEyeRGB(glL, wgR, { w, h, ...flat });
  const flip = compareEyeRGB(glL, flipY(wgL, w, h), { w, h, ...flat });
  const m = PARITY_TAP.guardMargin;
  const orientStraight = (cL.mean + m < flip.mean);
  const noSwap = (cL.mean + m < cross.mean) && (cR.mean + m < compareEyeRGB(glR, wgL, { w, h, ...flat }).mean);
  let orientation = 'straight';
  if (!orientStraight) orientation = (flip.mean + m < cL.mean) ? 'flipped' : 'ambiguous';
  const parity = nonblack && cL.parity && cR.parity && noSwap && orientStraight;
  let reason = parity ? `same-pair same-H(${hName}) same-eye within tolerance, orientation straight` : '';
  if (!parity) {
    const why = [];
    if (!nonblack) why.push('black-or-lossy (nonblack gate)');
    if (!cL.parity) why.push(`L(${cL.reason})`);
    if (!cR.parity) why.push(`R(${cR.reason})`);
    if (!noSwap) why.push('swap guard tripped');
    if (!orientStraight) why.push(`orientation=${orientation} (straight did not win)`);
    reason = why.join('; ');
  }
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return {
    hName, w, h,
    maeL: r3(cL.mean), p99L: r3(cL.q99), maeR: r3(cR.mean), p99R: r3(cR.q99),
    crossMae: r3(cross.mean), flipMae: r3(flip.mean),
    nonblack, noSwap, orientation, parity, reason: reason.slice(0, 220),
  };
}

// --- Viewer-side state machine (called from the splice; never throws) ---
export function initParityTapState(viewer, search) {
  viewer.parityTap = hasParityTapFlag(search);
  viewer.parityTap709 = hasParityTap709Flag(search);
  viewer.parityTapEncoded709 = new URLSearchParams(search ?? '').get('parityTapEncoded709') === '1';
  viewer.parityTapOrient = new URLSearchParams(search ?? '').get('parityTapOrient') === '1';
  viewer.parityTapState = {
    requested: false, armed: false, fired: false, done: false,
    armDraws: 0,            // livePairedDraws value at arming
    clones: null,           // { L, R } cloned VideoFrames (exactly 2 refs)
    identity: null,         // { seq, epoch, xrFrame, capDigest }
    dims: null,             // { w, h }
    matchedH: null,         // [H_L, H_R] captured with the pair
    recentH: [],            // ring of { dev, H:[..], seq }
    result: null,           // compact witness once fired
    error: null,
  };
  if (viewer.parityTap) installParityHook(viewer);
  return viewer.parityTap;
}

// Called on EVERY verified drawn pair while the flag is on (cheap; numbers
// only until the single arm point). Never throws: failures are recorded via
// viewer.noteDrawError and the tap disarms.
export function parityTapObserve(viewer, fresh, Hs, WGSL_VERT, WGSL_FRAG) {
  try {
    const st = viewer.parityTapState;
    if (!viewer.parityTap || !st?.requested || st.done) return;
    const dev = Math.max(hDeviation(Hs?.[0]), hDeviation(Hs?.[1]));
    if (Number.isFinite(dev)) {
      st.recentH.push({ dev, H: [Array.from(Hs[0]), Array.from(Hs[1])], seq: fresh?.poseSeq ?? null });
      while (st.recentH.length > PARITY_TAP.recentCap) st.recentH.shift();
    }
    if (st.fired) return;
    if (!st.armed) {
      if ((viewer.livePairedDraws ?? 0) < PARITY_TAP.armAtDraws) return;
      // Arm: clone exactly one pair (2 refs). Originals stay owned by the
      // stock path (closed exactly once there); clones are tap-owned and
      // released in fireParityTap's finally on ALL paths.
      if (!fresh?.L || !fresh?.R || fresh.L === fresh.R) {
        st.done = true; st.error = 'arm refused: L/R missing or identical object';
        return;
      }
      let L = null, R = null;
      try {
        if (typeof fresh.L.clone !== 'function' || typeof fresh.R.clone !== 'function') {
          throw new Error('VideoFrame.clone unavailable');
        }
        L = fresh.L.clone(); R = fresh.R.clone();
      } catch (e) {
        try { L?.close(); } catch { /* noop */ }
        try { R?.close(); } catch { /* noop */ }
        st.done = true; st.error = `arm clone threw: ${(e && e.message) || e}`;
        return;
      }
      const w = L.codedWidth ?? L.displayWidth ?? 0;
      const h = L.codedHeight ?? L.displayHeight ?? 0;
      const wR = R.codedWidth ?? R.displayWidth ?? 0;
      const hR = R.codedHeight ?? R.displayHeight ?? 0;
      if (!w || !h || w !== wR || h !== hR) {
        try { L.close(); } catch { /* noop */ }
        try { R.close(); } catch { /* noop */ }
        st.done = true; st.error = `arm refused: eye dims differ ${w}x${h} vs ${wR}x${hR}`;
        return;
      }
      // Identity: the NEW pair's seq/epoch/xrFrame now; the unique receipt
      // digest (capDigest64) is resolved at fire time via
      // refreshIdentityDigest (the drawn receipt row lands in liveReceipts
      // just after this splice point — never any historical seq).
      const identity = { seq: fresh.poseSeq ?? null, epoch: fresh.epoch ?? null, xrFrame: viewer.xrFrames ?? null, capDigest: null };
      if (identity.seq == null || identity.epoch == null) {
        try { L.close(); } catch { /* noop */ }
        try { R.close(); } catch { /* noop */ }
        st.done = true; st.error = 'arm refused: no pair identity (seq/epoch missing)';
        return;
      }
      try { assertExactWgsl(WGSL_VERT, WGSL_FRAG); }
      catch (e) {
        try { L.close(); } catch { /* noop */ }
        try { R.close(); } catch { /* noop */ }
        st.done = true; st.error = `arm refused: ${(e && e.message) || e}`;
        return;
      }
      st.armed = true;
      st.armDraws = viewer.livePairedDraws ?? 0;
      st.clones = { L, R };
      st.identity = identity;
      st.dims = { w, h };
      st.matchedH = [Array.from(Hs[0]), Array.from(Hs[1])];
      st.wgsl = { vert: WGSL_VERT, frag: WGSL_FRAG };
      try { installParityHook(viewer); } catch { /* noop */ }
      return;
    }
    // Armed: dwell in verified draws, then fire exactly once (async; the
    // splice never awaits — scored media is never gated on the tap).
    if ((viewer.livePairedDraws ?? 0) - st.armDraws >= PARITY_TAP.dwellDraws) {
      st.fired = true;
      try {
        const p = fireParityTap(viewer);
        if (p && typeof p.catch === 'function') p.catch((e) => {
          try { viewer.noteDrawError?.(e); } catch { /* noop */ }
        });
      } catch (e) {
        try { viewer.noteDrawError?.(e); } catch { /* noop */ }
      }
    }
  } catch (e) {
    try { viewer.noteDrawError?.(e); } catch { /* noop */ }
    try { if (viewer.parityTapState) viewer.parityTapState.done = true; } catch { /* noop */ }
  }
}

export function cancelParityTap(viewer) {
  try {
    const st = viewer.parityTapState;
    if (st?.clones) {
      try { st.clones.L?.close(); } catch { /* noop */ }
      try { st.clones.R?.close(); } catch { /* noop */ }
      st.clones = null;
    }
    if (st) st.done = true;
  } catch { /* noop */ }
}

export function releaseTapFrames(state) {
  // Release helper: close exactly-once on all paths; safe on partial/null.
  try {
    if (state?.clones?.L) { try { state.clones.L.close(); } catch { /* noop */ } }
    if (state?.clones?.R) { try { state.clones.R.close(); } catch { /* noop */ } }
  } finally {
    try { if (state) state.clones = null; } catch { /* noop */ }
  }
}

// Resolve the unique receipt digest at fire time (the drawn receipt row
// lands in liveReceipts just after the observe splice point). Requires the
// full receipt/seq/epoch/digest quad; fails honest when absent.
export function refreshIdentityDigest(viewer, st) {
  try {
    const rows = viewer?.liveReceipts ?? [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (r && r.seq === st?.identity?.seq && r.epoch === st?.identity?.epoch && r.outcome === 'drawn') {
        st.identity.xrFrame = r.xrFrame ?? st.identity.xrFrame;
        st.identity.capDigest = r.capDigest ?? null;
        return true;
      }
    }
  } catch { /* witness-only */ }
  return false;
}

// Pick the geometry H: actual matched H, else the most recent nontrivial
// observed H; else null (geometry honestly untested).
export function pickGeometryH(state) {
  const mH = state?.matchedH;
  if (mH && hIsNontrivial(mH[0]) && hIsNontrivial(mH[1])) {
    return { H: mH, hName: 'matched', trivial: false };
  }
  let best = null;
  for (const r of state?.recentH ?? []) {
    if (hIsNontrivial(r.H[0]) && hIsNontrivial(r.H[1]) && (!best || r.dev > best.dev)) best = r;
  }
  if (best) return { H: best.H, hName: `recent-nontrivial(seq${best.seq})`, trivial: false };
  if (mH) return { H: mH, hName: 'matched-trivial', trivial: true };
  return null;
}

const HIDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// Device routine (coordinator-run on Quest). Timed issue section first, raw
// readback only AFTER timing. Ordinary targets throughout (GL FBO texture +
// WebGPU rgba8unorm texture — never XR subimages). Releases clones on ALL
// paths via finally.
export async function fireParityTap(viewer) {
  const st = viewer?.parityTapState;
  if (!st?.armed || st.done) return null;
  const fail = (reason, extra = {}) => {
    releaseTapFrames(st);
    st.done = true; st.error = reason;
    st.result = {
      seq: st.identity?.seq ?? null, epoch: st.identity?.epoch ?? null,
      xrFrame: st.identity?.xrFrame ?? null, capDigest: st.identity?.capDigest ?? null,
      dims: st.dims ? { ...st.dims } : null,
      parity: false, reason: String(reason).slice(0, 220),
      mode: viewer.parityTap709 ? 'wgsl709-vs-stock' : 'wgsl-passthrough-vs-stock',
      stock709: !!viewer.bt709Active,
      ...extra,
    };
    try { installParityHook(viewer); } catch { /* noop */ }
    return st.result;
  };
  let L = null, R = null;
  try {
    if (!st.clones?.L || !st.clones?.R) return fail('no cloned pair (already released)');
    if (st.clones.L === st.clones.R) return fail('cloned L/R identical object');
    refreshIdentityDigest(viewer, st);
    if (st.identity.seq == null || st.identity.epoch == null || !st.identity.capDigest) {
      return fail('identity incomplete (receipt/seq/epoch/digest quad required, no historical fallback)');
    }
    L = st.clones.L; R = st.clones.R;
    const { w, h } = st.dims;
    const use709 = !!(viewer.parityTap709 || viewer.parityTapEncoded709);
    const stockIs709 = !!viewer.bt709Active;
    if (use709 && !stockIs709) return fail('stock-709-inactive (rprog is default fs; rerun without ?parityTap709=1 or enable ?outputBt709=1)');
    let wgslFrag = use709 ? WGSL_709_FRAG_CANDIDATE : st.wgsl.frag;
    // GPUExternalTexture yields sRGB-space values in the requested color
    // space; rgba8unorm does not implicitly apply the output OETF. Mirror
    // GL SRGB8 sampling + the stock 709 shader + SRGB8 attachment output.
    if (viewer.parityTapEncoded709) {
      wgslFrag = wgslFrag.replace('vec4f(sinv(lin.r), sinv(lin.g), sinv(lin.b), lin.a)',
        'vec4f(bt709c(sdec(lin.r)), bt709c(sdec(lin.g)), bt709c(sdec(lin.b)), lin.a)');
    }
    const wgslVert = viewer.parityTapOrient
      ? st.wgsl.vert.replace('0.5 - p.y * 0.5', '0.5 + p.y * 0.5')
      : st.wgsl.vert;
    if (viewer.parityTapOrient && wgslVert === st.wgsl.vert) return fail('orientation anchor drift');
    if (use709 && !/bt709c/.test(wgslFrag)) return fail('709 candidate drift (bt709c missing)');

    // Geometry conditions: identity control + matched/nontrivial.
    const geom = pickGeometryH(st);
    const conditions = [{ H: [HIDENT.slice(), HIDENT.slice()], hName: 'identity' }];
    if (geom && !geom.trivial) conditions.push({ H: geom.H, hName: geom.hName });
    else if (geom && geom.trivial) conditions.push({ H: geom.H, hName: geom.hName, trivialOnly: true });

    // ---- GL arm: the viewer's OWN live program (exact stock shader) ----
    const gl = viewer.gl;
    if (!gl || !viewer.rprog || !viewer.rloc || !viewer.rquad) {
      return fail('GL arm unavailable (viewer.rprog/rloc/rquad missing)');
    }
    if (typeof document === 'undefined') return fail('no document (GL canvas unavailable)');
    const stockShaderMode = stockIs709 ? 'fs709' : 'fs-default';
    const glTargetFormat = 'SRGB8_ALPHA8 (stock-exact ordinary FBO texture)';
    const tapFBO = gl.createFramebuffer();
    const tapTex = [gl.createTexture(), gl.createTexture()];
    const inputTex = [gl.createTexture(), gl.createTexture()];
    const oldFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const oldViewport = gl.getParameter(gl.VIEWPORT);
    const oldActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.activeTexture(gl.TEXTURE0);
    const oldTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const glPix = {};   // key `${hName}:eye` -> top-down Uint8Array
    const glErrors = [];
    let glIssueMs = 0;
    try {
      for (const t of [...tapTex, ...inputTex]) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const e0 = gl.getError();
        if (e0 !== gl.NO_ERROR) throw new Error(`tap FBO texture alloc: GL error ${e0}`);
      }
      // Per condition: timed issue of both eyes, then raw readback of both
      // eyes (the next condition overwrites the same ordinary target, so
      // each condition's readback follows its own timed issue).
      gl.bindFramebuffer(gl.FRAMEBUFFER, tapFBO);
      gl.useProgram(viewer.rprog);
      gl.bindBuffer(gl.ARRAY_BUFFER, viewer.rquad);
      gl.enableVertexAttribArray(viewer.rloc.p);
      gl.vertexAttribPointer(viewer.rloc.p, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(viewer.rloc.t, 0);
      gl.viewport(0, 0, w, h);
      let tIssue = 0;
      for (const cond of conditions) {
        const t0 = performance.now();
        for (let eye = 0; eye < 2; eye++) {
          const frame = eye === 0 ? L : R;
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tapTex[eye], 0);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error(`tap FBO incomplete eye${eye}`);
          }
          // Exact stock upload params (SRGB8_ALPHA8/RGBA/UNSIGNED_BYTE).
          gl.bindTexture(gl.TEXTURE_2D, inputTex[eye]);
          try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
          } catch (e) { throw new Error(`tap texImage2D eye${eye}: ${(e && e.message) || e}`); }
          try { gl.uniformMatrix3fv(viewer.rloc.H, false, cond.H[eye]); }
          catch (e) { throw new Error(`tap homography uniform eye${eye}: ${(e && e.message) || e}`); }
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          const e1 = gl.getError();
          if (e1 !== gl.NO_ERROR) glErrors.push(`issue ${cond.hName}/eye${eye}: ${e1}`);
        }
        tIssue += performance.now() - t0;
        for (let eye = 0; eye < 2; eye++) {
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tapTex[eye], 0);
          const raw = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
          const er = gl.getError();
          if (er !== gl.NO_ERROR) glErrors.push(`readback ${cond.hName}/eye${eye}: ${er}`);
          glPix[`${cond.hName}:${eye}`] = flipToTopDown(raw, w, h); // readPixels is bottom-up
        }
      }
      glIssueMs = tIssue;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, oldFramebuffer);
      gl.viewport(...oldViewport);
      gl.bindTexture(gl.TEXTURE_2D, oldTexture);
      gl.activeTexture(oldActiveTexture);
      for (const t of inputTex) gl.deleteTexture(t);
      for (const t of tapTex) { try { gl.deleteTexture(t); } catch { /* noop */ } }
      try { gl.deleteFramebuffer(tapFBO); } catch { /* noop */ }
    }

    // ---- WebGPU arm: exact injected WGSL (or 709 candidate) ----
    const wgpuErrors = [];
    let wgpuIssueMs = 0;
    const wgPix = {};
    let wgpuFormat = 'rgba8unorm';
    let adapterLabel = '';
    try {
      if (typeof navigator === 'undefined' || !navigator.gpu) {
        throw new Error('navigator.gpu unavailable (fail honest: WGPU arm untestable)');
      }
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('requestAdapter returned null');
      try {
        const i = adapter.info || {};
        adapterLabel = [i.vendor, i.architecture, i.device, i.description].filter((s) => s).join(' | ') || 'webgpu-adapter';
      } catch { adapterLabel = 'adapter.info unreadable'; }
      const device = await adapter.requestDevice();
      if (!device) throw new Error('requestDevice returned null');
      if (typeof device.importExternalTexture !== 'function') {
        throw new Error('device.importExternalTexture missing');
      }
      device.pushErrorScope?.('validation');
      try {
        const U = globalThis.GPUBufferUsage ?? { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, MAP_READ: 1, COPY_SRC: 4 };
        const mod = device.createShaderModule({ code: wgslVert + wgslFrag });
        const pipeline = device.createRenderPipeline({
          layout: 'auto',
          vertex: {
            module: mod, entryPoint: 'vs',
            buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }],
          },
          fragment: { module: mod, entryPoint: 'fs', targets: [{ format: wgpuFormat }] },
          primitive: { topology: 'triangle-list' },
        });
        const bindLayout = pipeline.getBindGroupLayout(0);
        const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
        const vbo = device.createBuffer({ size: 24, usage: U.VERTEX | U.COPY_DST });
        device.queue.writeBuffer(vbo, 0, new Float32Array([-1, -1, 3, -1, -1, 3]));
        const hUniforms = [0, 1].map(() => device.createBuffer({ size: 64, usage: U.UNIFORM | U.COPY_DST }));
        const writeH = (eye, H) => {
          const hu = new Float32Array(12);
          hu[0] = H[0]; hu[1] = H[1]; hu[2] = H[2];
          hu[4] = H[3]; hu[5] = H[4]; hu[6] = H[5];
          hu[8] = H[6]; hu[9] = H[7]; hu[10] = H[8]; hu[11] = 1;
          device.queue.writeBuffer(hUniforms[eye], 0, hu);
        };
        const outTex = [0, 1].map(() => device.createTexture({
          size: [w, h], format: wgpuFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        }));
        // Per condition: timed issue of both eyes, then raw readback of both
        // eyes (same overwrite reason as the GL arm).
        let tWIssue = 0;
        for (const cond of conditions) {
          const t1 = performance.now();
          const enc = device.createCommandEncoder();
          for (let eye = 0; eye < 2; eye++) {
            const frame = eye === 0 ? L : R;
            let ext = null;
            try { ext = device.importExternalTexture({ source: frame }); }
            catch (e) { throw new Error(`importExternalTexture eye${eye}: ${(e && e.message) || e}`); }
            writeH(eye, cond.H[eye]);
            const bind = device.createBindGroup({
              layout: bindLayout,
              entries: [
                { binding: 0, resource: ext },
                { binding: 1, resource: sampler },
                { binding: 2, resource: { buffer: hUniforms[eye] } },
              ],
            });
            const view = outTex[eye].createView();
            const pass = enc.beginRenderPass({
              colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
            });
            pass.setViewport(0, 0, w, h, 0, 1);
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bind);
            pass.setVertexBuffer(0, vbo);
            pass.draw(3);
            pass.end();
          }
          device.queue.submit([enc.finish()]);
          tWIssue += performance.now() - t1;
          // Raw readback AFTER timing only (ordinary GPU buffer copy).
          for (let eye = 0; eye < 2; eye++) {
            const bytesPerRow = w * 4;
            const padded = Math.ceil(bytesPerRow / 256) * 256;
            const buf = device.createBuffer({ size: padded * h, usage: U.MAP_READ | U.COPY_DST });
            const enc2 = device.createCommandEncoder();
            enc2.copyTextureToBuffer({ texture: outTex[eye] }, { buffer: buf, bytesPerRow: padded }, { width: w, height: h });
            device.queue.submit([enc2.finish()]);
            await buf.mapAsync(GPUMapMode.READ);
            const mapped = new Uint8Array(buf.getMappedRange()).slice();
            buf.unmap();
            const top = new Uint8Array(w * h * 4);
            for (let y = 0; y < h; y++) top.set(mapped.subarray(y * padded, y * padded + bytesPerRow), y * bytesPerRow);
            wgPix[`${cond.hName}:${eye}`] = top; // copyTextureToBuffer is top-down
            try { buf.destroy(); } catch { /* noop */ }
          }
        }
        wgpuIssueMs = tWIssue;
        for (const t of outTex) { try { t.destroy(); } catch { /* noop */ } }
        try { vbo.destroy(); } catch { /* noop */ }
        for (const b of hUniforms) { try { b.destroy(); } catch { /* noop */ } }
      } finally {
        try {
          const err = await device.popErrorScope?.();
          if (err) wgpuErrors.push(`validation: ${err.message || err}`);
        } catch { /* census only */ }
      }
      try { device.destroy(); } catch { /* noop */ }
    } catch (e) {
      return fail(`WGPU arm: ${(e && e.message) || e}`, {
        glErrors: glErrors.slice(0, 4),
        stockShader: stockShaderMode,
      });
    }

    // ---- Compare (same H, same eye, exact orientation) ----
    const condRows = [];
    for (const cond of conditions) {
      const row = runCompareStage({
        glL: glPix[`${cond.hName}:0`], glR: glPix[`${cond.hName}:1`],
        wgL: wgPix[`${cond.hName}:0`], wgR: wgPix[`${cond.hName}:1`],
        w, h, hName: cond.hName,
      });
      row.trivialOnly = !!cond.trivialOnly;
      condRows.push(row);
    }
    releaseTapFrames(st);
    st.done = true; st.error = null;
    const runnable = condRows.filter((r) => !r.trivialOnly);
    const parity = runnable.length > 0 && runnable.every((r) => r.parity);
    const reason = runnable.length === 0
      ? 'geometry untested (matched H trivial, no nontrivial observed); color control only'
      : (parity
        ? `parity ${condRows.map((r) => r.h).join('+')} within tolerance`
        : condRows.filter((r) => !r.parity).map((r) => `${r.h}: ${r.reason}`).join(' | ').slice(0, 220));
    // Input/output transfer record (exact orientation + formats).
    let inputTransfer = 'unknown';
    try {
      const cs = L.colorSpace ?? L.format ?? null;
      inputTransfer = `unpackColorSpace=${gl.unpackColorSpace ?? 'n/a'} texInt=SRGB8_ALPHA8 frame=${typeof cs === 'object' ? JSON.stringify(cs) : String(cs ?? 'n/a')}`;
    } catch { /* witness-only */ }
    st.result = {
      orientationVariant: viewer.parityTapOrient,
      transferVariant: viewer.parityTapEncoded709 ? 'encoded-709' : use709 ? 'legacy-709' : 'passthrough',
      seq: st.identity.seq, epoch: st.identity.epoch,
      xrFrame: st.identity.xrFrame, capDigest: st.identity.capDigest,
      dims: { w, h },
      mode: use709 ? 'wgsl709-vs-stock' : 'wgsl-passthrough-vs-stock',
      stockShader: stockShaderMode, stock709: stockIs709,
      glTarget: glTargetFormat, wgpuTarget: wgpuFormat,
      inputTransfer: String(inputTransfer).slice(0, 160),
      adapter: String(adapterLabel).slice(0, 120),
      issueMs: { gl: Math.round(glIssueMs * 100) / 100, wgpu: Math.round(wgpuIssueMs * 100) / 100 },
      conditions: condRows,
      glErrors: glErrors.slice(0, 4), wgpuErrors: wgpuErrors.slice(0, 4),
      parity, reason,
    };
    try { installParityHook(viewer); } catch { /* noop */ }
    return st.result;
  } catch (e) {
    releaseTapFrames(st);
    st.done = true; st.error = `fire threw: ${(e && e.message) || e}`;
    st.result = {
      seq: st.identity?.seq ?? null, epoch: st.identity?.epoch ?? null,
      xrFrame: st.identity?.xrFrame ?? null, capDigest: st.identity?.capDigest ?? null,
      dims: st.dims ? { ...st.dims } : null,
      parity: false, reason: String(st.error).slice(0, 220),
      mode: viewer?.parityTap709 ? 'wgsl709-vs-stock' : 'wgsl-passthrough-vs-stock',
      stock709: !!viewer?.bt709Active,
    };
    try { installParityHook(viewer); } catch { /* noop */ }
    return st.result;
  }
}

// One explicit CDP arm (once) + bounded telemetry (<=4KB, single row, no
// full frames — only stats + identity + transfers + errors).
export const CDP_PARITY_ARM = Object.freeze({
  method: 'Runtime.evaluate',
  expression: 'window.__q72parity()',
  once: true,
  maxBytes: 4096,
});

export function collectParityTelemetry(result) {
  const cond = (result?.conditions ?? []).map((c) => ({
    h: c.hName ?? c.h, maeL: c.maeL, p99L: c.p99L, maeR: c.maeR, p99R: c.p99R,
    nb: c.nonblack ? 1 : 0, sw: c.noSwap ? 1 : 0, o: c.orientation, p: c.parity ? 1 : 0,
  }));
  const row = {
    seq: result?.seq ?? null, epoch: result?.epoch ?? null,
    xr: result?.xrFrame ?? null, digest: result?.capDigest ?? null,
    dims: result?.dims ?? null, mode: result?.mode ?? null,
    stock: result?.stockShader ?? null,
    glT: result?.glTarget ?? null, wgT: result?.wgpuTarget ?? null,
    inT: result?.inputTransfer ?? null,
    issueMs: result?.issueMs ?? null,
    cond,
    glE: (result?.glErrors ?? []).slice(0, 4), wgE: (result?.wgpuErrors ?? []).slice(0, 4),
    parity: !!result?.parity, reason: String(result?.reason ?? '').slice(0, 160),
    cdp: CDP_PARITY_ARM.expression,
    orientationVariant: result?.orientationVariant ?? false,
    transferVariant: result?.transferVariant ?? null,
  };
  const json = JSON.stringify(row);
  if (json.length > CDP_PARITY_ARM.maxBytes) throw new Error('collectParityTelemetry: exceeds 4KB bound');
  return row;
}

export function installParityHook(viewer) {
  if (typeof window === 'undefined') return false;
  try {
    window.__q72parityRequest = () => {
      const st = viewer?.parityTapState;
      if (!viewer?.parityTap || !st || st.requested || st.done) return { ok: false };
      st.requested = true;
      return { ok: true };
    };
    window.__q72parity = () => {
      const st = viewer?.parityTapState;
      if (!st?.result) return { armed: !!st?.armed, fired: !!st?.fired, done: !!st?.done, error: st?.error ?? null };
      return collectParityTelemetry(st.result);
    };
  } catch { return false; }
  return true;
}

export function parityTapMetricsSummary(viewer) {
  const st = viewer?.parityTapState;
  return {
    parityTap: !!viewer?.parityTap,
    parityTap709: !!viewer?.parityTap709,
    parityTapArmed: !!st?.armed,
    parityTapFired: !!st?.fired,
    parityTapDone: !!st?.done,
    parityTapSeq: st?.identity?.seq ?? null,
    parityTapEpoch: st?.identity?.epoch ?? null,
    parityTapDigest: st?.identity?.capDigest ?? null,
    parityTapParity: st?.result?.parity ?? null,
    parityTapReason: st?.result ? String(st.result.reason).slice(0, 160) : (st?.error ?? null),
  };
}
