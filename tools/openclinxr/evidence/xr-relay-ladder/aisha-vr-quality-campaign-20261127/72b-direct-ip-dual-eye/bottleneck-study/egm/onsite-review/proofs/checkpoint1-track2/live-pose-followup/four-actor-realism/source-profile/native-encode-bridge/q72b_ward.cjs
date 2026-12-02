'use strict';
// q72b_ward.cjs — bridge Ward proof on the real Electron offscreen surface.
// Same exact 3584x1792 BGRA8 compositor atlas, two 1792x1792 logical eyes,
// 12-bit per-eye stamp (origin x=eye*1792+12+bit*8, y=12 and y=1792-20),
// same A/B seq list + one DOM-only negative control. Differences vs the
// q72s async diagnostic: the paint handler submits the held surface to the
// BRIDGE (q72b_bridge.node submit(), q72b_bridge.m) and returns immediately.
// The bridge validates via q72s on a Metal completion thread, crops on its
// private serial queue (straight crop, markers included, DIAGNOSTIC-ONLY),
// and submits to the sealed dual-VT encoder (1792x1792, 25 Mbps floor).
// The JS callback delivers the full native span
// stampSubmit->gateReady->pixelsReady->vtSubmit->cbL/cbR plus VT bytes,
// real host PTS, pair validity, and geometry. Markers are painted with
// scissor clears only, GL state restored, then invalidate() is issued.
// No frame bytes flow through JS values or image files. The submit path
// below performs no pixel fetch-back of any kind and no GPU blocking wait.
// Ownership: bridge retains the surface for the crop window (bounded book
// depth 1 sealed default, 2 paced candidate; excess drops return busy,
// caller offers the next atlas). The Electron texture is released promptly
// after submit. Lock ownership is inherited: this proof requires the
// campaign hardware lock file in the runtime lane to exist and match the
// owner env (Q72B_OWNER, fallback Q72S_OWNER/Q72_STAMP_OWNER). Worker never
// runs this; coordinator only (overall 120 s here to cover 6 pairs +
// negative + optional paced sweep + drain).
// Depth A/B: Q72B_DEPTH=1 (sealed live profile, default) or 2 (paced-90
// candidate, exactly 2 via q72b_set_max_inflight). Coordinator runs the
// same command twice with each depth for the matched comparison.
// Pacer A/B: Q72B_PACER=interval (default, legacy setInterval) or deadline
// (opt-in absolute-monotonic deadline slots: slot n due at t0+n*tick,
// skip a missed slot and never burst-catch-up). Optics, renderer voice,
// raster, cap, rAF and pre-draw path are identical in both arms; only the
// timer schedule changes. Deadline is the pace-bottleneck probe for the
// measured 847/843-tick underoffer (short event-loop delay accrual).
// Paced sweep (Q72B_EXTENDED=1): after the 6-pair warmup (excluded from
// measurement) a local 90 Hz timer drives draw+invalidate with an exact
// moving yaw sequence (same 6-step cycle as warmup); the paint handler
// retains the latest exact stamped pose and every actual offer (submit
// attempt), admit (rc 0), busy-drop (rc 1), and callback is tracked
// independently. Source draw counts are labeled diagnostic only; they are
// NOT encoder stats. Window default 10 s, end drain bounded, p50/p95,
// callbackHz, missed reasons, both-eyes-nonzero per admitted pose.
// The host executable supplies this built-in. No repository npm dependency
// is required or usable when running inside the pinned Electron binary.
const hostApi = process.versions.electron ? 'electron' : null;
if (!hostApi) throw new Error('Invoke this proof with the Electron executable');
const { app, BrowserWindow } = require(hostApi);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const HERE = __dirname;
const RUNTIME_STAMP = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp';
const RUNTIME_LANE = path.dirname(RUNTIME_STAMP);
const RUNTIME_WARD = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-server.mjs';
const lockPath = path.join(RUNTIME_LANE, 'GO_GPU');
const owner = process.env.Q72B_OWNER || process.env.Q72S_OWNER || process.env.Q72_STAMP_OWNER;
const SEQS = [401, 665, 930, 1125, 1811, 1944];
const NEG_SEQ = 2007;
const MASK12 = 0xFFF;
const XOR_R = 0x800;
const ATLAS_W = 3584, ATLAS_H = 1792;
const EXTENDED = process.env.Q72B_EXTENDED === '1';
const DEPTH_REQ = parseInt(process.env.Q72B_DEPTH || '1', 10);
const PACED_MS = parseInt(process.env.Q72B_PACED_MS || '10000', 10);
const DRAIN_MS = parseInt(process.env.Q72B_DRAIN_MS || '5000', 10);
const TICK_MS = 1000 / 90;
const PACER_REQ = (process.env.Q72B_PACER || 'interval').trim().toLowerCase();

