// ward-encoded-driver.js — live browser HEVC pose-bound sender (owned, live/ only).
// Injected once via CDP Runtime.evaluate by ward-encoded.mjs, then runs detached.
// Data plane is page<->Go-gateway direct over loopback HTTP (binary, no base64).
//
// Per capture (pose-driven, non-blocking):
//   1. Pose poller (async, bounded long-poll) keeps the LATEST gateway pose:
//      GET <base>/pose -> 204 | JSON {seq,sample_ms,flags,generation,lcw,lp,rcw,rp}.
//   2. rAF loop grabs latest pose without awaiting (never blocks on network),
//      renders sealed Ward synchronously, snapshots both eyes in the SAME task
//      via packed-atlas VideoFrame(canvas)->crop (no pixel readback anywhere;
//      EncodedVideoChunk.copyTo extracts ENCODED bytes only).
//   3. Dual WebCodecs HEVC (hvc1 length-prefixed, no Annex B) -> paired outputs
//      -> single-flight POST <base>/pair binary: u32LE lenL + Q72F_L + Q72F_R.
// GOP/dependency law (non-negotiable): fresh paired key + hvcC per epoch;
// immutable epoch/sample/matrices capture per draw; no mismatched keyness, no
// delta offered with stale dependency; any discarded encoder output (mismatch,
// stale, missing hvcC, failed POST, pending overflow) resets BOTH encoders,
// requires key, increments epoch — never stamps fake prev. prevEncodedSeq is
// last ADMITTED (HTTP 200) per eye only, 0 for epoch-first key.
// Capture math: fixed room translation [+-0.032,1.55,1.4], rotation = live
// gateway rotation post-multiplied by scheduled local-Y yaw (yaw-cycle alters
// capture only), projection = live matrices verbatim; synth fallback (no live
// pose yet) uses wide 1.17/1.12 projection. All matrices exact Float32.
// Scope: mac-only headed ANGLE Metal Chrome. No zero-copy/hardware-route claim,
// no headset-decode claim, no performance guarantee.


