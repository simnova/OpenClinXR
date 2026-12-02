// q72-wgpu-xr-overlay.mjs — small exact splice around STOCK drawTrackedPair.
// Default-inert: every branch gated on exact ?wgpuXr=1. Flag absent => zero
// behavior change (stock WebGL path, pose/receipt/matcher/coverage/codec,
// frame-closing discipline byte-for-byte stock).
//
// Parity fix (2026-12-02): the previous drawWgpuXrTrackedPair duplicated the
// presenter and bypassed stock exact consumeLatestPair selection/expiry
// (rxBacklog promotion + rxAgeLimit drops), recordLivePoseReceipt,
// livePairedDraws/capDigest, rxMatch/rxAge bookkeeping. It is REMOVED.
// The WebGPU arm now reuses STOCK drawTrackedPair in place: the applier
// inserts minimal hooks that forward the ACTUAL validated fresh/held H to the
// single GPU sink (WgpuXrLive.submit), convert only the clip-Z row for the
// CPU H + pose WIRE, retain on fresh success, and extend glReady only for
// actual GPU readiness. No success arm exists without exact receipt/age/
// fallback — GPU refuse throws so stock catch closes exactly once.
//
// Frame ownership: stock close after successful fresh switches to ownership
// transfer/retain (hold keeps both frames live for held re-imports); failures
// use stock cleanup (catch closes exactly once, cache kept).
// Real XRView identity: stock views pass straight to binding.getViewSubImage.
// Current projection for CPU H + pose WIRE converts only clip Z (x/y rows
// bit-identical, transform.matrix untouched).
//
// Node-safe: no top-level browser access.

import { convertWgpuProjToGl } from './q72-wgpu-xr-math.mjs';
import { WgpuXrLive, WGPU_LIVE_ALLOW_FORMATS } from './q72-wgpu-xr-live.mjs';

export const WGPU_XR_FLAG = 'wgpuXr';

export function isWgpuXrOptIn(search) {
  try {
    return new URLSearchParams(search || '').get(WGPU_XR_FLAG) === '1';
  } catch { return false; }
}

export function requestImmersiveWgpuSessionNow() {
  if (typeof navigator === 'undefined' || !navigator.xr) throw new Error('no navigator.xr');
  return navigator.xr.requestSession('immersive-vr', {
    requiredFeatures: ['webgpu'],
    optionalFeatures: ['local-floor'],
  });
}

export const WGPU_XR_GL_PARITY_NOTE =
  'WebGPU clip-z [0,1] uplink-converted to GL [-1,1] Z-row only (x/y bit-identical); ' +
  'fragment texture_external clamp, no output-transfer override; sRGB semantics recorded. ' +
  'SRGB8_ALPHA8 WebGL parity NOT claimed: GPUExternalTexture flip-y and exact 2-eye ' +
  'sub geometry/color remain physical-Quest hardware tests.';

// Canonical current-projection bridge for the GPU arm: WGPU [0,1] -> GL [-1,1]
// Z-row only. transform.matrix and x/y rows are never touched here.
export function wgpuXrCurProj(proj) {
  return convertWgpuProjToGl(proj);
}

// Pure per-frame input builder (CPU-testable, no GPU/XR calls). Kept for
// parity tests: WIRE order L c2w, L proj(GL), R c2w, R proj(GL); per-eye H
// uses the CONVERTED current proj. Real views pass through by reference.
export function buildWgpuXrFrameArgs(views, computeH, coversH, capL, capR) {
  if (!views || views.length < 2) return { error: 'need 2 current views' };
  let convL = null, convR = null;
  try {
    convL = convertWgpuProjToGl(views[0].projectionMatrix);
    convR = convertWgpuProjToGl(views[1].projectionMatrix);
  } catch (e) {
    return { error: `uplink Z-row conversion threw: ${(e && e.message) || e}` };
  }
  const m = new Float32Array(64);
  m.set(views[0].transform.matrix, 0); m.set(convL, 16);
  m.set(views[1].transform.matrix, 32); m.set(convR, 48);
  let H = null;
  try {
    H = [
      computeH(capL.c2w, capL.proj, views[0].transform.matrix, convL),
      computeH(capR.c2w, capR.proj, views[1].transform.matrix, convR),
    ];
  } catch (e) {
    return { error: `homography threw: ${(e && e.message) || e}`, mats: m };
  }
  if (!H.every(coversH)) return { error: 'homography out of range', mats: m, H };
  return { mats: m, H, views };
}

