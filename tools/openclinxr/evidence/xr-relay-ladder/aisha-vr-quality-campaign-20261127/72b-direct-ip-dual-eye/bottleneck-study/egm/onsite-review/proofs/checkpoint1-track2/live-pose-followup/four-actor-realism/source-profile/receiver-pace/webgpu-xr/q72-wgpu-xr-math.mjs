// q72-wgpu-xr-math.mjs — pure CPU helpers for the WebGPU XR receiver arm.
// Node-safe: no DOM, no navigator, no GPU. Runnable under `node --check`
// and the CPU unit tests in this directory.
//
// Background (official, verified 2026-12-02 via raw explainer fetch):
//   https://github.com/immersive-web/webxr-webgpu-binding (explainer.md)
//   - session: requestSession('immersive-vr', { requiredFeatures: ['webgpu'] })
//   - adapter: navigator.gpu.requestAdapter({ xrCompatible: true })
//   - binding: new XRGPUBinding(session, device)
//   - layer:   binding.createProjectionLayer({ colorFormat:
//              binding.getPreferredColorFormat(), ... })
//   - frame:   binding.getViewSubImage(layer, view) -> XRGPUSubImage
//              { colorTexture, depthStencilTexture?, getViewDescriptor(),
//                viewport } — viewport MUST be set via setViewport.
//   - XRView.projectionMatrix on a webgpu session uses clip-z [0,1],
//     NOT WebGL [-1,1].
//
// This module owns the ONE canonical depth-convention bridge so the current
// WIRE / matcher / age / five-phase pose binding (Ward WebGL [-1,1]) is
// preserved untouched:
//
//   uplink:   XRView (wgpu [0,1]) -> convertWgpuProjToGl -> Q72P pose mats
//   compare:  capture proj (gl, from source header) vs converted cur (gl)
//             with the EXISTING homography math — exact geometry compare,
//             never pixel x/y.
//
// Column-major Float32Array(16) throughout (WebXR order).

// GL -> WGPU (for reference / round-trip tests only):
//   row2_w = 0.5 * row2_gl + 0.5 * row3_gl ; row3 unchanged.
// Column-major rows: row2 = idx [2,6,10,14], row3 = idx [3,7,11,15].
export function convertGlProjToWgpu(glProj) {
  if (!(glProj instanceof Float32Array) || glProj.length !== 16) {
    throw new Error('convertGlProjToWgpu: Float32Array(16) required');
  }
  for (let i = 0; i < 16; i++) if (!Number.isFinite(glProj[i])) throw new Error('convertGlProjToWgpu: non-finite input');
  const out = new Float32Array(glProj);
  out[2] = 0.5 * glProj[2] + 0.5 * glProj[3];
  out[6] = 0.5 * glProj[6] + 0.5 * glProj[7];
  out[10] = 0.5 * glProj[10] + 0.5 * glProj[11];
  out[14] = 0.5 * glProj[14] + 0.5 * glProj[15];
  return out;
}

// WGPU -> GL (the canonical uplink direction):
//   row2_gl = 2 * row2_w - row3_w ; row3 unchanged.
export function convertWgpuProjToGl(wgpuProj) {
  if (!(wgpuProj instanceof Float32Array) || wgpuProj.length !== 16) {
    throw new Error('convertWgpuProjToGl: Float32Array(16) required');
  }
  for (let i = 0; i < 16; i++) if (!Number.isFinite(wgpuProj[i])) throw new Error('convertWgpuProjToGl: non-finite input');
  const out = new Float32Array(wgpuProj);
  out[2] = 2 * wgpuProj[2] - wgpuProj[3];
  out[6] = 2 * wgpuProj[6] - wgpuProj[7];
  out[10] = 2 * wgpuProj[10] - wgpuProj[11];
  out[14] = 2 * wgpuProj[14] - wgpuProj[15];
  return out;
}

// Exact geometry compare (NOT x/y pixels): x/y rows (0,1,3) must be
// bit-identical after conversion; only the Z row may differ by convention.
// Returns { xyExact, zRowGl, zRowWgpu } for diagnostics.
export function compareProjGeometry(wgpuProj, glProj) {
  if (!(wgpuProj instanceof Float32Array) || wgpuProj.length !== 16) throw new Error('compareProjGeometry: wgpu Float32Array(16) required');
  if (!(glProj instanceof Float32Array) || glProj.length !== 16) throw new Error('compareProjGeometry: gl Float32Array(16) required');
  const converted = convertWgpuProjToGl(wgpuProj);
  const xyIdx = [0, 1, 4, 5, 8, 9, 12, 13, 3, 7, 11, 15];
  let xyExact = true;
  for (const i of xyIdx) if (converted[i] !== glProj[i]) { xyExact = false; break; }
  return {
    xyExact,
    zRowGl: [glProj[2], glProj[6], glProj[10], glProj[14]],
    zRowConverted: [converted[2], converted[6], converted[10], converted[14]],
  };
}

