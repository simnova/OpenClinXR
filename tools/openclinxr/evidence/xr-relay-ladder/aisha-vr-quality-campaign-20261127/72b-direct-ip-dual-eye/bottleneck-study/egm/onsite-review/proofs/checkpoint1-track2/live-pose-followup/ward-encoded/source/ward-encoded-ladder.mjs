// ward-encoded-ladder.mjs (owned, source/ only).
// Mac-only bounded owner-driven 30/60/90 ladder: sealed animated Aisha
// Ward -> VideoFrame(visibleRect) -> dual WebCodecs HEVC at fixed
// 1792x1792 per eye, 4x MSAA bound, same pinned assets as the orig lane.
//
// Adapted from (read-only, never modified):
//   xr-source-bridge/.../72b-direct-ip-dual-eye/rate-study/ward-owned-webcodecs.mjs
// Reuses orig-lane ward-server.mjs read-only via --orig-ward.
//
// Scope/honesty (non-negotiable):
// - scope: "mac-only", exploratory. Cannot qualify the native
//   VideoToolbox/Go path, live headset, Quest decode, color, or comfort.
// - Renderer-owned boundary only: sealed Ward draws via the headed local
//   ward-server page (lane72bWard.render, 4x MSAA bound, pinned actor),
//   each eye snapshotted in the same task via
//   new VideoFrame(canvas, { timestamp, visibleRect, displayWidth/Height }).
// - No CPU pixel staging in the encode path (no readPixels, getImageData,
//   toDataURL, toBlob, VideoFrame copyTo/createImageBitmap anywhere on the
//   Mac path; encoders observe {timestamp,bytes,type} metadata only).
// - Identity exact by construction: frame (uint32 >= 1) <->
//   timestampUs = frame * stepUs (per-rung stepUs = round(1e6/rate),
//   exactly invertible). Proof carried per rung: two same-frame
//   timestamps (L+R VideoFrame.timestamp === offered ts) + immutable
//   exact 4 float32 matrices (frozen {lcw,lp,rcw,rp}, deep-equal at
//   encode time).
// - hardwareAcceleration: "prefer-hardware" is a REQUEST only. Any
//   isConfigSupported/encoder echo is an API hint. This file makes NO
//   claim of zero-copy, no physical copies, or a true hardware route.
// - HEVC hvc1 only, fail closed when unsupported. No software fallback
//   claim, no software encode path, no inline IO, no packet forwarding
//   on the Mac path (output callback records metadata only).
// - Headed ANGLE Metal Chrome only: any --headless flag is refused.
//   Coordinator (not worker) runs this serialized with a real GPU.
// - Fixed-window counting: sustained rate uses ONLY pairs whose
//   later-eye encode callback falls within the offer loop window.
//   Post-flush pairings are drainedExtra (separate), unpaired offers
//   are backlog. Drain is never counted toward the sustained rate.
//
// Coordinator usage (CPU worker performs no GPU run):
//   node ward-encoded-ladder.mjs --help
//   node ward-encoded-ladder.mjs --preflight [--orig-ward DIR] [--chrome-path P]
//   node ward-encoded-ladder.mjs --out <dir> [--rates 30,60,90]
//     [--orig-ward DIR] [--bitrate-mbps N] [--yaw-deg D]
//     [--anchor-z Z] [--eye-y Y] [--frame-base N] [--chrome-path P]
//
// Exit: 0 on completed ladder (even when a rung is valid:false with a
// named reason); 1 on harness BLOCKER. Never fabricates measurements.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ORIG_WARD_DEFAULT = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward';

const SCOPE = 'mac-only';
const KIND = 'ward-encoded-ladder-dual-hevc';
const CODEC = 'hvc1.1.6.L153.B0';
const MAX_QUEUE = 2;
const EYE_W = 1792;
const EYE_H = 1792;
const WARMUP_SEC = 5;
const MEASURE_SEC = 12;
const PASS_FRACTION = 0.95; // 90 -> >=85.5/s sustained in-window
const DEFAULT_RATES = [30, 60, 90];
const DEFAULT_MBPS = 27;
const PROJECTION = Object.freeze([1.2, 0, 0, 0, 0, 1.2, 0, 0, 0, 0, -1.004, -1, 0, 0, -0.2004, 0]);
const EXPECTED_ACTOR_SHA256 = '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';
const RASTER_NAME = '1792x1792';

