// q72-wgpu-xr-probe.mjs — ARTIFACT 1 (GATE-satisfying).
// Executable plain immersive capability + two-texture projection rig with
// bounded diagnostic. NO media flow assumptions: no WebTransport, no
// WebCodecs, no VideoFrame, no stored-video upload, no WebGL.
//
// What it proves on the physical Quest Browser (Browser 156+ claims
// "Support for WebGPU in WebXR" — probe, don't assume):
//   1. navigator.xr + navigator.gpu both present.
//   2. immersive-vr session with REAL requiredFeature 'webgpu', requested
//      synchronously inside the user's gesture (activation-safe).
//   3. adapter = requestAdapter({ xrCompatible: true }) (non-null).
//   4. device = requestDevice(); device.importExternalTexture is a function.
//   5. XRGPUBinding(session, device) constructs (InvalidState otherwise).
//   6. colorFormat = binding.getPreferredColorFormat() (robust, recorded;
//      allow-listed, never hard-coded blind).
//   7. projectionLayer = binding.createProjectionLayer({ colorFormat }).
//      No depthStencilFormat here: the capability rig must not imply it
//      populates representative depth (explainer: depth implies a
//      compositor-usable scene-depth claim).
//   8. On the first tracked XRFrame: TWO actual current GPU subimages via
//      binding.getViewSubImage(layer, view) on the REAL XRView objects,
//      verified by official shape + distinct eye orientation (see math).
//   9. ONE ordered GPU submission: a single command encoder, one clear-only
//      render pass per eye with setViewport(vp.x,vp.y,vp.width,vp.height,0,1),
//      then ONE queue.submit. No readback, no copy, no fence wait.
//  10. Bounded diagnostic returned (no per-frame logging).
//
// Failure policy: fail CLOSED with an explicit reason string. Never falls
// back to WebGL, never claims "no-XR support equals XR" — without a real
// immersive session the result is { supported:false, reason } and the
// original WebGL path stays the exact default.
//
// Node-safe: no top-level browser access; every navigator/XR/GPU use is
// inside exported functions and guarded, so `node --check` passes.

import { gateTwoEyes } from './q72-wgpu-xr-math.mjs';

export const WGPU_XR_ALLOW_FORMATS = new Set([
  'rgba8unorm', 'rgba8unorm-srgb', 'bgra8unorm', 'bgra8unorm-srgb',
]);

// Synchronously request the immersive session in the click handler BEFORE
// any await (user activation). Returns the promise; the probe awaits it
// later. Mirrors requestImmersiveSessionNow() in q72-viewer.mjs but with
// the REAL 'webgpu' requiredFeature on this arm (WebGL arm keeps 'layers').
export function requestImmersiveWgpuSessionNow() {
  if (typeof navigator === 'undefined' || !navigator.xr) throw new Error('no navigator.xr');
  return navigator.xr.requestSession('immersive-vr', {
    requiredFeatures: ['webgpu'],
    optionalFeatures: ['local-floor'],
  });
}