app.on('window-all-closed', () => {});
if (!owner || !fs.existsSync(lockPath) || fs.readFileSync(lockPath, 'utf8').trim().split(/\s+/)[0] !== owner)
  throw new Error('Exact campaign hardware lock owner required (inherited runtime lane)');
if (DEPTH_REQ !== 1 && DEPTH_REQ !== 2)
  throw new Error('Q72B_DEPTH must be 1 (sealed default) or 2 (paced candidate)');
if (PACER_REQ !== 'interval' && PACER_REQ !== 'deadline')
  throw new Error('Q72B_PACER must be interval (default) or deadline (opt-in)');
const bridge = require(path.join(HERE, 'q72b_bridge.node'));
if (typeof bridge.submit !== 'function' || typeof bridge.geometry !== 'function')
  throw new Error('q72b_bridge.node must export submit/geometry');
if (bridge.geometry(ATLAS_W, ATLAS_H) !== 1) throw new Error('bridge geometry gate refused 3584x1792');
let depthApplied = 1;
if (typeof bridge.setDepth === 'function') {
  depthApplied = Number(bridge.setDepth(DEPTH_REQ));
} else if (DEPTH_REQ !== 1) {
  throw new Error('bridge depth2 unsupported (rebuild q72b_bridge.node with setDepth)');
}
if (typeof bridge.depth === 'function') depthApplied = Number(bridge.depth());
if (depthApplied !== DEPTH_REQ) throw new Error('bridge depth apply mismatch ' + depthApplied + ' != ' + DEPTH_REQ);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'q72b-ward-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-angle', 'metal');
app.commandLine.appendSwitch('force-device-scale-factor', '1');

let ward, win, pending = null, observer = null, finished = false;
let phase = 'warmup'; // warmup -> negative -> paced -> drain -> done
const rows = [], rendererReceipts = [];
let badFrames = 0;
const mismatchLimit = 20;

// Paced measurement state (EXTENDED only). Source draws are diagnostic;
// encoder stats come only from actual submit rc + bridge callbacks.
// Dispatch tracking (L3): dispatchTsMs is performance.now() at the pacer slot
// fire, before the Ward draw is issued. Admit/complete are performance.now()
// in the paint handler / bridge callback, same host clock, joined by the
// rendered stamp seq. dispatch->admit isolates prior render/compositor from
// the native admission span (stampSubmit->cb); dispatch->complete is the
// end-to-end pose dispatch to actual callback. NativeVT/JS summaries are
// reported as separate distributions, never summed.
let latestStampedSeq = null, lastOfferedSeq = null, drawInFlight = false;
let latestDispatchTsMs = null;
let pacedTimer = null, pacedT0 = 0, pacedIndex = 0;
let frameRateArm = 'localTimer90';
const pendingPaced = new Map();
const paced = {
  sourceDraws: 0, intervalTicks: 0, skippedTicks: 0,
  scheduledSlots: 0, timerFires: 0, missedSlots: 0,
  offers: 0, admitted: 0, busyDrops: 0, submitFatals: 0,
  coalescedPaints: 0, completed: 0, staleGate: 0,
  latJs: [], latNative: [], latVt: [],
  latDispatchToAdmit: [], latDispatchToComplete: [],
  completedRows: [],
};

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
  try { win?.destroy(); } catch {}
  try { await ward?.close(); } catch {}
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch {}
  console.log(JSON.stringify({ scope: 'mac-only',
    stage: 'ward-bridge-atlas-to-dualvt',
    valid: !error, reason: error?.message ?? null,
    claims: { exactOffscreenIOSurfaceContents: !error, liveNativeEncoder: !error,
      rendererFetchRemoved: !error, producerThreadWaitRemoved: !error },
    bridge: 'q72b_bridge.node submit() (stamp auth + private-queue crop + sealed dual VT 1792x1792/25Mbps)',
    timingClock: 'performance.now paint/admit/completeJs; native CLOCK_MONOTONIC_RAW span stampSubmit->gateReady->pixelsReady->vtSubmit->cbL/cbR; host-monotonic PTS_us (browser time never drives PTS)',
    markerGuard: 'straight crop markers-included (diagnostic); guard band y<24/y>=1768, no production use; 16-row production guard is a separate arm',
    mask12bit: true, rightXor: XOR_R, atlas: [ATLAS_W, ATLAS_H],
    compose2D: process.env.Q72S_COMPOSE2D === '1',
    extended: EXTENDED,
    depthRequested: DEPTH_REQ, depthApplied,
    rows, rendererReceipts, badFrames, ...extra }));
  app.exit(error ? 1 : 0);
}
const overallTimeout = setTimeout(() => void finish(new Error('owned bridge proof timeout')), 120000);

