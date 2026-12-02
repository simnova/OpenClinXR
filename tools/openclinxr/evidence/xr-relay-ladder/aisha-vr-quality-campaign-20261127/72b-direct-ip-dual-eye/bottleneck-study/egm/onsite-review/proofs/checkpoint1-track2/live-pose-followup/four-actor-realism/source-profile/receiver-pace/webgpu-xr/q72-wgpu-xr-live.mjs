// q72-wgpu-xr-live.mjs — ARTIFACT 2 (optional exact live adapter).
// Opt-in/private immersive WebGPU receiver: XRGPUBinding projection +
// WebCodecs GPUExternalTexture per eye on the physical Quest Browser.
// CPU-prepared here; device execution belongs to the coordinator's private
// runner (see RUNNER-RECIPE.txt). Original WebGL quality renderer untouched.
//
// Contract (from brief):
//   - gesture-time requiredFeature 'webgpu', adapter xrCompatible:true,
//     XRGPUBinding + TWO actual current GPU subimages (official shape),
//     GPUExternalTexture per eye, NO WebGL / stored-video upload on this arm.
//   - robust format/color: preferred colorFormat via binding, allow-listed,
//     recorded (incl. sRGB semantics); fragment samples texture_external
//     with textureSampleBaseClampToEdge, no output-transfer override.
//   - WIRE/matcher/age/five-phase pose binding preserved: caller converts
//     the CURRENT XRView.projectionMatrix (wgpu [0,1]) to GL ([-1,1]) via
//     convertWgpuProjToGl() for the source uplink AND for the exact
//     geometry compare / homography (existing reproject math, x/y rows
//     untouched). Real XRView objects stay the subimage query keys.
//   - two-eye validity gates + ONE ordered GPU submission per RAF.
//   - held last-valid VideoFrames bounded to TWO EXTRA frames (one L+R
//     pair) until replacement/stop; stale diff epoch drops the hold.
//     Held redraw issues the SAME paired actual render passes as fresh
//     (current views, caller H, fresh per-submit imports, ONE submit) —
//     an opaque XR subimage is never presumed refreshed, so the old
//     count-without-submit path is removed (see BLOCKER fix 2026-12-02).
//   - holding is test-only until latency/error/fidelity is measured.
//   - original quality renderer + known 4x baseline kept; NO raw readback
//     in measurement (no copyTextureToBuffer, no readback, no fence wait).
//   - counters: adapter/binding, per-eye transforms, submitted/fresh/
//     hybrid-held, sync + async errors, output sRGB semantics.
//   - user's graphical fallback cleared ONLY on explicit hold with reason.
//
// Frame ownership: the caller owns both live VideoFrames; this module
// never closes them. importExternalTexture + draws complete before return
// (same JS task, both frames live). GPUExternalTexture objects are NEVER
// cached across frames (spec: short-lived, per-import) — fresh import per
// eye per submit. Held VideoFrames are likewise never closed here: the
// viewer transfers the just-consumed fresh pair into the hold (retain)
// INSTEAD of closing it, so each held redraw imports the two retained
// frames anew; BoundedHold closes a superseded pair exactly once on
// replace, and clears (closes) on epoch-mismatch/stop/destroy.
//
// Node-safe: no top-level browser access; GPU/XR objects are injected,
// so `node --check` and CPU tests pass without hardware.

import { gateTwoEyes, convertWgpuProjToGl, BoundedHold } from './q72-wgpu-xr-math.mjs';

export const WGPU_LIVE_ALLOW_FORMATS = new Set([
  'rgba8unorm', 'rgba8unorm-srgb', 'bgra8unorm', 'bgra8unorm-srgb',
]);

// Fullscreen-triangle vertex: NDC position -> UV with Y-flip (matches
// q72-webgpu.mjs / live-probe convention; color fidelity not gated here).
export const WGSL_VERT = /* wgsl */ `
struct VSOut { @builtin(position) pos : vec4f, @location(0) uv : vec2f };
@vertex fn vs(@location(0) p : vec2f) -> VSOut {
  var o : VSOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return o;
}`;

// Reprojection fragment: H warps display NDC -> capture UV (same H math as
// the WebGL path — H is computed in GL convention after canonical Z-row
// conversion, x/y rows untouched). texture_external sampled clamped.
export const WGSL_FRAG = /* wgsl */ `
@group(0) @binding(0) var extTex : texture_external;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var<uniform> H : mat3x3f;
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let ndc = uv * 2.0 - 1.0;
  let c = H * vec3f(ndc, 1.0);
  if (!(c.z > 0.0)) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let capUV = c.xy / c.z * 0.5 + 0.5;
  if (capUV.x < 0.0 || capUV.x > 1.0 || capUV.y < 0.0 || capUV.y > 1.0) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  return textureSampleBaseClampToEdge(extTex, samp, capUV);
}`;