// Two-eye validity gate for the live arm. Inputs are the CURRENT frame's
// real XRView objects (never stale) plus the two subimages just queried.
// Verifies official shape AND distinct eye orientation beyond plain support:
//   - exactly 2 views, eye labels {left,right} distinct
//   - transform.matrix + projectionMatrix present, finite, length 16
//   - per view: subimage.colorTexture present, getViewDescriptor callable,
//     viewport finite with w,h > 0
//   - orientation distinct: viewport.x differs OR descriptor differs OR
//     projection x-translation element differs (guards against querying the
//     same eye twice / mirrored rig).
export function gateTwoEyes(views, subimages) {
  if (!Array.isArray(views) || views.length !== 2) {
    return { ok: false, reason: `views length ${views?.length} != 2` };
  }
  const eyes = [views[0]?.eye, views[1]?.eye];
  if (!((eyes[0] === 'left' && eyes[1] === 'right') || (eyes[0] === 'right' && eyes[1] === 'left'))) {
    return { ok: false, reason: `eye labels not distinct left/right: ${eyes}` };
  }
  if (!Array.isArray(subimages) || subimages.length !== 2) {
    return { ok: false, reason: 'subimages length != 2 (two actual current GPU subimages required)' };
  }
  for (let e = 0; e < 2; e++) {
    const v = views[e], s = subimages[e];
    if (!v || !(v.transform?.matrix instanceof Float32Array || Array.isArray(v.transform?.matrix))) {
      return { ok: false, reason: `eye${e}: missing transform.matrix` };
    }
    if (!(v.projectionMatrix instanceof Float32Array) || v.projectionMatrix.length !== 16) {
      return { ok: false, reason: `eye${e}: projectionMatrix Float32Array(16) required` };
    }
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(v.transform.matrix[i]) || !Number.isFinite(v.projectionMatrix[i])) {
        return { ok: false, reason: `eye${e}: non-finite view matrix` };
      }
    }
    if (!s || !s.colorTexture) return { ok: false, reason: `eye${e}: missing subimage colorTexture` };
    if (typeof s.getViewDescriptor !== 'function') return { ok: false, reason: `eye${e}: missing getViewDescriptor()` };
    const vp = s.viewport;
    if (!vp || !Number.isFinite(vp.x) || !Number.isFinite(vp.y) || !Number.isFinite(vp.width) || !Number.isFinite(vp.height)) {
      return { ok: false, reason: `eye${e}: bad viewport shape` };
    }
    if (!(vp.width > 0 && vp.height > 0)) return { ok: false, reason: `eye${e}: degenerate viewport` };
  }
  // Distinct-orientation evidence (any one suffices; record which).
  let descA = null, descB = null, descDistinct = false;
  try {
    descA = JSON.stringify(subimages[0].getViewDescriptor());
    descB = JSON.stringify(subimages[1].getViewDescriptor());
    descDistinct = descA !== descB;
  } catch { descDistinct = false; }
  const vpDistinct = subimages[0].viewport.x !== subimages[1].viewport.x ||
    subimages[0].viewport.y !== subimages[1].viewport.y ||
    subimages[0].viewport.width !== subimages[1].viewport.width;
  const projXDistinct = views[0].projectionMatrix[12] !== views[1].projectionMatrix[12];
  if (!(descDistinct || vpDistinct || projXDistinct)) {
    return { ok: false, reason: 'eyes not orientation-distinct (descriptor+viewport+projX all identical)' };
  }
  return { ok: true, descDistinct, vpDistinct, projXDistinct };
}

// Bounded hold for last-valid VideoFrames: the live arm retains at most ONE
// pair (2 frames, L+R) beyond the in-flight fresh pair — i.e. "two extra"
// frames total — closed exactly once on replacement or stop. No stale diff
// epoch: held pair is dropped (closed) if its epoch differs from current.
export class BoundedHold {
  constructor() { this.held = null; } // {L,R,poseSeq,epoch} or null
  get n() { return this.held ? 2 : 0; }
  // Offer the just-consumed fresh pair as the new held pair (caller has
  // already finished its GPU submit; ownership transfers here).
  // NOTE: in the real viewer the fresh pair is closed after submit; the hold
  // keeps JS references ONLY for diagnostics — never re-submits a closed
  // frame. Live re-draw of held pixels uses GPU-resident textures, not the
  // VideoFrame. This class enforces the bound + epoch rule in pure logic.
  replace(pair) {
    this.clear();
    if (!pair) return;
    if (!pair.L || !pair.R) throw new Error('BoundedHold.replace: L+R required');
    if (pair.L === pair.R) throw new Error('BoundedHold.replace: L/R must differ');
    this.held = pair;
  }
  // Valid only if epoch matches current (no stale diff epoch).
  validFor(epoch) {
    if (!this.held) return null;
    if (this.held.epoch !== epoch) { this.clear(); return null; }
    return this.held;
  }
  clear() {
    if (this.held) {
      for (const f of [this.held.L, this.held.R]) {
        try { if (typeof f?.close === 'function') f.close(); } catch { /* noop */ }
      }
    }
    this.held = null;
  }
}
