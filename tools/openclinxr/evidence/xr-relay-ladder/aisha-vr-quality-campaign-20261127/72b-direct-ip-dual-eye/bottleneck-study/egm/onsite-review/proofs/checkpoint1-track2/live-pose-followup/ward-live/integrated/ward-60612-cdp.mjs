// ward-60612-cdp.mjs — Ward offhead ladder CDP driver (coordinator-run only).
//
// Adapted from live-60612-cdp.mjs: same proven bootstrap (owned ADB reverse
// tabs, Fetch mapping for non-HTTP delivery, direct HTTP loopback 60612 via
// owned bootstrap ADB reverse removed BEFORE media), same XR click-to-start,
// but ladder-oriented telemetry:
//   - light 1 Hz polls carry only counters (no full-array transfer),
//   - ONE end-of-run Runtime.evaluate fetches livePoseDetails + full
//     rafTimes/drawTimes timingSeries (bounded 16k; ~40 s @90 Hz ~= 3600),
//   - per-rung dwell is configurable so every yaw phase (5 x yawPeriod)
//     is covered with margin.
//
// Args: port viewerRoot pageUrl bootUrl wtAddr pinHex dwellSec
// Stdout: single JSON result object (run script parses the last line).
// Never gates media; witness only. No GPU/ADB use here beyond the owned
// CDP forward already established by the run script.
import fs from 'node:fs';
import path from 'node:path';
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
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...r, button: 'left', clickCount: 1 });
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
  result.requestStatus = result.attempts.length ? result.attempts[result.attempts.length - 1].requestStatus : null;
} catch (e) { result.error = e.message; } finally {
  ws.close();
  try { result.closed = (await fetch(endpoint + '/json/close/' + tab.id)).ok; } catch {}
  console.log(JSON.stringify(result));
}