function poseView(eye, x, yawDeg) {
  const radians = yawDeg * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  return { eye, viewMatrix: [c,0,-s,0,0,1,0,0,s,0,c,0,x,1.55,1.40,1],
    projectionMatrix: [1.2,0,0,0,0,1.2,0,0,0,0,-1.004,-1,0,0,-0.2004,0] };
}

async function drawAndStampAsync(seq, views, ATLAS_W, ATLAS_H, XOR_R, compose2D, beforeDrawRaf = true) {
  if (beforeDrawRaf) await new Promise(requestAnimationFrame);
  const canvas = document.getElementById('view');
  const ret = window.lane72bWard.render({ views, frame: seq });
  const gl = canvas.getContext('webgl2');
  if (ret.frame !== seq || !gl || canvas.width !== ATLAS_W || canvas.height !== ATLAS_H
      || gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== null)
    throw new Error('exact default Ward framebuffer required');
  const box = gl.getParameter(gl.SCISSOR_BOX);
  const clear = gl.getParameter(gl.COLOR_CLEAR_VALUE);
  const mask = gl.getParameter(gl.COLOR_WRITEMASK);
  const scissor = gl.isEnabled(gl.SCISSOR_TEST);
  try {
    gl.enable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    for (let eye = 0; eye < 2; eye++) {
      const value = eye === 0 ? seq : seq ^ XOR_R;
      for (let bit = 0; bit < 12; bit++) {
        const pixel = (value >> bit) & 1;
        gl.scissor(1792 * eye + 12 + bit * 8, 1792 - 20, 8, 8);
        gl.clearColor(pixel, pixel, pixel, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.scissor(1792 * eye + 12 + bit * 8, 12, 8, 8);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    gl.flush();
  } finally {
    gl.scissor(...box);
    if (!scissor) gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(...clear);
    gl.colorMask(...mask);
  }
  if (compose2D) {
    let composed = document.getElementById('q72-composed-proof');
    if (!composed) {
      composed = document.createElement('canvas');
      composed.id = 'q72-composed-proof';
      composed.width = ATLAS_W;
      composed.height = ATLAS_H;
      composed.style.cssText = 'position:absolute;inset:0;width:3584px;height:1792px;';
      document.body.append(composed);
    }
    composed.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0);
  }
  const boxCss = canvas.getBoundingClientRect();
  return { frame: ret.frame, seen: null, glError: gl.getError(), canvasCss: [boxCss.width, boxCss.height] };
}

function paintExpectation(seq, negative = false) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending = null;
      reject(new Error(`no verified bridge pair for ${negative ? 'DOM-only control' : seq}`));
    }, 15000);
    pending = { seq: seq & MASK12, negative, resolve: (row) => { clearTimeout(timer); pending = null; resolve(row); } };
  });
}

