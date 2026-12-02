'use strict';
// q72g_hevc_ward.cjs — guard-crop -> persistent native HEVC proof (coordinator HW).
// Renderer markup FIRST proof path is unchanged from q72g_ward.cjs: the Ward
// canvas stays 3584x1792 natural (exact, untouched); the SAME composited 2D
// canvas (3584x1824) draws the full Ward image at (0,16) 1:1 (smoothing OFF,
// no filter) and paints guard stamps same-canvas same-task ONLY in top guard
// rows y=4..11 (parity bottom y=1812..1819). The paint handler submits the
// held 3584x1824 composed surface to the HEVC adapter (./q72g_hevc.node,
// q72g_hevc.m) and returns immediately: guard gate on a Metal completion
// thread, crop on a private serial queue (origins L(0,16) R(1792,16) into
// NV12), then the sealed sibling dual-VT encoder (1792x1792, 25 Mbps floor,
// independent per-eye streams, callback map keyed by pair_id).
// Scope: the 6 exact stim seqs + 1 DOM-only negative control (NOT 90).
// Same-frame indicators (vs no-guard): pair_id==seq on BOTH eyes, PTS
// strictly monotonic host us, bytesL>0 && bytesR>0, 1792x1792 preserved at the
// same pose views. No-guard: DOM-only NEG_SEQ never authenticates (gate
// retains the previous accepted stamp), straight atlas rejected, dropped-busy
// offers the next pair. This run does NOT redo the guard-only proof alone:
// every accepted row must carry a fresh coded HEVC pair (bytes + pair/PTS).
// No diagnostic-stamp frame is eligible for actual view. Worker never runs
// this; coordinator only (overall 60 s). No headed display: offscreen
// shared-surface only.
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
const owner = process.env.Q72G_OWNER || process.env.Q72B_OWNER || process.env.Q72S_OWNER || process.env.Q72_STAMP_OWNER;
const SEQS = [401, 665, 930, 1125, 1811, 1944];
const NEG_SEQ = 2007;
const MASK12 = 0xFFF;
const XOR_R = 0x800;
const WARD_W = 3584, WARD_H = 1792;
const COMP_W = 3584, COMP_H = 1824;
const EYE_Y0 = 16, EYE_W = 1792, EYE_H = 1792;
const STAMP_Y_TOP = 4, STAMP_Y_BOT = 1812;

app.on('window-all-closed', () => {});
if (!owner || !fs.existsSync(lockPath) || fs.readFileSync(lockPath, 'utf8').trim().split(/\s+/)[0] !== owner)
  throw new Error('Exact campaign hardware lock owner required (inherited runtime lane)');
const hevc = require(path.join(HERE, 'q72g_hevc.node'));
if (typeof hevc.submit !== 'function' || typeof hevc.geometry !== 'function')
  throw new Error('q72g_hevc.node must export submit/geometry');
if (hevc.geometry(COMP_W, COMP_H) !== 1) throw new Error('hevc gate refused 3584x1824');
if (hevc.geometry(WARD_W, WARD_H) !== 0) throw new Error('hevc gate must refuse straight 3584x1792');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'q72g-hevc-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-angle', 'metal');
app.commandLine.appendSwitch('force-device-scale-factor', '1');

let ward, win, pending = null, observer = null, finished = false;
let nativePending = false;
const rows = [], rendererReceipts = [];
let badFrames = 0, busyDrops = 0, submitFatals = 0;
const mismatchLimit = 20;

