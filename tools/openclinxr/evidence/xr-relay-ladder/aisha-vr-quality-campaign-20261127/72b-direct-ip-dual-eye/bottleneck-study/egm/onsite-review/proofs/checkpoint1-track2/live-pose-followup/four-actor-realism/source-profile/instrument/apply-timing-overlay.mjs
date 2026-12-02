// apply-timing-overlay.mjs — instrument-only applier for Mac source timing.
// Usage: node apply-timing-overlay.mjs --in DRIVER.js --out DRIVER.timed.js
//        node apply-timing-overlay.mjs --mjs-in ward-encoded.mjs --mjs-out ward-encoded.mjs
// Patches private copies only (per-job TMPDIR overlay). Stock files untouched.
// Anchors mirror the staged live driver (ward-encoded-driver.js) and control
// plane (ward-encoded.mjs). Fails loudly on anchor drift.
import fs from 'node:fs';

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) o[a.slice(2)] = argv[++i] ?? null;
  }
  return o;
}

const TIMING_LIB = `
/* ---- source-timing overlay (instrument diagnostic, no visual change) ----
 * Minimal per-admission performance.now stamps around existing boundaries:
 * kick entry, capture matrices, sealed GL render, VideoFrame+crop admission,
 * encode() submit. Sparse WebGL2 EXT_disjoint_timer_query (1/16) polled
 * without sync; bounded rings; disjoint/unsupported accounted. No readback,
 * no waits, no per-frame observer work beyond stamps. */
const SRC_T = {
  enabled: true, gpuEvery: 16,
  recs: [], REC_CAP: 4096, droppedRecs: 0,
  gpuSupported: null, gpuDisjoint: 0, gpuSamples: 0, gpuPending: [], GPU_CAP: 64,
};
let srcGl = null, srcExt = null, srcGpuInit = false;
function srcGpuInitIfNeeded() {
  if (srcGpuInit) return;
  srcGpuInit = true;
  try {
    if (typeof canvasEl === 'undefined' || !canvasEl) { SRC_T.gpuSupported = false; return; }
    const gl = canvasEl.getContext('webgl2');
    if (!gl) { SRC_T.gpuSupported = false; return; }
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    if (!ext) { SRC_T.gpuSupported = false; return; }
    srcGl = gl; srcExt = ext; SRC_T.gpuSupported = true;
  } catch (e) { SRC_T.gpuSupported = false; }
}
function srcGpuBegin(seq) {
  if (SRC_T.gpuSupported !== true) return null;
  if ((seq % SRC_T.gpuEvery) !== 0) return null;
  try {
    if (srcGl.getParameter(srcExt.GPU_DISJOINT_EXT)) { SRC_T.gpuDisjoint++; return null; }
    const q = srcGl.createQuery();
    if (!q) return null;
    srcGl.beginQuery(srcExt.TIME_ELAPSED_EXT, q);
    return q;
  } catch (e) { return null; }
}
function srcGpuEndToSeq(q, seq) {
  if (!q) return;
  try { srcGl.endQuery(srcExt.TIME_ELAPSED_EXT); }
  catch (e) { try { srcGl.deleteQuery(q); } catch (x) {} return; }
  if (SRC_T.gpuPending.length >= SRC_T.GPU_CAP) {
    const old = SRC_T.gpuPending.shift();
    try { srcGl.deleteQuery(old.q); } catch (x) {}
  }
  SRC_T.gpuPending.push({ q: q, seq: seq });
}
function srcGpuPoll() {
  if (SRC_T.gpuSupported !== true || !SRC_T.gpuPending.length) return;
  try {
    if (srcGl.getParameter(srcExt.GPU_DISJOINT_EXT)) {
      for (const p of SRC_T.gpuPending) { try { srcGl.deleteQuery(p.q); } catch (x) {} }
      SRC_T.gpuPending.length = 0;
      SRC_T.gpuDisjoint++;
      return;
    }
    for (let i = SRC_T.gpuPending.length - 1; i >= 0; i--) {
      const p = SRC_T.gpuPending[i];
      let avail = false;
      try { avail = srcGl.getQueryParameter(p.q, srcGl.QUERY_RESULT_AVAILABLE); } catch (e) { avail = false; }
      if (!avail) continue;
      let ns = null;
      try { ns = srcGl.getQueryParameter(p.q, srcGl.QUERY_RESULT); } catch (e) { ns = null; }
      SRC_T.gpuPending.splice(i, 1);
      try { srcGl.deleteQuery(p.q); } catch (x) {}
      if (typeof ns === 'number' && Number.isFinite(ns)) {
        for (let j = SRC_T.recs.length - 1; j >= 0; j--) {
          if (SRC_T.recs[j].seq === p.seq) { SRC_T.recs[j].gpuNs = ns; break; }
        }
        SRC_T.gpuSamples++;
      }
    }
  } catch (e) {}
}
function srcPushRec(r) {
  if (SRC_T.recs.length >= SRC_T.REC_CAP) { SRC_T.recs.shift(); SRC_T.droppedRecs++; }
  SRC_T.recs.push(r);
}
function srcQuant(a, q) {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
}
function srcSummary() {
  const ck = (f) => SRC_T.recs.map((r) => r[f]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const js = ck('kickToSubmitMs'), ren = ck('renderMs'), vf = ck('vfMs'), sub = ck('submitMs');
  const enc = ck('encResMs'), qd = ck('qDepth'), mat = ck('matMs');
  const gpu = ck('gpuNs').map((v) => v / 1e6);
  const mx = (a) => (a.length ? Math.max.apply(null, a) : null);
  return {
    enabled: true, n: SRC_T.recs.length, droppedRecs: SRC_T.droppedRecs,
    matMs: { p50: srcQuant(mat, 0.5), p95: srcQuant(mat, 0.95), max: mx(mat) },
    renderMs: { p50: srcQuant(ren, 0.5), p95: srcQuant(ren, 0.95), max: mx(ren) },
    vfMs: { p50: srcQuant(vf, 0.5), p95: srcQuant(vf, 0.95), max: mx(vf) },
    submitMs: { p50: srcQuant(sub, 0.5), p95: srcQuant(sub, 0.95), max: mx(sub) },
    kickToSubmitMs: { p50: srcQuant(js, 0.5), p95: srcQuant(js, 0.95), max: mx(js) },
    encResMs: { p50: srcQuant(enc, 0.5), p95: srcQuant(enc, 0.95), max: mx(enc) },
    qDepth: { p50: srcQuant(qd, 0.5), p95: srcQuant(qd, 0.95), max: mx(qd) },
    gpu: { supported: SRC_T.gpuSupported, every: SRC_T.gpuEvery,
      samples: SRC_T.gpuSamples, disjoint: SRC_T.gpuDisjoint, pending: SRC_T.gpuPending.length,
      ms: { p50: srcQuant(gpu, 0.5), p95: srcQuant(gpu, 0.95), max: mx(gpu) } },
  };
}
`;

