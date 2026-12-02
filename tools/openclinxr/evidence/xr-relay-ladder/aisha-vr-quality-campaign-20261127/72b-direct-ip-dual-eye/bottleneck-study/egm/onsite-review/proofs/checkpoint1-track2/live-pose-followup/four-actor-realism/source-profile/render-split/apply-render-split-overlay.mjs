// apply-render-split-overlay.mjs — render-split second-stage applier.
// Composes ON TOP of the instrument timing overlay in private per-job copies
// only. Stock/sealed files untouched. All anchors fail closed on drift.
//
// Patch targets (private copies):
//   ward:   mac-lane ward.mjs.1/.4 private copy (adds opt-in inner probe that
//           wraps the synchronous sealed scene.render call; default OFF).
//   driver: instrument-timed ward-encoded-driver.js copy (sets the opt-in flag
//           + carries the split summary/recs through the EXISTING instrument
//           status/srcRecs transport; no new framework).
//   mjs:    instrument-timed ward-encoded.mjs copy (carries renderSplit +
//           splitRecs through the existing finalStatus summary transport).
//
// Usage:
//   node apply-render-split-overlay.mjs --check --ward FILE --driver FILE --mjs FILE
//   node apply-render-split-overlay.mjs --ward-in F --ward-out F --driver-in F --driver-out F --mjs-in F --mjs-out F
// Any subset of the three stages may be given. --in/--out may be the same path
// (private copies only; the script refuses sealed paths).
import fs from 'node:fs';

const SEALED_HINTS = ['xr-source-bridge-20261120-app', '/candidate/aisha-scene.mjs'];

function refuseSealed(p) {
  for (const h of SEALED_HINTS) {
    if (String(p).includes(h)) throw Error(`refusing sealed-path write: ${p}`);
  }
}

function need(src, anchor, id) {
  const n = src.split(anchor).length - 1;
  if (n !== 1) throw Error(`${id}: anchor drift (x${n} want x1): ${JSON.stringify(anchor.slice(0, 90))}`);
}

