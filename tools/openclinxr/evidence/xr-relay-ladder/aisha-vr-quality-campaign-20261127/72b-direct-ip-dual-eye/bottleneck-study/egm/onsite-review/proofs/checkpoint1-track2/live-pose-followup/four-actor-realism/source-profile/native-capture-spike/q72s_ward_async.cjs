'use strict';
// q72s_ward_async.cjs — async stamped-atlas proof on the real Electron
// offscreen shared-surface Ward (Stage-1 isolate, Mac-only, coordinator HW).
//
// What this is: the async counterpart of the measured sync diagnostic at
// rate-study/iosurface-stamp/ward-proof.cjs. Same 3584x1792 BGRA8 compositor
// atlas, same two 1792x1792 logical eyes, same 12-bit per-eye stamp painted
// as 8x8 squares (origin x=eye*1792+12+bit*8, y=12 and y=1792-20; sampled at
// texel centers x=+16, y=16, R>=128). Same admitted-boundary gate: only the
// compositor frame target ('frame') with exact coded size is submitted.
// Same A/B sequence list incl one DOM-only negative control.
//
// What changes vs the sync diagnostic: the paint handler submits the held
// surface to the in-scope async engine (./q72s_stamp.node submit(), backed
// by q72s_async.m) and returns immediately. Validation runs on a Metal
// completion thread; the JS callback delivers
// {seq,accepted,left,right,surfaceId,submitNs,completeNs,latencyMs,status}.
// The producer thread never waits on the GPU. The renderer performs zero pixel fetch-back. The optional compose2D
// control copies the canvas into the compositor. Markers are painted with
// scissor clears only, GL state is restored, then invalidate() is issued.
// No frame bytes ever flow through JS values or image files.
//
// Ownership: the native submit retains the surface (bounded cap 4,
// excess drops return busy) and releases exactly once in the completion
// handler. The Electron texture is released promptly after submit (never
// held across the async window). Lock ownership is inherited: this proof
// requires the campaign hardware lock file in the runtime lane to exist
// and match the owner env (Q72S_OWNER, Q72_STAMP_OWNER fallback), exactly
// like the sync proof. Worker never runs this; coordinator only, time
// bounded (overall 45 s here, outer timeout in run-ward-async.sh).
//
// Timing: one monotonic process clock (performance.now) for the full
// paint->admit->completeJs spans. The native submitNs->completeNs interval
// (CLOCK_MONOTONIC_RAW, different epoch) is reported as latencyMs only and
// never mixed with the JS epoch. Seqs are masked to 12 bits (& 0xFFF) so
// wraps compare correctly; right eye expects (seq ^ 0x800) & 0xFFF.
//
// Marker / encoder note (no raster change here): stamp squares occupy atlas
// rows y=12..20 and y=1772..1780 (8 px tall, per eye). This proof validates
// the straight atlas with markers included, so stamp and any future encode
// see the SAME bytes. Encoder follow-up must treat rows y<24 and y>=1768
// as the marker guard band: either the renderer guarantees a marker-free
// eye rect there, or the convert overwrites those rows before encode. This
// file does not crop, shift, or recolor the raster.
//
// Observed-token alignment with stamp-unblocked-a.json: renderer receipts
// carry seen:null (no renderer-side decode, mirroring skipRendererRead=1);
// rows carry surfaceId/width/height/left/right/paintFrameCount/accepted
// plus async spans and native status. sync metalWaitMs/sampleWallMs have no
// async equivalent by design (the wait is removed); compare instead
// nativeLatencyMs (submit->complete interval) and paintToCompleteJsMs
// against the sync baseline (sampleWall p95 ~0.96-1.02 ms, Metal ~0.31 ms)
// to expose the true capture-initiation -> callback gap.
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
const owner = process.env.Q72S_OWNER || process.env.Q72_STAMP_OWNER;
const SEQS = [401, 665, 930, 1125, 1811, 1944];
const NEG_SEQ = 2007;
const MASK12 = 0xFFF;
const XOR_R = 0x800;
const ATLAS_W = 3584, ATLAS_H = 1792;

