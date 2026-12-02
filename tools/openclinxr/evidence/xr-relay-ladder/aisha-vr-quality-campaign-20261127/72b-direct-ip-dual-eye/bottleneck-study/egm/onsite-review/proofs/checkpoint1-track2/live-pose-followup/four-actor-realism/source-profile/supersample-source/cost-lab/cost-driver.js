// cost-driver.js — source-only render-cost microbench (cost-lab/ only).
// Injected once via CDP Runtime.evaluate by cost-shot.mjs, then driven by one
// run() call. TIMING ARM ONLY: never used in any pacing/encode loop, never
// captures pixels, never touches any encode pipeline.
//
// What one run() does:
//   1. Awaits window.lane72bWard.ready (pinned startup already done by the
//      staged ward page: four-actor clone hook, 4x bind + A2C, 2048/s2 live
//      shadows, high detail).
//   2. Dynamic-imports sealed setPreviewTime from /aisha-scene.mjs (same
//      module instance the page uses) + demoPose/THREE for fixed matrices.
//   3. Resync draw at (0,0) with a reserved frame (pins clone-handle time to
//      exactly 0, same trick as visual-lab/quality-driver.js), then fixed
//      warm draws at the identical pose (shadow-stride converge + clone
//      freeze; WARM=6 covers 3 full stride-2 cycles). Warm draws untimed.
//   4. Timed loop: N synchronous window.lane72bWard.render() calls at the
//      SAME fixed views + fixed frame, each wrapped in performance.now().
//      No screenshot, no readback, no VideoFrame, no awaits, no timers, no
//      coupled loops inside the timed section. A single draw slower than
//      60 ms counts as starved (reported, never retried: no retry loop).
//   5. Page-local sparse GPU timers (opportunistic only): every gpuEvery-th
//      draw opens an EXT_disjoint_timer_query_webgl2 TIME_ELAPSED query on
//      the page's own canvas context around render(); only COMPLETED
//      (QUERY_RESULT_AVAILABLE) non-disjoint results are ever attached.
//      Disjoint/unsupported leaves CPU wall as the standing signal. No waits.
//   6. Returns meta (actual scene path, viewport/dimensions, sealed receipts,
//      supersample witness when the scene exports one) + summary
//      (renderMs p50/p95/max, starved count, gpuMs p50/p95/max) + bounded
//      raw arrays (draws <= 120).
//
// Source-local cost only. No source->Quest pace claim, ever.
const __wardCostHost = typeof window !== 'undefined' ? window : globalThis;
__wardCostHost.__wardCost = (() => {
  const RESYNC_FRAME = 4000000017; // reserved, never captured/compared
  const STARVE_MS = 60; // single-draw wall above this counts as starved
  const PENDING_CAP = 64;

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

  function quant(a, q) {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
  }
  function summarize(renderMs, gpuMs, starved) {
    const mx = (a) => (a.length ? Math.max.apply(null, a) : null);
    return {
      draws: renderMs.length,
      renderMs: { p50: quant(renderMs, 0.5), p95: quant(renderMs, 0.95), max: mx(renderMs) },
      starvedOver60ms: starved,
      gpuMs: { n: gpuMs.length, p50: quant(gpuMs, 0.5), p95: quant(gpuMs, 0.95), max: mx(gpuMs) },
    };
  }

  async function run(opts) {
    opts = opts || {};
    const bodyTime = opts.bodyTime, speechTime = opts.speechTime;
    const yawDeg = opts.yawDeg || 0;
    const warmDraws = opts.warmDraws | 0;
    const draws = opts.draws | 0;
    const frame = opts.frame | 0;
    const gpuEvery = opts.gpuEvery == null ? 2 : (opts.gpuEvery | 0);
    if (!Number.isFinite(bodyTime) || bodyTime < 0) throw new Error('bodyTime must be finite >= 0');
    if (!Number.isFinite(speechTime) || speechTime < 0) throw new Error('speechTime must be finite >= 0');
    if (!Number.isFinite(yawDeg) || Math.abs(yawDeg) > 15) throw new Error('yawDeg must be finite -15..15');
    if (!(warmDraws >= 2 && warmDraws <= 64)) throw new Error('warmDraws must be integer 2..64');
    if (!(draws >= 1 && draws <= 120)) throw new Error('draws must be integer 1..120 (bounded microbench)');
    if (!(frame >= 1 && frame <= 0xffffffff) || frame === RESYNC_FRAME) {
      throw new Error('frame must be uint32 >= 1 and != resync frame');
    }
    if (!(gpuEvery >= 1 && gpuEvery <= 120)) throw new Error('gpuEvery must be integer 1..120');
    const W = __wardCostHost;
    if (!W.lane72bWard || typeof W.lane72bWard.render !== 'function') {
      throw new Error('lane72bWard render facade missing (page not ready-shaped)');
    }

    const stage = await W.lane72bWard.ready;
    const doc = W.document;
    if (!doc) throw new Error('no document (page context required)');
    const canvas = doc.getElementById('view');
    if (!canvas) throw new Error('no #view canvas');

    const sceneMod = await import(new URL('/aisha-scene.mjs', W.location.href).href);
    if (typeof sceneMod.setPreviewTime !== 'function') {
      throw new Error('sealed scene exposes no setPreviewTime (anchor drift)');
    }
    const protoMod = await import(new URL('/aisha-protocol.mjs', W.location.href).href);
    if (typeof protoMod.demoPose !== 'function') {
      throw new Error('sealed protocol exposes no demoPose (anchor drift)');
    }
    const THREE = await import('three');

    // Fixed per-eye inputs: sealed demoPose is deterministic for the raster;
    // optional explicit matrices (coordinator-stamped packet) override.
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

    // Resync + fixed-time warm draws (untimed; shadow-stride converge + clone
    // freeze at the fixed pose). Plain synchronous loop: no waits.
    sceneMod.setPreviewTime(0, 0);
    W.lane72bWard.render({ views: views, frame: RESYNC_FRAME });
    sceneMod.setPreviewTime(bodyTime, speechTime);
    let ret = null;
    for (let i = 0; i < warmDraws; i++) {
      ret = W.lane72bWard.render({ views: views, frame: frame });
    }
    if (!ret || ret.frame !== frame) throw new Error('warm render return mismatch');

    // Page-local sparse GPU timers on the page's own canvas context (the SAME
    // context the sealed renderer draws with; getContext returns it, creates
    // nothing). Unsupported/disjoint -> CPU wall stands alone.
    // GPU work vs CPU queued: `issued` counts TIME_ELAPSED queries opened
    // around render(); `samples` counts only completed non-disjoint results;
    // `pending` counts CPU-queued queries still awaiting GPU completion.
    // No gl.finish/flush/fence waits anywhere; timed section polls only
    // QUERY_RESULT_AVAILABLE (never blocks). Completion is drained
    // asynchronously AFTER the timed section on pacing-interval ticks.
    let gl = null, ext = null, gpuSupported = false, gpuDisjoint = 0, gpuIssued = 0;
    try {
      gl = canvas.getContext('webgl2');
      if (gl) {
        ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        gpuSupported = !!ext;
      }
    } catch (e) { gpuSupported = false; }
    const pending = [];
    const gpuMs = [];
    function pollGpu() {
      if (!gpuSupported || pending.length === 0) return;
      try {
        if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
          for (const p of pending) { try { gl.deleteQuery(p.q); } catch (x) {} }
          pending.length = 0;
          gpuDisjoint++;
          return;
        }
        for (let k = pending.length - 1; k >= 0; k--) {
          const p = pending[k];
          let avail = false;
          try { avail = gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE); } catch (e) { avail = false; }
          if (!avail) continue;
          let ns = null;
          try { ns = gl.getQueryParameter(p.q, gl.QUERY_RESULT); } catch (e) { ns = null; }
          pending.splice(k, 1);
          try { gl.deleteQuery(p.q); } catch (x) {}
          if (typeof ns === 'number' && Number.isFinite(ns)) gpuMs.push(ns / 1e6);
        }
      } catch (e) {}
    }

    // Timed section: synchronous, no awaits/timers/readbacks/flush/finish inside.
    const renderMs = [];
    let starved = 0;
    for (let i = 0; i < draws; i++) {
      let q = null;
      if (gpuSupported && (i % gpuEvery) === 0) {
        try {
          if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { gpuDisjoint++; }
          else {
            q = gl.createQuery();
            if (q) { gl.beginQuery(ext.TIME_ELAPSED_EXT, q); gpuIssued++; }
            else q = null;
          }
        } catch (e) { q = null; }
      }
      const t0 = W.performance.now();
      const r = W.lane72bWard.render({ views: views, frame: frame });
      const t1 = W.performance.now();
      if (q) {
        try { gl.endQuery(ext.TIME_ELAPSED_EXT); }
        catch (e) { try { gl.deleteQuery(q); } catch (x) {} q = null; gpuIssued--; }
        if (q) {
          if (pending.length >= PENDING_CAP) {
            const old = pending.shift();
            try { gl.deleteQuery(old.q); } catch (x) {}
          }
          pending.push({ q: q });
        }
      }
      const ms = t1 - t0;
      renderMs.push(ms);
      if (ms > STARVE_MS) starved++;
      if (!r || r.frame !== frame) throw new Error('timed render return mismatch');
      pollGpu(); // completed-only sweep, never blocks
    }
    pollGpu(); // one final non-blocking sweep before the async drain
    // Async GPU drain (OUTSIDE the measured path): one pacing-interval tick
    // (16ms) per poll lets already-issued queries complete without any
    // flush/wait or CPU blocking inside the timed section above. Bounded
    // (~2s); leftovers stay pending and are reported honestly as CPU-queued.
    let drainTicks = 0;
    if (gpuSupported && pending.length > 0) {
      const maxTicks = 125;
      for (let t = 0; t < maxTicks && pending.length > 0; t++) {
        try { await new Promise((res) => W.setTimeout(res, 16)); } catch (e) { break; }
        drainTicks++;
        pollGpu();
      }
    }

    let supersample = null;
    try {
      if (typeof sceneMod.supersampleSourceReceipt === 'function') {
        supersample = sceneMod.supersampleSourceReceipt();
      }
    } catch (e) { supersample = { error: String((e && e.message) || e) }; }
    if (!supersample && stage && stage.fourActor && stage.fourActor.supersampleSource) {
      supersample = stage.fourActor.supersampleSource;
    }

    const canvasDims = [canvas.width | 0, canvas.height | 0];
    // Eye under the real shared fixture: there is no top-level stage.eye.
    // Derive from the actual canvas only after explicit data checks:
    // geometry.canvas and geometry.observedCanvas must both equal the canvas
    // element dims, geometry.eye must be finite [canvasW/2, canvasH], and the
    // canvas width must be even. Otherwise eye stays null (honest fail
    // downstream via the runner assertion).
    let eyeDims = null;
    try {
      const g = stage.geometry || null;
      const ge = g && g.eye;
      const gc = g && g.canvas;
      const oc = g && g.observedCanvas;
      const finite2 = (a) => Array.isArray(a) && a.length === 2
        && Number.isInteger(a[0]) && Number.isInteger(a[1]) && a[0] > 0 && a[1] > 0;
      if (finite2(ge) && finite2(gc) && finite2(oc)
        && gc[0] === canvasDims[0] && gc[1] === canvasDims[1]
        && oc[0] === canvasDims[0] && oc[1] === canvasDims[1]
        && (canvasDims[0] % 2) === 0
        && ge[0] === (canvasDims[0] / 2) && ge[1] === canvasDims[1]) {
        eyeDims = [ge[0], ge[1]];
      } else if ((canvasDims[0] % 2) === 0 && finite2(gc) && finite2(oc)
        && gc[0] === canvasDims[0] && gc[1] === canvasDims[1]
        && oc[0] === canvasDims[0] && oc[1] === canvasDims[1]) {
        eyeDims = [(canvasDims[0] / 2), canvasDims[1]];
      }
    } catch (e) { eyeDims = null; }

    const meta = {
      scope: 'ward-source-cost',
      bodyTimeSeconds: bodyTime,
      speechTimeSeconds: speechTime,
      yawDeg: yawDeg,
      frame: frame,
      resyncFrame: RESYNC_FRAME,
      warmDraws: warmDraws,
      draws: draws,
      gpuEvery: gpuEvery,
      explicitViews: !!opts.views,
      wardUrl: String(W.location.href),
      sceneUrl: String(new URL('/aisha-scene.mjs', W.location.href).href),
      viewport: [canvas.width | 0, canvas.height | 0],
      viewportLayout: 'full-canvas SBS: left eye x in [0,eyeW), right eye identical camera, sealed renderer owns viewport/scissor per pass',
      raster: stage.raster || null,
      eye: eyeDims,
      canvas: [canvas.width | 0, canvas.height | 0],
      actualSamples: (stage.sealed && stage.sealed.sourceAA && stage.sealed.sourceAA.actualSamples) ?? null,
      requestedSamples: (stage.sealed && stage.sealed.sourceAA && stage.sealed.sourceAA.requested) ?? null,
      shadow: (stage.sealed && stage.sealed.shadow) || null,
      detailProfile: (stage.sealed && stage.sealed.detailProfile) || null,
      fourActor: stage.fourActor || null,
      supersample: supersample,
      gpu: {
        supported: gpuSupported, every: gpuEvery,
        issued: gpuIssued, samples: gpuMs.length, disjoint: gpuDisjoint, pending: pending.length,
        drainTicks: drainTicks,
      },
      starveBoundMs: STARVE_MS,
    };
    return { ok: true, meta: meta, summary: summarize(renderMs, gpuMs, starved), renderMs: renderMs, gpuMs: gpuMs };
  }

  return { run: run, _quant: quant, _summarize: summarize, _resyncFrame: RESYNC_FRAME, _starveMs: STARVE_MS };
})();
