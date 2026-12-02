// quality-driver.js — static source-pixel quality arm (visual-lab/ only).
// Injected once via CDP Runtime.evaluate by quality-shot.mjs, then driven
// synchronously. STATIC ARM ONLY: never used in any pacing/encode loop.
//
// What it does (one call):
//   1. Awaits window.lane72bWard.ready (pinned startup already done by ward.mjs,
//      including the one live wall-clock warmup draw + A2C bind).
//   2. Dynamic-imports the sealed setPreviewTime from /aisha-scene.mjs (same
//      module instance the page uses, so the shared manualTime applies).
//   3. Resync draw at bodyTime=0: the page warmup leaves the four-actor clone
//      handle at a wall-clock-dependent lastSecondActorTime; one draw at 0
//      advances clones by max(0, 0 - t) = 0 and pins lastSecondActorTime = 0.
//      The next draw at fixed T then advances clones by EXACTLY T from their
//      sealed appliedPhase — deterministic regardless of page-load timing.
//      (Source actor is absolute: mixer.setTime(t % clip) every draw.)
//   4. setPreviewTime(bodyTime, speechTime) + WARM warm draws at the SAME fixed
//      per-eye matrices. The sealed shadow path only refreshes when
//      frames % shadowStride === 0 (stride 2 live); WARM=6 covers 3 full
//      stride cycles so the captured shadow map is from the fixed pose.
//   5. Captures ACTUAL canvas pixels via toDataURL (backing store is exact
//      2*eyeW x eyeH; sealed preserveDrawingBuffer:true so the read is valid
//      outside the draw task) and stores the data URL for chunked CDP fetch.
//   6. Returns preflight metadata (receipt echoes, GL read-only getters, shot
//      params). No pixels flow anywhere except the returned data URL.
//
// Fixed-frame rule: the sealed path always stamps an 8px marker-bits strip
// (frame-derived) at the top of each eye even with drawSourceMarkers:false, so
// the shot frame MUST be identical across A/B arms. The runner fixes one
// frame per pose id; resync uses a distinct reserved frame (never captured).
//
// Known nondeterminism (measured, not wished away): viewerGaze.update() takes
// wall-clock `now`. The runner does NOT touch gaze; repeat-baseline stability
// (same arm shot twice) quantifies the floor. Gate bit-exact only if the
// repeat itself is bit-exact; otherwise report variant deltas vs the floor.
window.__wardQuality = (() => {
  const RESYNC_FRAME = 4000000001; // reserved, never captured
  let png = null;

  function f32(a) { return new Float32Array(a); }
  function finite16(a) {
    return Array.isArray(a) && a.length === 16 && a.every((v) => Number.isFinite(v));
  }
  // Column-major C2W x local-Y rot(yawDeg). Same math as the live driver.
  function applyLocalYaw(c2w, yawDeg) {
    const r = yawDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const R = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
    const o = new Float32Array(16);
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        let v = 0;
        for (let k = 0; k < 4; k++) v += c2w[k * 4 + row] * R[col * 4 + k];
        o[col * 4 + row] = v;
      }
    }
    return o;
  }

  async function shoot(opts) {
    opts = opts || {};
    const bodyTime = opts.bodyTime, speechTime = opts.speechTime;
    const yawDeg = opts.yawDeg || 0;
    const warmDraws = opts.warmDraws | 0;
    const frame = opts.frame | 0;
    if (!Number.isFinite(bodyTime) || bodyTime < 0) throw new Error('bodyTime must be finite >= 0');
    if (!Number.isFinite(speechTime) || speechTime < 0) throw new Error('speechTime must be finite >= 0');
    if (!(warmDraws >= 2)) throw new Error('warmDraws must be >= 2 (cover a shadow-stride cycle)');
    if (!(frame >= 1 && frame <= 0xffffffff) || frame === RESYNC_FRAME) {
      throw new Error('frame must be uint32 >= 1 and != resync frame');
    }

    const stage = await window.lane72bWard.ready;
    const canvas = document.getElementById('view');
    if (!canvas) throw new Error('no #view canvas');

    const sceneMod = await import(new URL('/aisha-scene.mjs', window.location.href).href);
    if (typeof sceneMod.setPreviewTime !== 'function') {
      throw new Error('sealed scene exposes no setPreviewTime (anchor drift)');
    }
    const protoMod = await import(new URL('/aisha-protocol.mjs', window.location.href).href);
    if (typeof protoMod.demoPose !== 'function') {
      throw new Error('sealed protocol exposes no demoPose (anchor drift)');
    }
    const THREE = await import('three');

    // Fixed per-eye inputs: sealed demoPose is deterministic for the raster
    // (derives from sealed SETTINGS only). demoPose carries world-to-view
    // `inverse`; the page render() wants camera-to-world, so invert once.
    // Optional explicit live matrices (coordinator-stamped Q72P) override.
    let projL, projR, c2wL, c2wR;
    if (opts.views) {
      const vs = opts.views;
      if (!Array.isArray(vs) || vs.length !== 2) throw new Error('views must be [left, right]');
      const byEye = new Map(vs.map((v) => [v && v.eye, v]));
      const L = byEye.get('left'), R = byEye.get('right');
      if (!L || !R) throw new Error('views must hold exactly one left and one right eye');
      if (!finite16(L.viewMatrix) || !finite16(L.projectionMatrix) ||
          !finite16(R.viewMatrix) || !finite16(R.projectionMatrix)) {
        throw new Error('explicit views must be finite 16-arrays (WebXR column-major)');
      }
      // Explicit views are already camera-to-world; still apply the fixed yaw
      // so pose ids stay comparable (yaw 0 = verbatim).
      projL = f32(L.projectionMatrix); projR = f32(R.projectionMatrix);
      const c2w = (m) => applyLocalYaw(f32(m), yawDeg);
      c2wL = c2w(L.viewMatrix);
      c2wR = c2w(R.viewMatrix);
    } else {
      const demo = protoMod.demoPose();
      if (!demo || !Array.isArray(demo.views) || demo.views.length !== 2) {
        throw new Error('demoPose shape drift');
      }
      const byEye = new Map(demo.views.map((v) => [v && v.eye, v]));
      const L = byEye.get('left') || byEye.get(0), R = byEye.get('right') || byEye.get(1);
      const pick = (v) => {
        const seq = [v, v && v.view].filter(Boolean);
        for (const cand of seq) {
          if (cand && finite16(cand.projection) && finite16(cand.inverse)) return cand;
        }
        // flat {eye, projection, inverse} row form
        if (v && finite16(v.projection) && finite16(v.inverse)) return v;
        return null;
      };
      const pL = pick(L), pR = pick(R);
      if (!pL || !pR) throw new Error('demoPose views carry no {projection, inverse}');
      projL = f32(pL.projection); projR = f32(pR.projection);
      const inv = (arr) => {
        const m = new THREE.Matrix4().fromArray(f32(arr));
        m.invert();
        return new Float32Array(m.toArray());
      };
      c2wL = applyLocalYaw(inv(pL.inverse), yawDeg);
      c2wR = applyLocalYaw(inv(pR.inverse), yawDeg);
    }
    const views = [
      { eye: 'left', viewMatrix: Array.from(c2wL), projectionMatrix: Array.from(projL) },
      { eye: 'right', viewMatrix: Array.from(c2wR), projectionMatrix: Array.from(projR) },
    ];

    // Resync: pin clone-handle time to exactly 0 (delta-0 draw).
    sceneMod.setPreviewTime(0, 0);
    window.lane72bWard.render({ views: views, frame: RESYNC_FRAME });
    // Fixed-time warm draws at the identical pose (shadow-stride converge +
    // clone freeze: after the first fixed draw the clone delta is exactly 0).
    sceneMod.setPreviewTime(bodyTime, speechTime);
    let ret = null;
    for (let i = 0; i < warmDraws; i++) {
      ret = window.lane72bWard.render({ views: views, frame: frame });
    }
    if (!ret || ret.frame !== frame) throw new Error('render return mismatch');

    png = canvas.toDataURL('image/png');
    if (typeof png !== 'string' || png.indexOf('data:image/png;base64,') !== 0) {
      throw new Error('toDataURL did not produce a PNG data URL');
    }

    // Read-only preflight getters (no draws/clears/state changes).
    let defaultSamples = null, defaultAntialias = null;
    try {
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (gl) {
        try { defaultSamples = gl.getParameter(gl.SAMPLES) | 0; } catch { /* leave null */ }
        try {
          const attrs = gl.getContextAttributes ? gl.getContextAttributes() : null;
          defaultAntialias = attrs ? (attrs.antialias === true) : null;
        } catch { /* leave null */ }
      }
    } catch { /* leave null */ }

    const meta = {
      scope: 'ward-static-quality',
      bodyTimeSeconds: bodyTime,
      speechTimeSeconds: speechTime,
      yawDeg: yawDeg,
      frame: frame,
      resyncFrame: RESYNC_FRAME,
      warmDraws: warmDraws,
      explicitViews: !!opts.views,
      canvas: [canvas.width | 0, canvas.height | 0],
      pngBytes: png.length,
      raster: stage.raster || null,
      eye: stage.eye || stage.eyes || null,
      actorSha256: (stage.sealed && stage.sealed.actorSha256) || null,
      actualSamples: (stage.sealed && stage.sealed.sourceAA && stage.sealed.sourceAA.actualSamples) ?? null,
      requestedSamples: (stage.sealed && stage.sealed.sourceAA && stage.sealed.sourceAA.requested) ?? null,
      shadow: (stage.sealed && stage.sealed.shadow) || null,
      detailProfile: (stage.sealed && stage.sealed.detailProfile) || null,
      fourActor: stage.fourActor || null,
      resolveNoAA: stage.resolveNoAA || null,
      defaultAntialias: defaultAntialias,
      defaultSamples: defaultSamples,
      renderReturn: { frame: ret.frame, raster: ret.raster, eye: ret.eye },
    };
    return { ok: true, meta: meta };
  }

  function chunk(i, n) {
    if (typeof png !== 'string') throw new Error('no capture yet (call shoot first)');
    i = i | 0; n = n | 0;
    if (i < 0 || n <= 0) throw new Error('bad chunk range');
    return png.slice(i, i + n);
  }
  function pngLen() {
    if (typeof png !== 'string') throw new Error('no capture yet (call shoot first)');
    return png.length;
  }

  return { shoot: shoot, chunk: chunk, pngLen: pngLen };
})();