app.on('window-all-closed', () => {});
if (!owner || !fs.existsSync(lockPath) || fs.readFileSync(lockPath, 'utf8').trim().split(/\s+/)[0] !== owner)
  throw new Error('Exact campaign hardware lock owner required (inherited runtime lane)');
const stamp = require(path.join(HERE, 'q72s_stamp.node'));
if (typeof stamp.submit !== 'function' || typeof stamp.geometry !== 'function')
  throw new Error('q72s_stamp.node must export submit/geometry');
if (stamp.geometry(ATLAS_W, ATLAS_H) !== 1) throw new Error('async engine geometry gate refused 3584x1792');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'q72-ward-async-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-angle', 'metal');
app.commandLine.appendSwitch('force-device-scale-factor', '1');

let ward, win, pending = null, observer = null, finished = false;
const rows = [], rendererReceipts = [];
let badFrames = 0;
const mismatchLimit = 20;

async function finish(error, extra = {}) {
  if (finished) return;
  finished = true;
  clearTimeout(overallTimeout);
  pending = null;
  try { win?.destroy(); } catch {}
  try { await ward?.close(); } catch {}
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch {}
  console.log(JSON.stringify({ scope: 'mac-only',
    stage: 'ward-webgl-to-electron-iosurface-stamp-async',
    valid: !error, reason: error?.message ?? null,
    claims: { exactOffscreenIOSurfaceContents: !error, liveNativeEncoder: false, runtimeReadbackRemoved: false,
      rendererFetchRemoved: !error, producerThreadWaitRemoved: !error },
    asyncEngine: 'q72s_stamp.node submit() (q72s_async.m, bounded retain, completion-thread validation)',
    timingClock: 'performance.now single monotonic process clock for paint/admit/completeJs; native submitNs/completeNs interval reported as latencyMs only',
    markerGuard: 'stamp rows y=12..20 and y=1772..1780 incl in validated atlas; encoder follow-up guard band y<24 and y>=1768, no crop here',
    mask12bit: true, rightXor: XOR_R, atlas: [ATLAS_W, ATLAS_H],
    compose2D: process.env.Q72S_COMPOSE2D === "1",
    rows, rendererReceipts, badFrames, ...extra }));
  app.exit(error ? 1 : 0);
}
const overallTimeout = setTimeout(() => void finish(new Error('owned async proof timeout')), 45000);

function poseView(eye, x, yawDeg) {
  const radians = yawDeg * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  return { eye, viewMatrix: [c,0,-s,0,0,1,0,0,s,0,c,0,x,1.55,1.40,1],
    projectionMatrix: [1.2,0,0,0,0,1.2,0,0,0,0,-1.004,-1,0,0,-0.2004,0] };
}

async function drawAndStampAsync(seq, views, ATLAS_W, ATLAS_H, XOR_R, compose2D) {
  await new Promise(requestAnimationFrame);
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
      reject(new Error(`no verified held surface for ${negative ? 'DOM-only control' : seq}`));
    }, 6000);
    pending = { seq: seq & MASK12, negative, resolve: (row) => { clearTimeout(timer); pending = null; resolve(row); } };
  });
}