const WARD_LIB = `
/* ---- render-split probe (diagnostic, default OFF, no visual change) ----
 * Opt-in staged timing of the synchronous sealed scene.render call. Enabled
 * only when window.__WARD_RENDER_SPLIT === 1 (set by the split driver stage,
 * present only in private per-job copies) or ?renderSplit=1. Default: inert.
 * Same-clock performance.now stamps only. No GPU readbacks (no getParameter,
 * SAMPLES, contextAttributes), no per-frame logging. Bounded ring (cap 512)
 * + sparse sampling (every Nth frame, default 9 to sample both shadow phases). renderer.info.render
 * calls/triangles are JS counters (no GL work); renderer.shadowMap.needsUpdate
 * is a JS boolean read at first-eye entry marking shadow-update vs warm
 * frames from the same clock. Mixer setTime (primary path) vs update (clone
 * path) and pre-render updateMatrixWorld are split only when straightforward;
 * in-render matrix work stays inside the inclusive eye times (not subtracted).
 * prepResidualMs = total - (mixerSet + mixerUpdate + matrixPre + eyeL + eyeR
 * + resolve + reset). */
const WARD_SPLIT = {
  enabled: false, every: 9, cap: 512, recs: [], dropped: 0,
  frames: 0, installed: false, inRender: false, cur: null,
  mixerSetMs: 0, mixerSetN: 0, mixerUpdMs: 0, mixerUpdN: 0,
  matPreMs: 0, matPreN: 0, matInMs: 0, matInN: 0,
};
function wardSplitInitIfNeeded() {
  if (WARD_SPLIT.installed) return;
  WARD_SPLIT.installed = true;
  let on = false;
  try {
    on = (typeof window !== 'undefined' && window.__WARD_RENDER_SPLIT === 1) ||
      (new URLSearchParams(location.search).get('renderSplit') === '1');
  } catch (e) { on = false; }
  let every = 9;
  try {
    const q = new URLSearchParams(location.search).get('splitEvery');
    const w = (typeof window !== 'undefined') ? window.__WARD_RENDER_SPLIT_EVERY : null;
    const v = parseInt(q ?? w ?? '', 10);
    if (Number.isFinite(v) && v >= 1 && v <= 128) every = v;
  } catch (e) {}
  WARD_SPLIT.enabled = on === true;
  WARD_SPLIT.every = every;
  if (!WARD_SPLIT.enabled) return;
  try {
    const Proto = THREE.AnimationMixer.prototype;
    if (Proto && !Proto.__wardSplit) {
      Proto.__wardSplit = true;
      const origSet = Proto.setTime, origUpd = Proto.update;
      let mixerSetDepth = 0;
      Proto.setTime = function () {
        if (!WARD_SPLIT.enabled || !WARD_SPLIT.cur) return origSet.apply(this, arguments);
        const s = performance.now();
        mixerSetDepth++;
        try { return origSet.apply(this, arguments); }
        finally {
          mixerSetDepth--;
          WARD_SPLIT.mixerSetMs += performance.now() - s; WARD_SPLIT.mixerSetN++;
        }
      };
      Proto.update = function () {
        if (!WARD_SPLIT.enabled || !WARD_SPLIT.cur || mixerSetDepth > 0) return origUpd.apply(this, arguments);
        const s = performance.now(); const r = origUpd.apply(this, arguments);
        WARD_SPLIT.mixerUpdMs += performance.now() - s; WARD_SPLIT.mixerUpdN++;
        return r;
      };
    }
    const OProto = THREE.Object3D.prototype;
    if (OProto && !OProto.__wardSplit) {
      OProto.__wardSplit = true;
      const origM = OProto.updateMatrixWorld;
      let matrixDepth = 0;
      OProto.updateMatrixWorld = function () {
        if (!WARD_SPLIT.enabled || !WARD_SPLIT.cur || matrixDepth > 0) return origM.apply(this, arguments);
        const s = performance.now();
        matrixDepth++;
        try { return origM.apply(this, arguments); }
        finally {
          matrixDepth--;
          const d = performance.now() - s;
          if (WARD_SPLIT.inRender) { WARD_SPLIT.matInMs += d; WARD_SPLIT.matInN++; }
          else { WARD_SPLIT.matPreMs += d; WARD_SPLIT.matPreN++; }
        }
      };
    }
  } catch (e) { WARD_SPLIT.enabled = false; }
}
function wardSplitInstallRenderer(renderer) {
  if (!renderer || renderer.__wardSplit) return;
  renderer.__wardSplit = true;
  let infoAutoReset = null;
  try { infoAutoReset = renderer.info.autoReset; } catch (e) {}
  renderer.__wardSplitInfoAutoReset = infoAutoReset;
  const origRender = renderer.render.bind(renderer);
  const origReset = renderer.resetState.bind(renderer);
  renderer.render = function () {
    const cur = WARD_SPLIT.cur;
    if (!cur) return origRender.apply(null, arguments);
    const idx = cur.eyeCalls++;
    if (idx === 0) {
      try { cur.shadowUpdate = !!(renderer.shadowMap && renderer.shadowMap.needsUpdate); } catch (e) {}
      WARD_SPLIT.inRender = true;
    }
    let targetNull = null;
    try { targetNull = renderer.getRenderTarget() === null; } catch (e) {}
    const s = performance.now();
    const r = origRender.apply(null, arguments);
    const d = performance.now() - s;
    let calls = null, tris = null;
    try { calls = renderer.info.render.calls; tris = renderer.info.render.triangles; } catch (e) {}
    cur.calls.push({ idx: idx, ms: d, calls: calls, tris: tris, targetNull: targetNull });
    if (idx >= 2) cur.resolveMs += d;
    else if (idx === 0) cur.eyeLMs = d;
    else cur.eyeRMs = d;
    return r;
  };
  renderer.resetState = function () {
    const cur = WARD_SPLIT.cur;
    if (!cur) return origReset.apply(null, arguments);
    const s = performance.now(); const r = origReset.apply(null, arguments);
    cur.resetMs += performance.now() - s;
    return r;
  };
}
function wardSplitQuant(a, q) {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
}
function wardSplitDist(a) {
  const v = a.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!v.length) return { n: 0, p50: null, p95: null, max: null };
  return { n: v.length, p50: wardSplitQuant(v, 0.5), p95: wardSplitQuant(v, 0.95), max: Math.max.apply(null, v) };
}
function wardSplitSummary() {
  const R = WARD_SPLIT.recs;
  const sh = R.filter((r) => r.shadowUpdate === true), wa = R.filter((r) => r.shadowUpdate !== true);
  const f = (k) => R.map((r) => r[k]), g = (rows, k) => rows.map((r) => r[k]);
  return {
    enabled: WARD_SPLIT.enabled, every: WARD_SPLIT.every, n: R.length, dropped: WARD_SPLIT.dropped,
    totalMs: wardSplitDist(f('totalMs')),
    mixerSetMs: wardSplitDist(f('mixerSetMs')), mixerUpdMs: wardSplitDist(f('mixerUpdMs')),
    matPreMs: wardSplitDist(f('matPreMs')), matInMs: wardSplitDist(f('matInMs')),
    eyeLMs: wardSplitDist(f('eyeLMs')), eyeRMs: wardSplitDist(f('eyeRMs')),
    resolveMs: wardSplitDist(f('resolveMs')), resetMs: wardSplitDist(f('resetMs')),
    prepResidualMs: wardSplitDist(f('prepResidualMs')),
    eyeLTris: wardSplitDist(f('eyeLTris')), eyeRTris: wardSplitDist(f('eyeRTris')),
    resolveTris: wardSplitDist(f('resolveTris')),
    shadowFrames: sh.length, warmFrames: wa.length,
    shadowTotalMs: wardSplitDist(g(sh, 'totalMs')), warmTotalMs: wardSplitDist(g(wa, 'totalMs')),
    shadowEyeSumMs: wardSplitDist(sh.map((r) => r.eyeLMs + r.eyeRMs)),
    warmEyeSumMs: wardSplitDist(wa.map((r) => r.eyeLMs + r.eyeRMs)),
  };
}
function wardSplitWardRender(arg) {
  wardSplitInitIfNeeded();
  if (!WARD_SPLIT.enabled) return render(arg);
  try { wardSplitInstallRenderer(scene.renderer); } catch (e) {}
  WARD_SPLIT.frames++;
  if ((WARD_SPLIT.frames % WARD_SPLIT.every) !== 0) return render(arg);
  const t0 = performance.now();
  let framesBefore = null;
  try { framesBefore = scene.frames; } catch (e) {}
  WARD_SPLIT.mixerSetMs = 0; WARD_SPLIT.mixerSetN = 0;
  WARD_SPLIT.mixerUpdMs = 0; WARD_SPLIT.mixerUpdN = 0;
  WARD_SPLIT.matPreMs = 0; WARD_SPLIT.matPreN = 0;
  WARD_SPLIT.matInMs = 0; WARD_SPLIT.matInN = 0;
  const cur = { t0: t0, eyeCalls: 0, calls: [], eyeLMs: 0, eyeRMs: 0,
    resolveMs: 0, resetMs: 0, shadowUpdate: null, framesBefore: framesBefore };
  WARD_SPLIT.cur = cur;
  WARD_SPLIT.inRender = false;
  let ret = null;
  try {
    ret = render(arg);
  } finally {
    WARD_SPLIT.inRender = false;
    WARD_SPLIT.cur = null;
  }
  const t1 = performance.now();
  const total = t1 - t0;
  let framesAfter = null;
  try { framesAfter = scene.frames; } catch (e) {}
  let eyeLTris = null, eyeRTris = null, resolveTris = null;
  let eyeLCalls = null, eyeRCalls = null, resolveCalls = null;
  for (const c of cur.calls) {
    if (c.idx === 0) { eyeLTris = c.tris; eyeLCalls = c.calls; }
    else if (c.idx === 1) { eyeRTris = c.tris; eyeRCalls = c.calls; }
    else { resolveTris = c.tris; resolveCalls = c.calls; }
  }
  const prep = total - (WARD_SPLIT.mixerSetMs + WARD_SPLIT.mixerUpdMs + WARD_SPLIT.matPreMs +
    cur.eyeLMs + cur.eyeRMs + cur.resolveMs + cur.resetMs);
  const rec = { seq: (arg && arg.frame) >>> 0, framesBefore: framesBefore, framesAfter: framesAfter,
    totalMs: total, mixerSetMs: WARD_SPLIT.mixerSetMs, mixerSetN: WARD_SPLIT.mixerSetN,
    mixerUpdMs: WARD_SPLIT.mixerUpdMs, mixerUpdN: WARD_SPLIT.mixerUpdN,
    matPreMs: WARD_SPLIT.matPreMs, matPreN: WARD_SPLIT.matPreN,
    matInMs: WARD_SPLIT.matInMs, matInN: WARD_SPLIT.matInN,
    eyeLMs: cur.eyeLMs, eyeRMs: cur.eyeRMs, resolveMs: cur.resolveMs, resetMs: cur.resetMs,
    eyeLCalls: eyeLCalls, eyeRCalls: eyeRCalls, resolveCalls: resolveCalls,
    eyeLTris: eyeLTris, eyeRTris: eyeRTris, resolveTris: resolveTris,
    eyeCalls: cur.calls.map((c) => ({ idx: c.idx, ms: c.ms, calls: c.calls, tris: c.tris, targetNull: c.targetNull })),
    shadowUpdate: cur.shadowUpdate, prepResidualMs: prep };
  if (WARD_SPLIT.recs.length >= WARD_SPLIT.cap) { WARD_SPLIT.recs.shift(); WARD_SPLIT.dropped++; }
  WARD_SPLIT.recs.push(rec);
  return ret;
}
`;