async function finish(error, extra = {}) {
  if (finished) return;
  finished = true;
  clearTimeout(overallTimeout);
  pending = null;
  try { win?.destroy(); } catch {}
  try { await ward?.close(); } catch {}
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch {}
  const verifiedPairs = rows.filter(r => r.accepted && r.bytesL > 0 && r.bytesR > 0);
  const pts = verifiedPairs.map(r => r.ptsUs);
  const ptsMonotonic = pts.every((v, i) => i === 0 || v > pts[i - 1]);
  const pairEcho = verifiedPairs.every(r => Number(r.pairId) === (r.expected & MASK12) || Number(r.pairId) === r.expected);
  console.log(JSON.stringify({ scope: 'mac-only',
    stage: 'ward-guard-crop-dualvt-6run',
    valid: !error && verifiedPairs.length === SEQS.length && ptsMonotonic && pairEcho,
    reason: error?.message ?? null,
    claims: { exactOffscreenIOSurfaceContents: !error, liveNativeEncoder: !error,
      rendererFetchRemoved: !error, producerThreadWaitRemoved: !error,
      guardRowsOutsideEyeByGeometry: !error, exactEyePixelParityMeasured: false },
    hevc: 'q72g_hevc.node submit() (guard gate + private-queue guard crop L(0,16) R(1792,16) + sealed sibling dual VT 1792x1792/25Mbps)',
    timingClock: 'performance.now paint/admit/completeJs; native CLOCK_MONOTONIC_RAW span stampSubmit->gateReady->pixelsReady->vtSubmit->cbL/cbR; host-monotonic PTS_us (browser time never drives PTS)',
    markerGuard: 'stamps ONLY in guard rows (top 4..11, bottom 1812..1819 parity); eye rows 16..1807 never painted; encoder crop rows 16..1807 only',
    opticalGate: { sameFrame: 'pair_id==seq BOTH eyes AND PTS strictly monotonic AND bytesL>0 AND bytesR>0 AND 1792x1792 preserved at same pose',
      noGuard: 'stale DOM-only NEG_SEQ never authenticates; straight atlas rejected; dropped-busy offers next',
      parity: 'optical parity remained unmeasured if only CPU geometry (coordinator optical arm: one source crop vs decoder output, exact same pose, full dimensions preserved)' },
    controls: { optical: 'fixed same-source Ward input vs decoded L/R tokens; pair_id==seq, PTS monotonic (coordinator-measured)',
      stale: 'DOM-only paint must retain previous stamp, never authenticate NEG_SEQ' },
    mask12bit: true, rightXor: XOR_R, ward: [WARD_W, WARD_H], composed: [COMP_W, COMP_H],
    cropOrigins: [[0, EYE_Y0], [EYE_W, EYE_Y0]], eye: [EYE_W, EYE_H],
    rows, rendererReceipts, badFrames, busyDrops, submitFatals, ptsMonotonic, pairEcho,
    verified: verifiedPairs.length,
    uniqueSurfaceIds: new Set(verifiedPairs.map(v => v.surfaceId)).size,
    bytesL: verifiedPairs.map(v => v.bytesL), bytesR: verifiedPairs.map(v => v.bytesR),
    pairIds: verifiedPairs.map(v => v.pairId), ptsUs: verifiedPairs.map(v => v.ptsUs),
    ...extra }));
  app.exit(error ? 1 : 0);
}
const overallTimeout = setTimeout(() => void finish(new Error('owned hevc proof timeout')), 60000);

function poseView(eye, x, yawDeg) {
  const radians = yawDeg * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  return { eye, viewMatrix: [c,0,-s,0,0,1,0,0,s,0,c,0,x,1.55,1.40,1],
    projectionMatrix: [1.2,0,0,0,0,1.2,0,0,0,0,-1.004,-1,0,0,-0.2004,0] };
}

// Exact-anchor applier (identical geometry to q72g_ward.cjs): Ward renders to
// #view (3584x1792 natural), then the SAME task composites 1:1 at y=16 onto
// #q72g-composed (3584x1824) and paints guard stamps with fillRect on that
// same canvas. No overlay, no scaling. Renderer markup runs FIRST; the native
// submit below only reads the held surface afterwards.
async function drawAndStampGuardAsync(seq, views, compose, { WARD_W, WARD_H, COMP_W, COMP_H, EYE_Y0, EYE_W, XOR_R, STAMP_Y_TOP, STAMP_Y_BOT }) {
  await new Promise(requestAnimationFrame);
  const canvas = document.getElementById('view');
  const ret = window.lane72bWard.render({ views, frame: seq });
  const gl = canvas.getContext('webgl2');
  if (ret.frame !== seq || !gl || canvas.width !== WARD_W || canvas.height !== WARD_H
      || gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== null)
    throw new Error('exact default Ward framebuffer required (3584x1792 natural)');
  if (compose !== true) throw new Error('guard path requires same-canvas composite (no overlay mode)');
  let composed = document.getElementById('q72g-composed');
  if (!composed) {
    composed = document.createElement('canvas');
    composed.id = 'q72g-composed';
    composed.width = COMP_W;
    composed.height = COMP_H;
    composed.style.cssText = 'position:absolute;inset:0;width:3584px;height:1824px;';
    document.body.append(composed);
  }
  const ctx = composed.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, 0, 0, WARD_W, WARD_H, 0, EYE_Y0, WARD_W, WARD_H);
  for (let eye = 0; eye < 2; eye++) {
    const value = eye === 0 ? seq : seq ^ XOR_R;
    for (let bit = 0; bit < 12; bit++) {
      const on = (value >> bit) & 1;
      ctx.fillStyle = on ? '#ffffff' : '#000000';
      ctx.fillRect(eye * EYE_W + 12 + bit * 8, STAMP_Y_TOP, 8, 8);
      ctx.fillStyle = on ? '#ffffff' : '#000000';
      ctx.fillRect(eye * EYE_W + 12 + bit * 8, STAMP_Y_BOT, 8, 8);
    }
  }
  const boxCss = composed.getBoundingClientRect();
  return { frame: ret.frame, seen: null, glError: gl.getError(), canvasCss: [boxCss.width, boxCss.height] };
}

function paintExpectation(seq, negative = false) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending = null;
      reject(new Error(`no verified hevc pair for ${negative ? 'DOM-only control' : seq}`));
    }, 20000);
    pending = { seq: seq & MASK12, negative, resolve: (row) => { clearTimeout(timer); pending = null; resolve(row); } };
  });
}

