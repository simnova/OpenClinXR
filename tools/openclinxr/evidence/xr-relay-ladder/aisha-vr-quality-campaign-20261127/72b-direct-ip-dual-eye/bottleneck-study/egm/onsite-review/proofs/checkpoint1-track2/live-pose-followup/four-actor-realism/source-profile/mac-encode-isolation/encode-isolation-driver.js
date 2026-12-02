// encode-isolation-driver.js — Mac-only matched A/B encode-residence isolation.
// In-page arm (injected once via CDP by encode-isolation.mjs). No network, no
// Quest, no gateway, no Q72F/Q72P, no pose identity: local frame ids only.
//
// Arms (same dual HEVC profile, same crops, same pacing):
//   live:   each 90Hz tick calls the REAL sealed Ward render (shared four-actor
//           4x, 2048/s2, dense-motion wall-clock animation inherent), then builds
//           a packed-atlas VideoFrame(canvas) + dual crops and encodes.
//   cached: fills K retained ImageBitmaps with K real renders of the SAME scene
//           at the SAME fixed camera (matched poses, sequential frames), then the
//           measurement window performs ZERO new render() calls and encodes from
//           the retained bitmaps via fresh timestamped VideoFrame references +
//           the same dual crops. Repeats every K frames (limitation, reported).
// Opt-in --matched-sequence variant (default path above untouched): both arms
// encode the SAME 16|32-entry schedule cycling 4 fixed poses (pin + 2 settle
// draws per entry; K=4 bitmaps, VRAM constant); live draws per tick, cached
// reuses bitmaps with zero render() calls. See MATCHED_* constants.
//
// Fixed camera chain (visual-lab SOURCE): sealed demoPose() verbatim per-eye
// matrices + fixed local-Y yaw (--yaw-deg, default 0). No per-frame remote, no
// per-frame readback (no toDataURL in the loop; optional single final PNG only
// via captureFinalPng when the runner asks). Pacing is a local-clock setTimeout
// pacer (rAF is vsync-locked ~60Hz on Mac displays and cannot hit 90Hz).
// Timestamps are local: ts = localSeq * stepUs, monotonic from 1.
// Startup GOP exclusion: first --warmup-pairs admitted pairs excluded from stats.
window.__encIso = (() => {
  const CODEC_ORDER = ['hvc1.1.6.L153.B0', 'hvc1.1.6.L120.B0'];
  const EXPECTED_ACTOR_SHA256 =
    '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';
  const MAX_QUEUE = 2;        // per-encoder bounded admission (relay stock depth2)
  const RING = 4096;          // bounded post-warmup sample rings
  const MAP_CAP = 8;          // pending-output map bound before overflow reset
  // Matched-sequence variant (opt-in only; default path untouched): four fixed
  // poses, schedule of SEQ frames cycling the four, K=4 retained bitmaps
  // (VRAM-bounded: schedule length never raises K). Per-entry pin+settle uses
  // the sealed setPreviewTime uniform + SETTLE synchronous draws at the same
  // fixed views/frame (visual-lab/cost-lab settle pattern). No wall-clock
  // animation in this mode; missing setPreviewTime is fatal (no wall fallback).
  const MATCHED_RESYNC_FRAME = 4000000021; // reserved, never captured/compared
  const MATCHED_SETTLE = 2;   // settle draws per schedule entry (one stride-2 cycle)
  const MATCHED_FRAME_BASE = 1001; // frames 1001..1004, one per pose (marker-bits match)
  const MATCHED_POSES = [
    { body: 0.5, speech: 0.4 },
    { body: 1.1, speech: 0.7 },
    { body: 1.9, speech: 1.1 },
    { body: 2.6, speech: 1.4 },
  ];

  const state = {
    running: false, readyOk: false, failReason: null, done: null,
    arm: null, rate: 90, stepUs: 11111, bitrateMbps: 12, yawDeg: 0,
    maxSec: 20, cacheFrames: 4, warmupPairs: 90,
    matchedSequence: false, seqFrames: 16,
    eyeW: 0, eyeH: 0, codec: null, tStart: 0, nextDue: 0,
    localSeq: 0, encodedSeq: 0, epoch: 1, needKey: true,
    rendered: 0, renderCallsMeasurement: 0, cacheFillDraws: 0,
    controlDraws: 0,
    cacheSize: 0, encodeCalls: 0,
    callbacksL: 0, callbacksR: 0, bytesL: 0, bytesR: 0,
    admittedPairs: 0, admittedPostWarmup: 0,
    droppedPreAdmission: 0, droppedMismatch: 0,
    pendingOverflows: 0, backpressureSkips: 0,
    queueL: 0, queueR: 0,
    poseIdentity: 'none-local-only',
  };
  let canvasEl = null, fixedViews = null;
  let encL = null, encR = null;
  const cacheBitmaps = [];      // retained ImageBitmaps (cached arm only)
  let sceneMod = null;        // sealed /aisha-scene.mjs handle (matched-sequence only)
  const pendL = new Map(), pendR = new Map();
  const captures = new Map(); // ts -> {seq,isKey,encodeStartMs,epoch}
  const seenTs = new Set();
  // Post-warmup sample rings (bounded).
  const cbL = [], cbR = [], laterMsRing = [], bytesLRing = [], bytesRRing = [];
  const queueRing = [], tickRing = [], renderRing = [], enqueueRing = [];

  function f32(a) { return new Float32Array(a); }
  function finite16(a) {
    return Array.isArray(a) && a.length === 16 && a.every((v) => Number.isFinite(v));
  }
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
  function pct(sorted, p) {
    if (!sorted.length) return null;
    const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted.slice().sort((a, b) => a - b)[i];
  }

  function encoderConfig() {
    return {
      codec: state.codec, width: state.eyeW, height: state.eyeH,
      bitrate: Math.round(state.bitrateMbps * 1e6), framerate: state.rate,
      hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime',
      hevc: { format: 'hevc' },
    };
  }
  function encoderProbe0(eyeW, eyeH, bitrateMbps, rate) {
    return {
      codec: CODEC_ORDER[0], width: eyeW, height: eyeH,
      bitrate: Math.round(bitrateMbps * 1e6), framerate: rate,
      hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime',
    };
  }
  function makeEncoder(eye, cfg) {
    const enc = new VideoEncoder({
      output: (chunk, md) => { onChunk(eye, chunk, md); },
      error: (e) => { state.failReason = state.failReason || ('encoder eye' + eye + ': ' + (e && e.message || e)); state.running = false; },
    });
    enc.configure(cfg);
    return enc;
  }
  function resetBoth(reason) {
    try { encL && encL.close(); } catch (e) {}
    try { encR && encR.close(); } catch (e) {}
    pendL.clear(); pendR.clear(); captures.clear();
    state.epoch++;
    state.needKey = true;
    const cfg = encoderConfig();
    encL = makeEncoder(0, cfg);
    encR = makeEncoder(1, cfg);
    void reason;
  }
  function copyChunk(chunk, metadata) {
    const n = chunk.byteLength, u8 = new Uint8Array(n);
    chunk.copyTo(u8);
    let desc = null;
    try {
      const d = metadata && metadata.decoderConfig && metadata.decoderConfig.description;
      if (d) desc = d.slice ? d.slice(0) : d;
    } catch (e) { desc = null; }
    return { bytes: u8, desc: desc };
  }
  function onChunk(eye, chunk, md) {
    const ts = chunk.timestamp, isKey = chunk.type === 'key';
    const map = eye === 0 ? pendL : pendR;
    if (eye === 0) state.callbacksL++; else state.callbacksR++;
    if (!Number.isInteger(ts)) return;
    if (!captures.has(ts)) return; // stale epoch: drop
    const cap = captures.get(ts);
    const inWarmup = state.admittedPairs < state.warmupPairs;
    const dtMs = performance.now() - cap.encodeStartMs;
    try {
      const c = copyChunk(chunk, md);
      void c.desc; // hvcC tracked implicitly; no network dependency law here
      if (map.size > MAP_CAP) {
        map.clear();
        (eye === 0 ? pendR : pendL).clear();
        resetBoth('pending-overflow');
        state.pendingOverflows++;
        return;
      }
      map.set(ts, { ts: ts, bytes: c.bytes, isKey: isKey, perfMs: performance.now(), dtMs: dtMs });
    } catch (e) {
      state.failReason = state.failReason || ('copyTo ts ' + ts + ': ' + (e && e.message || e));
      state.running = false;
      return;
    }
    if (!inWarmup) {
      if (eye === 0) { cbL.push(dtMs); if (cbL.length > RING) cbL.shift(); }
      else { cbR.push(dtMs); if (cbR.length > RING) cbR.shift(); }
    }
    pumpPairs();
  }
  function pumpPairs() {
    for (const ts of Array.from(captures.keys())) {
      if (!pendL.has(ts) || !pendR.has(ts)) break;
      const L = pendL.get(ts), R = pendR.get(ts);
      pendL.delete(ts); pendR.delete(ts);
      const cap = captures.get(ts);
      captures.delete(ts);
      if (!cap || cap.epoch !== state.epoch) continue;
      if (L.isKey !== R.isKey) {
        state.droppedMismatch++;
        resetBoth('keyness-mismatch ts=' + ts);
        return;
      }
      const inWarmup = state.admittedPairs < state.warmupPairs;
      state.admittedPairs++;
      seenTs.add(ts);
      state.bytesL += L.bytes.length;
      state.bytesR += R.bytes.length;
      const laterMs = Math.max(L.perfMs, R.perfMs) - cap.encodeStartMs;
      if (!inWarmup) {
        state.admittedPostWarmup++;
        laterMsRing.push(laterMs); if (laterMsRing.length > RING) laterMsRing.shift();
        bytesLRing.push(L.bytes.length); if (bytesLRing.length > RING) bytesLRing.shift();
        bytesRRing.push(R.bytes.length); if (bytesRRing.length > RING) bytesRRing.shift();
      }
      if (cap.isKey) state.needKey = false;
    }
  }

  function offerCrops(ts, source) {
    // source: canvas element (live) or retained ImageBitmap (cached).
    // Same crops, same timing shape, fresh timestamped reference per tick.
    const timing = { timestamp: ts, duration: state.stepUs };
    let atlas = null, fL = null, fR = null;
    const t0 = performance.now();
    try {
      atlas = new VideoFrame(source, timing);
      fL = new VideoFrame(atlas, Object.assign({}, timing, {
        visibleRect: { x: 0, y: 0, width: state.eyeW, height: state.eyeH },
        displayWidth: state.eyeW, displayHeight: state.eyeH }));
      fR = new VideoFrame(atlas, Object.assign({}, timing, {
        visibleRect: { x: state.eyeW, y: 0, width: state.eyeW, height: state.eyeH },
        displayWidth: state.eyeW, displayHeight: state.eyeH }));
    } catch (e) {
      try { fL && fL.close(); } catch (x) {}
      try { fR && fR.close(); } catch (x) {}
      try { atlas && atlas.close(); } catch (x) {}
      state.failReason = 'videoframe-threw seq ' + state.localSeq + ': ' + (e && e.message || e);
      state.running = false;
      return false;
    }
    try { atlas.close(); } catch (e) {}
    if (fL.timestamp !== ts || fR.timestamp !== ts) {
      try { fL.close(); } catch (e) {}
      try { fR.close(); } catch (e) {}
      state.failReason = 'timestamp-proof-mismatch seq ' + state.localSeq;
      state.running = false;
      return false;
    }
    const isKey = state.needKey;
    captures.set(ts, { seq: state.localSeq, isKey: isKey, encodeStartMs: performance.now(), epoch: state.epoch });
    try {
      encL.encode(fL, { keyFrame: isKey });
      encR.encode(fR, { keyFrame: isKey });
      if (isKey) state.needKey = false;
      state.encodeCalls++;
      state.encodedSeq = state.localSeq;
    } catch (e) {
      captures.delete(ts);
      state.failReason = 'encode-threw seq ' + state.localSeq + ': ' + (e && e.message || e);
      state.running = false;
      try { fL.close(); } catch (x) {}
      try { fR.close(); } catch (x) {}
      return false;
    }
    try { fL.close(); } catch (e) {}
    try { fR.close(); } catch (e) {}
    const enqMs = performance.now() - t0;
    if (state.admittedPairs >= state.warmupPairs) {
      enqueueRing.push(enqMs); if (enqueueRing.length > RING) enqueueRing.shift();
    }
    return true;
  }

  // Matched-sequence helpers (only called when state.matchedSequence is true).
  // Schedule slot for the 1-based tick counter: SEQ entries cycling four poses.
  // Frame id is pose-derived (1001 + poseIdx) so the sealed marker-bits strip
  // matches across arms at every equal schedule position.
  function matchedSlot(seq1) {
    const idx = (seq1 - 1) % state.seqFrames;
    const poseIdx = idx % MATCHED_POSES.length;
    return {
      idx: idx, poseIdx: poseIdx,
      pose: MATCHED_POSES[poseIdx],
      frame: MATCHED_FRAME_BASE + poseIdx,
    };
  }
  function matchedPinAndSettle(slot) {
    // Exact per-frame preview pin + ward settle. Throws fail-closed on drift.
    // Clone/actor time after the (0,0) resync is preview-owned (deterministic);
    // no wall-clock animation is consulted on this path.
    sceneMod.setPreviewTime(slot.pose.body, slot.pose.speech);
    let ret = null;
    for (let s = 0; s < MATCHED_SETTLE; s++) {
      ret = window.lane72bWard.render({ views: fixedViews, frame: slot.frame });
      if (!ret || ret.frame !== slot.frame) {
        throw new Error('matched settle render mismatch slot ' + slot.idx);
      }
    }
    return ret;
  }

  function tickLive() {
    const tick0 = performance.now();
    if (performance.now() - state.tStart > state.maxSec * 1000) {
      state.running = false; state.done = 'max-sec'; return;
    }
    if ((state.encodeCalls - state.admittedPairs) >= MAX_QUEUE + 1 ||
        encL.encodeQueueSize >= MAX_QUEUE || encR.encodeQueueSize >= MAX_QUEUE ||
        captures.size >= MAX_QUEUE + 3) {
      state.queueL = encL.encodeQueueSize; state.queueR = encR.encodeQueueSize;
      state.backpressureSkips++;
      return;
    }
    state.localSeq++;
    const ts = state.localSeq * state.stepUs;
    const r0 = performance.now();
    let ret;
    if (state.matchedSequence) {
      // Deterministic schedule: same pin+settle the cache fill used per pose.
      try {
        ret = matchedPinAndSettle(matchedSlot(state.localSeq));
      } catch (e) {
        state.failReason = 'render-threw seq ' + state.localSeq + ': ' + (e && e.message || e);
        state.running = false; return;
      }
    } else {
      try {
        ret = window.lane72bWard.render({ views: fixedViews, frame: state.localSeq });
      } catch (e) {
        state.failReason = 'render-threw seq ' + state.localSeq + ': ' + (e && e.message || e);
        state.running = false; return;
      }
      if (!ret || ret.frame !== state.localSeq) {
        state.failReason = 'render-return-mismatch seq ' + state.localSeq;
        state.running = false; return;
      }
    }
    const renderMs = performance.now() - r0;
    state.rendered += state.matchedSequence ? MATCHED_SETTLE : 1;
    state.renderCallsMeasurement += state.matchedSequence ? MATCHED_SETTLE : 1;
    if (state.admittedPairs >= state.warmupPairs) {
      renderRing.push(renderMs); if (renderRing.length > RING) renderRing.shift();
    }
    if (state.admittedPairs >= state.warmupPairs) {
      state.queueL = encL.encodeQueueSize; state.queueR = encR.encodeQueueSize;
      queueRing.push(Math.max(state.queueL, state.queueR));
      if (queueRing.length > RING) queueRing.shift();
    }
    if (!offerCrops(ts, canvasEl)) return;
    const tickMs = performance.now() - tick0;
    if (state.admittedPairs >= state.warmupPairs) {
      tickRing.push(tickMs); if (tickRing.length > RING) tickRing.shift();
    }
  }

  function tickCached() {
    const tick0 = performance.now();
    if (performance.now() - state.tStart > state.maxSec * 1000) {
      state.running = false; state.done = 'max-sec'; return;
    }
    if ((state.encodeCalls - state.admittedPairs) >= MAX_QUEUE + 1 ||
        encL.encodeQueueSize >= MAX_QUEUE || encR.encodeQueueSize >= MAX_QUEUE ||
        captures.size >= MAX_QUEUE + 3) {
      state.queueL = encL.encodeQueueSize; state.queueR = encR.encodeQueueSize;
      state.backpressureSkips++;
      return;
    }
    state.localSeq++;
    const ts = state.localSeq * state.stepUs;
    let src;
    if (state.matchedSequence) {
      // ZERO new GPU draw in the measurement window: reuse the retained
      // bitmap for this schedule position. The sealed preview uniform is set
      // (CPU-only, no draw) so the time base marches with the live arm; the
      // only differences are no GPU live draw + retained memory origin.
      const slot = matchedSlot(state.localSeq);
      try {
        sceneMod.setPreviewTime(slot.pose.body, slot.pose.speech);
      } catch (e) {
        state.failReason = 'matched pin-threw seq ' + state.localSeq + ': ' + (e && e.message || e);
        state.running = false; return;
      }
      src = cacheBitmaps[slot.poseIdx];
    } else {
      // ZERO new GPU draw in the measurement window: reuse retained bitmap.
      src = cacheBitmaps[(state.localSeq - 1) % cacheBitmaps.length];
    }
    if (!src) {
      state.failReason = 'empty-cache seq ' + state.localSeq;
      state.running = false; return;
    }
    if (state.admittedPairs >= state.warmupPairs) {
      state.queueL = encL.encodeQueueSize; state.queueR = encR.encodeQueueSize;
      queueRing.push(Math.max(state.queueL, state.queueR));
      if (queueRing.length > RING) queueRing.shift();
    }
    if (!offerCrops(ts, src)) return;
    const tickMs = performance.now() - tick0;
    if (state.admittedPairs >= state.warmupPairs) {
      tickRing.push(tickMs); if (tickRing.length > RING) tickRing.shift();
    }
  }

  let timerId = 0;
  function loop() {
    if (!state.running) return;
    const now = performance.now();
    if (now >= state.nextDue) {
      const period = 1000 / state.rate;
      state.nextDue += period * (1 + Math.floor((now - state.nextDue) / period));
      try {
        if (state.arm === 'live') tickLive(); else tickCached();
      } catch (e) {
        state.failReason = 'tick-threw: ' + (e && e.message || e);
        state.running = false;
      }
      if (state.failReason) state.running = false;
    }
    if (state.running) timerId = setTimeout(loop, Math.max(0, state.nextDue - performance.now()));
  }

  async function fixedCamera(yawDeg) {
    const protoMod = await import(new URL('/aisha-protocol.mjs', window.location.href).href);
    if (typeof protoMod.demoPose !== 'function') throw new Error('sealed protocol exposes no demoPose (anchor drift)');
    const THREE = await import('three');
    const demo = protoMod.demoPose();
    if (!demo || !Array.isArray(demo.views) || demo.views.length !== 2) throw new Error('demoPose shape drift');
    const byEye = new Map(demo.views.map((v) => [v && (v.eye || v[0]), v]));
    const pick = (key) => {
      const v = byEye.get(key) || demo.views.find((x) => x && (x.eye === key));
      const seq = [v, v && v.view].filter(Boolean);
      for (const cand of seq) {
        if (cand && finite16(cand.projection) && finite16(cand.inverse)) return cand;
      }
      if (v && finite16(v.projection) && finite16(v.inverse)) return v;
      return null;
    };
    const pL = pick('left') || pick(0), pR = pick('right') || pick(1);
    if (!pL || !pR) throw new Error('demoPose views carry no {projection, inverse}');
    const inv = (arr) => {
      const m = new THREE.Matrix4().fromArray(f32(arr));
      m.invert();
      return new Float32Array(m.toArray());
    };
    const c2wL = applyLocalYaw(inv(pL.inverse), yawDeg);
    const c2wR = applyLocalYaw(inv(pR.inverse), yawDeg);
    return [
      { eye: 'left', viewMatrix: Array.from(c2wL), projectionMatrix: Array.from(f32(pL.projection)) },
      { eye: 'right', viewMatrix: Array.from(c2wR), projectionMatrix: Array.from(f32(pR.projection)) },
    ];
  }

  async function start(opts) {
    if (state.running) return { ok: false, reason: 'already-running' };
    opts = opts || {};
    if (opts.arm !== 'live' && opts.arm !== 'cached') throw new Error('arm must be live|cached');
    state.arm = opts.arm;
    state.rate = opts.rate | 0;
    if (state.rate !== 90) throw new Error('rate must be 90 (matched A/B pacing)');
    state.bitrateMbps = opts.bitrateMbps;
    state.yawDeg = opts.yawDeg || 0;
    state.maxSec = opts.maxSec || 0;
    state.cacheFrames = opts.cacheFrames | 0 || 4;
    state.warmupPairs = opts.warmupPairs | 0 || 0;
    state.matchedSequence = opts.matchedSequence === true;
    state.seqFrames = opts.seqFrames | 0 || 16;
    if (state.matchedSequence && state.seqFrames !== 16 && state.seqFrames !== 32) {
      throw new Error('seqFrames must be 16|32 in matched-sequence mode');
    }
    if (state.matchedSequence && state.cacheFrames !== MATCHED_POSES.length) {
      throw new Error('cacheFrames must be ' + MATCHED_POSES.length + ' in matched-sequence mode (K=poses, VRAM-bounded)');
    }
    state.stepUs = Math.round(1e6 / state.rate);
    state.tStart = performance.now();
    state.nextDue = state.tStart;
    state.running = true;
    run(opts).catch((e) => {
      state.failReason = state.failReason || ('fatal: ' + ((e && e.message) || e));
      state.running = false;
      state.done = state.failReason;
    });
    return { ok: true };
  }

  async function run(opts) {
    void opts;
    const stage = await window.lane72bWard.ready;
    canvasEl = document.getElementById('view');
    const eyeW = (stage.eye && stage.eye[0]) || (stage.geometry && stage.geometry.eye && stage.geometry.eye[0]);
    const eyeH = (stage.eye && stage.eye[1]) || (stage.geometry && stage.geometry.eye && stage.geometry.eye[1]);
    if (!Number.isInteger(eyeW) || !Number.isInteger(eyeH)) throw new Error('ward receipt has no per-eye raster');
    if (eyeW !== 1792 || eyeH !== 1792) throw new Error('eye raster mismatch (want 1792x1792, got ' + eyeW + 'x' + eyeH + ')');
    state.eyeW = eyeW; state.eyeH = eyeH;
    if ((canvasEl.width | 0) !== eyeW * 2 || (canvasEl.height | 0) !== eyeH) {
      throw new Error('canvas backing store mismatch');
    }
    const actorSha = stage.sealed && stage.sealed.actorSha256;
    if (actorSha !== EXPECTED_ACTOR_SHA256) throw new Error('actor-sha-mismatch');
    if (!stage.sealed || !stage.sealed.sourceAA || stage.sealed.sourceAA.actualSamples !== 4) {
      throw new Error('aa-not-4x');
    }
    const four = stage.fourActor || (stage.sealed && stage.sealed.fourActor);
    const count = four && (four.count || four.actorCount);
    if (count !== 4) throw new Error('four-actor-witness-missing (want count 4)');
    if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
      throw new Error('webcodecs-unavailable');
    }
    if (typeof createImageBitmap === 'undefined' && state.arm === 'cached') {
      throw new Error('createImageBitmap-unavailable (cached arm needs retained bitmaps)');
    }
    fixedViews = await fixedCamera(state.yawDeg);
    if (state.matchedSequence) {
      // Deterministic uniform, active only in this mode: the sealed
      // setPreviewTime from the SAME module instance the page uses (visual-lab
      // pattern). Missing export is fatal; there is no wall-clock fallback on
      // this path. Default (non-matched) path never imports it.
      const mod = await import(new URL('/aisha-scene.mjs', window.location.href).href);
      if (typeof mod.setPreviewTime !== 'function') {
        throw new Error('sealed scene exposes no setPreviewTime (anchor drift)');
      }
      sceneMod = mod;
      // Shadow/AA guardrails for the deterministic comparison (fail-closed).
      const sh = stage.sealed && stage.sealed.shadow;
      if (!sh || (sh.shadowMap && (sh.shadowMap[0] !== 2048 || sh.shadowMap[1] !== 2048))) {
        throw new Error('shadow-not-2048 (want sealed 2048 shadowMap)');
      }
      if (sh && sh.stride !== undefined && sh.stride !== 2) {
        throw new Error('shadow-stride-not-2');
      }
      // Resync: pin clone-handle time to exactly 0 (delta-0 draw). After this,
      // clone/actor time is preview-owned and deterministic; wall clock plays
      // no role in either arm of the matched comparison.
      sceneMod.setPreviewTime(0, 0);
      window.lane72bWard.render({ views: fixedViews, frame: MATCHED_RESYNC_FRAME });
    }
    // Probe dims + config ONCE (fail closed, no fallback codec).
    let chosen = null;
    for (let i = 0; i < CODEC_ORDER.length; i++) {
      try {
        const probe = Object.assign(encoderProbe0(eyeW, eyeH, state.bitrateMbps, state.rate), { codec: CODEC_ORDER[i] });
        const sup = await VideoEncoder.isConfigSupported(probe);
        if (sup && sup.supported) { chosen = CODEC_ORDER[i]; break; }
      } catch (e) {}
    }
    if (!chosen) throw new Error('codec-unsupported');
    state.codec = chosen;
    if (state.arm === 'cached') {
      if (state.matchedSequence) {
        // Matched cache fill: one retained bitmap per fixed pose, each via the
        // exact per-frame preview pin + ward settle the live arm repeats per
        // tick. K=4 always (schedule length 16|32 cycles poses; VRAM constant).
        // No encode yet. EOS: the measurement window later cycles this closed
        // schedule; only full L+R same-ts pairs admit (tail never counted).
        if (typeof createImageBitmap === 'undefined') {
          throw new Error('createImageBitmap-unavailable (cached arm needs retained bitmaps)');
        }
        for (let p = 0; p < MATCHED_POSES.length; p++) {
          const slot = { idx: p, poseIdx: p, pose: MATCHED_POSES[p], frame: MATCHED_FRAME_BASE + p };
          matchedPinAndSettle(slot);
          state.rendered += MATCHED_SETTLE;
          state.cacheFillDraws += MATCHED_SETTLE;
          const bmp = await createImageBitmap(canvasEl);
          cacheBitmaps.push(bmp);
        }
        state.cacheSize = cacheBitmaps.length;
        if (!cacheBitmaps.length) throw new Error('cache-fill-empty');
      } else {
        // Cache fill: K REAL renders of the same scene at the same fixed camera
        // (sequential frames = matched, coherent poses). No encode yet.
        if (!(state.cacheFrames >= 1 && state.cacheFrames <= 16)) throw new Error('cacheFrames must be 1..16');
        for (let i = 0; i < state.cacheFrames; i++) {
          const frame = i + 1;
          const ret = window.lane72bWard.render({ views: fixedViews, frame: frame });
          if (!ret || ret.frame !== frame) throw new Error('cache-fill render mismatch frame ' + frame);
          state.rendered++;
          state.cacheFillDraws++;
          const bmp = await createImageBitmap(canvasEl);
          cacheBitmaps.push(bmp);
        }
        state.cacheSize = cacheBitmaps.length;
        if (!cacheBitmaps.length) throw new Error('cache-fill-empty');
      }
    }
    const cfg = encoderConfig();
    encL = makeEncoder(0, cfg);
    encR = makeEncoder(1, cfg);
    state.readyOk = true;
    timerId = setTimeout(loop, 0);
  }

  function stop() {
    state.running = false;
    try { clearTimeout(timerId); } catch (e) {}
  }
  function parkMatchedSlot(slotIdx) {
    // Control witness only: park the canvas at one deterministic schedule
    // position (pin + settle, no ring pushes, no localSeq change) so the
    // runner can pull a final PNG per arm at the SAME slot. Runs after stop,
    // outside the measurement window: it never affects the compare rings.
    // Pixel-exactness is NOT asserted here; hashes compare offline.
    if (!state.matchedSequence || !sceneMod) throw new Error('parkMatchedSlot needs matched-sequence mode (call after start)');
    const n = state.seqFrames | 0 || 16;
    const i = ((slotIdx | 0) % n + n) % n;
    const poseIdx = i % MATCHED_POSES.length;
    const slot = { idx: i, poseIdx: poseIdx, pose: MATCHED_POSES[poseIdx], frame: MATCHED_FRAME_BASE + poseIdx };
    sceneMod.setPreviewTime(slot.pose.body, slot.pose.speech);
    for (let s = 0; s < MATCHED_SETTLE; s++) {
      const ret = window.lane72bWard.render({ views: fixedViews, frame: slot.frame });
      if (!ret || ret.frame !== slot.frame) throw new Error('park render mismatch slot ' + i);
      state.controlDraws++;
    }
    return { ok: true, slot: i, poseIdx: poseIdx, frame: slot.frame };
  }
  function captureFinalPng() {
    if (!canvasEl) throw new Error('no canvas (call after start)');
    const url = canvasEl.toDataURL('image/png');
    if (typeof url !== 'string' || url.indexOf('data:image/png;base64,') !== 0) {
      throw new Error('toDataURL did not produce a PNG data URL');
    }
    return url;
  }
  function summary() {
    const s = (arr) => arr.slice().sort((a, b) => a - b);
    const q = (arr, p) => (arr.length ? s(arr)[Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1))] : null);
    const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
    const measSec = Math.max(1e-9, (performance.now() - state.tStart) / 1000);
    return {
      scope: 'mac-encode-isolation', arm: state.arm, readyOk: state.readyOk,
      failReason: state.failReason, done: state.done,
      poseIdentity: state.poseIdentity, synthFallbackUsed: false,
      vtMs: null, vtNote: 'browser WebCodecs callback residence only; no separate VT native measurement in this fixture',
      observerNote: 'no PerformanceObserver attached; observer cost = in-tick bookkeeping only (tickMs ring)',
      config: {
        rate: state.rate, stepUs: state.stepUs, eye: [state.eyeW, state.eyeH],
        codec: state.codec, codecOrder: CODEC_ORDER.slice(),
        bitrateMbpsPerEye: state.bitrateMbps, hardwareAcceleration: 'prefer-hardware',
        latencyMode: 'realtime', maxQueue: MAX_QUEUE, yawDeg: state.yawDeg,
        maxSec: state.maxSec, cacheFrames: state.arm === 'cached' ? state.cacheSize : 0,
        warmupPairs: state.warmupPairs, epoch: state.epoch,
        matchedSequence: state.matchedSequence,
        seqFrames: state.matchedSequence ? state.seqFrames : 0,
        settleDraws: state.matchedSequence ? MATCHED_SETTLE : 0,
        poses: state.matchedSequence ? MATCHED_POSES.map((p) => ({ body: p.body, speech: p.speech })) : [],
        resyncFrame: state.matchedSequence ? MATCHED_RESYNC_FRAME : 0,
      },
      counts: {
        localSeq: state.localSeq, rendered: state.rendered,
        renderCallsMeasurement: state.renderCallsMeasurement,
        cacheFillDraws: state.cacheFillDraws,
        controlDraws: state.controlDraws,
        encodeCalls: state.encodeCalls, callbacksL: state.callbacksL,
        callbacksR: state.callbacksR, admittedPairs: state.admittedPairs,
        admittedPostWarmup: state.admittedPostWarmup,
        uniqueTs: seenTs.size, bytesL: state.bytesL, bytesR: state.bytesR,
        droppedPreAdmission: state.droppedPreAdmission,
        droppedMismatch: state.droppedMismatch,
        pendingOverflows: state.pendingOverflows,
        backpressureSkips: state.backpressureSkips,
        queueL: state.queueL, queueR: state.queueR,
      },
      rates: {
        admittedPerSec: state.admittedPostWarmup / measSec,
        bytesPerSecL: state.bytesL / measSec, bytesPerSecR: state.bytesR / measSec,
      },
      statsPostWarmup: {
        callbackLMs: { p50: q(cbL, 50), p95: q(cbL, 95), mean: mean(cbL), n: cbL.length },
        callbackRMs: { p50: q(cbR, 50), p95: q(cbR, 95), mean: mean(cbR), n: cbR.length },
        laterEyeMs: { p50: q(laterMsRing, 50), p95: q(laterMsRing, 95), mean: mean(laterMsRing), n: laterMsRing.length },
        bytesL: { p50: q(bytesLRing, 50), p95: q(bytesLRing, 95), mean: mean(bytesLRing), n: bytesLRing.length },
        bytesR: { p50: q(bytesRRing, 50), p95: q(bytesRRing, 95), mean: mean(bytesRRing), n: bytesRRing.length },
        queueMax: { p50: q(queueRing, 50), p95: q(queueRing, 95), mean: mean(queueRing), n: queueRing.length },
        tickMs: { p50: q(tickRing, 50), p95: q(tickRing, 95), mean: mean(tickRing), n: tickRing.length },
        renderMs: { p50: q(renderRing, 50), p95: q(renderRing, 95), mean: mean(renderRing), n: renderRing.length },
        enqueueMs: { p50: q(enqueueRing, 50), p95: q(enqueueRing, 95), mean: mean(enqueueRing), n: enqueueRing.length },
      },
      limits: state.matchedSequence ? [
        'matched-sequence: both arms encode the SAME ' + state.seqFrames + '-entry schedule cycling 4 fixed poses (frames 1001..1004); K=4 retained bitmaps, VRAM constant vs schedule length',
        'live arm per tick: sealed preview pin + ' + MATCHED_SETTLE + ' settle draws then atlas VideoFrame + dual crops; cached arm per tick: same preview pin (CPU-only, no draw) + retained-bitmap VideoFrame + same dual crops; delta = no GPU live draw + retained memory origin',
        'clone/actor time is preview-owned after the (0,0) resync (no wall-clock animation on this path); pixel-exactness is NOT asserted — compare matched-slot control PNG hashes offline (parked after stop, outside the compare rings)',
        'no pose/gateway identity: localSeq only; capture-identity proof remains live-lane owned',
      ] : state.arm === 'cached' ? [
        'cached arm repeats K=' + state.cacheSize + ' retained frames; temporal prediction may look artificially coherent vs live varying content',
        'cached measurement window performs zero render() calls by design (renderCallsMeasurement=0 or fail)',
        'no pose/gateway identity: localSeq only; capture-identity proof remains live-lane owned',
      ] : [
        'live arm animation is sealed live wall-clock (dense-motion + live speech + clone wall-clock), not scripted previewTime',
        'no pose/gateway identity: localSeq only; capture-identity proof remains live-lane owned',
      ],
    };
  }
  function status() {
    const c = {};
    for (const k in state) c[k] = state[k];
    c.cacheSize = cacheBitmaps.length;
    c.pendingL = pendL.size; c.pendingR = pendR.size; c.captures = captures.size;
    return c;
  }
  return { start: start, stop: stop, status: status, summary: summary, captureFinalPng: captureFinalPng, parkMatchedSlot: parkMatchedSlot };
})();