function patchDriver(src) {
  const need = (anchor, count = 1) => {
    const n = src.split(anchor).length - 1;
    if (n !== count) throw Error(`driver anchor drift (x${n} want x${count}): ${JSON.stringify(anchor.slice(0, 80))}`);
  };
  need('  const captures = new Map(); // ts -> immutable capture (bounded by encoder queue)');
  src = src.replace(
    '  const captures = new Map(); // ts -> immutable capture (bounded by encoder queue)',
    '  const captures = new Map(); // bounded by encoder queue' + TIMING_LIB,
  );

  need('    const ts = poseSeq * state.stepUs;\n    const m = captureMatrices();');
  src = src.replace(
    '    const ts = poseSeq * state.stepUs;\n    const m = captureMatrices();',
    `    const tKick = performance.now();
    srcGpuPoll();
    if (typeof canvasEl !== 'undefined' && canvasEl && !srcGpuInit) srcGpuInitIfNeeded();
    const qDepthEntry = Math.max(encL.encodeQueueSize, encR.encodeQueueSize, captures.size,
      pendingPairs.length + (state.postInFlight ? 1 : 0));
    const ts = poseSeq * state.stepUs;
    const tMat0 = performance.now();
    const m = captureMatrices();
    const tMat1 = performance.now();
    let tR0 = 0, tR1 = 0, tVf0 = 0, tVf1 = 0, tSub0 = 0, tSub1 = 0, gpuQ = null;`,
  );

  need('    let ret;\n    try {\n      ret = window.lane72bWard.render({ views: views, frame: poseSeq });');
  src = src.replace(
    '    let ret;\n    try {\n      ret = window.lane72bWard.render({ views: views, frame: poseSeq });',
    `    let ret;
    try {
      gpuQ = (SRC_T.gpuSupported !== false && (poseSeq % SRC_T.gpuEvery) === 0 && typeof canvasEl !== 'undefined' && canvasEl)
        ? srcGpuBegin(poseSeq) : null;
      tR0 = performance.now();
      ret = window.lane72bWard.render({ views: views, frame: poseSeq });
      tR1 = performance.now();
      if (gpuQ) srcGpuEndToSeq(gpuQ, poseSeq);`,
  );

  need('    let atlas = null, fL = null, fR = null;\n    try {\n      const timing = { timestamp: ts, duration: state.stepUs };');
  src = src.replace(
    '    let atlas = null, fL = null, fR = null;\n    try {\n      const timing = { timestamp: ts, duration: state.stepUs };',
    `    let atlas = null, fL = null, fR = null;
    tVf0 = performance.now();
    try {
      const timing = { timestamp: ts, duration: state.stepUs };`,
  );

  need(`    captures.set(ts, cap);
    try {
      encL.encode(fL, { keyFrame: isKey });
      encR.encode(fR, { keyFrame: isKey });
      if (isKey) { state.needKey = false; lastKeyAt = performance.now(); }
      state.encodeCalls++;
      state.encodedSeq = poseSeq;
      state.rendered++;`);
  src = src.replace(
    `    captures.set(ts, cap);
    try {
      encL.encode(fL, { keyFrame: isKey });
      encR.encode(fR, { keyFrame: isKey });
      if (isKey) { state.needKey = false; lastKeyAt = performance.now(); }
      state.encodeCalls++;
      state.encodedSeq = poseSeq;
      state.rendered++;`,
    `    tVf1 = performance.now();
    cap.tSubmitMs = 0;
    captures.set(ts, cap);
    tSub0 = performance.now();
    try {
      encL.encode(fL, { keyFrame: isKey });
      encR.encode(fR, { keyFrame: isKey });
      if (isKey) { state.needKey = false; lastKeyAt = performance.now(); }
      state.encodeCalls++;
      state.encodedSeq = poseSeq;
      state.rendered++;
      tSub1 = performance.now();
      cap.tSubmitMs = tSub1;
      srcPushRec({ seq: poseSeq, ts: ts, matMs: tMat1 - tMat0,
        renderMs: tR1 - tR0, vfMs: tVf1 - tVf0, submitMs: tSub1 - tSub0,
        kickToSubmitMs: tSub1 - tKick, qDepth: qDepthEntry,
        encQ: Math.max(encL.encodeQueueSize, encR.encodeQueueSize),
        gpu: gpuQ ? 1 : 0 });`,
  );

  need(`        state.offeredPairs++;
        pendingPairs.push({ cap: cap, L: L, R: R, hvcc: epochHvcC.slice() });`);
  src = src.replace(
    `        state.offeredPairs++;
        pendingPairs.push({ cap: cap, L: L, R: R, hvcc: epochHvcC.slice() });`,
    `        state.offeredPairs++;
        try {
          const laterCb = Math.max(L.perfMs, R.perfMs);
          const encRes = (typeof cap.tSubmitMs === 'number' && cap.tSubmitMs > 0)
            ? (laterCb - cap.tSubmitMs) : null;
          for (let i = SRC_T.recs.length - 1; i >= 0; i--) {
            if (SRC_T.recs[i].seq === cap.seq) {
              if (typeof encRes === 'number' && Number.isFinite(encRes)) SRC_T.recs[i].encResMs = encRes;
              SRC_T.recs[i].cbLaterMs = laterCb - cap.encodeStartMs;
              break;
            }
          }
        } catch (e) {}
        pendingPairs.push({ cap: cap, L: L, R: R, hvcc: epochHvcC.slice() });`,
  );

  need(`    const laterMs = Math.max(p.L.perfMs, p.R.perfMs) - cap.encodeStartMs;
    state.offerSeq++;`);
  src = src.replace(
    `    const laterMs = Math.max(p.L.perfMs, p.R.perfMs) - cap.encodeStartMs;
    state.offerSeq++;`,
    `    const laterMs = Math.max(p.L.perfMs, p.R.perfMs) - cap.encodeStartMs;
    p.postT0 = performance.now();
    state.offerSeq++;`,
  );

  need(`    } finally {
      clearTimeout(tm);
      state.postInFlight = false;
      pumpPost();
    }`);
  src = src.replace(
    `    } finally {
      clearTimeout(tm);
      state.postInFlight = false;
      pumpPost();
    }`,
    `    } finally {
      clearTimeout(tm);
      try {
        const gwMs = performance.now() - p.postT0;
        for (let i = SRC_T.recs.length - 1; i >= 0; i--) {
          if (SRC_T.recs[i].seq === cap.seq) { SRC_T.recs[i].gwMs = gwMs; break; }
        }
      } catch (e) {}
      state.postInFlight = false;
      pumpPost();
    }`,
  );

  need(`  function status() {
    const c = {};
    for (const k in state) c[k] = state[k];`);
  src = src.replace(
    `  function status() {
    const c = {};
    for (const k in state) c[k] = state[k];`,
    `  function status() {
    const c = {};
    for (const k in state) c[k] = state[k];
    try { c.srcTiming = srcSummary(); } catch (e) { c.srcTiming = { enabled: false }; }
    if (!state.running) { try { c.srcRecs = SRC_T.recs.slice(); } catch (e) { c.srcRecs = null; } }`,
  );
  return src;
}