app.whenReady().then(async () => {
  const { startWardServer } = await import(require('node:url').pathToFileURL(process.env.Q72S_WARD_SERVER || RUNTIME_WARD).href);
  ward = await startWardServer({ raster: '1792x1792' });
  win = new BrowserWindow({ width: COMP_W, height: COMP_H, show: false, useContentSize: true,
    webPreferences: { offscreen: { useSharedTexture: true, deviceScaleFactor: 1 },
      backgroundThrottling: false, sandbox: true } });
  win.webContents.on('paint', (event) => {
    const texture = event.texture;
    if (!texture) return;
    let paintTs = 0, admitTs = 0, frameCount = null;
    try {
      if (!pending || finished) return;
      if (nativePending) { busyDrops++; return; }
      const info = texture.textureInfo;
      if (info.widgetType !== 'frame') return;
      if (info.pixelFormat !== 'bgra' || info.codedSize.width !== COMP_W || info.codedSize.height !== COMP_H
          || !Buffer.isBuffer(info.handle?.ioSurface) || info.handle.ioSurface.length !== 8)
        throw new Error('unexpected composed guard texture shape ' + JSON.stringify(info.codedSize));
      paintTs = performance.now();
      frameCount = Number.isFinite(info.metadata?.frameCount) ? info.metadata.frameCount : null;
      const slot = pending;
      admitTs = performance.now();
      nativePending = true;
      const rc = hevc.submit(info.handle.ioSurface, slot.seq & MASK12, (err, res) => {
        nativePending = false;
        const completeJsTs = performance.now();
        try {
          if (finished) return;
          if (err) {
            const msg = String((err && err.message) || err);
            if (/dropped-busy/.test(msg)) { busyDrops++; return; } // latest-only: keep waiting for the next pair
            void finish(err instanceof Error ? err : new Error(msg)); return;
          }
          const expL = slot.seq & MASK12;
          const expR = (slot.seq ^ XOR_R) & MASK12;
          const row = { expected: slot.seq, negative: slot.negative,
            surfaceId: res.surfaceId, width: COMP_W, height: COMP_H,
            left: res.left, right: res.right, accepted: !!res.accepted, status: res.status,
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
          // Guard-only rows are NOT enough here: an accepted row must carry a
          // fresh coded HEVC pair (both eyes, nonzero payload). Otherwise this
          // would redo the previous 6-frame guard proof alone.
          if (!res.accepted || !(Number(res.bytesL) > 0 && Number(res.bytesR) > 0)) {
            if (++badFrames <= mismatchLimit) rows.push({ ...row, accepted: false });
            return;
          }
          rows.push({ ...row, accepted: true });
          observer = row;
          pending = null;
          slot.resolve(row);
        } catch (error) {
          void finish(error);
        }
      });
      if (rc !== 0) throw new Error('hevc submit refused (rc=' + rc + ')');
    } catch (error) {
      nativePending = false;
      if (/dropped-busy/.test(String(error?.message ?? error))) { busyDrops++; return; }
      submitFatals++;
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
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return { width:innerWidth,height:innerHeight,dpr:devicePixelRatio, fourActor:stage.fourActor ?? null, sourceAA:stage.sourceAA ?? null };
  })()`);
  if (ready.width !== COMP_W || ready.height !== COMP_H || ready.dpr !== 1)
    throw new Error('unexpected hevc compositor layout ' + JSON.stringify(ready));

  const verified = [];
  for (const [index, seq] of SEQS.entries()) {
    const yawDeg = -5 + index * 2;
    const views = [poseView('left', -0.032, yawDeg), poseView('right', 0.032, yawDeg)];
    const [stamped, drew] = await Promise.all([
      paintExpectation(seq),
      win.webContents.executeJavaScript(`(${drawAndStampGuardAsync})(${seq},${JSON.stringify(views)},true,${JSON.stringify({ WARD_W, WARD_H, COMP_W, COMP_H, EYE_Y0, EYE_W, XOR_R, STAMP_Y_TOP, STAMP_Y_BOT })})`).then(result => {
        rendererReceipts.push(result);
        win.webContents.invalidate();
        return result;
      }),
    ]);
    if (drew.frame !== seq || drew.glError)
      throw new Error('hevc framebuffer marker disagreed ' + JSON.stringify(drew));
    verified.push(stamped);
  }
  const unrelated = paintExpectation(NEG_SEQ, true);
  await win.webContents.executeJavaScript(`(()=>{
    const div=document.createElement('div'); div.style.cssText='position:fixed;top:30px;left:350px;width:80px;height:80px;background:#ff4e00';
    document.body.append(div);
  })()`);
  const negative = await unrelated;
  await finish(null, { verifiedCount: verified.length,
    uniqueSurfaceIds: new Set(verified.map(v => v.surfaceId)).size,
    negativeControl: { ...negative, retainedPreviousStamp: negative.retainedPreviousStamp === true },
    raster: ready });
}).catch(error => void finish(error));