function usage() {
  return [
    'ward-encoded-ladder.mjs: mac-only bounded owner-driven 30/60/90 dual-WebCodecs HEVC ladder',
    '  sealed animated Aisha Ward, fixed 1792x1792 per eye, 4x MSAA bound, same pinned assets.',
    '',
    '  node ward-encoded-ladder.mjs --out <dir> [--rates 30,60,90]',
    '      [--orig-ward DIR] [--bitrate-mbps N] [--yaw-deg D] [--anchor-z Z]',
    '      [--eye-y Y] [--frame-base N] [--chrome-path P]',
    '',
    '  --out <dir>       output directory (ladder-summary.json + events.jsonl)',
    '  --rates L         comma list from {30,60,90}, default 30,60,90',
    '  --orig-ward DIR   orig-lane ward/ dir (default: xr-source-bridge lane)',
    '  --bitrate-mbps N  per-eye bitrate, default 27 (1..100)',
    '  --yaw-deg D       deterministic yaw sweep amplitude, default 8 (0..15)',
    '  --anchor-z Z      room anchor depth, default 1.4',
    '  --eye-y Y         eye height, default 1.55',
    '  --frame-base N    first poseSeq of rung 1 (uint32), default 2001',
    '  --chrome-path P   explicit Chrome binary (default $CHROME_PATH,',
    '                    $DESKTOP_SMOKE_CHROME_PATH, or /Applications/...)',
    '  --preflight       CPU-only checks (args + orig ward-server + chrome',
    '                    binary + playwright resolvable); no browser/server/GPU',
    '  --help            this text (CPU-only, no hardware guard)',
    '',
    'Per rung: 5 s warmup + >=12 s measured on the same sessions, bounded',
    'queue 2, counted drops. PASS at >=95% of target in-window',
    '(90 needs >=85.5/s). Drain/backlog reported separately, never counted.',
    'Refuses any --headless flag. Worker runs --help / --preflight /',
    'node --check only; coordinator owns headed runs.',
  ].join('\n');
}

