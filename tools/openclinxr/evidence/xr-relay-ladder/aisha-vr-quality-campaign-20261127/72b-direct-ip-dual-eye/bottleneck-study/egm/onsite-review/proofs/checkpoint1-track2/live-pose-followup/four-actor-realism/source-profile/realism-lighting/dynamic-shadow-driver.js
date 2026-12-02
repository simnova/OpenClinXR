// dynamic-shadow-driver.js — one-shot two-phase motion shadow-lag capture (realism-lighting/ only).
// Injected once via CDP Runtime.evaluate by dynamic-shadow-shot.mjs, then driven
// by a single shoot() call. IMAGE ARM ONLY: never used in any pacing/encode loop.
//
// Protocol (fixed counts, deterministic per page load):
//   1. Await window.lane72bWard.ready (pinned startup incl. one live warmup draw
//      through the sealed render path; audited: exactly ONE scene.render call in
//      ward.mjs setup before ready resolves, so the sealed internal `frames`
//      counter stands at 1 when this driver takes over).
//   2. Resync draw at (0,0) with a reserved frame (consumes sealed frames=1, odd;
//      pins clone-handle time to exactly 0, same trick as visual-lab/quality-driver.js).
//   3. W warm draws at the INITIAL onset T0 (bodyTime0/speechTime0) with fixed
//      per-eye matrices and fixed frame0. W MUST be odd (fail-closed): warms then
//      consume sealed frames=2..W+1, ending on an EVEN frames value, so a
//      stride-2 shadow map finishes this phase converged (fresh) at T0.
//      W=7 covers a full stride-4 cycle; the rung under test is stride 1 vs 2.
//   4. Capture ACTUAL canvas pixels via toDataURL -> PNG_initial (convergence
//      control: both arms render T0 geometry with T0-fresh shadows here, so
//      base-vs-s1 initial is expected to match the stationary repeat floor).
//   5. setPreviewTime(T1) + EXACTLY ONE motion draw at fixed frame1 (consumes
//      sealed frames=W+2, ODD when W is odd). Sealed rule
//      `if (!freezeShadow && frames % shadowStride === 0) needsUpdate` then gives:
//      stride-1 refreshes (T1-fresh shadow under T1 geometry = update-on-current
//      reference); stride-2 does NOT refresh (stale T0 shadow under T1 geometry
//      = one-pose shadow lag). Capture PNG_motion in the SAME task, no further
//      draws between the motion draw and the readback.
//   6. Return meta (receipt echoes, shot params, per-phase render returns) plus a
//      draw-count/parity LEDGER. The ledger's stale-vs-fresh expectation is
//      DERIVED from the audited sealed modulo + the fixed draw counts, not a GL
//      counter; the runtime proof is the sealed per-arm shadow receipt echoed in
//      each record (size/stride/frozen) with stride differing ONLY by the rung.
//
// Fixed-frame rule (same as static arm): the sealed path stamps an 8px marker-bits
// strip (frame-derived) at the top of each eye even with drawSourceMarkers:false,
// so frame0/frame1 MUST be identical across A/B arms for the same phase.
// Resync uses a distinct reserved frame (never captured).
//
// Known nondeterminism (same as static arm): viewerGaze.update() takes
// wall-clock `now`. The motion A/A repeat (same arm, fresh page load, same
// T0/T1/views/frames) quantifies that floor; motion A/B deltas read against it.
window.__wardDynamic = (() => {
  const RESYNC_FRAME = 4000000033; // reserved, never captured
  const STARTUP_DRAWS = 1; // audited: ward.mjs setup performs exactly one scene.render before ready
  let pngInitial = null;
  let pngMotion = null;

  function f32(a) { return new Float32Array(a); }
  function finite16(a) {
    return Array.isArray(a) && a.length === 16 && a.every((v) => Number.isFinite(v));
  }
  // Column-major C2W x local-Y rot(yawDeg). Same math as the live driver and
  // visual-lab/quality-driver.js (kept identical so explicit-view captures stay comparable).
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

  function buildViews(opts, THREE, protoMod) {
    let projL, projR, c2wL, c2wR;
    const yawDeg = opts.yawDeg || 0;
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
    return [
      { eye: 'left', viewMatrix: Array.from(c2wL), projectionMatrix: Array.from(projL) },
      { eye: 'right', viewMatrix: Array.from(c2wR), projectionMatrix: Array.from(projR) },
    ];
  }

  function grabPng(canvas, what) {
    const url = canvas.toDataURL('image/png');
    if (typeof url !== 'string' || url.indexOf('data:image/png;base64,') !== 0) {
      throw new Error(`toDataURL did not produce a PNG data URL (${what})`);
    }
    return url;
  }

  async function shoot(opts) {
    opts = opts || {};
    const bodyTime0 = opts.bodyTime0, speechTime0 = opts.speechTime0;
    const bodyTime1 = opts.bodyTime1, speechTime1 = opts.speechTime1;
    const yawDeg = opts.yawDeg || 0;
    const warmDraws = opts.warmDraws | 0;
    const frame0 = opts.frame0 | 0, frame1 = opts.frame1 | 0;
    for (const [k, v] of [['bodyTime0', bodyTime0], ['speechTime0', speechTime0], ['bodyTime1', bodyTime1], ['speechTime1', speechTime1]]) {
      if (!Number.isFinite(v) || v < 0) throw new Error(`${k} must be finite >= 0`);
    }
    if (!Number.isFinite(yawDeg) || Math.abs(yawDeg) > 15) throw new Error('yawDeg must be finite -15..15');
    if (!(warmDraws >= 3 && warmDraws <= 63) || (warmDraws % 2) !== 1) {
      throw new Error('warmDraws must be an ODD integer 3..63 (parity control: motion draw must land on odd sealed frames)');
    }
    for (const [k, v] of [['frame0', frame0], ['frame1', frame1]]) {
      if (!(v >= 1 && v <= 0xffffffff) || v === RESYNC_FRAME) {
        throw new Error(`${k} must be uint32 >= 1 and != resync frame`);
      }
    }
    if (frame0 === frame1) throw new Error('frame0 and frame1 must differ (one fixed frame per phase)');
    if (bodyTime0 === bodyTime1 && speechTime0 === speechTime1) {
      throw new Error('motion step must move: (bodyTime1,speechTime1) != (bodyTime0,speechTime0)');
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
    const views = buildViews(opts, THREE, protoMod);

    // Sealed frames-counter ledger (derived): startup consumed 0; every render
    // below consumes exactly one more, synchronously, in order.
    let framesNext = STARTUP_DRAWS; // next render consumes this sealed frames value
    const used = [];
    const drawAt = (frame) => {
      const ret = window.lane72bWard.render({ views: views, frame: frame });
      if (!ret || ret.frame !== frame) throw new Error('render return mismatch');
      used.push(framesNext);
      framesNext += 1;
      return ret;
    };

    // Resync: pin clone-handle time to exactly 0 (delta-0 draw).
    sceneMod.setPreviewTime(0, 0);
    drawAt(RESYNC_FRAME);
    // Initial onset: fixed-time warm draws at T0 (shadow-stride converge).
    sceneMod.setPreviewTime(bodyTime0, speechTime0);
    let ret0 = null;
    for (let i = 0; i < warmDraws; i++) {
      ret0 = drawAt(frame0);
    }
    pngInitial = grabPng(canvas, 'initial');
    // Final onset: EXACTLY ONE motion draw at T1, then immediate readback in
    // the same task (no draws between the motion draw and the capture).
    sceneMod.setPreviewTime(bodyTime1, speechTime1);
    const ret1 = drawAt(frame1);
    pngMotion = grabPng(canvas, 'motion');

    const warmFrames = used.slice(1, 1 + warmDraws);
    const motionFrames = used[used.length - 1];
    const lastWarmFrames = warmFrames[warmFrames.length - 1];
    // Parity assertions (fail-closed): last warm must be EVEN (stride-2 converged
    // at T0 for the initial capture) and motion must be ODD (stride-2 stale at T1).
    if ((lastWarmFrames % 2) !== 0) throw new Error(`parity drift: last warm sealed frames=${lastWarmFrames} (want even)`);
    if ((motionFrames % 2) !== 1) throw new Error(`parity drift: motion sealed frames=${motionFrames} (want odd)`);

    const meta = {
      scope: 'ward-dynamic-shadow',
      bodyTime0Seconds: bodyTime0,
      speechTime0Seconds: speechTime0,
      bodyTime1Seconds: bodyTime1,
      speechTime1Seconds: speechTime1,
      yawDeg: yawDeg,
      frame0: frame0,
      frame1: frame1,
      resyncFrame: RESYNC_FRAME,
      warmDraws: warmDraws,
      explicitViews: !!opts.views,
      canvas: [canvas.width | 0, canvas.height | 0],
      pngInitialBytes: pngInitial.length,
      pngMotionBytes: pngMotion.length,
      raster: stage.raster || null,
      eye: stage.eye || stage.eyes || null,
      actorSha256: (stage.sealed && stage.sealed.actorSha256) || null,
      actualSamples: (stage.sealed && stage.sealed.sourceAA && stage.sealed.sourceAA.actualSamples) ?? null,
      requestedSamples: (stage.sealed && stage.sealed.sourceAA && stage.sealed.sourceAA.requested) ?? null,
      shadow: (stage.sealed && stage.sealed.shadow) || null,
      detailProfile: (stage.sealed && stage.sealed.detailProfile) || null,
      fourActor: stage.fourActor || null,
      renderReturn0: { frame: ret0.frame, raster: ret0.raster, eye: ret0.eye },
      renderReturn1: { frame: ret1.frame, raster: ret1.raster, eye: ret1.eye },
    };
    const ledger = {
      scope: 'ward-dynamic-shadow-parity-ledger',
      note: 'DERIVED from the audited sealed frames%stride modulo + fixed draw counts, not a GL counter; runtime proof is the sealed shadow receipt in meta',
      startupDraws: STARTUP_DRAWS,
      resyncDraws: 1,
      warmDraws: warmDraws,
      motionDraws: 1,
      sealedFramesUsed: { resync: used[0], warmFirst: warmFrames[0], warmLast: lastWarmFrames, motion: motionFrames },
      stride2UpdatesAtInitial: 'fresh (last warm sealed frames even -> needsUpdate ran at T0)',
      stride2AtMotion: 'STALE one pose-step (motion sealed frames odd -> needsUpdate skipped; T0 shadow under T1 geometry)',
      stride1AtMotion: 'fresh (needsUpdate runs every draw -> T1 shadow under T1 geometry)',
    };
    return { ok: true, meta: meta, ledger: ledger };
  }

  function chunk(which, i, n) {
    const png = which === 'motion' ? pngMotion : pngInitial;
    if (typeof png !== 'string') throw new Error(`no ${which} capture yet (call shoot first)`);
    i = i | 0; n = n | 0;
    if (i < 0 || n <= 0) throw new Error('bad chunk range');
    return png.slice(i, i + n);
  }
  function pngLen(which) {
    const png = which === 'motion' ? pngMotion : pngInitial;
    if (typeof png !== 'string') throw new Error(`no ${which} capture yet (call shoot first)`);
    return png.length;
  }

  return { shoot: shoot, chunk: chunk, pngLen: pngLen, _resyncFrame: RESYNC_FRAME };
})();