export class WgpuXrCapabilityProbe {
  constructor() {
    this.adapterRequests = 0;
    this.bindingCreates = 0;
    this.perEyeSubimages = [0, 0]; // verified subimage queries per eye
    this.submitted = 0;            // ordered GPU submissions (capability clear-only)
    this.syncErrors = 0;
    this.asyncErrors = 0;          // uncapturederror + device.lost census
    this.asyncErrorFirst = null;
    this.outputColorFormat = null;
    this.outputSrgb = null;        // semantics: format string contains 'srgb'
    this.holdReason = null;        // explicit hold (graphical fallback cleared ONLY with reason)
    this.destroyed = false;
    this.device = null;
    this.binding = null;
    this.layer = null;
    this.session = null;
  }
  noteAsync(e) {
    this.asyncErrors++;
    if (!this.asyncErrorFirst) this.asyncErrorFirst = String((e && e.message) || e);
  }
  async run({ sessionPromise = null, refSpaceType = 'local-floor' } = {}) {
    // Returns { supported:true, diagnostic } or { supported:false, reason, metrics }.
    // sessionPromise: the gesture-time promise from requestImmersiveWgpuSessionNow().
    // If null, this function requests inline (caller must still be in a gesture).
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    try {
      if (typeof navigator === 'undefined') return this.fail('no navigator (non-browser probe host)');
      if (!navigator.xr) return this.fail('navigator.xr missing');
      if (!navigator.gpu) return this.fail('navigator.gpu missing (WebGPU unavailable)');
      if (typeof XRGPUBinding === 'undefined') return this.fail('XRGPUBinding missing (Browser lacks WebGPU-in-WebXR)');
      let session = null;
      try {
        session = sessionPromise ?? requestImmersiveWgpuSessionNow();
        if (session && typeof session.then === 'function') session = await session;
      } catch (e) {
        return this.fail(`immersive-vr(webgpu) request rejected: ${(e && e.message) || e}`);
      }
      this.session = session;
      let adapter = null;
      try {
        this.adapterRequests++;
        adapter = await navigator.gpu.requestAdapter({ xrCompatible: true });
      } catch (e) {
        return this.fail(`requestAdapter({xrCompatible:true}) threw: ${(e && e.message) || e}`);
      }
      if (!adapter) return this.fail('requestAdapter({xrCompatible:true}) returned null');
      let adapterLabel = '';
      try {
        const i = adapter.info || {};
        adapterLabel = [i.vendor, i.architecture, i.device, i.description].filter((s) => s).join(' | ');
      } catch { adapterLabel = 'adapter.info unreadable'; }
      let device = null;
      try {
        device = await adapter.requestDevice();
      } catch (e) {
        return this.fail(`requestDevice threw: ${(e && e.message) || e}`);
      }
      if (!device) return this.fail('requestDevice returned null');
      if (typeof device.importExternalTexture !== 'function') {
        try { device.destroy(); } catch { /* noop */ }
        return this.fail('device.importExternalTexture missing (WebCodecs-GPU path impossible)');
      }
      this.device = device;
      try {
        device.addEventListener?.('uncapturederror', (ev) => this.noteAsync(ev?.error));
      } catch { /* census only */ }
      try {
        device.lost?.then?.(
          (info) => this.noteAsync(new Error(`device.lost: ${(info && info.reason) || 'lost'}`)),
          () => this.noteAsync(new Error('device.lost rejected')),
        );
      } catch { /* census only */ }
      let binding = null;
      try {
        this.bindingCreates++;
        binding = new XRGPUBinding(session, device); // throws InvalidState on webgl-session / non-xr adapter
      } catch (e) {
        return this.fail(`new XRGPUBinding threw (InvalidState?): ${(e && e.message) || e}`);
      }
      this.binding = binding;
      let colorFormat = null;
      try {
        colorFormat = binding.getPreferredColorFormat();
      } catch (e) {
        return this.fail(`getPreferredColorFormat threw: ${(e && e.message) || e}`);
      }
      if (!colorFormat || !WGPU_XR_ALLOW_FORMATS.has(colorFormat)) {
        return this.fail(`preferred colorFormat unexpected: ${colorFormat}`);
      }
      this.outputColorFormat = colorFormat;
      this.outputSrgb = colorFormat.includes('srgb');
      let layer = null;
      try {
        layer = binding.createProjectionLayer({ colorFormat }); // no depth: capability rig makes no depth claim
      } catch (e) {
        return this.fail(`createProjectionLayer threw: ${(e && e.message) || e}`);
      }
      this.layer = layer;
      let refSpace = null;
      try {
        refSpace = await session.requestReferenceSpace(refSpaceType);
      } catch {
        try { refSpace = await session.requestReferenceSpace('viewer'); }
        catch (e) { return this.fail(`no usable reference space: ${(e && e.message) || e}`); }
      }
      try { session.updateRenderState({ layers: [layer] }); }
      catch (e) { return this.fail(`updateRenderState(layers) threw: ${(e && e.message) || e}`); }
      // Wait for the first tracked frame with 2 real views; bounded (10 s).
      const first = await this.waitFirstTwoViewFrame(session, refSpace, 10000);
      if (!first.ok) return this.fail(first.reason);
      // Verify official subimage shape + distinct orientation on CURRENT views.
      let subs = null;
      try {
        subs = first.views.map((v) => binding.getViewSubImage(layer, v));
      } catch (e) {
        return this.fail(`getViewSubImage threw: ${(e && e.message) || e}`);
      }
      const gate = gateTwoEyes(first.views, subs);
      if (!gate.ok) return this.fail(`two-eye gate refused: ${gate.reason}`);
      this.perEyeSubimages = [1, 1];
      // ONE ordered submission: single encoder, clear-only pass per eye.
      try {
        const enc = device.createCommandEncoder();
        for (let eye = 0; eye < 2; eye++) {
          const sub = subs[eye];
          const view = sub.colorTexture.createView(sub.getViewDescriptor());
          const pass = enc.beginRenderPass({
            colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.05, g: 0.05, b: 0.05, a: 1 } }],
          });
          const vp = sub.viewport;
          try { pass.setViewport(vp.x, vp.y, vp.width, vp.height, 0, 1); } catch (e) {
            try { pass.end(); } catch { /* noop */ }
            throw new Error(`setViewport eye${eye} threw: ${(e && e.message) || e}`);
          }
          pass.end();
        }
        device.queue.submit([enc.finish()]);
        this.submitted++;
      } catch (e) {
        this.syncErrors++;
        return this.fail(`ordered submit threw: ${(e && e.message) || e}`);
      }
      const ms = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0;
      try { await session.end(); } catch { /* noop */ }
      return {
        supported: true,
        diagnostic: {
          adapterLabel: adapterLabel || 'webgpu-adapter',
          outputColorFormat: colorFormat,
          outputSrgb: this.outputSrgb,
          eyeOrder: first.views.map((v) => v.eye),
          viewportL: { ...subs[0].viewport },
          viewportR: { ...subs[1].viewport },
          orientationEvidence: { descDistinct: gate.descDistinct, vpDistinct: gate.vpDistinct, projXDistinct: gate.projXDistinct },
          submitted: this.submitted,
          capabilityMs: Math.round(ms * 10) / 10,
          asyncErrors: this.asyncErrors,
          asyncErrorFirst: this.asyncErrorFirst,
        },
        metrics: this.metrics(),
      };
    } catch (e) {
      this.syncErrors++;
      return this.fail(`${(e && e.message) || e}`);
    }
  }
  waitFirstTwoViewFrame(session, refSpace, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const to = setTimeout(() => {
        if (!done) { done = true; resolve({ ok: false, reason: `no two-view tracked frame within ${timeoutMs}ms` }); }
      }, timeoutMs);
      const onFrame = (t, frame) => {
        if (done) return;
        try {
          const pose = frame.getViewerPose(refSpace);
          const views = pose ? pose.views : null;
          if (views && views.length >= 2) {
            done = true;
            clearTimeout(to);
            resolve({ ok: true, views: [views[0], views[1]], frame });
            return;
          }
        } catch { /* untracked frame: keep waiting */ }
        if (!done) session.requestAnimationFrame(onFrame);
      };
      try { session.requestAnimationFrame(onFrame); }
      catch (e) { if (!done) { done = true; clearTimeout(to); resolve({ ok: false, reason: `requestAnimationFrame threw: ${(e && e.message) || e}` }); } }
    });
  }
  fail(reason) {
    this.syncErrors++;
    this.holdReason = reason; // explicit hold with reason; fallback cleared ONLY here
    return { supported: false, reason, holdReason: reason, metrics: this.metrics() };
  }
  metrics() {
    return {
      adapterRequests: this.adapterRequests,
      bindingCreates: this.bindingCreates,
      perEyeSubimages: [...this.perEyeSubimages],
      submitted: this.submitted,
      syncErrors: this.syncErrors,
      asyncErrors: this.asyncErrors,
      asyncErrorFirst: this.asyncErrorFirst,
      outputColorFormat: this.outputColorFormat,
      outputSrgb: this.outputSrgb,
      holdReason: this.holdReason,
    };
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    try { this.device?.destroy(); } catch { /* noop */ }
    this.device = null; this.binding = null; this.layer = null; this.session = null;
  }
}