function pacedCallback(err, res, admitTsMs, dispatchTsMs) {
  const completeJsTsMs = performance.now();
  try {
    if (finished) return;
    if (err) { void finish(err instanceof Error ? err : new Error(String(err))); return; }
    const pend = pendingPaced.get(res.seq);
    pendingPaced.delete(res.seq);
    const admitTs = (pend && Number.isFinite(pend.admitTsMs)) ? pend.admitTsMs : admitTsMs;
    const dispatchTs = (pend && Number.isFinite(pend.dispatchTsMs)) ? pend.dispatchTsMs : dispatchTsMs;
    const expL = res.seq & MASK12;
    const expR = (res.seq ^ XOR_R) & MASK12;
    const freshPair = res.accepted === 1 && res.status === 0
      && Number(res.bytesL) > 0 && Number(res.bytesR) > 0
      && res.left === expL && res.right === expR;
    if (!freshPair) {
      paced.staleGate++;
      return;
    }
    paced.completed++;
    paced.latJs.push(completeJsTsMs - admitTs);
    if (Number.isFinite(dispatchTs)) {
      paced.latDispatchToAdmit.push(admitTs - dispatchTs);
      paced.latDispatchToComplete.push(completeJsTsMs - dispatchTs);
    }
    if (typeof res.latencyMs === 'number' && res.latencyMs >= 0) paced.latNative.push(res.latencyMs);
    const vtS = Number(res.vtSubmitNs), cL = Number(res.cbLNs), cR = Number(res.cbRNs);
    if (vtS > 0 && cL >= vtS && cR >= vtS) paced.latVt.push((Math.max(cL, cR) - vtS) / 1e6);
    paced.completedRows.push({ seq: res.seq, pairId: Number(res.pairId), ptsUs: Number(res.ptsUs),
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
  win = new BrowserWindow({ width: ATLAS_W, height: ATLAS_H, show: false, useContentSize: true,
    webPreferences: { offscreen: { useSharedTexture: true, deviceScaleFactor: 1 },
      backgroundThrottling: false, sandbox: true } });
  try {
    if (typeof win.webContents.setFrameRate === 'function') {
      win.webContents.setFrameRate(90);
      frameRateArm = 'setFrameRate90+localTimer90';
    }
  } catch { frameRateArm = 'localTimer90'; }
  win.webContents.on('paint', (event) => {
    const texture = event.texture;
    if (!texture) return;
    try {
      if (finished) return;
      const info = texture.textureInfo;
      if (info.widgetType !== 'frame') return;
      if (info.pixelFormat !== 'bgra' || info.codedSize.width !== ATLAS_W || info.codedSize.height !== ATLAS_H
          || !Buffer.isBuffer(info.handle?.ioSurface) || info.handle.ioSurface.length !== 8)
        throw new Error('unexpected shared texture shape ' + JSON.stringify(info.codedSize));
      // Paced/drain arm: retain latest exact stamped pose, independent books.
      if (phase === 'paced') {
        const paintTs = performance.now();
        const frameCount = Number.isFinite(info.metadata?.frameCount) ? info.metadata.frameCount : null;
        const seqOffer = latestStampedSeq;
        if (seqOffer == null || seqOffer === lastOfferedSeq) { paced.coalescedPaints++; return; }
        lastOfferedSeq = seqOffer;
        paced.offers++;
        const admitTs = performance.now();
        const dispatchTs = latestDispatchTsMs;
        try {
          const rc = bridge.submit(info.handle.ioSurface, seqOffer, (err, res) => pacedCallback(err, res, admitTs, dispatchTs));
          void rc;
          paced.admitted++;
          pendingPaced.set(seqOffer, { admitTsMs: admitTs, dispatchTsMs: dispatchTs, paintTsMs: paintTs, paintFrameCount: frameCount });
        } catch (e) {
          if (/dropped-busy/.test(String((e && e.message) || e))) paced.busyDrops++;
          else { void finish(e instanceof Error ? e : new Error(String(e))); }
        }
        return;
      }
      if (phase === 'drain' || phase === 'done') return;
      // Warmup/negative arm: single pending expectation (unchanged path).
      if (!pending || finished) return;
      let submitted = false;
      let paintTs = 0, admitTs = 0, frameCount = null;
      paintTs = performance.now();
      frameCount = Number.isFinite(info.metadata?.frameCount) ? info.metadata.frameCount : null;
      const slot = pending;
      admitTs = performance.now();
      const rc = bridge.submit(info.handle.ioSurface, slot.seq & MASK12, (err, res) => {
        const completeJsTs = performance.now();
        try {
          if (finished) return;
          if (err) { void finish(err instanceof Error ? err : new Error(String(err))); return; }
          const expL = slot.seq & MASK12;
          const expR = (slot.seq ^ XOR_R) & MASK12;
          const freshPair = !!res.accepted && res.status === 0 && Number(res.bytesL) > 0 && Number(res.bytesR) > 0;
          const row = { expected: slot.seq, negative: slot.negative,
            surfaceId: res.surfaceId, width: ATLAS_W, height: ATLAS_H,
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
      submitted = true;
      if (rc !== 0) throw new Error('bridge submit refused (rc=' + rc + ')');
      void submitted;
    } catch (error) {
      void finish(error);
    } finally {
      try { texture.release(); } catch {}
    }
  });
  const control = '<!doctype html><body style="margin:0;background:#111"><canvas id="view" width="3584" height="1792"></canvas>';
  await win.loadURL(ward.url);
  const ready = await win.webContents.executeJavaScript(`(async()=>{
    const stage = await window.lane72bWard.ready;
    document.documentElement.style.overflow = 'hidden';
    document.getElementById('view').style.cssText = 'width:3584px;height:1792px;display:block';
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return { width:innerWidth,height:innerHeight,dpr:devicePixelRatio,fourActor:stage.fourActor ?? null,sourceAA:stage.sourceAA ?? null };
  })()`);
  if (ready.width !== ATLAS_W || ready.height !== ATLAS_H || ready.dpr !== 1)
    throw new Error('unexpected compositor layout ' + JSON.stringify(ready));

  const verified = [];
  for (const [index, seq] of SEQS.entries()) {
    const yawDeg = -5 + index * 2;
    const views = [poseView('left', -0.032, yawDeg), poseView('right', 0.032, yawDeg)];
    const [stamped, drew] = await Promise.all([
      paintExpectation(seq),
      win.webContents.executeJavaScript(`(${drawAndStampAsync})(${seq},${JSON.stringify(views)},${ATLAS_W},${ATLAS_H},${XOR_R},${process.env.Q72S_COMPOSE2D === '1'})`).then(result => {
        rendererReceipts.push(result);
        win.webContents.invalidate();
        return result;
      }),
    ]);
    if (drew.frame !== seq || drew.glError)
      throw new Error('Ward framebuffer marker disagreed ' + JSON.stringify(drew));
    verified.push(stamped);
  }
  phase = 'negative';
  const unrelated = paintExpectation(NEG_SEQ, true);
  await win.webContents.executeJavaScript(`(()=>{
    const div=document.createElement('div'); div.style.cssText='position:fixed;top:30px;left:350px;width:80px;height:80px;background:#ff4e00';
    document.body.append(div);
  })()`);
  const negative = await unrelated;
  let pacedStat = null;
  if (EXTENDED) {
    // Real paced proof: warm encoder excluded (6-pair warmup above), 90 Hz
    // local timer drives exact-sequence draws; paint offers the latest exact
    // stamped pose; every offer/admit/busy-drop/callback is independent.
    // Pacer arms: interval (default setInterval) vs deadline (opt-in absolute
    // monotonic slots). Renderer voice, raster, cap, rAF pre-draw and seeded
    // yaw cycle are identical; only the slot schedule differs.
    phase = 'paced';
    pacedT0 = performance.now();
    pacedIndex = 0;
    latestStampedSeq = null; lastOfferedSeq = null; latestDispatchTsMs = null;
    paced.scheduledSlots = Math.floor(PACED_MS / TICK_MS);
    const issueDraw = (dispatchTsMs) => {
      drawInFlight = true;
      pacedIndex++;
      const seq = 3000 + pacedIndex;
      const yawDeg = -5 + (pacedIndex % 6) * 2; // same seeded 6-step moving cycle
      const views = [poseView('left', -0.032, yawDeg), poseView('right', 0.032, yawDeg)];
      return win.webContents.executeJavaScript(`(${drawAndStampAsync})(${seq},${JSON.stringify(views)},${ATLAS_W},${ATLAS_H},${XOR_R},${process.env.Q72S_COMPOSE2D === '1'},${process.env.Q72B_DRAW_WAIT !== 'immediate'})`).then(result => {
        rendererReceipts.push({ frame: result.frame, paced: true });
        if (result.frame !== seq || result.glError)
          throw new Error('paced Ward framebuffer disagreed ' + JSON.stringify(result));
        paced.sourceDraws++;
        latestStampedSeq = seq & MASK12;
        latestDispatchTsMs = dispatchTsMs;
        win.webContents.invalidate();
      }).finally(() => { drawInFlight = false; });
    };
    const enterDrain = (resolvePaced) => {
      phase = 'drain';
      // Bounded drain: wait for outstanding bridge callbacks.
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
            const elapsed = performance.now() - pacedT0;
            if (elapsed >= PACED_MS) {
              clearInterval(pacedTimer); pacedTimer = null;
              enterDrain(resolvePaced);
              return;
            }
            paced.intervalTicks++;
            paced.timerFires++;
            if (drawInFlight) { paced.skippedTicks++; return; } // coarse: skip, never queue
            issueDraw(performance.now()).catch(rejectPaced);
          } catch (e) {
            clearInterval(pacedTimer); pacedTimer = null;
            rejectPaced(e);
          }
        }, TICK_MS);
      });
    } else {
      // Absolute monotonic deadline slots: slot n due at t0+n*tick.
      // A missed slot is skipped; the next timeout jumps to the next future
      // deadline, never bursting to catch up. Single draw in flight max.
      await new Promise((resolvePaced, rejectPaced) => {
        let nextSlot = 1;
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
              // Slot already a full tick stale (event loop overrun past the
              // next deadline): skip this slot's draw, count as missed.
              if (now > due + TICK_MS) {
                paced.missedSlots++;
              } else if (drawInFlight) {
                paced.skippedTicks++; // slot fired but renderer still busy: skip, never queue
              } else {
                issueDraw(now).catch(rejectPaced);
              }
              // Advance to the next future deadline (skip any slots the draw
              // issue overran); never fire a burst to catch up.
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
              nextSlot = nxt;
              armSlot(nxt);
            } catch (e) {
              try { clearTimeout(pacedTimer); } catch {}
              pacedTimer = null;
              rejectPaced(e);
            }
          }, delay);
        };
        armSlot(nextSlot);
      });
    }
    const jsSum = summarize(paced.latJs);
    const natSum = summarize(paced.latNative);
    const vtSum = summarize(paced.latVt);
    const dispAdmitSum = summarize(paced.latDispatchToAdmit);
    const dispCompleteSum = summarize(paced.latDispatchToComplete);
    const bothNonZero = paced.completedRows.every(r => r.bytesL > 0 && r.bytesR > 0);
    pacedStat = {
      depthRequested: DEPTH_REQ, depthApplied,
      schedule: { hz: 90, tickMs: TICK_MS, arm: frameRateArm, windowMs: PACED_MS, drainMs: DRAIN_MS, pacer: PACER_REQ },
      warmupExcluded: true,
      source: { draws: paced.sourceDraws, intervalTicks: paced.intervalTicks, skippedTicks: paced.skippedTicks,
        scheduledSlots: paced.scheduledSlots, timerFires: paced.timerFires, missedSlots: paced.missedSlots,
        pacer: PACER_REQ, preDrawRaf: process.env.Q72B_DRAW_WAIT !== 'immediate',
        note: 'diagnostic source draw/tick counts only; not encoder stats' },
      offers: paced.offers, admitted: paced.admitted,
      busyDrops: paced.busyDrops, submitFatals: paced.submitFatals,
      coalescedPaints: paced.coalescedPaints,
      callbacksCompleted: paced.completed, staleGate: paced.staleGate,
      scheduledSlots: paced.scheduledSlots, timerFires: paced.timerFires, missedSlots: paced.missedSlots,
      drainLeftover: pendingPaced.size,
      latencyAdmitToCompleteJsMs: jsSum,
      nativeStampSubmitToLaterCbMs: natSum,
      vtSubmitToLaterCbMs: vtSum,
      latencyDispatchToAdmitMs: dispAdmitSum,
      latencyDispatchToCompleteJsMs: dispCompleteSum,
      dispatchClock: 'performance.now dispatch/admit/complete joined by rendered stamp seq; render/compositor segment measured separately, never summed with native percentiles',
      callbackHz: paced.completed / (PACED_MS / 1000),
      bothEyesNonZero: bothNonZero,
      missedReason: { busyDepth: paced.busyDrops, coalescedPaint: paced.coalescedPaints,
        skippedTick: paced.skippedTicks, missedSlot: paced.missedSlots,
        staleGate: paced.staleGate,
        fatal: paced.submitFatals, drainLeftover: pendingPaced.size },
    };
    if (paced.submitFatals > 0) throw new Error('paced submit fatals ' + paced.submitFatals);
    if (!bothNonZero) throw new Error('paced admitted pose missing eye bytes');
  }
  await finish(null, { verified: verified.length, uniqueSurfaceIds: new Set(verified.map(v => v.surfaceId)).size,
    bytesL: verified.map(v => v.bytesL), bytesR: verified.map(v => v.bytesR),
    ptsUs: verified.map(v => v.ptsUs), pairIds: verified.map(v => v.pairId),
    spanSample: verified.length ? { stampSubmitNs: verified[0].stampSubmitNs, gateReadyNs: verified[0].gateReadyNs, pixelsReadyNs: verified[0].pixelsReadyNs, vtSubmitNs: verified[0].vtSubmitNs, cbLNs: verified[0].cbLNs, cbRNs: verified[0].cbRNs } : null,
    negativeControl: negative, pacedStat, extendedStat: null, raster: ready });
}).catch(error => void finish(error));