const WARD_ANCHOR_LIB = 'const _m = new THREE.Matrix4();';
const WARD_ANCHOR_EXPORT =
  'window.lane72bWard = { ready, render, get raster() { return RASTER_NAME; }, get eyes() { return { width: EYE_W, height: EYE_H }; }, get canvas() { return { width: WIDTH, height: HEIGHT }; } };';
const WARD_EXPORT_NEW =
  'window.lane72bWard = { ready, render: wardSplitWardRender, get raster() { return RASTER_NAME; }, get eyes() { return { width: EYE_W, height: EYE_H }; }, get canvas() { return { width: WIDTH, height: HEIGHT }; } };';

function patchWard(src) {
  need(src, WARD_ANCHOR_LIB, 'ward/lib');
  need(src, WARD_ANCHOR_EXPORT, 'ward/export');
  if (src.includes('WARD_SPLIT')) throw Error('ward: already patched (WARD_SPLIT present)');
  src = src.replace(WARD_ANCHOR_LIB, WARD_ANCHOR_LIB + WARD_LIB);
  src = src.replace(
    WARD_ANCHOR_EXPORT,
    WARD_EXPORT_NEW +
    '\nwindow.lane72bWard.renderSplit = function () { try { return wardSplitSummary(); } catch (e) { return { enabled: false }; } };' +
    '\nwindow.lane72bWard.renderSplitRecs = function () { try { return WARD_SPLIT.recs.slice(); } catch (e) { return null; } };',
  );
  return src;
}

