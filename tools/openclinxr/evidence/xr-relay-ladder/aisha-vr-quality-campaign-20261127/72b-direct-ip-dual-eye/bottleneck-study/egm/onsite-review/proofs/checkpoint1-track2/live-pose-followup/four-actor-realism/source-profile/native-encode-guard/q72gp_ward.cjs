'use strict';
// q72gp_ward.cjs — guard paced depth2 native producer qualification arm (coordinator HW).
// Single actual 120 s route (no Quest transport, no native-link hook): Ward
// 3584x1792 natural composited 1:1 at y=16 onto 3584x1824, guard stamps
// same-canvas same-task (top y=4..11, parity bottom y=1812..1819), gate +
// private-queue guard crop L(0,16) R(1792,16) into NV12, sealed dual VT
// 1792x1792/25Mbps depth2. Depth2 book, interval + deadline pacers.
// Identity rule: logical poseSeq is full u32 (paced base 5000 + index, past
// 4095 by design); the marker carries low12 only; the bridge refuses a second
// live slot sharing low12, and this runner keys every book by full seq — the
// wrapped marker token never substitutes logical identity.
// Invocation: electron q72gp_ward.cjs [--duration-index=120] [--pacer=interval|deadline]
// Env: Q72GP_DURATION_S (default 120), Q72GP_PACED_MS, Q72GP_PACER,
// Q72GP_SEQ_BASE (default 5000), Q72GP_DRAIN_MS (default 8000).
// Reports real paired callbacks, deadline stats, native stage p95, >50ms gaps.
// Diagnostic producer-qualification only; no worn release claim.
const hostApi = process.versions.electron ? 'electron' : null;
if (!hostApi) throw new Error('Invoke this proof with the Electron executable');
const { app, BrowserWindow } = require(hostApi);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const reportPath = process.env.Q72GP_RESULT;
if (reportPath) {
  // Reserve the output before creating native state. A duplicate invocation
  // must never run the same hardware measurement or replace its pair trace.
  try { fs.writeFileSync(reportPath + '.producer', String(process.pid), { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    fs.writeSync(2, 'duplicate Ward producer refused for this output\n');
    process.exit(2);
  }
}

const HERE = __dirname;
const RUNTIME_STAMP = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp';
const RUNTIME_LANE = path.dirname(RUNTIME_STAMP);
const RUNTIME_WARD = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-server.mjs';
const lockPath = path.join(RUNTIME_LANE, 'GO_GPU');
const owner = process.env.Q72GP_OWNER || process.env.Q72B_OWNER || process.env.Q72S_OWNER || process.env.Q72_STAMP_OWNER;
const SEQS = [401, 665, 930, 1125, 1811, 1944];
const USE_TICKET = process.env.Q72T_TICKET === "1";
const FULL_GUARD = process.env.Q72GP_FULL_GUARD === '1';
const NEG_SEQ = FULL_GUARD ? SEQS[SEQS.length - 1] + 4096 : 2007;
const MARKER_MASK = FULL_GUARD ? 0xFFFFFFFF : 0xFFF;
const MARKER_BITS = FULL_GUARD ? 32 : 12;
const XOR_R = FULL_GUARD ? 0x80000000 : 0x800;
const WARD_W = 3584, WARD_H = 1792;
const COMP_W = 3584, COMP_H = 1824;
const EYE_Y0 = 16, EYE_W = 1792, EYE_H = 1792;
const STAMP_Y_TOP = 4, STAMP_Y_BOT = 1812;

function argvVal(name) {
  const p = `--${name}=`;
  for (const a of process.argv.slice(1)) if (a.startsWith(p)) return a.slice(p.length);
  return null;
}
const DUR_S = parseInt(argvVal('duration-index') || argvVal('duration-s') || argvVal('duration') || process.env.Q72GP_DURATION_S || '120', 10);
const PACED_MS = parseInt(process.env.Q72GP_PACED_MS || String((Number.isFinite(DUR_S) ? DUR_S : 120) * 1000), 10);
const DRAIN_MS = parseInt(process.env.Q72GP_DRAIN_MS || '8000', 10);
const SEQ_BASE = parseInt(process.env.Q72GP_SEQ_BASE || '5000', 10);
const TICK_MS = 1000 / 90;
const PACER_REQ = String(argvVal('pacer') || process.env.Q72GP_PACER || 'interval').trim().toLowerCase();

app.on('window-all-closed', () => {});
if (!owner || !fs.existsSync(lockPath) || fs.readFileSync(lockPath, 'utf8').trim().split(/\s+/)[0] !== owner)
  throw new Error('Exact campaign hardware lock owner required (inherited runtime lane)');
if (!Number.isFinite(PACED_MS) || PACED_MS < 5000 || PACED_MS > 300000)
  throw new Error('paced window out of range (5 s..300 s)');
if (PACER_REQ !== 'interval' && PACER_REQ !== 'deadline')
  throw new Error('pacer must be interval (default) or deadline (opt-in)');
const bridge = require(process.env.Q72GP_ADDON || path.join(HERE, 'q72gp_bridge.node'));
if (typeof bridge.submit !== 'function' || typeof bridge.geometry !== 'function')
  throw new Error('q72gp_bridge.node must export submit/geometry');
if (bridge.geometry(COMP_W, COMP_H) !== 1) throw new Error('paced-guard geometry gate refused 3584x1824');
if (bridge.geometry(WARD_W, WARD_H) !== 0) throw new Error('paced-guard gate must refuse straight 3584x1792');
if (typeof bridge.setDepth !== 'function' || Number(bridge.setDepth(2)) !== 2 || Number(bridge.depth()) !== 2)
  throw new Error('paced-guard requires depth2 book');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'q72gp-paced-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-angle', 'metal');
app.commandLine.appendSwitch('force-device-scale-factor', '1');

let ward, win, pending = null, observer = null, finished = false;
let phase = 'warmup';
const rows = [], rendererReceipts = [];
let badFrames = 0;
const mismatchLimit = 20;

let latestStampedFull = null, lastOfferedFull = null, drawInFlight = false;
let latestDispatchTsMs = null;
let pacedTimer = null, pacedT0 = 0, pacedIndex = 0;
let frameRateArm = 'localTimer90';
const pendingPaced = new Map();
const issuedDispatch = new Map();
const paced = {
  sourceDraws: 0, intervalTicks: 0, skippedTicks: 0,
  scheduledSlots: 0, timerFires: 0, missedSlots: 0,
  offers: 0, admitted: 0, busyDrops: 0, submitFatals: 0,
  coalescedPaints: 0, completed: 0, staleGate: 0,
  latJs: [], latNative: [], latVt: [], latGate: [], latPrepare: [],
  latDispatchToAdmit: [], latDispatchToComplete: [],
  gapsMs: [], maxGapMs: null, gapsOver50: 0,
  completedRows: [], staleRows: [], ticketRecovered: 0,
};
let lastCbCompleteTsMs = null;

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
  return sorted[i];
}
function summarize(arr) {
  if (!arr.length) return { n: 0, p50: null, p95: null, min: null, max: null };
  const s = [...arr].sort((a, b) => a - b);
  return { n: s.length, p50: quantile(s, 0.5), p95: quantile(s, 0.95), min: s[0], max: s[s.length - 1] };
}

