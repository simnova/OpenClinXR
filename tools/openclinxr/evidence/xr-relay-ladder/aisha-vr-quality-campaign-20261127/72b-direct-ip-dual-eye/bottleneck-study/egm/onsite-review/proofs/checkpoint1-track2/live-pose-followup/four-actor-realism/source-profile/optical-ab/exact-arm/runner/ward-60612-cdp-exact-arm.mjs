// ward-60612-cdp-exact-arm.mjs — Quest offhead CDP driver with paired exact-arm after-dwell.
// Derived from pinned optical sidecar ward-60612-cdp-optical.mjs
// (sha256 74713a6e4e546d4dbf2f8745ee5af67c798a26d368eb6f7d7a70a6952c1709f9).
// Dwell + timing window/collect preserved verbatim (separate timing arm);
// after-dwell section replaced with exact-arm rendezvous (filesystem file +
// __q72opticalArmTarget before target, <=3 advancing retries, no old-frame
// fallback). Coordinator-run only. No timing conclusions from this arm.
//
// Args: port viewerRoot pageUrl bootUrl wtAddr pinHex dwellSec
// Env (required for exact-arm): Q72_EXACT_ARM_FILE (job-local JSON path),
//   Q72_EXACT_ARM_OUTDIR (private dir for decoded JSON/PNG, local atomic writes).
// Stdout: single JSON result object (run script parses the last line).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const [port, root, url, boot, wt, pin, dwellArg] = process.argv.slice(2);
const dwellSec = Math.max(10, Math.min(300, Number(dwellArg) || 35));
const origin = new URL(url).origin;
const endpoint = 'http://127.0.0.1:' + port;
const local = new URL(url);
let tab;
for (let j = 0; j < 24; j++) {
  const list = await (await fetch(endpoint + '/json/list')).json();
  tab = list.find(x => x.type === 'page' && x.url === boot && x.webSocketDebuggerUrl);
  if (tab) break;
  await new Promise(ok => setTimeout(ok, 350));
}
if (!tab) throw Error('owned bootstrap tab not exposed');
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const seq = ++id;
    const tm = setTimeout(() => { pending.delete(seq); reject(Error(method + ' timeout')); }, 4500);
    pending.set(seq, [resolve, reject, tm]);
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
}
ws.addEventListener('message', async e => {
  const v = JSON.parse(e.data);
  if (v.id) { const p = pending.get(v.id); if (p) { clearTimeout(p[2]); pending.delete(v.id); v.error ? p[1](Error(v.error.message)) : p[0](v.result); } return; }
  if (v.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = v.params; const u = new URL(request.url);
  try {
    if (u.origin !== origin) { await send('Fetch.continueRequest', { requestId }); return; }
    const f = u.pathname === '/index.html' ? 'index.html' : u.pathname.slice(1);
    if (!/^(?:index\.html|assets\/[a-zA-Z0-9_.-]+|q72-[a-z0-9-]+\.mjs)$/.test(f)) throw Error('unmapped path');
    if (f === 'index.html' && u.search !== local.search) throw Error('wrong marker');
    const body = fs.readFileSync(path.join(root, f));
    const mime = f.endsWith('.html') ? 'text/html' : f.endsWith('.css') ? 'text/css' : 'text/javascript';
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: mime },
        { name: 'Cache-Control', value: 'no-store' },
        { name: 'Permissions-Policy', value: 'xr-spatial-tracking=(self)' },
      ],
      body: body.toString('base64'),
    });
  } catch { await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}); }
});
const ev = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
const nap = ms => new Promise(r => setTimeout(r, ms));
const result = {
  tabId: tab.id, origin, delivery: 'actual HTTP loopback via owned bootstrap ADB reverse',
  dwellSec, attempts: [],
};
try {
  await Promise.race([
    new Promise((ok, fail) => {
      ws.addEventListener('open', ok, { once: true });
      ws.addEventListener('error', fail, { once: true });
    }),
    nap(5000).then(() => { throw Error('CDP connect timeout'); }),
  ]);
  const nav = await send('Page.navigate', { url });
  if (nav.errorText) throw Error(nav.errorText);
  const light = () => ev(`(async()=>{const v=window.__q72;const h=await window.__q72diag?.().catch(()=>null);return {url:location.href,secure:isSecureContext,visibility:document.visibilityState,hook:h,ready:document.readyState==='complete'&&!!document.querySelector('#start'),request:window.__nativeRequest||null,counts:v?{xrFrames:v.xrFrames||0,pairedDraws:v.livePairedDraws||0,receiptN:(v.liveReceipts||[]).length,rafN:(v.rafTimes||[]).length,drawN:(v.drawTimes||[]).length,drawErrors:v.drawErrors||0}:null,log:document.querySelector('#log')?.textContent?.slice(-1500)}})()`);
  for (let j = 0; j < 26; j++) {
    result.ready = await light();
    if ((wt && result.ready?.ready) || result.ready?.hook?.ready || result.ready?.hook?.errors?.length) break;
    await nap(500);
  }
  if (result.ready?.url !== url || !(wt ? result.ready?.ready : result.ready?.hook?.ready) || !result.ready.secure || result.ready.visibility !== 'visible') throw Error('owned secure visible scene not ready');
  // Owned bootstrap reverse is media-path only: remove BEFORE XR media starts.
  execFileSync('adb', ['reverse', '--remove', 'tcp:60612'], { timeout: 6000 });
  const routes = execFileSync('adb', ['reverse', '--list'], { timeout: 6000, encoding: 'utf8' });
  if (routes.split(/\s+/).includes('tcp:60612')) throw Error('owned bootstrap reverse still present');
  result.bootstrapRemovedBeforeMedia = true;
  if (wt) await ev(`(()=>{document.querySelector('#url').value=${JSON.stringify(wt)};document.querySelector('#hash').value=${JSON.stringify(pin)};document.querySelector('#mode').value='xr';const raw=navigator.xr.requestSession.bind(navigator.xr);navigator.xr.requestSession=(mode,options)=>{const rec={mode,options,status:'pending',userActive:navigator.userActivation?.isActive};window.__nativeRequest=rec;try{const p=raw(mode,options);p.then(()=>rec.status='resolved',e=>{rec.status='rejected';rec.error=[e.name,e.message]});return p}catch(e){rec.status='threw';rec.error=[e.name,e.message];throw e}}})()`);
  const r = await ev("(()=>{let r=document.querySelector('#start').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { ...r, type, button: 'left', clickCount: 1 });
  const begin = Date.now();
  while (Date.now() - begin < dwellSec * 1000) {
    const s = await light();
    result.attempts.push({
      t: (Date.now() - begin) / 1000,
      xrFrames: s?.hook?.xrFrames ?? s?.counts?.xrFrames ?? null,
      pairedDraws: s?.hook?.livePairedDraws ?? s?.counts?.pairedDraws ?? null,
      receiptN: s?.hook?.liveReceiptN ?? s?.counts?.receiptN ?? null,
      rafN: s?.counts?.rafN ?? null,
      drawN: s?.counts?.drawN ?? null,
      requestStatus: s?.request?.status ?? null,
      xrRafHz: s?.hook?.xrRafHz ?? null,
      drawErrors: s?.hook?.drawErrors ?? s?.counts?.drawErrors ?? null,
      logTail: s?.log ?? null,
    });
    if (['threw', 'rejected'].includes(s?.request?.status)) break;
    await nap(1000);
  }
  // Single heavy fetch at end only: full timing series + bounded live detail.
  // No per-frame remote eval during the run; one CDP-once readback here.
  result.finalHook = await ev('window.__q72diag?.().catch(()=>null) ?? null');
  const collectTiming = '({rafTimes:v.rafTimes.slice(),drawTimes:v.drawTimes.slice()})';
  if (process.env.Q72_WARD_TRACE_DECODE === '1') {
    const snapshot = await ev(`(()=>{const v=window.__q72;if(!v)return null;
      return {liveDetails:window.__q72livePose?.() ?? null,timingSeries:${collectTiming},
      decodeTrace:{frames:v.ring.export(),submits:v.submitRing.export(),metrics:v.metricsSummary?.()}}})()`);
    if (snapshot) Object.assign(result,snapshot);
  } else {
    result.liveDetails = await ev('window.__q72livePose?.() ?? null');
    result.timingSeries = await ev(`(()=>{const v=window.__q72;return v ? ${collectTiming} : null})()`);
  }
  // EXACT-ARM paired extension (private CDP only): after normal timing
  // window/collect, stage ONE job-local rendezvous file and arm Quest BEFORE
  // target. Bounded retry <=3 with advancing fresh+180 target, no old-frame
  // fallback. Separate arm; no timing conclusions from this arm.
  try {
    result.exactArm = { separate: true, noTimingConclusions: true, attempts: [] };
    const armFile = process.env.Q72_EXACT_ARM_FILE || null;
    const outDir = process.env.Q72_EXACT_ARM_OUTDIR || null;
    if (!armFile || !outDir) {
      result.exactArm.error = 'missing Q72_EXACT_ARM_FILE/Q72_EXACT_ARM_OUTDIR (refusing, fail closed)';
    } else {
      const writeAtomic = (dst, data) => {
        const tmp = dst + '.tmp-' + process.pid;
        if (Buffer.isBuffer(data)) fs.writeFileSync(tmp, data);
        else fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, dst);
      };
      for (let attempt = 1; attempt <= 3; attempt++) {
        let fresh = null;
        try { fresh = await ev(`window.__q72livePose ? window.__q72livePose() : null`); } catch { fresh = null; }
        const fSeq = fresh?.freshPoseSeq ?? fresh?.liveFreshPoseSeq ?? null;
        const fEp = fresh?.freshEpoch ?? fresh?.liveFreshEpoch ?? null;
        if (!Number.isInteger(fSeq) || !Number.isInteger(fEp) || fSeq <= 0 || fEp < 1) {
          result.exactArm.attempts.push({ attempt, error: 'no-fresh-poseSeq-epoch', freshSeq: fSeq, freshEpoch: fEp });
          break;
        }
        const target = { protocol: 'exact-arm/v1', targetSeq: fSeq + 180, targetEpoch: fEp, window: 0, attempt, maxAttempts: 3, scheduledFromSeq: fSeq, scheduledFromEpoch: fEp, minAdvance: 180, createdMs: Date.now(), note: 'coordinator staged after dwell, Quest armed before target' };
        try {
          const jtmp = armFile + '.tmp-' + process.pid;
          fs.writeFileSync(jtmp, JSON.stringify(target, null, 1) + '\n');
          fs.renameSync(jtmp, armFile);
        } catch (eW) { result.exactArm.attempts.push({ attempt, error: 'arm-file-write-failed: ' + String((eW && eW.message) || eW) }); break; }
        let arm = null;
        try { arm = await ev(`window.__q72opticalArmTarget ? window.__q72opticalArmTarget(${target.targetSeq}, ${target.targetEpoch}, ${target.window}) : {armed:false,reason:'missing'}`); } catch (eA) { arm = { armed: false, reason: String((eA && eA.message) || eA) }; }
        if (!arm || !arm.armed) {
          result.exactArm.attempts.push({ attempt, target, arm, error: 'quest-arm-refused' });
          continue;
        }
        let meta = null, miss = null;
        const t0o = Date.now();
        while (Date.now() - t0o < 20000) {
          await nap(500);
          let pulse = null;
          try {
            pulse = await ev(`(()=>{const v=window.__q72; return {
              meta:window.__q72optical?.(0)??null, busy:!!v?.opticalBusy,
              miss:v?.opticalMiss??null
            }})()`);
          } catch { /* bounded retry until deadline */ }
          meta = pulse?.meta ?? null;
          if (meta?.hasResult) break;
          if (pulse?.busy) continue;
          if (pulse?.miss?.reason) { miss = pulse.miss; break; }
        }
        if (meta && meta.hasResult) {
          let full = null;
          try { full = await ev(`window.__q72optical ? window.__q72optical(1) : null`); } catch (e2) { result.exactArm.attempts.push({ attempt, target, arm, error: 'read-failed: ' + String((e2 && e2.message) || e2) }); continue; }
          const pkt = full?.result || null;
          if (!pkt || !pkt.ok) { result.exactArm.attempts.push({ attempt, target, arm, error: 'decoded-not-ok' }); continue; }
          if (pkt.poseSeq !== target.targetSeq || pkt.epoch !== target.targetEpoch) {
            result.exactArm.attempts.push({ attempt, target, arm, error: 'quest-target-mismatch', seenSeq: pkt.poseSeq, seenEpoch: pkt.epoch });
            continue;
          }
          try {
            const dataUrl = pkt.pngDataUrl || '';
            if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) throw new Error('missing-pngDataUrl');
            const pngBuf = Buffer.from(dataUrl.split(',', 2)[1], 'base64');
            const { pngDataUrl: _d, ...metaOnly } = pkt;
            void _d;
            const sha = crypto.createHash('sha256').update(pngBuf).digest('hex');
            let pw = (pkt.codedW_L || 0) + (pkt.codedW_R || 0);
            let ph = Math.max(pkt.codedH_L || 0, pkt.codedH_R || 0);
            if (pngBuf.length > 24) { try { pw = pngBuf.readUInt32BE(16); ph = pngBuf.readUInt32BE(20); } catch {} }
            const outMeta = { ...metaOnly, pngW: pw, pngH: ph, pngBytes: pngBuf.length, pngSha256: sha, exactArm: { targetSeq: target.targetSeq, targetEpoch: target.targetEpoch, window: target.window, attempt } };
            const jdst = path.join(outDir, `decoded-${pkt.poseSeq}-e${pkt.epoch}.json`);
            const pdat = path.join(outDir, `decoded-${pkt.poseSeq}-e${pkt.epoch}.png`);
            writeAtomic(jdst, JSON.stringify(outMeta, null, 2) + '\n');
            writeAtomic(pdat, pngBuf);
            const sourceReceipt = path.join(outDir, `source-anchor-${pkt.poseSeq}-e${pkt.epoch}.json`);
            const waitSource = Date.now() + 4500;
            while (!fs.existsSync(sourceReceipt) && Date.now() < waitSource) await nap(100);
            result.exactArm.sourcePersisted = fs.existsSync(sourceReceipt);
            let liveDetails = null;
            try { liveDetails = await ev(`window.__q72livePose ? window.__q72livePose() : null`); } catch {}
            result.exactArm.attempts.push({ attempt, target, arm, ok: true, poseSeq: pkt.poseSeq, epoch: pkt.epoch });
            result.exactArm.success = { attempt, target, poseSeq: pkt.poseSeq, epoch: pkt.epoch, capDigest: pkt.capDigest, pngSha256: sha };
            result.decoded = { hasResult: true, result: outMeta };
            result.decodedLiveDetails = liveDetails;
            try { await ev(`window.__q72opticalArmTarget ? window.__q72opticalArmTarget(0,0,0) : null`); } catch {}
            break;
          } catch (eW) {
            result.exactArm.attempts.push({ attempt, target, arm, error: 'persist-failed: ' + String((eW && eW.message) || eW) });
            continue;
          }
        } else if (miss) {
          result.exactArm.attempts.push({ attempt, target, arm, miss, error: 'miss-' + (miss.reason || 'unknown') });
          try { await ev(`window.__q72opticalArmTarget ? window.__q72opticalArmTarget(0,0,0) : null`); } catch {}
          continue;
        } else {
          result.exactArm.attempts.push({ attempt, target, arm, error: 'timeout-no-result-no-miss' });
          try { await ev(`window.__q72opticalArmTarget ? window.__q72opticalArmTarget(0,0,0) : null`); } catch {}
          continue;
        }
      }
      if (!result.exactArm.success) {
        result.exactArm.error = result.exactArm.error || 'BLOCKED-exact-arm-missed (3 attempts, no old frame fallback)';
      }
    }
  } catch (eO) { result.exactArm = { separate: true, noTimingConclusions: true, error: String((eO && eO.message) || eO) }; }
  result.requestStatus = result.attempts.length ? result.attempts[result.attempts.length - 1].requestStatus : null;
} catch (e) { result.error = e.message; } finally {
  ws.close();
  try { result.closed = (await fetch(endpoint + '/json/close/' + tab.id)).ok; } catch {}
  console.log(JSON.stringify(result));
}