const DRIVER_FLAG_ANCHOR = 'const SRC_T = {';
const DRIVER_STATUS_ANCHOR =
  'try { c.srcTiming = srcSummary(); } catch (e) { c.srcTiming = { enabled: false }; }';
const DRIVER_RECS_ANCHOR =
  'if (!state.running) { try { c.srcRecs = SRC_T.recs.slice(); } catch (e) { c.srcRecs = null; } }';

function patchDriver(src) {
  need(src, DRIVER_FLAG_ANCHOR, 'driver/flag (need instrument-timed input: run instrument overlay first)');
  need(src, DRIVER_STATUS_ANCHOR, 'driver/status (need instrument-timed input)');
  need(src, DRIVER_RECS_ANCHOR, 'driver/recs (need instrument-timed input)');
  if (src.includes('__WARD_RENDER_SPLIT')) throw Error('driver: already patched (__WARD_RENDER_SPLIT present)');
  src = src.replace(
    DRIVER_FLAG_ANCHOR,
    'window.__WARD_RENDER_SPLIT = 1;\nwindow.__WARD_RENDER_SPLIT_EVERY = 9;\n' + DRIVER_FLAG_ANCHOR,
  );
  src = src.replace(
    DRIVER_STATUS_ANCHOR,
    DRIVER_STATUS_ANCHOR +
    '\n    try { c.renderSplit = (window.lane72bWard && window.lane72bWard.renderSplit) ? window.lane72bWard.renderSplit() : { enabled: false }; } catch (e) { c.renderSplit = { enabled: false }; }',
  );
  src = src.replace(
    DRIVER_RECS_ANCHOR,
    DRIVER_RECS_ANCHOR +
    '\n    if (!state.running) { try { c.splitRecs = (window.lane72bWard && window.lane72bWard.renderSplitRecs) ? window.lane72bWard.renderSplitRecs() : null; } catch (e) { c.splitRecs = null; } }',
  );
  return src;
}