async function finish(error, extra = {}) {
  if (finished) return;
  finished = true;
  clearTimeout(overallTimeout);
  if (pacedTimer) { try { clearInterval(pacedTimer); } catch {} try { clearTimeout(pacedTimer); } catch {} pacedTimer = null; }
  pending = null;
  paced.drainLeftover = pendingPaced.size;
  try { win?.destroy(); } catch {}
  try { await ward?.close(); } catch {}
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch {}
  const jsSum = summarize(paced.latJs);
  const natSum = summarize(paced.latNative);
  const vtSum = summarize(paced.latVt);
  const dispAdmitSum = summarize(paced.latDispatchToAdmit);
  const dispCompleteSum = summarize(paced.latDispatchToComplete);
  const gapSum = summarize(paced.gapsMs);
  const bothNonZero = paced.completedRows.every(r => r.bytesL > 0 && r.bytesR > 0);
  const windowS = PACED_MS / 1000;
  const genuinePerSec = paced.completed / windowS;
  const screen = {
    genuinePerSec: Number(genuinePerSec.toFixed(2)),
    genuineThreshold: 88,
    nativeSubmitToLaterP95Ms: natSum.p95,
    nativeP95ThresholdMs: 12,
    callbackMaxGapMs: paced.maxGapMs,
    callbackGapThresholdMs: 50,
    gapsOver50Ms: paced.gapsOver50,
    guardedEye: [EYE_W, EYE_H],
    noLostDesync: paced.submitFatals === 0 && paced.drainLeftover === 0,
  };
  screen.pass = screen.genuinePerSec >= screen.genuineThreshold
    && Number.isFinite(screen.nativeSubmitToLaterP95Ms) && screen.nativeSubmitToLaterP95Ms <= screen.nativeP95ThresholdMs
    && Number.isFinite(screen.callbackMaxGapMs) && screen.callbackMaxGapMs <= screen.callbackGapThresholdMs
    && bothNonZero && paced.submitFatals === 0 && paced.drainLeftover === 0;
  const result = { scope: 'mac-only',
    stage: 'ward-guard-paced-depth2-120s',
    valid: !error && rows.filter(r => r.accepted).length === SEQS.length && screen.pass,
    reason: error?.message ?? null,
    claims: { exactOffscreenIOSurfaceContents: !error, liveNativeEncoder: !error,
      rendererFetchRemoved: !error, producerThreadWaitRemoved: !error,
      guardRowsOutsideEyeByGeometry: !error, exactEyePixelParityMeasured: false,
      diagnosticProducerQualificationOnly: true, wornReleaseClaim: false },
    bridge: 'q72gp_bridge.node submit() (q72b depth2 book + q72g guard gate/crop; sealed dual VT 1792x1792/25Mbps)',
    timingClock: 'performance.now paint/admit/completeJs; native CLOCK_MONOTONIC_RAW span stampSubmit->gateReady->pixelsReady->vtSubmit->cbL/cbR; host-monotonic PTS_us (browser time never drives PTS)',
    markerGuard: 'stamps ONLY in guard rows (top 4..11, bottom 1812..1819 parity); eye rows 16..1807 never painted; encoder crop rows 16..1807 only',
    identity: FULL_GUARD ? 'Both guarded eyes authenticate the complete uint32 source sequence'
      : 'Logical sequence is uint32; guard authenticates low 12 bits with an in-flight collision fence',
    markerBits: MARKER_BITS, ticketRecovery: USE_TICKET, batchedMarkerRows: process.env.Q72T_GUARD_BATCH === "1", mask12bit: !FULL_GUARD, rightXor: XOR_R, composed: [COMP_W, COMP_H], ward: [WARD_W, WARD_H],
    cropOrigins: [[0, EYE_Y0], [EYE_W, EYE_Y0]], eye: [EYE_W, EYE_H],
    rows, rendererReceipts: rendererReceipts.filter(row => !row.paced), badFrames,
    pacedStat: {
      depthRequested: 2, depthApplied: 2,
      schedule: { hz: 90, tickMs: TICK_MS, arm: frameRateArm, windowMs: PACED_MS, durationS: windowS, drainMs: DRAIN_MS, pacer: PACER_REQ, seqBase: SEQ_BASE },
      warmupExcluded: true,
      source: { draws: paced.sourceDraws, intervalTicks: paced.intervalTicks, skippedTicks: paced.skippedTicks,
        scheduledSlots: paced.scheduledSlots, timerFires: paced.timerFires, missedSlots: paced.missedSlots,
        pacer: PACER_REQ, note: 'diagnostic source draw/tick counts only; not encoder stats' },
      offers: paced.offers, admitted: paced.admitted,
      busyDrops: paced.busyDrops, submitFatals: paced.submitFatals,
      coalescedPaints: paced.coalescedPaints,
      callbacksCompleted: paced.completed, staleGate: paced.staleGate, ticketRecovered: paced.ticketRecovered,
      scheduledSlots: paced.scheduledSlots, timerFires: paced.timerFires, missedSlots: paced.missedSlots,
      drainLeftover: pendingPaced.size,
      latencyAdmitToCompleteJsMs: jsSum,
      nativeStampSubmitToLaterCbMs: natSum,
      vtSubmitToLaterCbMs: vtSum,
      stampSubmitToGateMs: summarize(paced.latGate),
      gateToVtSubmitMs: summarize(paced.latPrepare),
      latencyDispatchToAdmitMs: dispAdmitSum,
      latencyDispatchToCompleteJsMs: dispCompleteSum,
      callbackGapMs: gapSum,
      maxGapMs: paced.maxGapMs, gapsOver50Ms: paced.gapsOver50,
      callbackHz: Number((paced.completed / windowS).toFixed(2)),
      bothEyesNonZero: bothNonZero,
      missedReason: { busyDepthOrMask: paced.busyDrops, coalescedPaint: paced.coalescedPaints,
        skippedTick: paced.skippedTicks, missedSlot: paced.missedSlots,
        staleGate: paced.staleGate, fatal: paced.submitFatals, drainLeftover: pendingPaced.size },
    },
    screen,
    ...extra };
  if (reportPath) {
    const tracePath = path.join(path.dirname(reportPath), 'pair-trace.jsonl');
    fs.writeFileSync(tracePath, paced.completedRows.map(row => JSON.stringify(row)).join('\n') + '\n');
    result.pairTrace = path.basename(tracePath);
    const stalePath = path.join(path.dirname(reportPath), 'stale-trace.jsonl');
    fs.writeFileSync(stalePath, paced.staleRows.map(row => JSON.stringify(row)).join('\n') + '\n');
    result.staleTrace = path.basename(stalePath);
    const temporary = reportPath + '.partial';
    fs.writeFileSync(temporary, JSON.stringify(result, null, 2) + '\n');
    fs.renameSync(temporary, reportPath);
  }
  fs.writeSync(1, JSON.stringify(result) + '\n');
  app.exit(error ? 1 : 0);
}
const overallTimeout = setTimeout(() => void finish(new Error('paced-guard proof timeout')), (PACED_MS / 1000 + 90) * 1000);