export class WgpuXrLive {
  constructor({ device, binding, layer, colorFormat } = {}) {
    if (!device) throw new Error('WgpuXrLive: GPUDevice required (injected)');
    if (!binding) throw new Error('WgpuXrLive: XRGPUBinding required (injected)');
    if (!layer) throw new Error('WgpuXrLive: projection layer required (injected)');
    if (!colorFormat || !WGPU_LIVE_ALLOW_FORMATS.has(colorFormat)) {
      throw new Error(`WgpuXrLive: allow-listed colorFormat required, got ${colorFormat}`);
    }
    this.device = device;
    this.binding = binding;
    this.layer = layer;
    this.colorFormat = colorFormat;
    this.outputSrgb = colorFormat.includes('srgb');
    // Counters (brief-ordered).
    this.adapterRequests = 1; // adapter already acquired by capability/session setup
    this.bindingCreates = 1;  // binding already created
    this.perEyeTransforms = [0, 0]; // verified per-eye view transforms per submit
    this.submitted = 0;       // ONE ordered submission per RAF (both eyes)
    this.twoEyeSubmits = 0;   // runtime marker: successful two-eye submits (fresh+held)
    this.lastTwoEyeAtMs = null; // wall time of last successful two-eye submit
    this.freshSubmits = 0;    // submits from a new live pair identity
    this.hybridHeld = 0;      // submits re-drawing held (GPU-resident) pixels
    this.syncErrors = 0;
    this.asyncErrors = 0;
    this.asyncErrorFirst = null;
    this.holdReason = null;
    this.hold = new BoundedHold();
    this.lastPoseSeq = -1;
    this.lastEpoch = 0;
    this.pipeline = null;
    this.bindLayout = null;
    this.sampler = null;
    this.vbo = null;
    this.ready = false;
    this.lastViewports = null; // per-eye viewport dims of the last issued submit
    try {
      device.addEventListener?.('uncapturederror', (ev) => {
        this.asyncErrors++;
        if (!this.asyncErrorFirst) this.asyncErrorFirst = String((ev?.error?.message) || ev?.error || 'uncapturederror');
      });
    } catch { /* census only */ }
    try {
      device.lost?.then?.(
        (info) => {
          this.asyncErrors++;
          if (!this.asyncErrorFirst) this.asyncErrorFirst = `device.lost: ${(info && info.reason) || 'lost'}`;
        },
        () => {
          this.asyncErrors++;
          if (!this.asyncErrorFirst) this.asyncErrorFirst = 'device.lost rejected';
        },
      );
    } catch { /* census only */ }
  }
  // One-time pipeline/vbo/sampler build (no per-frame alloc afterwards
  // except small per-eye bind groups + per-frame external textures).
  ensurePipeline() {
    if (this.ready) return;
    const d = this.device;
    const U = globalThis.GPUBufferUsage ?? { VERTEX: 32, COPY_DST: 8, UNIFORM: 64 };
    const mod = d.createShaderModule({ code: WGSL_VERT + WGSL_FRAG });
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
  // Canonical uplink projections for the CURRENT views (wgpu [0,1] -> gl
  // [-1,1] Z-row only; x/y rows bit-identical). Caller packs these into the
  // Q72P pose datagram (WIRE order L c2w, L proj, R c2w, R proj).
  uplinkProjsFor(views) {
    if (!views || views.length !== 2) throw new Error('uplinkProjsFor: 2 current views required');
    return [convertWgpuProjToGl(views[0].projectionMatrix), convertWgpuProjToGl(views[1].projectionMatrix)];
  }
  // Per-RAF live submit. All-or-nothing per eye-pair:
  //   fresh = { L, R, poseSeq, epoch, H: [H_L(9), H_R(9)] } with BOTH live
  //     VideoFrames and precomputed H (GL-convention math) — submitted fresh.
  //   held redraw (fresh null, heldH != null): re-draws the TWO retained
  //     valid held VideoFrames (BoundedHold, epoch-gated) at ARBITRARY
  //     current poses with CALLER-computed current held homographies heldH
  //     [H_L(9), H_R(9)] (same stock GL-convention math + Z-row conversion
  //     as fresh). External textures are imported ANEW per submit per eye
  //     from the retained frames (never cached); same per-eye ownership
  //     (held frames never closed here) and the same ONE ordered
  //     queue.submit identity as fresh. Counted as hybridHeld ONLY after
  //     the actual GPU submission is issued. Stale diff epoch => hold
  //     dropped with reason. An opaque XR subimage is never presumed
  //     refreshed: this path always encodes + issues a real render pass.
  // Returns { kind:'fresh'|'held'|'dropped', reason? }. Never throws to the
  // RAF loop: failures are counted + hold-reasoned (fallback cleared ONLY here).
  submit({ views, fresh = null, heldH = null, epoch = 0 }) {
    const d = this.device;
    if (!this.ready) {
      try { this.ensurePipeline(); }
      catch (e) { return this.holdFail(`pipeline build: ${(e && e.message) || e}`); }
    }
    let subs = null;
    try {
      // Real XRView objects ONLY — never synthetic (caller passes the
      // current frame's views straight through).
      subs = [this.binding.getViewSubImage(this.layer, views[0]), this.binding.getViewSubImage(this.layer, views[1])];
    } catch (e) {
      return this.holdFail(`getViewSubImage threw: ${(e && e.message) || e}`);
    }
    const gate = gateTwoEyes(views, subs);
    if (!gate.ok) return this.holdFail(`two-eye gate: ${gate.reason}`);
    if (fresh) {
      if (!fresh.L || !fresh.R) return this.holdFail('fresh pair missing L/R live frame (both required)');
      if (fresh.L === fresh.R) return this.holdFail('fresh L/R identical object');
      if (!Array.isArray(fresh.H) || fresh.H.length !== 2 || fresh.H[0]?.length !== 9 || fresh.H[1]?.length !== 9) {
        return this.holdFail('fresh H[2x9] homography required');
      }
      for (const H of fresh.H) for (let i = 0; i < 9; i++) if (!Number.isFinite(H[i])) return this.holdFail('fresh H non-finite');
      if (this.lastPoseSeq !== -1 && fresh.poseSeq === this.lastPoseSeq) {
        return this.holdFail(`stale fresh poseSeq ${fresh.poseSeq} (no replay of same identity)`);
      }
      // Fresh import per eye per submit — NEVER cached (spec lifetime).
      let extL = null, extR = null;
      try { extL = d.importExternalTexture({ source: fresh.L }); }
      catch (e) { return this.holdFail(`importExternalTexture(L) threw: ${(e && e.message) || e}`); }
      try { extR = d.importExternalTexture({ source: fresh.R }); }
      catch (e) { return this.holdFail(`importExternalTexture(R) threw: ${(e && e.message) || e}`); }
      try {
        this.issueTwoEye(subs, [extL, extR], fresh.H); // ONE ordered submission
      } catch (e) {
        return this.holdFail(`ordered submit threw: ${(e && e.message) || e}`);
      }
      // Counted ONLY after the actual GPU submission was issued.
      this.perEyeTransforms[0]++;
      this.perEyeTransforms[1]++;
      this.submitted++;
      this.twoEyeSubmits++;
      try { this.lastTwoEyeAtMs = performance.now(); } catch { this.lastTwoEyeAtMs = Date.now(); }
      this.freshSubmits++;
      this.lastPoseSeq = fresh.poseSeq;
      this.lastEpoch = fresh.epoch ?? epoch;
      this.holdReason = null;
      return { kind: 'fresh' };
    }
    // Held redraw path (test-only until latency/error/fidelity measured):
    // requires a valid held pair for THIS epoch; issues the SAME paired
    // actual render passes as fresh (current subimages/viewports, current
    // caller H, fresh per-submit imports, ONE queue.submit).
    const held = this.hold.validFor(epoch || this.lastEpoch);
    if (!held) {
      if ((epoch || this.lastEpoch) && this.hold.held === null && this.lastPoseSeq !== -1) {
        return this.holdFail(`held empty for epoch ${epoch} (fresh required; no stale replay)`);
      }
      return { kind: 'dropped', reason: 'no fresh and no valid hold (nothing submitted)' };
    }
    if (!held.L || !held.R) return this.holdFail('held pair missing L/R retained frame (both required)');
    if (held.L === held.R) return this.holdFail('held L/R identical object');
    if (!Array.isArray(heldH) || heldH.length !== 2 || heldH[0]?.length !== 9 || heldH[1]?.length !== 9) {
      return this.holdFail('held H[2x9] caller homography required (current poses)');
    }
    for (const H of heldH) for (let i = 0; i < 9; i++) if (!Number.isFinite(H[i])) return this.holdFail('held H non-finite');
    // Import the RETAINED frames anew per submit — never a cached texture.
    let hextL = null, hextR = null;
    try { hextL = d.importExternalTexture({ source: held.L }); }
    catch (e) { return this.holdFail(`importExternalTexture(held L) threw: ${(e && e.message) || e}`); }
    try { hextR = d.importExternalTexture({ source: held.R }); }
    catch (e) { return this.holdFail(`importExternalTexture(held R) threw: ${(e && e.message) || e}`); }
    try {
      this.issueTwoEye(subs, [hextL, hextR], heldH); // ONE ordered submission
    } catch (e) {
      return this.holdFail(`held ordered submit threw: ${(e && e.message) || e}`);
    }
    // Counted ONLY after the actual GPU submission was issued.
    this.perEyeTransforms[0]++;
    this.perEyeTransforms[1]++;
    this.submitted++;
    this.twoEyeSubmits++;
    try { this.lastTwoEyeAtMs = performance.now(); } catch { this.lastTwoEyeAtMs = Date.now(); }
    this.hybridHeld++;
    this.lastEpoch = held.epoch;
    this.holdReason = null;
    return { kind: 'held' };
  }
  // Shared paired actual-draw: per-eye bind group + render pass over the
  // CURRENT subimages, then ONE ordered queue.submit. Throws on any failure
  // (caller converts to holdFail). exts[eye] pairs with subs[eye] strictly
  // by eye index — no cross-eye binding.
  issueTwoEye(subs, exts, H) {
    const d = this.device;
    this.writeH(0, H[0]);
    this.writeH(1, H[1]);
    this.lastViewports = subs.map((s) => ({ ...s.viewport }));
    const enc = d.createCommandEncoder();
    for (let eye = 0; eye < 2; eye++) {
      const bind = d.createBindGroup({
        layout: this.bindLayout,
        entries: [
          { binding: 0, resource: exts[eye] },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.hUniforms[eye] } },
        ],
      });
      const sub = subs[eye];
      const viewTex = sub.colorTexture.createView(sub.getViewDescriptor());
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: viewTex, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      const vp = sub.viewport;
      pass.setViewport(vp.x, vp.y, vp.width, vp.height, 0, 1);
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, bind);
      pass.setVertexBuffer(0, this.vbo);
      pass.draw(3);
      pass.end();
    }
    d.queue.submit([enc.finish()]); // ONE ordered submission
  }
  // Offer a consumed fresh pair to the bounded hold (ownership transfer:
  // the viewer does NOT close the pair after a successful fresh submit —
  // the hold keeps both frames live so later held redraws can import them
  // anew per submit. Superseded held frames close exactly once on replace;
  // epoch-mismatch/stop/destroy clears (closes) the hold. Never retains a
  // pair the submit refused (failed/out-of-range fresh is closed by caller).
  retain(pair) {
    try { this.hold.replace(pair); }
    catch (e) { return this.holdFail(`retain threw: ${(e && e.message) || e}`); }
    return { kind: 'retained', heldFrames: this.hold.n };
  }
  holdFail(reason) {
    this.syncErrors++;
    this.holdReason = reason; // explicit hold with reason ONLY
    return { kind: 'dropped', reason };
  }
  writeH(eye, H) {
    // mat3x3f uniform: 3 columns of vec3f padded to 16B.
    const hu = new Float32Array(12);
    hu[0] = H[0]; hu[1] = H[1]; hu[2] = H[2];
    hu[4] = H[3]; hu[5] = H[4]; hu[6] = H[5];
    hu[8] = H[6]; hu[9] = H[7]; hu[10] = H[8]; hu[11] = 1;
    this.device.queue.writeBuffer(this.hUniforms[eye], 0, hu);
  }
  metrics() {
    return {
      adapterRequests: this.adapterRequests,
      bindingCreates: this.bindingCreates,
      perEyeTransforms: [...this.perEyeTransforms],
      submitted: this.submitted,
      twoEyeSubmits: this.twoEyeSubmits, // runtime marker per successful two-eye submit
      lastTwoEyeAtMs: this.lastTwoEyeAtMs,
      freshSubmits: this.freshSubmits,
      hybridHeld: this.hybridHeld,
      heldFrames: this.hold.n,
      lastPoseSeq: this.lastPoseSeq,
      lastEpoch: this.lastEpoch,
      lastViewports: this.lastViewports ? this.lastViewports.map((v) => ({ ...v })) : null,
      syncErrors: this.syncErrors,
      asyncErrors: this.asyncErrors,
      asyncErrorFirst: this.asyncErrorFirst,
      outputColorFormat: this.colorFormat,
      outputSrgb: this.outputSrgb,
      holdReason: this.holdReason,
    };
  }
  destroy() {
    try { this.hold.clear(); } catch { /* noop */ }
    for (const b of this.hUniforms ?? []) { try { b?.destroy(); } catch { /* noop */ } }
    try { this.vbo?.destroy(); } catch { /* noop */ }
    this.vbo = null; this.pipeline = null; this.ready = false;
  }
}