const MJS_ANCHOR =
  '      srcTiming: finalStatus.srcTiming || null,\n      srcRecs: finalStatus.srcRecs || null,';

function patchMjs(src) {
  need(src, MJS_ANCHOR, 'mjs/carry (need instrument-timed input)');
  if (src.includes('renderSplit: finalStatus')) throw Error('mjs: already patched (renderSplit present)');
  return src.replace(
    MJS_ANCHOR,
    MJS_ANCHOR + '\n      renderSplit: finalStatus.renderSplit || null,\n      splitRecs: finalStatus.splitRecs || null,',
  );
}

function args(argv) {
  const o = {};
  const BOOLEANS = new Set(['check']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (BOOLEANS.has(k)) { o[k] = true; continue; }
    o[k] = argv[++i] ?? null;
  }
  return o;
}

const o = args(process.argv.slice(2));
try {
  const checkOnly = process.argv.includes('--check');
  const jobs = [];
  if (o.ward || o['ward-in']) jobs.push(['ward', o.ward ?? o['ward-in'], o['ward-out']]);
  if (o.driver || o['driver-in']) jobs.push(['driver', o.driver ?? o['driver-in'], o['driver-out']]);
  if (o.mjs || o['mjs-in']) jobs.push(['mjs', o.mjs ?? o['mjs-in'], o['mjs-out']]);
  if (!jobs.length) throw Error('usage: --check --ward F --driver F --mjs F | --ward-in F --ward-out F --driver-in F --driver-out F --mjs-in F --mjs-out F');
  const report = {};
  for (const [kind, inp, out] of jobs) {
    if (!inp) throw Error(`missing input for ${kind}`);
    const src = fs.readFileSync(inp, 'utf8');
    let patched;
    if (kind === 'ward') patched = patchWard(src);
    else if (kind === 'driver') patched = patchDriver(src);
    else patched = patchMjs(src);
    if (checkOnly) {
      report[kind] = { ok: true, in: inp };
    } else {
      if (!out) throw Error(`missing --${kind}-out for ${kind}`);
      refuseSealed(out);
      fs.writeFileSync(out, patched);
      report[kind] = { ok: true, out };
    }
  }
  console.log(JSON.stringify({ ok: true, scope: 'render-split-overlay', checkOnly, ...report }));
} catch (e) {
  console.error(`apply-render-split-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