function poseView(eye, x, yawDeg) {
  const radians = yawDeg * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  return { eye, viewMatrix: [c,0,-s,0,0,1,0,0,s,0,c,0,x,1.55,1.40,1],
    projectionMatrix: [1.2,0,0,0,0,1.2,0,0,0,0,-1.004,-1,0,0,-0.2004,0] };
}

// Guard compositor (q72g producer geometry): Ward renders to #view (3584x1792
// natural); the SAME task composites 1:1 at y=16 onto #q72gp-composed
// (3584x1824) and stamps guard rows in that canvas. The source and pair
// share the full sequence; only the visual guard uses the low 12 bits.
async function drawAndStampGuardAsync(seqFull, views, consts, beforeDrawRaf = true) {
  const { WARD_W, WARD_H, COMP_W, COMP_H, EYE_Y0, EYE_W, XOR_R, STAMP_Y_TOP, STAMP_Y_BOT, MARKER_MASK, MARKER_BITS } = consts;
  const renderFrame = seqFull;
  if (beforeDrawRaf) await new Promise(requestAnimationFrame);
  const canvas = document.getElementById('view');
  const ret = window.lane72bWard.render({ views, frame: renderFrame });
  const gl = canvas.getContext('webgl2');
  if (ret.frame !== renderFrame || !gl || canvas.width !== WARD_W || canvas.height !== WARD_H
      || gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== null)
    throw new Error('exact default Ward framebuffer required (3584x1792 natural)');
  let composed = document.getElementById('q72gp-composed');
  if (!composed) {
    composed = document.createElement('canvas');
    composed.id = 'q72gp-composed';
    composed.width = COMP_W;
    composed.height = COMP_H;
    composed.style.cssText = 'position:absolute;inset:0;width:3584px;height:1824px;';
    document.body.append(composed);
  }
  const ctx = composed.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, 0, 0, WARD_W, WARD_H, 0, EYE_Y0, WARD_W, WARD_H);
  const m = (seqFull & MARKER_MASK) >>> 0;
  for (let eye = 0; eye < 2; eye++) {
    const value = eye === 0 ? m : m ^ XOR_R;
    for (let bit = 0; bit < MARKER_BITS; bit++) {
      const on = (value >> bit) & 1;
      ctx.fillStyle = on ? '#ffffff' : '#000000';
      ctx.fillRect(eye * EYE_W + 12 + bit * 8, STAMP_Y_TOP, 8, 8);
      ctx.fillStyle = on ? '#ffffff' : '#000000';
      ctx.fillRect(eye * EYE_W + 12 + bit * 8, STAMP_Y_BOT, 8, 8);
    }
  }
  const boxCss = composed.getBoundingClientRect();
  return { frame: ret.frame, renderFrame, seqFull, seen: null, glError: gl.getError(), canvasCss: [boxCss.width, boxCss.height] };
}