function parseArgs(argv) {
  const o = {
    out: null, origWard: ORIG_WARD_DEFAULT, chromePath: null,
    rates: DEFAULT_RATES.slice(), mbps: DEFAULT_MBPS,
    yawDeg: 8, anchorZ: 1.4, eyeY: 1.55, frameBase: 2001,
    help: false, preflight: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--preflight') o.preflight = true;
    else if (a === '--out') o.out = argv[++i] ?? null;
    else if (a === '--orig-ward') o.origWard = argv[++i] ?? null;
    else if (a === '--chrome-path') o.chromePath = argv[++i] ?? null;
    else if (a === '--rates') {
      const raw = (argv[++i] ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
      if (!raw.length) throw Error('BLOCKER ward-encoded-ladder: bad-arg --rates is empty');
      for (const r of raw) if (![30, 60, 90].includes(r)) throw Error(`BLOCKER ward-encoded-ladder: bad-arg unsupported rate ${r} (want 30|60|90)`);
      o.rates = raw;
    }
    else if (a === '--bitrate-mbps') o.mbps = Number(argv[++i]);
    else if (a === '--yaw-deg') o.yawDeg = Number(argv[++i]);
    else if (a === '--anchor-z') o.anchorZ = Number(argv[++i]);
    else if (a === '--eye-y') o.eyeY = Number(argv[++i]);
    else if (a === '--frame-base') o.frameBase = Number(argv[++i]);
    else if (/^--headless/.test(a)) throw Error('BLOCKER ward-encoded-ladder: headless-refused (headed ANGLE Metal only; headless masks codec/GPU support)');
    else throw Error(`BLOCKER ward-encoded-ladder: bad-arg unknown arg ${a}`);
  }
  return o;
}

function validateArgs(o) {
  if (!Number.isFinite(o.mbps) || o.mbps < 1 || o.mbps > 100) throw Error('BLOCKER ward-encoded-ladder: bad-arg --bitrate-mbps must be 1..100');
  if (!Number.isFinite(o.yawDeg) || o.yawDeg < 0 || o.yawDeg > 15) throw Error('BLOCKER ward-encoded-ladder: bad-arg --yaw-deg must be 0..15');
  if (!Number.isFinite(o.anchorZ) || !Number.isFinite(o.eyeY)) throw Error('BLOCKER ward-encoded-ladder: bad-arg --anchor-z/--eye-y must be finite numbers');
  if (!Number.isInteger(o.frameBase) || o.frameBase < 1 || o.frameBase > 0xffffffff - 4096) throw Error('BLOCKER ward-encoded-ladder: bad-arg --frame-base must be uint32 with room for the ladder');
}

function resolveChrome(explicit) {
  return explicit || process.env.CHROME_PATH || process.env.DESKTOP_SMOKE_CHROME_PATH
    || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

function pctl(sorted, q) {
  if (!sorted.length) return null;
  const s = sorted.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
}

// In-page rung probe: sealed Ward render + same-task dual VideoFrame.
// No pixel staging anywhere in this string (no readPixels, getImageData,
// toDataURL, toBlob, VideoFrame copyTo/createImageBitmap): the encoders
// observe chunk metadata only.
function pageRungSource() {
  return `
'use strict';
${pctl.toString()}
window.__wardLadderRung = async (opts) => {
  const { rateHz, warmupPoses, measuredPoses, mbps, eyeW, eyeH, rasterName,
    yawDeg, anchorZ, eyeY, frameBase, codec, stepUs, maxQueue } = opts;
  const total = warmupPoses + measuredPoses;
  const startUs = (frameBase + warmupPoses) * stepUs;
  const endUs = (frameBase + total - 1) * stepUs;
  const report = { scope: ${JSON.stringify(SCOPE)}, kind: ${JSON.stringify(KIND)},
    exploratory: true, qualifiesOriginalVTGo: false, qualifiesHeadset: false,
    rung: { rateHz, warmupPoses, measuredPoses, warmupSec: warmupPoses / rateHz,
      measureSec: measuredPoses / rateHz, stepUs, frameBase,
      frameLast: frameBase + total - 1 },
    raster: { perEye: [eyeW, eyeH], canvas: [eyeW * 2, eyeH], name: rasterName },
    codec, maxQueue, bitrateMbpsPerEye: mbps, yawDeg, anchorZ, eyeY,
    ua: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency || null,
    support: null, config: null, failReason: null };
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    report.failReason = 'codec-unavailable: WebCodecs VideoEncoder/VideoFrame missing in this Chrome';
    report.valid = false; return report;
  }
  const encCfg = { codec, width: eyeW, height: eyeH, bitrate: mbps * 1e6,
    framerate: rateHz, hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime' };
  report.config = { ...encCfg, keyFramePolicy: 'first-frame-only', packetForwarding: false, io: false };
  let sup = null;
  try { sup = await VideoEncoder.isConfigSupported(encCfg); }
  catch (e) { report.failReason = 'codec-support-threw: ' + (e && e.message || e); report.valid = false; return report; }
  report.support = { supported: !!sup?.supported, hardwareAcceleration: sup?.config?.hardwareAcceleration || null };
  if (!sup?.supported) { report.failReason = 'codec-unsupported: HEVC config unsupported (fail closed, no software fallback)'; report.valid = false; return report; }
  const stage = await window.lane72bWard.ready;
  const canvas = document.getElementById('view');
  if (!canvas || (canvas.width | 0) !== eyeW * 2 || (canvas.height | 0) !== eyeH) {
    report.failReason = 'raster-mismatch: ward canvas ' + (canvas ? canvas.width + 'x' + canvas.height : 'missing')
      + ' != native SBS ' + (eyeW * 2) + 'x' + eyeH;
    report.valid = false; return report;
  }
  if (stage.raster !== rasterName) {
    report.failReason = 'raster-mismatch: ward stage raster ' + stage.raster + ' != requested ' + rasterName;
    report.valid = false; return report;
  }
  if (stage.sealed.actorSha256 !== ${JSON.stringify(EXPECTED_ACTOR_SHA256)}) {
    report.failReason = 'actor-sha-mismatch (got ' + stage.sealed.actorSha256 + ')';
    report.valid = false; return report;
  }
  if (stage.sealed.sourceAA?.actualSamples !== 4) {
    report.failReason = 'aa-not-4x: real 4x bound path not met: actualSamples=' + stage.sealed.sourceAA?.actualSamples;
    report.valid = false; return report;
  }
  report.ward = { raster: stage.raster, canvas: stage.geometry.canvas, eye: stage.geometry.eye,
    actorSha256: stage.sealed.actorSha256, sourceAA: stage.sealed.sourceAA };
  try {
    const g = document.createElement('canvas').getContext('webgl');
    const ext = g.getExtension('WEBGL_debug_renderer_info');
    report.glRenderer = ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
  } catch { report.glRenderer = null; }
  const proj = ${JSON.stringify(Array.from(PROJECTION))};
  const yawC2W = (x, y, z, deg) => {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, x, y, z, 1]);
  };
  const f32eq = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));
  const outL = [], outR = [];
  const encodeStartMs = new Map(), renderStartMs = new Map();
  const capturePose = new Map(); // ts -> frozen {lcw,lp,rcw,rp} (exact Float32)
  let firstL = null, firstR = null, lastL = null, lastR = null;
  let firstRectL = null, firstRectR = null;
  let tsMismatch = 0, poseDeepMismatch = 0, firstPoseProof = null;
  const encL = new VideoEncoder({ output: (chunk, md) => { const now = performance.now();
      const r = { ts: chunk.timestamp, dur: chunk.duration ?? null, bytes: chunk.byteLength, type: chunk.type, perfMs: now };
      outL.push(r); if (!firstL) firstL = r; lastL = r; },
    error: (e) => { outL.push({ error: String(e && e.message || e) }); } });
  const encR = new VideoEncoder({ output: (chunk, md) => { const now = performance.now();
      const r = { ts: chunk.timestamp, dur: chunk.duration ?? null, bytes: chunk.byteLength, type: chunk.type, perfMs: now };
      outR.push(r); if (!firstR) firstR = r; lastR = r; },
    error: (e) => { outR.push({ error: String(e && e.message || e) }); } });
  encL.configure(encCfg); encR.configure(encCfg);
  const offered = []; let admitted = 0, droppedQueue = 0, lateOffers = 0;
  const queueSamples = []; let queueSum = 0;
  const t0 = performance.now();
  const measureStartPerf = t0 + warmupPoses * 1000 / rateHz;
  const expL = { x: 0, y: 0, w: eyeW, h: eyeH }, expR = { x: eyeW, y: 0, w: eyeW, h: eyeH };
  for (let pose = 1; pose <= total; pose++) {
    const poseSeq = frameBase + pose - 1;
    const target = t0 + (pose - 1) * (1000 / rateHz);
    const wait = target - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    else if (wait < -0.5) lateOffers++;
    const ts = poseSeq * stepUs;
    const measured = ts >= startUs;
    if (measured) offered.push({ poseSeq, timestampUs: ts });
    const qL = encL.encodeQueueSize, qR = encR.encodeQueueSize;
    if (measured) { queueSamples.push({ poseSeq, qL, qR }); queueSum += Math.max(qL, qR); }
    if (qL >= maxQueue || qR >= maxQueue) {
      if (measured) droppedQueue++;
      continue;
    }
    const phase = total > 1 ? (pose - 1) / (total - 1) : 0;
    const yaw = Number((yawDeg * Math.sin(phase * 2 * Math.PI)).toFixed(3));
    // Exact capture pose: 4 immutable Float32 matrices (yaw alters C2W only).
    const lcw = Object.freeze(Array.from(yawC2W(-0.032, eyeY, anchorZ, yaw), Math.fround));
    const rcw = Object.freeze(Array.from(yawC2W(0.032, eyeY, anchorZ, yaw), Math.fround));
    const lp = Object.freeze(Array.from(proj, Math.fround));
    const rp = Object.freeze(Array.from(proj, Math.fround));
    const frozen = Object.freeze({ lcw, lp, rcw, rp, yawDeg: yaw });
    const views = [
      { eye: 'left', viewMatrix: lcw, projectionMatrix: lp },
      { eye: 'right', viewMatrix: rcw, projectionMatrix: rp },
    ];
    const tRender0 = performance.now();
    let ret;
    try { ret = window.lane72bWard.render({ views, frame: poseSeq }); }
    catch (e) { report.failReason = 'render-threw at poseSeq ' + poseSeq + ': ' + (e && e.message || e); report.valid = false; break; }
    if (!ret || ret.frame !== poseSeq) {
      report.failReason = 'render-return-mismatch at poseSeq ' + poseSeq;
      report.valid = false; break;
    }
    // Pose immutability re-check at encode time (exact Float32 deep-equal).
    if (!f32eq(views[0].viewMatrix, lcw) || !f32eq(views[0].projectionMatrix, lp)
      || !f32eq(views[1].viewMatrix, rcw) || !f32eq(views[1].projectionMatrix, rp)) {
      if (measured) poseDeepMismatch++;
    }
    let fL = null, fR = null, atlas = null;
    try {
      const timing = { timestamp: ts, duration: stepUs };
      atlas = new VideoFrame(canvas, timing);
      fL = new VideoFrame(atlas, { ...timing,
        visibleRect: { x: 0, y: 0, width: eyeW, height: eyeH }, displayWidth: eyeW, displayHeight: eyeH });
      fR = new VideoFrame(atlas, { ...timing,
        visibleRect: { x: eyeW, y: 0, width: eyeW, height: eyeH }, displayWidth: eyeW, displayHeight: eyeH });
    } catch (e) {
      atlas?.close();
      try { fL && fL.close(); } catch {}
      try { fR && fR.close(); } catch {}
      report.failReason = 'videoframe-threw at poseSeq ' + poseSeq + ': ' + (e && e.message || e);
      report.valid = false; break;
    }
    // Two same-frame timestamps proof: both VideoFrames carry the offered ts.
    if (measured) {
      if (fL.timestamp !== ts || fR.timestamp !== ts) tsMismatch++;
      if (!firstPoseProof) firstPoseProof = { poseSeq, timestampUs: ts,
        lcw: Array.from(lcw), lp: Array.from(lp), rcw: Array.from(rcw), rp: Array.from(rp),
        frameTsL: fL.timestamp, frameTsR: fR.timestamp };
    }
    atlas?.close();
    const vrL = fL.visibleRect, vrR = fR.visibleRect;
    if (!firstRectL) firstRectL = { visibleRect: { x: vrL.x, y: vrL.y, width: vrL.width, height: vrL.height },
      displayWidth: fL.displayWidth, displayHeight: fL.displayHeight, codedWidth: fL.codedWidth, codedHeight: fL.codedHeight };
    if (!firstRectR) firstRectR = { visibleRect: { x: vrR.x, y: vrR.y, width: vrR.width, height: vrR.height },
      displayWidth: fR.displayWidth, displayHeight: fR.displayHeight, codedWidth: fR.codedWidth, codedHeight: fR.codedHeight };
    if (vrL.x !== 0 || vrL.y !== 0 || vrL.width !== eyeW || vrL.height !== eyeH
      || fL.displayWidth !== eyeW || fL.displayHeight !== eyeH
      || vrR.x !== eyeW || vrR.y !== 0 || vrR.width !== eyeW || vrR.height !== eyeH
      || fR.displayWidth !== eyeW || fR.displayHeight !== eyeH) {
      try { fL.close(); } catch {} try { fR.close(); } catch {}
      report.failReason = 'visible-rect-mismatch at poseSeq ' + poseSeq;
      report.valid = false; break;
    }
    renderStartMs.set(ts, tRender0);
    encodeStartMs.set(ts, performance.now());
    capturePose.set(ts, frozen);
    try {
      encL.encode(fL, { keyFrame: pose === 1 });
      encR.encode(fR, { keyFrame: pose === 1 });
      if (measured) admitted++;
    } catch (e) {
      report.failReason = 'encode-threw at poseSeq ' + poseSeq + ': ' + (e && e.message || e);
      try { fL.close(); } catch {} try { fR.close(); } catch {}
      report.valid = false; break;
    }
    try { fL.close(); } catch {} try { fR.close(); } catch {}
  }
  // Fixed-window edge: offer loop end BEFORE flush. Only later-eye
  // callbacks at or before this edge count toward the sustained rate.
  const offerEndPerf = measureStartPerf + measuredPoses * 1000 / rateHz;
  const remaining = offerEndPerf - performance.now();
  if (remaining > 0) await new Promise(r => setTimeout(r, remaining));
  const flush = await Promise.allSettled([encL, encR].map((e) => e.flush()));
  const errors = [...outL, ...outR].flatMap((row) => row.error ? [row.error] : []);
  if (!report.failReason && (errors.length || flush.some((r) => r.status === 'rejected'))) {
    report.failReason = errors[0] ?? String(flush.find((r) => r.status === 'rejected').reason);
  }
  try { encL.close(); } catch {} try { encR.close(); } catch {}
  const validOutput = (row) => typeof row.ts === 'number' && row.ts >= startUs && row.ts <= endUs;
  const okL = outL.filter(validOutput), okR = outR.filter(validOutput);
  const warmLeft = new Set(outL.filter((r) => typeof r.ts === 'number' && r.ts < startUs).map((r) => r.ts));
  const warmRight = new Set(outR.filter((r) => typeof r.ts === 'number' && r.ts < startUs).map((r) => r.ts));
  const warmPaired = [...warmLeft].filter((ts) => warmRight.has(ts)).length;
  const countBy = (arr) => { const m = new Map(); for (const r of arr) m.set(r.ts, (m.get(r.ts) || 0) + 1); return m; };
  const freqL = countBy(okL), freqR = countBy(okR);
  const dupTs = [...new Set([...freqL.entries()].filter(([, n]) => n > 1).map(([ts]) => ts)
    .concat([...freqR.entries()].filter(([, n]) => n > 1).map(([ts]) => ts)))].sort((a, b) => a - b);
  const setL = new Map(okL.map((r) => [r.ts, r])), setR = new Map(okR.map((r) => [r.ts, r]));
  const offeredTs = new Set(offered.map((o) => o.timestampUs));
  const pairedAll = [...encodeStartMs.keys()].filter((ts) => setL.has(ts) && setR.has(ts)).sort((a, b) => a - b);
  // Fixed-window split on the LATER-eye callback (measured completion edge).
  const laterPerf = (ts) => Math.max(setL.get(ts).perfMs, setR.get(ts).perfMs);
  const pairedInWindow = pairedAll.filter((ts) => laterPerf(ts) >= measureStartPerf && laterPerf(ts) <= offerEndPerf);
  const drainedExtra = pairedAll.filter((ts) => laterPerf(ts) > offerEndPerf);
  const backlogTs = [...offeredTs].filter((ts) => !(setL.has(ts) && setR.has(ts))).sort((a, b) => a - b);
  const offerWindowMs = offerEndPerf - measureStartPerf;
  const offerWindowSec = offerWindowMs / 1000;
  const sustainedPairsPerSec = offerWindowSec > 0 ? pairedInWindow.length / offerWindowSec : 0;
  const passThreshold = ${PASS_FRACTION} * rateHz;
  const encAge = pairedInWindow.map((ts) => laterPerf(ts) - encodeStartMs.get(ts));
  const cbAge = pairedInWindow.map((ts) => laterPerf(ts) - renderStartMs.get(ts));
  const unexpected = [...okL, ...okR].filter((r) => !encodeStartMs.has(r.ts)).map((r) => r.ts).slice(0, 20);
  const unexpectedCount = [...okL, ...okR].filter((r) => !encodeStartMs.has(r.ts)).length;
  const reorder = { left: 0, right: 0 };
  for (const [arr, key] of [[okL, 'left'], [okR, 'right']]) {
    let prev = -1;
    for (const r of arr) { if (r.ts < prev) reorder[key]++; prev = Math.max(prev, r.ts); }
  }
  let metaValid = true, metaReason = null;
  for (const r of [...okL, ...okR]) {
    if (!Number.isInteger(r.ts) || r.ts % stepUs !== 0 || (r.ts / stepUs) < frameBase
      || !(r.bytes > 0) || (r.type !== 'key' && r.type !== 'delta')) {
      metaValid = false; metaReason = 'chunk-meta: bad ts=' + r.ts + ' bytes=' + r.bytes + ' type=' + r.type; break;
    }
  }
  if (!report.failReason && !metaValid) report.failReason = metaReason;
  const keysL = okL.filter((r) => r.type === 'key'), keysR = okR.filter((r) => r.type === 'key');
  const qMax = queueSamples.length ? Math.max(...queueSamples.map((s) => Math.max(s.qL, s.qR))) : 0;
  Object.assign(report, { valid: !report.failReason,
    rectProof: { expectedLeft: expL, expectedRight: expR, firstLeft: firstRectL, firstRight: firstRectR },
    timestampProof: { note: 'L+R VideoFrame.timestamp must both equal the offered timestampUs',
      sampled: admitted, mismatched: tsMismatch },
    poseProof: { note: 'immutable exact Float32 {lcw,lp,rcw,rp} per offer; yaw alters C2W only',
      immutable: true, deepEqualMismatches: poseDeepMismatch, firstMeasured: firstPoseProof },
    metadata: { valid: metaValid, reason: metaReason, decodeAttempted: false,
      note: 'encoded-metadata validation only (timestamp invertibility, bytes>0, key|delta); no decode, no pixel staging' },
    warmup: { offered: warmupPoses, paired: warmPaired },
    pacing: { ownerDriven: true, maxQueue, lateOffers,
      queue: { samples: queueSamples.length, max: qMax,
        avgMax: queueSamples.length ? Math.round((queueSum / queueSamples.length) * 100) / 100 : 0,
        head: queueSamples.slice(0, 5) } },
    offeredPoses: offered.length, admittedPairs: admitted, droppedPreAdmission: droppedQueue,
    offerWindowMs: Math.round(offerWindowMs * 100) / 100,
    outputs: { left: okL.length, right: okR.length,
      pairedInWindow: pairedInWindow.length, drainedExtra: drainedExtra.length, backlog: backlogTs.length },
    sustainedPairsPerSec: Math.round(sustainedPairsPerSec * 100) / 100,
    passThreshold: Math.round(passThreshold * 100) / 100,
    pass: sustainedPairsPerSec >= passThreshold,
    duplicates: { count: dupTs.length, sample: dupTs.slice(0, 20) },
    backlogSample: backlogTs.slice(0, 20), drainedSample: drainedExtra.slice(0, 20),
    firstCallback: { left: firstL, right: firstR },
    lastCallback: { left: lastL, right: lastR },
    unexpectedTimestampsSample: unexpected, unexpectedCount, reorderedDeliveries: reorder,
    pairedLatencyMs: { n: pairedInWindow.length, p50: pctl(encAge, 0.5), p95: pctl(encAge, 0.95),
      max: encAge.length ? Math.max(...encAge) : null },
    renderToCallbackMs: { n: pairedInWindow.length, p50: pctl(cbAge, 0.5), p95: pctl(cbAge, 0.95),
      max: cbAge.length ? Math.max(...cbAge) : null },
    keys: { left: keysL.map((r) => ({ ts: r.ts, bytes: r.bytes })).slice(0, 10), leftCount: keysL.length,
      right: keysR.map((r) => ({ ts: r.ts, bytes: r.bytes })).slice(0, 10), rightCount: keysR.length },
    identityMap: { formula: 'timestampUs = poseSeq * ' + stepUs + ' (poseSeq=' + frameBase + '..' + (frameBase + total - 1) + ')',
      count: offered.length, head: offered.slice(0, 5), tail: offered.slice(-5) },
    hardwareRouteClaim: 'none: prefer-hardware is a request; isConfigSupported echo is an API hint only',
    copyClaim: 'none: no inference about physical copies or a true hardware route from API hints',
    notes: 'exploratory mac-only; live-drawing sealed Ward (wall-clock speech timeline); cannot qualify native VT/Go or live headset; no inline IO or packet forwarding',
  });
  return report;
};
`;
}

async function runPreflight(o) {
  validateArgs(o);
  const wardServerPath = path.join(o.origWard, 'ward-server.mjs');
  if (!fs.existsSync(wardServerPath)) throw Error(`BLOCKER ward-encoded-ladder: orig-ward-missing ${wardServerPath}`);
  const chromePath = resolveChrome(o.chromePath);
  if (!fs.existsSync(chromePath)) throw Error(`BLOCKER ward-encoded-ladder: chrome-missing binary not found at ${chromePath}`);
  let playwright;
  try { playwright = (await import('playwright')).chromium; }
  catch (e) { throw Error(`BLOCKER ward-encoded-ladder: playwright-missing installed playwright not resolvable (${e?.message ?? e})`); }
  if (!playwright) throw Error('BLOCKER ward-encoded-ladder: playwright-missing chromium export absent');
  return { wardServerPath, chromePath };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(usage()); return; }
  if (args.preflight) {
    const info = await runPreflight(args);
    console.log(JSON.stringify({ scope: SCOPE, kind: KIND, preflight: true, ok: true,
      raster: RASTER_NAME, eye: [EYE_W, EYE_H], rates: args.rates, ...info }));
    return;
  }
  validateArgs(args);
  if (!args.out) throw Error('BLOCKER ward-encoded-ladder: bad-arg missing --out <dir>');
  const wardServerPath = path.join(args.origWard, 'ward-server.mjs');
  if (!fs.existsSync(wardServerPath)) throw Error(`BLOCKER ward-encoded-ladder: orig-ward-missing ${wardServerPath}`);
  const { startWardServer } = await import(pathToFileURL(wardServerPath).href);

  fs.mkdirSync(args.out, { recursive: true });
  const summaryPath = path.join(args.out, 'ladder-summary.json');
  const jsonlPath = path.join(args.out, 'events.jsonl');

  const chromePath = resolveChrome(args.chromePath);
  if (!fs.existsSync(chromePath)) throw Error(`BLOCKER ward-encoded-ladder: chrome-missing binary not found at ${chromePath}`);
  let playwright;
  try { playwright = (await import('playwright')).chromium; }
  catch (e) { throw Error(`BLOCKER ward-encoded-ladder: playwright-missing installed playwright not resolvable (${e?.message ?? e})`); }

  const ward = await startWardServer({ raster: RASTER_NAME });
  const events = fs.createWriteStream(jsonlPath);
  const log = (ev, extra = {}) => events.write(JSON.stringify({ scope: SCOPE, kind: KIND, ev, ...extra }) + '\n');
  const consoleLines = []; const pageErrors = [];
  let context = null;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ward-encoded-ladder-'));
  const t0 = Date.now();
  const summary = { scope: SCOPE, kind: KIND, mocked: false, raster: RASTER_NAME,
    eye: [EYE_W, EYE_H], canvas: [EYE_W * 2, EYE_H], codec: CODEC,
    rates: args.rates, mbpsPerEye: args.mbps, yawDeg: args.yawDeg,
    anchorZ: args.anchorZ, eyeY: args.eyeY, frameBase: args.frameBase,
    origWard: args.origWard, wardUrl: ward.url, rungs: {},
    ready: false, chromePath, elapsedMs: 0, blocker: null,
    exploratory: true, qualifiesOriginalVTGo: false, qualifiesHeadset: false };
  const finish = async (code) => {
    summary.elapsedMs = Date.now() - t0;
    try { fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 1)); } catch {}
    try { await new Promise((r) => events.end(r)); } catch {}
    try { if (context) await context.close(); } catch {}
    try { await ward.close(); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    if (code !== 0) process.exit(code);
  };

  try {
    log('server-ready', { url: ward.url, raster: RASTER_NAME });
    context = await playwright.launchPersistentContext(profileDir, {
      executablePath: chromePath, headless: false,
      args: ['--no-first-run', '--use-angle=metal'],
    });
    const page = context.pages()[0] || (await context.newPage());
    page.on('console', (m) => { consoleLines.push(`${m.type()}: ${m.text()}`.slice(0, 500)); });
    page.on('pageerror', (e) => { pageErrors.push(String(e?.message ?? e).slice(0, 500)); });
    log('navigate', { url: ward.url });
    await page.goto(ward.url, { timeout: 30000 });
    await page.waitForFunction(() => !!window.lane72bWard, null, { timeout: 30000 });
    await page.waitForFunction(() => !!window.lane72bWard.ready, null, { timeout: 30000 });
    summary.ready = true;
    log('ready');
    await page.addScriptTag({ content: pageRungSource() });
    let frameBase = args.frameBase;
    for (const rateHz of args.rates) {
      const stepUs = Math.round(1e6 / rateHz);
      const warmupPoses = Math.round(WARMUP_SEC * rateHz);
      const measuredPoses = Math.round(MEASURE_SEC * rateHz);
      log('rung-start', { rateHz, stepUs, warmupPoses, measuredPoses, frameBase });
      const report = await page.evaluate(
        (o) => window.__wardLadderRung(o),
        { rateHz, warmupPoses, measuredPoses, mbps: args.mbps,
          eyeW: EYE_W, eyeH: EYE_H, rasterName: RASTER_NAME,
          yawDeg: args.yawDeg, anchorZ: args.anchorZ, eyeY: args.eyeY,
          frameBase, codec: CODEC, stepUs, maxQueue: MAX_QUEUE });
      summary.rungs[String(rateHz)] = report;
      log('rung-report', { rateHz, valid: report?.valid ?? null,
        offered: report?.offeredPoses ?? null, admitted: report?.admittedPairs ?? null,
        inWindow: report?.outputs?.pairedInWindow ?? null,
        drainedExtra: report?.outputs?.drainedExtra ?? null,
        backlog: report?.outputs?.backlog ?? null,
        sustained: report?.sustainedPairsPerSec ?? null,
        pass: report?.pass ?? null,
        p95: report?.pairedLatencyMs?.p95 ?? null,
        failReason: report?.failReason ?? null });
      console.log(JSON.stringify({ scope: SCOPE, kind: KIND, rateHz,
        valid: report?.valid ?? null, offered: report?.offeredPoses ?? null,
        admitted: report?.admittedPairs ?? null,
        inWindow: report?.outputs?.pairedInWindow ?? null,
        sustained: report?.sustainedPairsPerSec ?? null, pass: report?.pass ?? null,
        failReason: report?.failReason ?? null }));
      frameBase += warmupPoses + measuredPoses;
    }
    summary.consoleTail = consoleLines.slice(-20);
    summary.pageErrors = pageErrors.slice(-20);
    const rungList = args.rates.map((r) => summary.rungs[String(r)]);
    summary.ladderPass = rungList.every((r) => r?.valid && r?.pass);
    log('ladder-done', { ladderPass: summary.ladderPass });
    await finish(0);
  } catch (e) {
    summary.blocker = String(e?.message ?? e).slice(0, 500);
    log('blocker', { blocker: summary.blocker });
    await finish(1);
    console.error(summary.blocker);
  }
}

main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
