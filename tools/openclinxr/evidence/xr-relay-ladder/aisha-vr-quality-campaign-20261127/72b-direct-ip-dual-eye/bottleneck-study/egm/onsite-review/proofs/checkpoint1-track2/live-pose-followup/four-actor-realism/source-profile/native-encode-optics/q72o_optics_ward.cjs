'use strict';
// q72o_optics_ward.cjs — optics EXAK proof runner (coordinator HW only).
// Own scope: native-encode-optics. Renderer markup FIRST proof path is
// unchanged from the pinned guard proof (stage/q72g_hevc_ward.cjs reference,
// never edited): the Ward canvas stays 3584x1792 natural (exact, untouched);
// the SAME composited 2D canvas (3584x1824) draws the full Ward image at
// (0,16) 1:1 (smoothing OFF, no filter) and paints guard stamps same-canvas
// same-task ONLY in guard rows y=4..11 (parity bottom y=1812..1819). The
// paint handler submits the held 3584x1824 composed surface to the OPTICS
// adapter (./q72o_optics.node, stage/q72o_hevc.m) and returns immediately:
// guard gate on a Metal completion thread, crop on a private serial queue
// (origins L(0,16) R(1792,16) into NV12), then the sealed sibling dual-VT
// encoder (1792x1792, 25 Mbps floor, independent per-eye streams, callback
// map keyed by pair_id).
//
// OPTICAL difference vs the guard run (closes the parity gap): after warm
// draws only, ONE explicitly requested key pair (EXAK_SEQ) is armed for
// Annex-B export (q72o armExak + requestKey so both eyes are IDR with
// parameter sets). The EXAK source eyes are captured in-page from the exact
// same seq/pose composite (document 2D crops x0/y16, after pacing, BEFORE any
// new render and before the submit of that same held surface) and staged as
// source_*.png + source.json. The native adapter writes exak_*_{L,R}.h265
// (parameter sets first, high-water caps). Both eyes must show identical
// identity keys + shared PTS. Exported artifacts carry identity only (no
// raw IOSurface handle bytes, no surface id).
// Scope: 3 warm draws + 1 EXAK key pair + 1 DOM-only negative control (NOT
// the 6-run identity set; that set is already proven in the guard lane).
// Worker never runs this; coordinator only (overall 120 s for the one-shot
// PNG readback transfer). No headed display: offscreen shared-surface only.
const hostApi = process.versions.electron ? 'electron' : null;
if (!hostApi) throw new Error('Invoke this proof with the Electron executable');
const { app, BrowserWindow } = require(hostApi);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

const HERE = __dirname;
const RUNTIME_STAMP = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/rate-study/iosurface-stamp';
const RUNTIME_LANE = path.dirname(RUNTIME_STAMP);
const RUNTIME_WARD = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward/ward-server.mjs';
const lockPath = path.join(RUNTIME_LANE, 'GO_GPU');
const owner = process.env.Q72O_OWNER || process.env.Q72G_OWNER || process.env.Q72B_OWNER || process.env.Q72S_OWNER || process.env.Q72_STAMP_OWNER;
const WARM_SEQS = [401, 665, 930];
const EXAK_SEQ = 1125;
const NEG_SEQ = 2007;
const MASK12 = 0xFFF;
const XOR_R = 0x800;
const WARD_W = 3584, WARD_H = 1792;
const COMP_W = 3584, COMP_H = 1824;
const EYE_Y0 = 16, EYE_W = 1792, EYE_H = 1792;
const STAMP_Y_TOP = 4, STAMP_Y_BOT = 1812;
const EYE_FILE_MAX = 16 * 1024 * 1024;

app.on('window-all-closed', () => {});
if (!owner || !fs.existsSync(lockPath) || fs.readFileSync(lockPath, 'utf8').trim().split(/\s+/)[0] !== owner)
  throw new Error('Exact campaign hardware lock owner required (inherited runtime lane)');