function paintExpectation(seq, negative = false) {
  return new Promise((resolve, reject) => {
    // A stale first paint can consume the initial invalidation. Request
    // Another compositor update in a guard corner outside both coded eyes
    // releases a paint if invalidate() alone is coalesced with the first.
    const repaint = setInterval(() => {
      if (finished || !pending) { clearInterval(repaint); return; }
      void win.webContents.executeJavaScript(`(() => {
        const witness = document.getElementById('q72gp-repaint-witness');
        if (witness) witness.style.opacity = witness.style.opacity === '1' ? '0.5' : '1';
      })()`).catch(error => void finish(error));
      win.webContents.invalidate();
    }, 125);
    const timer = setTimeout(() => {
      clearInterval(repaint);
      pending = null;
      reject(new Error(`no verified paced-guard pair for ${negative ? 'DOM-only control' : seq}`));
    }, 15000);
    pending = { seq, negative, resolve: (row) => { clearTimeout(timer); clearInterval(repaint); pending = null; resolve(row); } };
  });
}

function pacedCallback(err, res, admitTsMs, dispatchTsMs, claim) {
  const completeJsTsMs = performance.now();
  try {
    if (finished) return;
    if (err) { void finish(err instanceof Error ? err : new Error(String(err))); return; }
    const fullSeq = Number(res.seq);
    const pend = pendingPaced.get(claim);
    pendingPaced.delete(claim);
    const admitTs = (pend && Number.isFinite(pend.admitTsMs)) ? pend.admitTsMs : admitTsMs;
    const recovered = fullSeq !== claim;
    const dispatchTs = recovered ? issuedDispatch.get(fullSeq)
      : (pend && Number.isFinite(pend.dispatchTsMs)) ? pend.dispatchTsMs : dispatchTsMs;
    if (recovered && (!USE_TICKET || fullSeq !== claim - 1 || !Number.isFinite(dispatchTs))) {
      throw Error('native ticket did not bind to a recently issued pose');
    }
    const m = (fullSeq & MARKER_MASK) >>> 0;
    const expL = m, expR = ((m ^ XOR_R) & MARKER_MASK) >>> 0;
    const freshPair = res.accepted === 1 && res.status === 0
      && Number(res.bytesL) > 0 && Number(res.bytesR) > 0
      && res.left === expL && res.right === expR
      && Number(res.pairId) === fullSeq;
    if (!freshPair) {
      paced.staleGate++;
      paced.staleRows.push({claim, reportedSeq: fullSeq, observedL: res.left, observedR: res.right,
        status: res.status, accepted: res.accepted, admitTsMs: admitTs, dispatchTsMs: dispatchTs,
        completeJsTsMs});
      return;
    }
    paced.completed++;
    if (recovered) paced.ticketRecovered++;
    if (lastCbCompleteTsMs !== null) {
      const gap = completeJsTsMs - lastCbCompleteTsMs;
      paced.gapsMs.push(gap);
      if (paced.maxGapMs === null || gap > paced.maxGapMs) paced.maxGapMs = gap;
      if (gap > 50) paced.gapsOver50++;
    }
    lastCbCompleteTsMs = completeJsTsMs;
    paced.latJs.push(completeJsTsMs - admitTs);
    if (Number.isFinite(dispatchTs)) {
      paced.latDispatchToAdmit.push(admitTs - dispatchTs);
      paced.latDispatchToComplete.push(completeJsTsMs - dispatchTs);
    }
    if (typeof res.latencyMs === 'number' && res.latencyMs >= 0) paced.latNative.push(res.latencyMs);
    const vtS = Number(res.vtSubmitNs), cL = Number(res.cbLNs), cR = Number(res.cbRNs);
    const stampS = Number(res.stampSubmitNs), gateR = Number(res.gateReadyNs);
    if (stampS > 0 && gateR >= stampS) paced.latGate.push((gateR - stampS) / 1e6);
    if (gateR > 0 && vtS >= gateR) paced.latPrepare.push((vtS - gateR) / 1e6);
    if (vtS > 0 && cL >= vtS && cR >= vtS) paced.latVt.push((Math.max(cL, cR) - vtS) / 1e6);
    paced.completedRows.push({ seq: fullSeq, claim, pairId: Number(res.pairId), ptsUs: Number(res.ptsUs),
      bytesL: Number(res.bytesL), bytesR: Number(res.bytesR),
      keyL: res.keyL, keyR: res.keyR,
      dispatchTsMs: Number.isFinite(dispatchTs) ? dispatchTs : null,
      admitTsMs: admitTs, completeJsTsMs,
      dispatchToAdmitMs: Number.isFinite(dispatchTs) ? admitTs - dispatchTs : null,
      dispatchToCompleteJsMs: Number.isFinite(dispatchTs) ? completeJsTsMs - dispatchTs : null,
      admitToCompleteJsMs: completeJsTsMs - admitTs, nativeLatencyMs: res.latencyMs });
  } catch (error) {
    void finish(error);
  }
}