app.whenReady().then(async () => {
  const { startWardServer } = await import(require("node:url").pathToFileURL(process.env.Q72S_WARD_SERVER || RUNTIME_WARD).href);
  ward = await startWardServer({ raster: '1792x1792' });
  win = new BrowserWindow({ width: ATLAS_W, height: ATLAS_H, show: false, useContentSize: true,
    webPreferences: { offscreen: { useSharedTexture: true, deviceScaleFactor: 1 },
      backgroundThrottling: false, sandbox: true } });
  win.webContents.on('paint', (event) => {
    const texture = event.texture;
    if (!texture) return;
    let submitted = false;
    let paintTs = 0, admitTs = 0, frameCount = null;
    try {
      if (!pending || finished) return;
      const info = texture.textureInfo;
      if (info.widgetType !== 'frame') return;
      if (info.pixelFormat !== 'bgra' || info.codedSize.width !== ATLAS_W || info.codedSize.height !== ATLAS_H
          || !Buffer.isBuffer(info.handle?.ioSurface) || info.handle.ioSurface.length !== 8)
        throw new Error('unexpected shared texture shape ' + JSON.stringify(info.codedSize));
      paintTs = performance.now();
      frameCount = Number.isFinite(info.metadata?.frameCount) ? info.metadata.frameCount : null;
      const slot = pending;
      admitTs = performance.now();
      const rc = stamp.submit(info.handle.ioSurface, slot.seq & MASK12, (err, res) => {
        const completeJsTs = performance.now();
        try {
          if (finished) return;
          if (err) { void finish(err instanceof Error ? err : new Error(String(err))); return; }
          const expL = slot.seq & MASK12;
          const expR = (slot.seq ^ XOR_R) & MASK12;
          const row = { expected: slot.seq, negative: slot.negative,
            surfaceId: res.surfaceId, width: ATLAS_W, height: ATLAS_H,
            left: res.left, right: res.right, accepted: !!res.accepted, status: res.status,
            paintFrameCount: frameCount,
            paintTsMs: paintTs, admitTsMs: admitTs, completeJsTsMs: completeJsTs,
            paintToAdmitMs: admitTs - paintTs, admitToCompleteJsMs: completeJsTs - admitTs,
            paintToCompleteJsMs: completeJsTs - paintTs,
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
          rows.push({ ...row, accepted: true });
          observer = row;
          pending = null;
          slot.resolve(row);
        } catch (error) {
          void finish(error);
        }
      });
      submitted = true;
      if (rc !== 0) throw new Error('async submit refused (rc=' + rc + ')');
    } catch (error) {
      void finish(error);
    } finally {
      try { texture.release(); } catch {}
      void submitted;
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
    return { width:innerWidth,height:innerHeight,dpr:devicePixelRatio, fourActor:stage.fourActor ?? null, sourceAA:stage.sourceAA ?? null };
  })()`);
  if (ready.width !== ATLAS_W || ready.height !== ATLAS_H || ready.dpr !== 1)
    throw new Error('unexpected compositor layout ' + JSON.stringify(ready));

  const verified = [];
  for (const [index, seq] of SEQS.entries()) {
    const yawDeg = -5 + index * 2;
    const views = [poseView('left', -0.032, yawDeg), poseView('right', 0.032, yawDeg)];
    const [stamped, drew] = await Promise.all([
      paintExpectation(seq),
      win.webContents.executeJavaScript(`(${drawAndStampAsync})(${seq},${JSON.stringify(views)},${ATLAS_W},${ATLAS_H},${XOR_R},${process.env.Q72S_COMPOSE2D === "1"})`).then(result => {
        rendererReceipts.push(result);
        win.webContents.invalidate();
        return result;
      }),
    ]);
    if (drew.frame !== seq || drew.glError)
      throw new Error('Ward framebuffer marker disagreed ' + JSON.stringify(drew));
    verified.push(stamped);
  }
  const unrelated = paintExpectation(NEG_SEQ, true);
  await win.webContents.executeJavaScript(`(()=>{
    const div=document.createElement('div'); div.style.cssText='position:fixed;top:30px;left:350px;width:80px;height:80px;background:#ff4e00';
    document.body.append(div);
  })()`);
  const negative = await unrelated;
  await finish(null, { verified: verified.length, uniqueSurfaceIds: new Set(verified.map(v => v.surfaceId)).size,
    nativeLatencyP50approx: verified.length ? verified.map(v => v.nativeLatencyMs).sort((a,b) => a-b)[Math.floor(verified.length/2)] : null,
    negativeControl: negative, raster: ready });
}).catch(error => void finish(error));