const optics = require(path.join(HERE, 'q72o_optics.node'));
if (typeof optics.submit !== 'function' || typeof optics.geometry !== 'function'
    || typeof optics.armExak !== 'function' || typeof optics.requestKey !== 'function')
  throw new Error('q72o_optics.node must export submit/geometry/armExak/requestKey');
if (optics.geometry(COMP_W, COMP_H) !== 1) throw new Error('optics gate refused 3584x1824');
if (optics.geometry(WARD_W, WARD_H) !== 0) throw new Error('optics gate must refuse straight 3584x1792');

const runStamp = new Date().toISOString().replace(/[-:.]/g, '');
const OUTDIR = path.join(HERE, 'runs', 'optics-exak-' + runStamp);
fs.mkdirSync(OUTDIR, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'q72o-optics-'));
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
  const warmPairs = rows.filter(r => r.accepted && r.bytesL > 0 && r.bytesR > 0 && !r.exak);
  const exakRow = rows.find(r => r.exak && r.accepted);
  const pts = rows.filter(r => r.accepted).map(r => r.ptsUs);
  const ptsMonotonic = pts.every((v, i) => i === 0 || v > pts[i - 1]);
  console.log(JSON.stringify({ scope: 'mac-only',
    stage: 'ward-optics-exak',
    valid: !error && warmPairs.length === WARM_SEQS.length && !!exakRow && ptsMonotonic,
    reason: error?.message ?? null,
    claims: { exactOffscreenIOSurfaceContents: !error, liveNativeEncoder: !error,
      rendererFetchRemoved: !error,
      guardRowsOutsideEyeByGeometry: !error,
      exactEyePixelParityMeasured: false },
    optics: 'q72o_optics.node submit()/armExak()/requestKey() (guard gate + private-queue guard crop L(0,16) R(1792,16) + sealed sibling dual VT 1792x1792/25Mbps, one EXAK Annex-B export)',
    exakSeq: EXAK_SEQ, warmSeqs: WARM_SEQS,
    rows, rendererReceipts, badFrames, busyDrops, submitFatals, ptsMonotonic,
    outDir: OUTDIR,
    ...extra }));
  app.exit(error ? 1 : 0);
}
const overallTimeout = setTimeout(() => void finish(new Error('owned optics proof timeout')), 120000);

function poseView(eye, x, yawDeg) {
  const radians = yawDeg * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  return { eye, viewMatrix: [c,0,-s,0,0,1,0,0,s,0,c,0,x,1.55,1.40,1],
    projectionMatrix: [1.2,0,0,0,0,1.2,0,0,0,0,-1.004,-1,0,0,-0.2004,0] };
}