app.whenReady().then(async () => {
  const { startWardServer } = await import(require('node:url').pathToFileURL(process.env.Q72S_WARD_SERVER || RUNTIME_WARD).href);
  ward = await startWardServer({ raster: '1792x1792' });
  win = new BrowserWindow({ width: COMP_W, height: COMP_H, show: false, useContentSize: true,
    webPreferences: { offscreen: { useSharedTexture: true, deviceScaleFactor: 1 },
      backgroundThrottling: false, sandbox: true } });
  try {
    if (typeof win.webContents.setFrameRate === 'function') {
      win.webContents.setFrameRate(90);
      frameRateArm = 'setFrameRate90+localTimer90';
    }
  } catch { frameRateArm = 'localTimer90'; }
  win.webContents.startPainting();
  const consts = { WARD_W, WARD_H, COMP_W, COMP_H, EYE_Y0, EYE_W, XOR_R, STAMP_Y_TOP, STAMP_Y_BOT, MARKER_MASK, MARKER_BITS };
  win.webContents.on('paint', (event) => {
    const texture = event.texture;
    if (!texture) return;
    try {
      if (finished) return;
      const info = texture.textureInfo;
      if (info.widgetType !== 'frame') return;
      if (info.pixelFormat !== 'bgra' || info.codedSize.width !== COMP_W || info.codedSize.height !== COMP_H
          || !Buffer.isBuffer(info.handle?.ioSurface) || info.handle.ioSurface.length !== 8)
        throw new Error('unexpected paced-guard texture shape ' + JSON.stringify(info.codedSize));
      if (phase === 'paced') {
        const paintTs = performance.now();
        const frameCount = Number.isFinite(info.metadata?.frameCount) ? info.metadata.frameCount : null;
        const seqOffer = latestStampedFull;
        if (seqOffer == null || seqOffer === lastOfferedFull) { paced.coalescedPaints++; return; }
        lastOfferedFull = seqOffer;
        paced.offers++;
        const admitTs = performance.now();
        const dispatchTs = latestDispatchTsMs;
        try {
          bridge.submit(info.handle.ioSurface, seqOffer, (err, res) => pacedCallback(err, res, admitTs, dispatchTs, seqOffer));
          paced.admitted++;
          pendingPaced.set(seqOffer, { admitTsMs: admitTs, dispatchTsMs: dispatchTs, paintTsMs: paintTs, paintFrameCount: frameCount });
        } catch (e) {
          if (/dropped-busy/.test(String((e && e.message) || e))) paced.busyDrops++;
          else { void finish(e instanceof Error ? e : new Error(String(e))); }
        }
        return;
      }
      if (phase === 'drain' || phase === 'done') return;
      if (!pending || finished) return;
      const paintTs = performance.now();
      const frameCount = Number.isFinite(info.metadata?.frameCount) ? info.metadata.frameCount : null;
      const slot = pending;
      if (slot.submitting) return;
      slot.submitting = true;
      const admitTs = performance.now();
      bridge.submit(info.handle.ioSurface, slot.seq, (err, res) => {
        const completeJsTs = performance.now();
        try {
          if (finished) return;
          slot.submitting = false;
          if (err) { void finish(err instanceof Error ? err : new Error(String(err))); return; }
          const m = (slot.seq & MARKER_MASK) >>> 0;
          const expL = m, expR = ((m ^ XOR_R) & MARKER_MASK) >>> 0;
          const freshPair = !!res.accepted && res.status === 0 && Number(res.bytesL) > 0 && Number(res.bytesR) > 0;
          const row = { expected: slot.seq, negative: slot.negative,
            surfaceId: res.surfaceId, width: COMP_W, height: COMP_H,
            left: res.left, right: res.right, accepted: freshPair, status: res.status,
            pairId: Number(res.pairId), ptsUs: Number(res.ptsUs),
            bytesL: Number(res.bytesL), bytesR: Number(res.bytesR),
            keyL: res.keyL, keyR: res.keyR,
            paintFrameCount: frameCount,
            paintTsMs: paintTs, admitTsMs: admitTs, completeJsTsMs: completeJsTs,
            paintToAdmitMs: admitTs - paintTs, admitToCompleteJsMs: completeJsTs - admitTs,
            paintToCompleteJsMs: completeJsTs - paintTs,
            stampSubmitNs: Number(res.stampSubmitNs), gateReadyNs: Number(res.gateReadyNs),
            pixelsReadyNs: Number(res.pixelsReadyNs), vtSubmitNs: Number(res.vtSubmitNs),
            cbLNs: Number(res.cbLNs), cbRNs: Number(res.cbRNs),
            nativeLatencyMs: res.latencyMs };
          if (res.left !== expL || res.right !== expR) {
            if (++badFrames <= mismatchLimit) rows.push({ ...row, accepted: false });
            if (slot.negative && Number.isFinite(frameCount)
                && observer && frameCount > observer.paintFrameCount) {
              const retainedPreviousStamp = row.left === observer.left && row.right === observer.right;
              pending = null;
              slot.resolve({ ...row, retainedPreviousStamp });
            }
            return;
          }
          if (slot.negative) throw new Error('DOM-only paint authenticated a render never issued');
          if (!freshPair) throw new Error('stamp accepted but VT pair incomplete ' + JSON.stringify({ status: res.status, bytesL: row.bytesL, bytesR: row.bytesR }));
          rows.push({ ...row, accepted: true });
          observer = row;
          pending = null;
          slot.resolve(row);
        } catch (error) {
          void finish(error);
        }
      });
    } catch (error) {
      void finish(error);
    } finally {
      try { texture.release(); } catch {}
    }
  });
  await win.loadURL(ward.url);
  const ready = await win.webContents.executeJavaScript(`(async()=>{
    const stage = await window.lane72bWard.ready;
    document.documentElement.style.overflow = 'hidden';
    document.getElementById('view').style.cssText = 'width:3584px;height:1792px;display:block';
    const witness = document.createElement('div');
    witness.id = 'q72gp-repaint-witness';
    witness.style.cssText = 'position:fixed;top:0;right:0;width:2px;height:2px;background:red;z-index:1000;opacity:1';
    document.body.append(witness);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return { width:innerWidth,height:innerHeight,dpr:devicePixelRatio,fourActor:stage.fourActor ?? null,sourceAA:stage.sealed?.sourceAA ?? null,lightingSource:stage.lightingSource ?? null,shadow:stage.sealed?.shadow ?? null };
  })()`);
  if (ready.width !== COMP_W || ready.height !== COMP_H || ready.dpr !== 1)
    throw new Error('unexpected paced-guard compositor layout ' + JSON.stringify(ready));
  if (ready.sourceAA?.actualSamples !== 4 || ready.fourActor?.count !== 4)
    throw Error('requires verified 4x source and four actors');

  const verified = [];
  for (const [index, seq] of SEQS.entries()) {
    const yawDeg = -5 + index * 2;
    const views = [poseView('left', -0.032, yawDeg), poseView('right', 0.032, yawDeg)];
    const [stamped, drew] = await Promise.all([
      paintExpectation(seq),
      win.webContents.executeJavaScript(`(${drawAndStampGuardAsync})(${seq},${JSON.stringify(views)},${JSON.stringify(consts)})`).then(result => {
        rendererReceipts.push(result);
        win.webContents.invalidate();
        return result;
      }),
    ]);
    if (drew.renderFrame !== seq || drew.glError)
      throw new Error('paced-guard framebuffer marker disagreed ' + JSON.stringify(drew));
    verified.push(stamped);
  }
  phase = 'negative';
  const unrelated = paintExpectation(NEG_SEQ, true);
  await win.webContents.executeJavaScript(`(()=>{
    const div=document.createElement('div'); div.style.cssText='position:fixed;top:30px;left:350px;width:80px;height:80px;background:#ff4e00';
    document.body.append(div);
  })()`);
  const negative = await unrelated;

  if (USE_TICKET && (!FULL_GUARD || bridge.setTicket(1) !== 1)) throw Error('full32 K2 ticket did not arm');
  phase = 'paced';
  pacedT0 = performance.now();
  pacedIndex = 0;
  latestStampedFull = null; lastOfferedFull = null; latestDispatchTsMs = null;
  paced.scheduledSlots = Math.floor(PACED_MS / TICK_MS);
  const issueDraw = (dispatchTsMs) => {
    drawInFlight = true;
    pacedIndex++;
    const seqFull = SEQ_BASE + pacedIndex;
    const yawDeg = -5 + (pacedIndex % 6) * 2;
    const views = [poseView('left', -0.032, yawDeg), poseView('right', 0.032, yawDeg)];
    return win.webContents.executeJavaScript(`(${drawAndStampGuardAsync})(${seqFull},${JSON.stringify(views)},${JSON.stringify(consts)},${process.env.Q72B_DRAW_WAIT !== "immediate"})`).then(result => {
      rendererReceipts.push({ frame: result.renderFrame, seqFull: result.seqFull, paced: true });
      if (result.renderFrame !== seqFull || result.glError)
        throw new Error('paced-guard draw disagreed ' + JSON.stringify(result));
      paced.sourceDraws++;
      issuedDispatch.set(seqFull, dispatchTsMs);
      if (issuedDispatch.size > 16) issuedDispatch.delete(issuedDispatch.keys().next().value);
      latestStampedFull = seqFull;
      latestDispatchTsMs = dispatchTsMs;
      win.webContents.invalidate();
    }).finally(() => { drawInFlight = false; });
  };
  const enterDrain = (resolvePaced) => {
    phase = 'drain';
    const drainT0 = performance.now();
    const drainPoll = setInterval(() => {
      if (finished) { clearInterval(drainPoll); return; }
      if (pendingPaced.size === 0 || performance.now() - drainT0 >= DRAIN_MS) {
        clearInterval(drainPoll);
        phase = 'done';
        resolvePaced();
      }
    }, 50);
  };
  if (PACER_REQ === 'interval') {
    await new Promise((resolvePaced, rejectPaced) => {
      pacedTimer = setInterval(() => {
        try {
          if (finished) { clearInterval(pacedTimer); pacedTimer = null; return; }
          if (performance.now() - pacedT0 >= PACED_MS) {
            clearInterval(pacedTimer); pacedTimer = null;
            enterDrain(resolvePaced);
            return;
          }
          paced.intervalTicks++;
          paced.timerFires++;
          if (drawInFlight) { paced.skippedTicks++; return; }
          issueDraw(performance.now()).catch(rejectPaced);
        } catch (e) {
          clearInterval(pacedTimer); pacedTimer = null;
          rejectPaced(e);
        }
      }, TICK_MS);
    });
  } else {
    await new Promise((resolvePaced, rejectPaced) => {
      const armSlot = (slot) => {
        if (finished) return;
        const delay = Math.max(0, (pacedT0 + slot * TICK_MS) - performance.now());
        pacedTimer = setTimeout(() => {
          try {
            if (finished) return;
            const now = performance.now();
            if (now - pacedT0 >= PACED_MS) {
              pacedTimer = null;
              enterDrain(resolvePaced);
              return;
            }
            paced.intervalTicks++;
            paced.timerFires++;
            const due = pacedT0 + slot * TICK_MS;
            if (now > due + TICK_MS) {
              paced.missedSlots++;
            } else if (drawInFlight) {
              paced.skippedTicks++;
            } else {
              issueDraw(now).catch(rejectPaced);
            }
            const now2 = performance.now();
            let nxt = slot + 1;
            const expected = Math.floor((now2 - pacedT0) / TICK_MS) + 1;
            if (expected > nxt) { paced.missedSlots += (expected - nxt); nxt = expected; }
            const totalSlots = Math.floor(PACED_MS / TICK_MS);
            if (now2 - pacedT0 >= PACED_MS || nxt > totalSlots) {
              pacedTimer = null;
              enterDrain(resolvePaced);
              return;
            }
            armSlot(nxt);
          } catch (e) {
            try { clearTimeout(pacedTimer); } catch {}
            pacedTimer = null;
            rejectPaced(e);
          }
        }, delay);
      };
      armSlot(1);
    });
  }
  if (paced.submitFatals > 0) throw new Error('paced submit fatals ' + paced.submitFatals);
  if (!paced.completedRows.every(r => r.bytesL > 0 && r.bytesR > 0)) throw new Error('paced admitted pose missing eye bytes');
  await finish(null, { verified: verified.length, uniqueSurfaceIds: new Set(verified.map(v => v.surfaceId)).size,
    bytesL: verified.map(v => v.bytesL), bytesR: verified.map(v => v.bytesR),
    ptsUs: verified.map(v => v.ptsUs), pairIds: verified.map(v => v.pairId),
    spanSample: verified.length ? { stampSubmitNs: verified[0].stampSubmitNs, gateReadyNs: verified[0].gateReadyNs, pixelsReadyNs: verified[0].pixelsReadyNs, vtSubmitNs: verified[0].vtSubmitNs, cbLNs: verified[0].cbLNs, cbRNs: verified[0].cbRNs } : null,
    negativeControl: { ...negative, retainedPreviousStamp: negative.retainedPreviousStamp === true },
    raster: ready });
}).catch(error => void finish(error));
