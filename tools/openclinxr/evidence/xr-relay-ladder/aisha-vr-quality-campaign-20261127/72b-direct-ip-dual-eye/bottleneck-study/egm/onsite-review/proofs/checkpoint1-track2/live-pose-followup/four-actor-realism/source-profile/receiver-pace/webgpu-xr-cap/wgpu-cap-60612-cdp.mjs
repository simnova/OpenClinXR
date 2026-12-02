// wgpu-cap-60612-cdp.mjs — private coordinator CDP driver (coordinator-run only).
// Reuses the proven ward-60612-cdp.mjs wiring for origin 60612: owned ADB
// reverse tabs, Fetch mapping for loopback delivery, direct HTTP 60612 via
// owned bootstrap reverse removed BEFORE XR, XR click-to-start, light 1 Hz
// polls, ONE end-of-run evaluate. No media here (no WT/producer/cert).
// Args: <cdpPort> <docRoot> <pageUrl> <bootUrl> <dwellSec>
// Stdout: single JSON result object (launcher parses the last line).
// Never gates media; witness only. No GPU/ADB use here beyond the owned
// CDP forward already established by run-wgpu-cap.py.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const [port, root, url, boot, dwellArg] = process.argv.slice(2);
const dwellSec = Math.max(5, Math.min(60, Number(dwellArg) || 15));
const origin = new URL(url).origin;
const endpoint = 'http://127.0.0.1:' + port;
const local = new URL(url);
let tab;
for (let j = 0; j < 24; j++) {
  const list = await (await fetch(endpoint + '/json/list')).json();
  tab = list.find((x) => x.type === 'page' && x.url === boot && x.webSocketDebuggerUrl);
  if (tab) break;
  await new Promise((ok) => setTimeout(ok, 350));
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
ws.addEventListener('message', async (e) => {
  const v = JSON.parse(e.data);
  if (v.id) { const p = pending.get(v.id); if (p) { clearTimeout(p[2]); pending.delete(v.id); v.error ? p[1](Error(v.error.message)) : p[0](v.result); } return; }
  if (v.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = v.params; const u = new URL(request.url);
  try {
    if (u.origin !== origin) { await send('Fetch.continueRequest', { requestId }); return; }
    if (u.pathname !== '/index.html') throw Error('unmapped path');
    if (u.search !== local.search) throw Error('wrong marker');
    const body = fs.readFileSync(path.join(root, 'index.html'));
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'text/html' },
        { name: 'Cache-Control', value: 'no-store' },
        { name: 'Permissions-Policy', value: 'xr-spatial-tracking=(self)' },
      ],
      body: body.toString('base64'),
    });
  } catch { await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}); }
});
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const result = { dwellSec, origin, delivery: 'actual HTTP loopback via owned bootstrap ADB reverse', attempts: [] };
try {
  await Promise.race([
    new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); }),
    nap(5000).then(() => { throw Error('CDP connect timeout'); }),
  ]);
  const nav = await send('Page.navigate', { url });
  if (nav.errorText) throw Error(nav.errorText);
  const light = () => ev(`(async()=>{const s=window.__wcap||null;return {url:location.href,secure:isSecureContext,ready:document.readyState==='complete'&&!!document.querySelector('#enter')&&window.__wcap&&window.__wcap.ready,diag:s?{...s,descL:undefined,descR:undefined}:null,request:window.__nativeRequest||null,log:document.querySelector('#log')?.textContent?.slice(-1200)}})()`);
  for (let j = 0; j < 26; j++) {
    result.ready = await light();
    if ((result.ready?.ready) || result.ready?.diag?.syncErrors) break;
    await nap(500);
  }
  if (result.ready?.url !== url || !result.ready?.ready || !result.ready.secure) throw Error('owned secure visible scene not ready');
  // Owned bootstrap reverse is control-path only: remove BEFORE XR starts.
  execFileSync('adb', ['reverse', '--remove', 'tcp:60612'], { timeout: 6000 });
  const routes = execFileSync('adb', ['reverse', '--list'], { timeout: 6000, encoding: 'utf8' });
  if (routes.split(/\s+/).includes('tcp:60612')) throw Error('owned bootstrap reverse still present');
  result.bootstrapRemovedBeforeXR = true;
  const r = await ev("(()=>{let r=document.querySelector('#enter').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...r, button: 'left', clickCount: 1 });
  const begin = Date.now();
  while (Date.now() - begin < dwellSec * 1000) {
    const s = await light();
    result.attempts.push({ t: (Date.now() - begin) / 1000, callbacks: s?.diag?.xrCallbacks ?? null, tracked: s?.diag?.trackedTwoView ?? null, submitted: s?.diag?.submitted ?? null, requestStatus: s?.request?.status ?? null, supported: s?.diag?.supported ?? null, done: s?.diag?.done ?? null, logTail: s?.log ?? null });
    if (s?.diag?.done) break;
    if (['threw', 'rejected'].includes(s?.request?.status)) break;
    await nap(1000);
  }
  result.finalDiag = await ev('window.__wcapDiag ? window.__wcapDiag() : null');
  result.requestStatus = result.attempts.length ? result.attempts[result.attempts.length - 1].requestStatus : null;
} catch (e) { result.error = e.message; } finally {
  ws.close();
  try { result.closed = (await fetch(endpoint + '/json/close/' + tab.id)).ok; } catch {}
  console.log(JSON.stringify(result));
}