export function attachWgpuXrState(viewer, search, computeH, coversH) {
  viewer.wgpuXr = isWgpuXrOptIn(search);
  viewer.wgpuXrLive = null;
  viewer.wgpuXrReady = false;
  viewer.wgpuXrEpoch = 0;
  viewer.wgpuXrMath = { computeH, coversH };
  viewer.wgpuXrAdapterLabel = '';
  viewer.wgpuXrViewportDims = null;
  viewer.wgpuXrUnsupportedReason = null;
  return viewer.wgpuXr;
}

export async function startWgpuXr(viewer, gen) {
  if (typeof navigator === 'undefined' || !navigator.xr) {
    throw new Error('wgpuXr unavailable: no navigator.xr (fail closed)');
  }
  if (typeof XRGPUBinding === 'undefined') {
    throw new Error('wgpuXr unavailable: XRGPUBinding missing (Browser lacks WebGPU-in-WebXR; fail closed)');
  }
  if (!navigator.gpu) {
    throw new Error('wgpuXr unavailable: navigator.gpu missing (fail closed)');
  }
  let session = null;
  try {
    session = viewer.xrSessionPromise
      ? await viewer.xrSessionPromise
      : await requestImmersiveWgpuSessionNow();
  } catch (e) {
    throw new Error(`wgpuXr session request rejected: ${(e && e.message) || e} (fail closed)`);
  }
  if (!viewer.running || gen !== viewer.gen) { try { await session.end(); } catch { /* noop */ } return; }
  viewer.xrSession = session;
  try {
    viewer.xrRefSpace = await session.requestReferenceSpace('local-floor');
  } catch {
    viewer.xrRefSpace = await session.requestReferenceSpace('viewer');
  }
  let adapter = null;
  try {
    adapter = await navigator.gpu.requestAdapter({ xrCompatible: true });
  } catch (e) {
    throw new Error(`wgpuXr requestAdapter({xrCompatible:true}) threw: ${(e && e.message) || e} (fail closed)`);
  }
  if (!adapter) throw new Error('wgpuXr requestAdapter({xrCompatible:true}) returned null (fail closed)');
  try {
    const i = adapter.info || {};
    viewer.wgpuXrAdapterLabel = [i.vendor, i.architecture, i.device, i.description].filter((s) => s).join(' | ') || 'webgpu-adapter';
  } catch { viewer.wgpuXrAdapterLabel = 'adapter.info unreadable'; }
  let device = null;
  try {
    device = await adapter.requestDevice();
  } catch (e) {
    throw new Error(`wgpuXr requestDevice threw: ${(e && e.message) || e} (fail closed)`);
  }
  if (!device) throw new Error('wgpuXr requestDevice returned null (fail closed)');
  if (typeof device.importExternalTexture !== 'function') {
    try { device.destroy(); } catch { /* noop */ }
    throw new Error('wgpuXr unavailable: device.importExternalTexture missing (fail closed)');
  }
  let binding = null;
  try {
    binding = new XRGPUBinding(session, device);
  } catch (e) {
    throw new Error(`wgpuXr new XRGPUBinding threw: ${(e && e.message) || e} (fail closed)`);
  }
  let colorFormat = null;
  try {
    colorFormat = binding.getPreferredColorFormat();
  } catch (e) {
    throw new Error(`wgpuXr getPreferredColorFormat threw: ${(e && e.message) || e} (fail closed)`);
  }
  if (!colorFormat || !WGPU_LIVE_ALLOW_FORMATS.has(colorFormat)) {
    throw new Error(`wgpuXr preferred colorFormat unexpected: ${colorFormat} (fail closed)`);
  }
  let layer = null;
  try {
    layer = binding.createProjectionLayer({ colorFormat });
  } catch (e) {
    throw new Error(`wgpuXr createProjectionLayer threw: ${(e && e.message) || e} (fail closed)`);
  }
  try {
    session.updateRenderState({ layers: [layer] });
  } catch (e) {
    throw new Error(`wgpuXr updateRenderState(layers) threw: ${(e && e.message) || e} (fail closed)`);
  }
  try {
    viewer.wgpuXrLive = new WgpuXrLive({ device, binding, layer, colorFormat });
    viewer.wgpuXrLive.ensurePipeline();
  } catch (e) {
    try { viewer.wgpuXrLive?.destroy(); } catch { /* noop */ }
    viewer.wgpuXrLive = null;
    throw new Error(`wgpuXr live setup threw: ${(e && e.message) || e} (fail closed)`);
  }
  viewer.wgpuXrReady = true;
  viewer.wgpuXrUnsupportedReason = null;
  let first = true;
  const tick = (t, frame) => {
    if (!viewer.running || gen !== viewer.gen) return;
    try { onWgpuXrFrame(viewer, t, frame); } catch (e) { viewer.noteDrawError(e); }
    if (first) {
      first = false;
      try { session.updateTargetFrameRate?.(90); } catch { /* native 90 best-effort */ }
    }
    session.requestAnimationFrame(tick);
  };
  session.requestAnimationFrame(tick);
}