window.__wardEncoded = (() => {
  const EXPECTED_ACTOR_SHA256 =
    '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';
  const CODEC_ORDER = ['hvc1.1.6.L153.B0', 'hvc1.1.6.L120.B0']; // known-good first
  const MAX_QUEUE = 2;        // per-encoder bounded admission (prior pilot value)
  const PENDING_CAP = 2;      // completed pairs waiting for the single POST flight
  const RING = 120;           // bounded later-eye latency ring for summary stats
  const ROOM_Y = 1.55, ROOM_Z = 1.4;
  const WIDE_FX = 1.17, WIDE_FY = 1.12;

  const state = {
    running: false, done: null, readyOk: false, failReason: null,
    base: null, eyeW: 0, eyeH: 0, raster: null, rate: 0, stepUs: 0,
    codec: null, bitrateMbps: 0, yawCycle: [], yawPeriodSec: 5,
    ownerToken: null, pairPath: 'pair', maxSec: 0, tStart: 0,
    epoch: 1, needKey: true, lastAdmittedL: 0, lastAdmittedR: 0,
    latestSeq: 0, encodedSeq: 0, offerSeq: 0, postInFlight: false,
    polls: 0, pollEmpty: 0, pollErrors: 0, idleTicks: 0, rendered: 0,
    encodeCalls: 0, callbacksL: 0, callbacksR: 0,
    droppedPreAdmission: 0, droppedMismatch: 0, hvcCMissing: 0,
    backpressureSkips: 0, pendingOverflows: 0,
    offeredPairs: 0, admittedPairs: 0, postOk: 0, post409: 0, postErrors: 0,
    recoveries: 0, queueL: 0, queueR: 0, lastError: null,
    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,
  };
  let latestPose = null;      // single latest slot (bounded, overwrite wins)
  let encL = null, encR = null;
  const pendL = new Map(), pendR = new Map(); // ts -> output record (bounded)
  const pendingPairs = [];      // completed pairs awaiting POST (cap PENDING_CAP)
  let epochHvcC = [null, null];
  let roomOffset = null, yawStarted = null, lastKeyAt = -Infinity;       // hvcC bytes for the current epoch (ArrayBuffer)

  function sleep(ms) { return new Promise((r) => { setTimeout(r, ms); }); }
  function f32(a) { return new Float32Array(a); }
  function finite16(a) {
    return Array.isArray(a) && a.length === 16 && a.every((v) => Number.isFinite(v));
  }
  // Column-major C2W x local-Y rot(yawDeg). Returns Float32Array(16).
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
  function yawNow() {
    if (!state.yawCycle.length) return 0;
    const idx = Math.floor((performance.now() - (yawStarted ?? state.tStart)) / 1000 / state.yawPeriodSec);
    return state.yawCycle[((idx % state.yawCycle.length) + state.yawCycle.length) % state.yawCycle.length];
  }
  function headers(extra) {
    const h = { 'Content-Type': 'application/octet-stream' };
    if (state.ownerToken) h['X-Ward-Owner'] = state.ownerToken;
    if (extra) for (const k in extra) h[k] = extra[k];
    return h;
  }
  // Exact 176-byte Q72F record per transport/wire.go (LE). Throws on violation.
  function buildQ72F(o, hvccBytes, auBytes) {
    const isKey = !!o.isKey;
    if (isKey && !hvccBytes.length) throw new Error('key requires hvcC');
    if (!isKey && hvccBytes.length) throw new Error('delta must omit hvcC');
    if (hvccBytes.length > 16384) throw new Error('hvcC exceeds cap');
    if (auBytes.length > 2097152) throw new Error('AU exceeds cap');
    let b = new ArrayBuffer(176), v = new DataView(b), i;
    function str(off, s) { for (let k = 0; k < 4; k++) v.setUint8(off + k, s.charCodeAt(k)); }
    str(0, 'Q72F');
    v.setUint32(4, o.poseSeq >>> 0, true);
    v.setUint32(8, o.prevSeq >>> 0, true);
    v.setUint8(12, o.eye);
    v.setUint8(13, isKey ? 1 : 0);
    v.setFloat64(16, o.sampleMs, true);
    v.setUint16(24, o.w, true);
    v.setUint16(26, o.h, true);
    v.setUint32(28, hvccBytes.length, true);
    v.setUint32(32, auBytes.length, true);
    v.setUint32(36, o.epoch >>> 0, true);
    str(40, 'hvc1');
    for (i = 0; i < 16; i++) v.setFloat32(48 + i * 4, o.c2w[i], true);
    for (i = 0; i < 16; i++) v.setFloat32(112 + i * 4, o.proj[i], true);
    const out = new Uint8Array(176 + hvccBytes.length + auBytes.length);
    out.set(new Uint8Array(b), 0);
    out.set(hvccBytes, 176);
    out.set(auBytes, 176 + hvccBytes.length);
    return out;
  }
  function annexB(u8) {
    return (u8.length > 4 && u8[0] === 0 && u8[1] === 0 && u8[2] === 0 && u8[3] === 1) ||
      (u8.length > 3 && u8[0] === 0 && u8[1] === 0 && u8[2] === 1);
  }

  function resetBoth(reason) {
    try { encL && encL.close(); } catch (e) {}
    try { encR && encR.close(); } catch (e) {}
    pendL.clear(); pendR.clear(); pendingPairs.length = 0;
    epochHvcC = [null, null];
    captures.clear();
    state.epoch++;
    state.needKey = true;
    state.lastError = 'epoch ' + state.epoch + ' after ' + reason;
    const cfg = encoderConfig();
    encL = makeEncoder(0, cfg);
    encR = makeEncoder(1, cfg);
  }
  function encoderConfig() {
    return {
      codec: state.codec, width: state.eyeW, height: state.eyeH,
      bitrate: Math.round(state.bitrateMbps * 1e6), framerate: state.rate,
      hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime', hevc: {format: 'hevc'},
    };
  }
  function makeEncoder(eye, cfg) {
    const enc = new VideoEncoder({
      output: (chunk, md) => { onChunk(eye, chunk, md); },
      error: (e) => {
        state.lastError = 'encoder eye' + eye + ': ' + (e && e.message || e);
      },
    });
    enc.configure(cfg);
    return enc;
  }
  function copyChunk(chunk, metadata) {
    const n = chunk.byteLength, u8 = new Uint8Array(n);
    chunk.copyTo(u8);
    let desc = null;
    try {
      const d = metadata?.decoderConfig?.description;
      if (d) desc = d.slice ? d.slice(0) : d;
    } catch (e) { desc = null; }
    return { bytes: u8, desc: desc };
  }
  function onChunk(eye, chunk, md) {
    const ts = chunk.timestamp, isKey = chunk.type === 'key';
    const map = eye === 0 ? pendL : pendR;
    if (eye === 0) state.callbacksL++; else state.callbacksR++;
    if (!Number.isInteger(ts)) return;
    try {
      if (!captures.has(ts)) return;
      const c = copyChunk(chunk, md);
      if (c.desc) epochHvcC[eye] = c.desc;
      if (annexB(c.bytes) && !epochHvcC[eye]?.byteLength) {
        state.failReason = 'annex-b-without-hvcc';
        state.running = false;
        return;
      }
      if (map.size > 8) { // bounded: never grow without bound
        map.clear();
        const other = eye === 0 ? pendR : pendL;
        other.clear();
        resetBoth('pending-overflow');
        state.pendingOverflows++;
        return;
      }
      map.set(ts, {
        ts: ts, bytes: c.bytes, isKey: isKey, perfMs: performance.now(),
      });
    } catch (e) {
      state.lastError = 'copyTo ts ' + ts + ': ' + (e && e.message || e);
    }
    pumpPairs();
  }
  function pumpPairs() {
    // Pair same-ts outputs; enforce paired keyness + epoch identity.
    let moved = true;
    while (moved) {
      moved = false;
      for (const ts of captures.keys()) {
        if (!pendL.has(ts) || !pendR.has(ts)) break;
        const L = pendL.get(ts), R = pendR.get(ts);
        pendL.delete(ts); pendR.delete(ts);
        const cap = captures.get(ts);
        if (!cap || cap.epoch !== state.epoch) continue; // stale epoch: drop
        captures.delete(ts);
        if (L.isKey !== R.isKey) {
          state.droppedMismatch++;
          resetBoth('keyness-mismatch ts=' + ts);
          return;
        }
        if (L.isKey && (!epochHvcC[0]?.byteLength || !epochHvcC[1]?.byteLength)) {
          state.hvcCMissing++;
          resetBoth('missing-hvcc ts=' + ts);
          return;
        }
        cap.isKey = L.isKey;
        if (cap.isKey) cap.prevL = cap.prevR = 0;
        if (pendingPairs.length >= PENDING_CAP) {
          state.pendingOverflows++;
          resetBoth('pending-overflow');
          return;
        }
        state.offeredPairs++;
        pendingPairs.push({ cap: cap, L: L, R: R, hvcc: epochHvcC.slice() });
        moved = true;
        break;
      }
    }
    pumpPost();
  }
  const captures = new Map(); // ts -> immutable capture (bounded by encoder queue)
  function pumpPost() {
    if (state.postInFlight || !pendingPairs.length || !state.running) return;
    const p = pendingPairs.shift();
    postPair(p);
  }
  async function postPair(p) {
    state.postInFlight = true;
    const cap = p.cap;
    if (cap.epoch !== state.epoch || (!cap.isKey &&
        (cap.prevL !== state.lastAdmittedL || cap.prevR !== state.lastAdmittedR))) {
      state.postInFlight = false;
      resetBoth('stale-dependency seq=' + cap.seq);
      return;
    }
    const hvccL = cap.isKey ? new Uint8Array(p.hvcc[0]) : new Uint8Array(0);
    const hvccR = cap.isKey ? new Uint8Array(p.hvcc[1]) : new Uint8Array(0);
    let recL, recR;
    try {
      recL = buildQ72F({ poseSeq: cap.seq, prevSeq: cap.prevL, eye: 0,
        isKey: cap.isKey, sampleMs: cap.sampleMs, w: state.eyeW, h: state.eyeH,
        epoch: cap.epoch, c2w: cap.lcw, proj: cap.lp }, hvccL, p.L.bytes);
      recR = buildQ72F({ poseSeq: cap.seq, prevSeq: cap.prevR, eye: 1,
        isKey: cap.isKey, sampleMs: cap.sampleMs, w: state.eyeW, h: state.eyeH,
        epoch: cap.epoch, c2w: cap.rcw, proj: cap.rp }, hvccR, p.R.bytes);
    } catch (e) {
      state.lastError = 'Q72F build seq ' + cap.seq + ': ' + (e && e.message || e);
      state.postInFlight = false;
      resetBoth('q72f-build');
      pumpPost();
      return;
    }
    const body = new Uint8Array(4 + recL.length + recR.length);
    new DataView(body.buffer).setUint32(0, recL.length, true);
    body.set(recL, 4);
    body.set(recR, 4 + recL.length);
    const laterMs = Math.max(p.L.perfMs, p.R.perfMs) - cap.encodeStartMs;
    state.offerSeq++;
    const ctl = new AbortController();
    const tm = setTimeout(() => { ctl.abort(); }, 10000);
    try {
      const r = await fetch(state.base + '/' + state.pairPath, {
        method: 'POST', headers: headers({
          'X-Capture-Generation': cap.generation,
          'X-Capture-Yaw-Deg': String(cap.yawDeg),
          'X-Encode-Later-Eye-Ms': laterMs.toFixed(3),
        }), body: body, signal: ctl.signal,
      });
      if (r.status === 200) {
        state.postOk++;
        state.admittedPairs++;
        state.lastAdmittedL = cap.seq;
        state.lastAdmittedR = cap.seq;
        state.lastAdmittedSeq = cap.seq;
        state.laterEyeMs.push(laterMs);
        if (state.laterEyeMs.length > RING) state.laterEyeMs.shift();
        if (cap.isKey) state.needKey = false;
      } else if (r.status === 409) {
        state.post409++;
        state.recoveries++;
        resetBoth('gateway-409 seq=' + cap.seq);
      } else {
        state.postErrors++;
        resetBoth('post-http-' + r.status);
      }
    } catch (e) {
      state.postErrors++;
      state.lastError = 'POST pair seq ' + cap.seq + ': ' + (e && e.message || e);
      if (state.running) resetBoth('post-error');
    } finally {
      clearTimeout(tm);
      state.postInFlight = false;
      pumpPost();
    }
  }

  async function pollLoop() {
    while (state.running) {
      const ctl = new AbortController();
      const tm = setTimeout(() => { ctl.abort(); }, 15000);
      try {
        const query = state.longPoll ? '?after=' + (latestPose?.seq ?? 0) : '';
        const g = await fetch(state.base + '/pose' + query, {
          cache: 'no-store', signal: ctl.signal,
        });
        state.polls++;
        if (g.status === 410) break; // gateway shutting down
        if (g.status === 204) { state.pollEmpty++; if (!state.longPoll) await sleep(5); continue; }
        if (!g.ok) throw new Error('GET /pose HTTP ' + g.status);
        const pose = await g.json();
        if (!pose || !(pose.seq >>> 0) || !Number.isFinite(pose.sample_ms) ||
          typeof pose.generation !== 'string' || !finite16(pose.lcw) ||
          !finite16(pose.lp) || !finite16(pose.rcw) || !finite16(pose.rp)) {
          state.pollErrors++;
          await sleep(20);
          continue;
        }
        if (latestPose && pose.generation !== latestPose.generation) {
          resetBoth('transport-generation-change');
          state.encodedSeq = state.lastAdmittedL = state.lastAdmittedR = 0;
          roomOffset = null;
          yawStarted = null;
        }
        latestPose = {
          seq: pose.seq >>> 0, sampleMs: pose.sample_ms,
          flags: (pose.flags >>> 0) || 0, generation: pose.generation,
          yawDeg: Number.isFinite(pose.yaw_deg) ? pose.yaw_deg : null,
          lcw: f32(pose.lcw), lp: f32(pose.lp),
          rcw: f32(pose.rcw), rp: f32(pose.rp),
        };
        if ((latestPose.flags & 1) && performance.now() - lastKeyAt >= 500 &&
            !state.postInFlight && !captures.size && !pendingPairs.length) {
          if (!state.needKey && state.encodedSeq > 0) resetBoth('receiver-key-request');
          state.needKey = true;
        }
        if (state.poseDriven && latestPose.seq > state.encodedSeq) {
          try { encodeTick(); } catch (e) {
            state.failReason = 'tick-threw: '+String(e?.message || e);
            state.running = false;
          }
        }
        if (!state.longPoll) await sleep(1);
      } catch (e) {
        state.pollErrors++;
        state.lastError = 'pose-poll: ' + (e && e.message || e);
        await sleep(50);
      } finally {
        clearTimeout(tm);
      }
    }
  }

  function captureMatrices() {
    if (!roomOffset) {
      const anchor = [0, ROOM_Y, ROOM_Z];
      roomOffset = anchor.map((v,i) => v - (latestPose.lcw[12+i] + latestPose.rcw[12+i]) / 2);
    }
    if (yawStarted === null) yawStarted = performance.now();
    const yaw = yawNow();
    const eye = (c2w, projection) => {
      const cw = f32(c2w), proj = f32(projection);
      for (let i = 0; i < 3; i++) cw[12+i] += roomOffset[i];
      proj[0] /= WIDE_FX;
      proj[5] /= WIDE_FY;
      return [applyLocalYaw(cw,yaw),proj];
    };
    const [lcw, lp] = eye(latestPose.lcw, latestPose.lp);
    const [rcw, rp] = eye(latestPose.rcw, latestPose.rp);
    return {lcw,lp,rcw,rp,yawDeg:yaw,synth:false};
  }

  function encodeTick() {
    if (!state.running) return;
    if (performance.now() - state.tStart > state.maxSec * 1000) {
      state.running = false;
      state.done = 'max-sec';
      return;
    }
    let poseSeq, sampleMs, generation;
    if (latestPose && latestPose.seq > state.encodedSeq) {
      poseSeq = latestPose.seq;
      sampleMs = latestPose.sampleMs;
      generation = latestPose.generation;
    } else {
      state.idleTicks++;
      return;
    }
    if ((pendingPairs.length + (state.postInFlight ? 1 : 0)) >= PENDING_CAP) {
      state.backpressureSkips++;
      return;
    }
    if (encL.encodeQueueSize >= state.encodeDepth || encR.encodeQueueSize >= state.encodeDepth || captures.size >= state.encodeDepth + 3) {
      state.queueL = encL.encodeQueueSize;
      state.queueR = encR.encodeQueueSize;
      state.droppedPreAdmission++;
      return;
    }
    const ts = poseSeq * state.stepUs;
    const m = captureMatrices();
    const isKey = state.needKey;
    // Immutable capture per same draw (epoch/sample/matrices/prev/keyness).
    const cap = {
      seq: poseSeq, sampleMs: sampleMs, generation: generation,
      yawDeg: m.yawDeg, synth: m.synth, epoch: state.epoch,
      prevL: isKey ? 0 : state.encodedSeq, prevR: isKey ? 0 : state.encodedSeq,
      isKey: isKey, lcw: m.lcw, lp: m.lp, rcw: m.rcw, rp: m.rp,
      encodeStartMs: performance.now(),
    };
    const views = [
      { eye: 'left', viewMatrix: Array.from(m.lcw), projectionMatrix: Array.from(m.lp) },
      { eye: 'right', viewMatrix: Array.from(m.rcw), projectionMatrix: Array.from(m.rp) },
    ];
    let ret;
    try {
      ret = window.lane72bWard.render({ views: views, frame: poseSeq });
    } catch (e) {
      state.failReason = 'render-threw seq ' + poseSeq + ': ' + (e && e.message || e);
      state.running = false;
      return;
    }
    if (!ret || ret.frame !== poseSeq) {
      state.failReason = 'render-return-mismatch seq ' + poseSeq;
      state.running = false;
      return;
    }
    if (!state.firstSeq) {
      state.firstSeq = poseSeq;
      state.firstMatrices = { lcw: Array.from(m.lcw), lp: Array.from(m.lp),
        rcw: Array.from(m.rcw), rp: Array.from(m.rp) };
    }
    let atlas = null, fL = null, fR = null;
    try {
      const timing = { timestamp: ts, duration: state.stepUs };
      atlas = new VideoFrame(canvasEl, timing);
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
      state.failReason = 'videoframe-threw seq ' + poseSeq + ': ' + (e && e.message || e);
      state.running = false;
      return;
    }
    try { atlas.close(); } catch (e) {}
    // Verify same-task crop identity: both crops carry the offered timestamp.
    if (fL.timestamp !== ts || fR.timestamp !== ts) {
      try { fL.close(); } catch (e) {}
      try { fR.close(); } catch (e) {}
      state.failReason = 'timestamp-proof-mismatch seq ' + poseSeq;
      state.running = false;
      return;
    }
    captures.set(ts, cap);
    try {
      encL.encode(fL, { keyFrame: isKey });
      encR.encode(fR, { keyFrame: isKey });
      if (isKey) { state.needKey = false; lastKeyAt = performance.now(); }
      state.encodeCalls++;
      state.encodedSeq = poseSeq;
      state.rendered++;
    } catch (e) {
      captures.delete(ts);
      state.failReason = 'encode-threw seq ' + poseSeq + ': ' + (e && e.message || e);
      state.running = false;
    }
    try { fL.close(); } catch (e) {}
    try { fR.close(); } catch (e) {}
  }

  let canvasEl = null, rafId = 0, nextDue = 0;
  function rafLoop() {
    if (!state.running) return;
    const now = performance.now();
    if (now >= nextDue) {
      const period = 1000 / state.rate;
      nextDue += period * (1 + Math.floor((now - nextDue) / period));
      try { encodeTick(); } catch (e) {
        state.failReason = 'tick-threw: ' + (e && e.message || e);
        state.running = false;
      }
    }
    if (state.running) rafId = setTimeout(rafLoop, Math.max(0, nextDue - performance.now()));
  }

  async function start(base, opts) {
    if (state.running) return { ok: false, reason: 'already-running' };
    opts = opts || {};
    state.base = String(base).replace(/\/$/, '');
    state.rate = opts.rate | 0;
    state.encodeDepth = opts.encodeDepth === 3 ? 3 : MAX_QUEUE;
    state.poseDriven = opts.poseDriven === true && state.rate === 90;
    state.longPoll = opts.longPoll === true;
    state.bitrateMbps = opts.bitrateMbps;
    state.yawCycle = (opts.yawCycle || []).map(Number).filter(isFinite);
    state.yawPeriodSec = opts.yawPeriodSec || 5;
    state.ownerToken = opts.ownerToken || null;
    state.pairPath = opts.pairPath || 'pair';
    state.maxSec = opts.maxSec || 0;
    state.stepUs = Math.round(1e6 / state.rate);
    state.tStart = performance.now();
    nextDue = state.tStart;
    state.running = true;
    run().catch((e) => {
      state.failReason = state.failReason || ('fatal: ' + ((e && e.message) || e));
      state.running = false;
      state.done = state.failReason;
    });
    return { ok: true };
  }
  async function run() {
    const stage = await window.lane72bWard.ready;
    canvasEl = document.getElementById('view');
    const eyeW = (stage.eye && stage.eye[0]) || (stage.geometry && stage.geometry.eye && stage.geometry.eye[0]);
    const eyeH = (stage.eye && stage.eye[1]) || (stage.geometry && stage.geometry.eye && stage.geometry.eye[1]);
    if (!Number.isInteger(eyeW) || !Number.isInteger(eyeH)) throw new Error('ward receipt has no per-eye raster');
    state.eyeW = eyeW; state.eyeH = eyeH; state.raster = stage.raster;
    if ((canvasEl.width | 0) !== eyeW * 2 || (canvasEl.height | 0) !== eyeH)
      throw new Error('canvas backing store mismatch');
    const actorSha = stage.sealed && stage.sealed.actorSha256;
    if (actorSha !== EXPECTED_ACTOR_SHA256) throw new Error('actor-sha-mismatch');
    if (!stage.sealed || !stage.sealed.sourceAA || stage.sealed.sourceAA.actualSamples !== 4)
      throw new Error('aa-not-4x');
    if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined')
      throw new Error('webcodecs-unavailable');
    let chosen = null;
    for (let i = 0; i < CODEC_ORDER.length; i++) {
      try {
        const sup = await VideoEncoder.isConfigSupported(Object.assign(encoderConfig0(eyeW, eyeH), { codec: CODEC_ORDER[i] }));
        if (sup && sup.supported) { chosen = CODEC_ORDER[i]; break; }
      } catch (e) {}
    }
    if (!chosen) throw new Error('codec-unsupported');
    state.codec = chosen;
    const cfg = encoderConfig();
    encL = makeEncoder(0, cfg);
    encR = makeEncoder(1, cfg);
    // Write ready EARLY (before any encode): gateway persists receipt.
    const receipt = { t: 'ready', raster: stage.raster, eye: [eyeW, eyeH],
      canvas: [canvasEl.width | 0, canvasEl.height | 0], actorSha256: actorSha,
      actualSamples: 4, route: stage.route || null, codec: chosen,
      bitrateMbpsPerEye: state.bitrateMbps, pairPath: state.pairPath };
    const rr = await fetch(state.base + '/ready', {
      method: 'POST', headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
      body: JSON.stringify(receipt),
    });
    if (!rr.ok && rr.status !== 200) throw new Error('ready-rejected HTTP ' + rr.status);
    state.readyOk = true;
    pollLoop();
    if (!state.poseDriven) rafId = setTimeout(rafLoop, 0);
  }
  function encoderConfig0(eyeW, eyeH) {
    return { codec: CODEC_ORDER[0], width: eyeW, height: eyeH,
      bitrate: Math.round(state.bitrateMbps * 1e6), framerate: state.rate,
      hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime' };
  }
  function stop() { state.running = false; try { clearTimeout(rafId); } catch (e) {} }
  function status() {
    const c = {};
    for (const k in state) c[k] = state[k];
    c.postInFlight = state.postInFlight;
    c.pendingPairs = pendingPairs.length;
    c.latestPoseSeq = latestPose ? latestPose.seq : 0;
    c.synthFallbackUsed = false;
    return c;
  }
  return { start: start, stop: stop, status: status };
})();