// Exact-anchor applier (identical geometry to the pinned guard proof): Ward
// renders to #view (3584x1792 natural), then the SAME task composites 1:1
// at y=16 onto #q72o-composed (3584x1824) and paints guard stamps with
// fillRect on that same canvas. No overlay, no scaling. The native submit
// below only reads the held surface afterwards.
async function drawAndStampGuardAsync(seq, views, compose, { WARD_W, WARD_H, COMP_W, COMP_H, EYE_Y0, EYE_W, XOR_R, STAMP_Y_TOP, STAMP_Y_BOT }) {
  await new Promise(requestAnimationFrame);
  const canvas = document.getElementById('view');
  const ret = window.lane72bWard.render({ views, frame: seq });
  const gl = canvas.getContext('webgl2');
  if (ret.frame !== seq || !gl || canvas.width !== WARD_W || canvas.height !== WARD_H
      || gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== null)
    throw new Error('exact default Ward framebuffer required (3584x1792 natural)');
  if (compose !== true) throw new Error('optics path requires same-canvas composite (no overlay mode)');
  let composed = document.getElementById('q72o-composed');
  if (!composed) {
    composed = document.createElement('canvas');
    composed.id = 'q72o-composed';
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

// EXAK source readback (in-page): exact composite crops (x0, y16) per eye,
// AFTER pacing (2 rAF, outside any timed dwell), BEFORE any new render and
// before the submit of this same held surface. Staged as chunked dataURLs
// for the main-process pull below. No WebGL readback, no timed path.
async function readbackExakEyesAsync() {
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  const composed = document.getElementById('q72o-composed');
  if (!composed || composed.width !== 3584 || composed.height !== 1824)
    throw new Error('optics readback requires the 3584x1824 composed canvas');
  function cropToURL(sx) {
    const c = document.createElement('canvas');
    c.width = 1792; c.height = 1792;
    const x = c.getContext('2d', { alpha: false });
    x.imageSmoothingEnabled = false;
    x.drawImage(composed, sx, 16, 1792, 1792, 0, 0, 1792, 1792);
    return c.toDataURL('image/png');
  }
  window.__q72o_src = { L: cropToURL(0), R: cropToURL(1792) };
  return { lenL: window.__q72o_src.L.length, lenR: window.__q72o_src.R.length };
}

function paintExpectation(seq, negative = false) {
  return new Promise((resolve, reject) => {
    // A stale first paint can consume the initial invalidation. Request
    // Another compositor update outside both coded eyes can release a paint
    // when invalidate() alone is coalesced with the initial unmarked paint.
    const repaint = setInterval(() => {
      if (finished || !pending) { clearInterval(repaint); return; }
      void win.webContents.executeJavaScript(`(() => {
        const witness = document.getElementById('q72o-repaint-witness');
        if (witness) witness.style.opacity = witness.style.opacity === '1' ? '0.5' : '1';
      })()`).catch(error => void finish(error));
      win.webContents.invalidate();
    }, 125);
    const timer = setTimeout(() => {
      clearInterval(repaint);
      pending = null;
      reject(new Error(`no verified optics pair for ${negative ? 'DOM-only control' : seq}`));
    }, 20000);
    pending = { seq: seq & MASK12, negative, resolve: (row) => { clearTimeout(timer); clearInterval(repaint); pending = null; resolve(row); } };
  });
}

function pngDims(buf) {
  if (buf.length < 33 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      || buf.readUInt32BE(8) !== 13 || buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

async function pullSrcEye(name) {
  const CH = 1 << 20;
  const len = await win.webContents.executeJavaScript(`window.__q72o_src.${name}.length`);
  if (!Number.isFinite(len) || len <= 0 || len > 64 * (1 << 20)) throw new Error('source dataURL length refused');
  let s = '';
  for (let off = 0; off < len; off += CH) {
    s += await win.webContents.executeJavaScript(`window.__q72o_src.${name}.slice(${off},${off + CH})`);
  }
  if (s.length !== len || !s.startsWith('data:image/png;base64,')) throw new Error('source dataURL reassembly refused');
  return Buffer.from(s.slice('data:image/png;base64,'.length), 'base64');
}

app.whenReady().then(async () => {
  const { startWardServer } = await import(require('node:url').pathToFileURL(process.env.Q72S_WARD_SERVER || RUNTIME_WARD).href);
  ward = await startWardServer({ raster: '1792x1792' });
  win = new BrowserWindow({ width: COMP_W, height: COMP_H, show: false, useContentSize: true,
    webPreferences: { offscreen: { useSharedTexture: true, deviceScaleFactor: 1 },
      backgroundThrottling: false, sandbox: true } });
  win.webContents.setFrameRate(90);
  win.webContents.startPainting();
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
        throw new Error('unexpected composed optics texture shape ' + JSON.stringify(info.codedSize));
      paintTs = performance.now();
      frameCount = Number.isFinite(info.metadata?.frameCount) ? info.metadata.frameCount : null;
      const slot = pending;
      admitTs = performance.now();
      nativePending = true;
      const rc = optics.submit(info.handle.ioSurface, slot.seq & MASK12, (err, res) => {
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
            exak: (slot.seq === (EXAK_SEQ & MASK12)) && !slot.negative,
            left: res.left, right: res.right, accepted: !!res.accepted, status: res.status,
            pairId: Number(res.pairId), ptsUs: Number(res.ptsUs),
            bytesL: Number(res.bytesL), bytesR: Number(res.bytesR),
            keyL: res.keyL, keyR: res.keyR,
            exakWrL: res.exakWrL, exakWrR: res.exakWrR,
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
          if (!res.accepted || !(Number(res.bytesL) > 0 && Number(res.bytesR) > 0)) {
            if (++badFrames <= mismatchLimit) rows.push({ ...row, accepted: false });
            return;
          }
          // Non-EXAK pairs must never write export files (counts only).
          if (!row.exak && (res.exakWrL || res.exakWrR))
            throw new Error('non-EXAK pair wrote an export file');
          rows.push({ ...row, accepted: true });
          observer = row;
          pending = null;
          slot.resolve(row);
        } catch (error) {
          void finish(error);
        }
      });
      if (rc !== 0) throw new Error('optics submit refused (rc=' + rc + ')');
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
    const guardRepaint = document.createElement('div');
    guardRepaint.id = 'q72o-repaint-witness';
    guardRepaint.style.cssText = 'position:fixed;top:0;right:0;width:2px;height:2px;background:red;z-index:1000;opacity:1';
    document.body.append(guardRepaint);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return { width:innerWidth,height:innerHeight,dpr:devicePixelRatio, fourActor:stage.fourActor ?? null, sourceAA:stage.sourceAA ?? null };
  })()`);
  if (ready.width !== COMP_W || ready.height !== COMP_H || ready.dpr !== 1)
    throw new Error('unexpected optics compositor layout ' + JSON.stringify(ready));

  // Warm draws only (settle the sealed VT sessions; first pair is session IDR).
  for (const [index, seq] of WARM_SEQS.entries()) {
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
      throw new Error('optics warm framebuffer marker disagreed ' + JSON.stringify(drew));
    if (!stamped.accepted || stamped.exakWrL || stamped.exakWrR)
      throw new Error('warm pair must be accepted with no export ' + JSON.stringify(stamped));
  }
  if (fs.readdirSync(OUTDIR).filter(f => f.endsWith('.h265')).length !== 0)
    throw new Error('warm draws must not export Annex-B files');

  // EXAK: explicit rekey (next admitted pair is IDR on both eyes) + arm.
  optics.requestKey();
  if (optics.armExak(EXAK_SEQ, OUTDIR) !== 0) throw new Error('armExak refused');

  // EXAK render at its pinned pose (index 3 of the six: yaw +1 deg).
  const exakViews = [poseView('left', -0.032, 1), poseView('right', 0.032, 1)];
  const exakPoseDigest = crypto.createHash('sha256').update(JSON.stringify(exakViews)).digest('hex');
  const drewExak = await win.webContents.executeJavaScript(
    `(${drawAndStampGuardAsync})(${EXAK_SEQ},${JSON.stringify(exakViews)},true,${JSON.stringify({ WARD_W, WARD_H, COMP_W, COMP_H, EYE_Y0, EYE_W, XOR_R, STAMP_Y_TOP, STAMP_Y_BOT })})`);
  rendererReceipts.push(drewExak);
  if (drewExak.frame !== EXAK_SEQ || drewExak.glError)
    throw new Error('optics EXAK framebuffer marker disagreed ' + JSON.stringify(drewExak));

  // EXAK source capture: exact same seq/pose composite crops (x0, y16),
  // after pacing, BEFORE any new render and before this surface is submitted.
  const rb = await win.webContents.executeJavaScript(`(${readbackExakEyesAsync})()`);
  if (!rb || !Number.isFinite(rb.lenL) || !Number.isFinite(rb.lenR))
    throw new Error('optics source readback refused');
  const [srcL, srcR] = [await pullSrcEye('L'), await pullSrcEye('R')];
  const [dimsL, dimsR] = [pngDims(srcL), pngDims(srcR)];
  if (dimsL[0] !== EYE_W || dimsL[1] !== EYE_H || dimsR[0] !== EYE_W || dimsR[1] !== EYE_H)
    throw new Error('optics source readback dims refused ' + JSON.stringify([dimsL, dimsR]));
  const srcLPath = path.join(OUTDIR, `source_${EXAK_SEQ}_L.png`);
  const srcRPath = path.join(OUTDIR, `source_${EXAK_SEQ}_R.png`);
  fs.writeFileSync(srcLPath, srcL);
  fs.writeFileSync(srcRPath, srcR);
  const srcShaL = crypto.createHash('sha256').update(srcL).digest('hex');
  const srcShaR = crypto.createHash('sha256').update(srcR).digest('hex');

  // Submit the SAME held surface (no render has issued since the readback).
  const exakExpect = paintExpectation(EXAK_SEQ);
  win.webContents.invalidate();
  const exakRow = await exakExpect;
  if (!exakRow.accepted || exakRow.pairId !== EXAK_SEQ)
    throw new Error('EXAK pair not accepted ' + JSON.stringify(exakRow));
  if (exakRow.keyL !== 1 || exakRow.keyR !== 1)
    throw new Error('EXAK pair must be a key pair on both eyes ' + JSON.stringify(exakRow));
  if (!(exakRow.bytesL > 0 && exakRow.bytesR > 0))
    throw new Error('EXAK pair must carry fresh coded bytes ' + JSON.stringify(exakRow));
  if (exakRow.exakWrL !== 1 || exakRow.exakWrR !== 1)
    throw new Error('EXAK Annex-B export withheld ' + JSON.stringify(exakRow));
  const h265L = path.join(OUTDIR, `exak_${EXAK_SEQ}_L.h265`);
  const h265R = path.join(OUTDIR, `exak_${EXAK_SEQ}_R.h265`);
  for (const [tag, p] of [['L', h265L], ['R', h265R]]) {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size === 0 || st.size > EYE_FILE_MAX)
      throw new Error(`EXAK eye file refused (${tag}) size=${st.size}`);
  }
  const h265ShaL = crypto.createHash('sha256').update(fs.readFileSync(h265L)).digest('hex');
  const h265ShaR = crypto.createHash('sha256').update(fs.readFileSync(h265R)).digest('hex');

  // Stale DOM-only negative control (must retain the previous accepted stamp).
  const unrelated = paintExpectation(NEG_SEQ, true);
  await win.webContents.executeJavaScript(`(()=>{
    const div=document.createElement('div'); div.style.cssText='position:fixed;top:30px;left:350px;width:80px;height:80px;background:#ff4e00';
    document.body.append(div);
  })()`);
  const negative = await unrelated;

  const join = {
    source: { route: 'SOURCE_EYES pre-submit readback (document composite crop x0,y16, paced, no new render before encode)',
      poseSeq: EXAK_SEQ, poseDigest: exakPoseDigest, raster: [EYE_W, EYE_H],
      pngShaL: srcShaL, pngShaR: srcShaR },
    encoded: { pairId: exakRow.pairId, ptsUs: exakRow.ptsUs, ptsEchoUs: exakRow.ptsUs,
      keyL: exakRow.keyL, keyR: exakRow.keyR,
      bytesL: exakRow.bytesL, bytesR: exakRow.bytesR,
      exakWrL: exakRow.exakWrL, exakWrR: exakRow.exakWrR,
      h265ShaL, h265ShaR,
      nativeLatencyMs: exakRow.nativeLatencyMs },
    files: { L: `exak_${EXAK_SEQ}_L.h265`, R: `exak_${EXAK_SEQ}_R.h265`,
      sourceL: `source_${EXAK_SEQ}_L.png`, sourceR: `source_${EXAK_SEQ}_R.png` },
  };
  fs.writeFileSync(path.join(OUTDIR, 'exak-result.json'), JSON.stringify(join, null, 1) + '\n');
  await finish(null, { join,
    negativeControl: { ...negative, retainedPreviousStamp: negative.retainedPreviousStamp === true },
    raster: ready });
}).catch(error => void finish(error));