// Per-frame handler for the WebGPU arm: SAME-clock sample, SAME WIRE-order
// uplink (Z-row-converted), latest-only send, then STOCK drawTrackedPair
// (which owns queue promotion, age expiry, exact match, live/coverage
// receipts, counters, close/retain). No duplicated presenter.
export function onWgpuXrFrame(viewer, t, frame) {
  const sampleMs = performance.now();
  viewer.xrFrames++;
  viewer.rafTimes.push(t);
  if (viewer.rafTimes.length > 16384) viewer.rafTimes.splice(0, viewer.rafTimes.length - 16384);
  let views = null;
  try {
    const pose = frame.getViewerPose(viewer.xrRefSpace);
    views = pose ? pose.views : null;
  } catch (e) { viewer.noteDrawError(e); return; }
  if (!views || views.length < 2) return;
  const live = viewer.wgpuXrLive;
  if (!live) { viewer.noteDrawError(new Error('wgpuXr live not ready')); return; }
  let convL = null, convR = null;
  try {
    convL = convertWgpuProjToGl(views[0].projectionMatrix);
    convR = convertWgpuProjToGl(views[1].projectionMatrix);
  } catch (e) { viewer.noteDrawError(e); return; }
  const m = new Float32Array(64);
  m.set(views[0].transform.matrix, 0); m.set(convL, 16);
  m.set(views[1].transform.matrix, 32); m.set(convR, 48);
  viewer.poseMats = m;
  viewer.sampleAndSendPose(sampleMs, m);
  // Stock owns ALL match/queue/age/live/coverage/counter paths; the splice
  // inside drawTrackedPair routes the validated Hs to the GPU sink.
  viewer.drawTrackedPair(views);
}

// Stock-splice hooks (called ONLY from inside stock drawTrackedPair when
// this.wgpuXr is true, AFTER stock H validation, BEFORE any success claim).
// Real XRView identity passes straight through to the binding. One sink
// submission (WgpuXrLive.submit) serves both fresh and held.
export function wgpuXrSubmitFresh(viewer, fresh, Hs, views) {
  const live = viewer.wgpuXrLive;
  if (!live) throw new Error('wgpuXr live not ready (fresh)');
  return live.submit({
    views,
    fresh: { L: fresh.L, R: fresh.R, poseSeq: fresh.poseSeq, epoch: fresh.epoch, H: Hs },
    epoch: fresh.epoch,
  });
}

export function wgpuXrSubmitHeld(viewer, Hs, views) {
  const live = viewer.wgpuXrLive;
  if (!live) throw new Error('wgpuXr live not ready (held)');
  const epoch = viewer.wgpuXrEpoch ?? viewer.cachedPair?.epoch ?? 0;
  return live.submit({ views, fresh: null, heldH: Hs, epoch });
}

// Ownership transfer after successful fresh GPU submit (stock close replaced
// ONLY on this path). Failures never reach here: stock catch closes exactly
// once and keeps the cache.
export function wgpuXrRetainFresh(viewer, fresh) {
  const live = viewer.wgpuXrLive;
  if (!live) throw new Error('wgpuXr live not ready (retain)');
  live.retain({ L: fresh.L, R: fresh.R, poseSeq: fresh.poseSeq, epoch: fresh.epoch });
  viewer.wgpuXrEpoch = fresh.epoch;
  try {
    viewer.wgpuXrViewportDims = live.metrics().lastViewports;
  } catch { /* census only */ }
}

export function stopWgpuXr(viewer) {
  if (viewer.wgpuXrLive) {
    try { viewer.wgpuXrLive.destroy(); } catch { /* noop */ }
    viewer.wgpuXrLive = null;
  }
  viewer.wgpuXrReady = false;
}

export function wgpuXrMetricsSummary(viewer) {
  const live = viewer.wgpuXrLive ? viewer.wgpuXrLive.metrics() : null;
  return {
    wgpuXr: !!viewer.wgpuXr,
    wgpuXrReady: !!viewer.wgpuXrReady,
    wgpuXrUnsupportedReason: viewer.wgpuXrUnsupportedReason,
    wgpuXrAdapter: viewer.wgpuXrAdapterLabel || '',
    wgpuXrLive: live,
    wgpuXrViewports: viewer.wgpuXrViewportDims,
    wgpuXrGlParityNote: viewer.wgpuXr ? WGPU_XR_GL_PARITY_NOTE : '',
  };
}