function patchMjs(src) {
  const anchor = '      laterEyeMs: finalStatus.laterEyeMs,\n    } : null,';
  const n = src.split(anchor).length - 1;
  if (n !== 1) throw Error(`mjs anchor drift (x${n}): laterEyeMs summary`);
  return src.replace(
    anchor,
    '      laterEyeMs: finalStatus.laterEyeMs,\n' +
    '      srcTiming: finalStatus.srcTiming || null,\n' +
    '      srcRecs: finalStatus.srcRecs || null,\n    } : null,',
  );
}

const o = args(process.argv.slice(2));
try {
  if (o.in && o.out) {
    const src = fs.readFileSync(o.in, 'utf8');
    fs.writeFileSync(o.out, patchDriver(src));
    console.log(JSON.stringify({ ok: true, kind: 'driver', out: o.out }));
  } else if (o['mjs-in'] && o['mjs-out']) {
    const src = fs.readFileSync(o['mjs-in'], 'utf8');
    fs.writeFileSync(o['mjs-out'], patchMjs(src));
    console.log(JSON.stringify({ ok: true, kind: 'mjs', out: o['mjs-out'] }));
  } else {
    throw Error('usage: --in DRIVER --out TIMED | --mjs-in MJS --mjs-out MJS');
  }
} catch (e) {
  console.error(`apply-timing-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
