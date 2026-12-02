// ward-encoded.mjs — control plane for the live browser HEVC pose-bound sender.
// Owned, live/ only. Control plane ONLY: no pixels flow through this process
// (data plane is page<->Go-gateway direct over loopback HTTP).
//
// Steps: import orig-lane ward-server.mjs (sealed pins resolve in the orig
// checkout) -> spawn headed system Chrome (ANGLE Metal) -> wait for the ward
// tab -> one-shot CDP Runtime.evaluate inject of ward-encoded-driver.js with
// the Go gateway base -> watchdog (Chrome alive + page status) until --max-sec.
// Coordinator owns headed runs; worker runs --help / node --check / --preflight.
//
//   node ward-encoded.mjs --driver-base URL --raster 1792x1792 --rate 60 \
//     --bitrate-mbps 12 --yaw-cycle 0,1,-1,4,-4 --yaw-period-sec 5 \
//     --max-sec 30 [--jsonl PATH] [--owner-token T] [--pair-path pair] \
//     [--orig-ward DIR] [--chrome-path P] [--cdp-port N]
//
// Exit: 0 on completed window (even when page reports valid:false with a named
// failReason); 1 on harness blocker. Never fabricates measurements.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIG_WARD = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward';

function usage() {
  return [
    'ward-encoded.mjs: live browser HEVC pose-bound sender (control plane)',
    '',
    '  node ward-encoded.mjs --driver-base URL --raster 1792x1792 --rate N',
    '      --bitrate-mbps 12 --yaw-cycle 0,1,-1,4,-4 --yaw-period-sec 5',
    '      --max-sec N [--jsonl PATH] [--owner-token T] [--pair-path pair]',
    '      [--orig-ward DIR] [--chrome-path P] [--cdp-port N]',
    '',
    '  --driver-base URL  Go encoded gateway base (from WARD_ENCODED_GATEWAY_BASE)',
    '  --raster R         1792x1792 (default) or 1680x1760 per eye, 4x MSAA bound',
    '  --rate N           encode target Hz, 1..90 (default 60)',
    '  --bitrate-mbps N   per-eye HEVC bitrate (default 12)',
    '  --yaw-cycle LIST   scheduled capture yaw deg, comma list (default 0,1,-1,4,-4)',
    '  --yaw-period-sec S seconds per yaw step (default 5)',
    '  --max-sec N        run window seconds, 1..3600 (default 30)',
    '  --jsonl PATH       optional JSONL event log (per-second + summary)',
    '  --owner-token T    optional owner token (page->gateway header only, never logged)',
    '  --pair-path P      gateway pair path (default pair; assumption, see STATUS)',
    '  --orig-ward DIR    orig-lane ward/ dir (default: xr-source-bridge lane)',
    '  --chrome-path P    system Chrome (default $CHROME_PATH or /Applications/...)',
    '  --cdp-port N       loopback CDP port, 0 = ephemeral (default 0)',
    '  --preflight        arg/file/chrome checks only (no server/browser/GPU)',
    '  --help             this text (CPU-only, no browser)',
    '',
    'Refuses any --headless flag. Headed Chrome only. Worker runs --help,',
    '--preflight, or node --check only; coordinator owns headed GPU runs.',
  ].join('\n');
}

function parseArgs(argv) {
  const o = {
    driverBase: null, raster: '1792x1792', rate: 60, bitrateMbps: 12,
    yawCycle: '0,1,-1,4,-4', yawPeriodSec: 5, maxSec: 30, jsonl: null,
    ownerToken: null, pairPath: 'pair', origWard: ORIG_WARD, chromePath: null,
    cdpPort: 0, preflight: false, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--preflight') o.preflight = true;
    else if (a === '--driver-base') o.driverBase = argv[++i] ?? null;
    else if (a === '--raster') o.raster = argv[++i] ?? null;
    else if (a === '--rate') o.rate = Number(argv[++i]);
    else if (a === '--bitrate-mbps') o.bitrateMbps = Number(argv[++i]);
    else if (a === '--yaw-cycle') o.yawCycle = argv[++i] ?? null;
    else if (a === '--yaw-period-sec') o.yawPeriodSec = Number(argv[++i]);
    else if (a === '--max-sec') o.maxSec = Number(argv[++i]);
    else if (a === '--jsonl') o.jsonl = argv[++i] ?? null;
    else if (a === '--owner-token') o.ownerToken = argv[++i] ?? null;
    else if (a === '--pair-path') o.pairPath = argv[++i] ?? null;
    else if (a === '--orig-ward') o.origWard = argv[++i] ?? null;
    else if (a === '--chrome-path') o.chromePath = argv[++i] ?? null;
    else if (a === '--cdp-port') o.cdpPort = Number(argv[++i]);
    else if (/^--headless/.test(a)) throw Error('BLOCKER ward-encoded: headless flags refused (mask codec/GPU support)');
    else throw Error(`unknown arg ${a}`);
  }
  return o;
}

function parseYawCycle(s) {
  const parts = String(s).split(',').map((x) => Number(x.trim()));
  if (!parts.length || parts.some((v) => !Number.isFinite(v) || v < -15 || v > 15)) {
    throw Error(`--yaw-cycle must be comma floats in -15..15 (got ${JSON.stringify(s)})`);
  }
  return parts;
}

function validateArgs(o) {
  if (!o.driverBase || !/^https?:\/\/.+/.test(o.driverBase)) {
    throw Error('missing/invalid --driver-base URL (Go gateway base)');
  }
  if (o.raster !== '1680x1760' && o.raster !== '1792x1792') {
    throw Error(`unsupported --raster ${JSON.stringify(o.raster)} (want 1680x1760|1792x1792)`);
  }
  if (!Number.isInteger(o.rate) || o.rate < 1 || o.rate > 90) throw Error('--rate must be integer 1..90');
  if (!Number.isFinite(o.bitrateMbps) || o.bitrateMbps < 1 || o.bitrateMbps > 100) {
    throw Error('--bitrate-mbps must be 1..100');
  }
  const yaw = parseYawCycle(o.yawCycle);
  if (!Number.isFinite(o.yawPeriodSec) || o.yawPeriodSec <= 0 || o.yawPeriodSec > 3600) {
    throw Error('--yaw-period-sec must be finite 0..3600');
  }
  if (!Number.isFinite(o.maxSec) || o.maxSec < 1 || o.maxSec > 3600) throw Error('--max-sec must be 1..3600');
  if (!o.pairPath || /[\s/]/.test(o.pairPath)) throw Error('--pair-path must be a single path segment');
  const wardServerPath = path.join(o.origWard, 'ward-server.mjs');
  if (!fs.existsSync(wardServerPath)) throw Error(`orig ward-server.mjs not found: ${wardServerPath}`);
  const driverPath = path.join(HERE, 'ward-encoded-driver.js');
  if (!fs.existsSync(driverPath)) throw Error(`ward-encoded-driver.js not found: ${driverPath}`);
  return { yaw, wardServerPath, driverPath };
}

function resolveChrome(explicit) {
  return explicit || process.env.CHROME_PATH || process.env.DESKTOP_SMOKE_CHROME_PATH
    || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

function cdpCall(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const tm = setTimeout(() => reject(new Error(`${method} timeout`)), 15000);
    const onMsg = (ev) => {
      let v;
      try { v = JSON.parse(String(ev.data)); } catch { return; }
      if (v.id !== id) return;
      clearTimeout(tm);
      ws.removeEventListener('message', onMsg);
      if (v.error) reject(new Error(v.error.message || JSON.stringify(v.error)));
      else resolve(v.result);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(usage()); return; }
  if (/--headless/.test(process.argv.join(' '))) throw Error('BLOCKER ward-encoded: headless flags refused');
  const checked = validateArgs(args);
  const chromePath = resolveChrome(args.chromePath);
  if (args.preflight) {
    if (!fs.existsSync(chromePath)) throw Error(`BLOCKER ward-encoded: Chrome binary not found at ${chromePath}`);
    console.log(JSON.stringify({ preflight: 'ok', raster: args.raster, rate: args.rate,
      yawCycle: checked.yaw, origWard: args.origWard, chromePath }));
    return;
  }
  if (!fs.existsSync(chromePath)) throw Error(`BLOCKER ward-encoded: Chrome binary not found at ${chromePath}`);

  const { startWardServer } = await import(pathToFileURL(checked.wardServerPath).href);
  const ward = await startWardServer({ raster: args.raster });
  const bound = await fetch(args.driverBase.replace(/\/$/, '') + '/source-origin', {
    method: 'POST', body: new URL(ward.url).origin,
  });
  if (bound.status !== 204) {
    await ward.close();
    throw Error(`Gateway refused the run-owned Ward origin (HTTP ${bound.status})`);
  }
  console.error(`ward-encoded: ward ready at ${ward.url} (raster ${args.raster})`);

  const log = args.jsonl
    ? fs.createWriteStream(args.jsonl, { flags: 'a' })
    : null;
  const emit = (ev) => { if (log) log.write(JSON.stringify({ scope: 'live-encoded', kind: 'ward-encoded-live', ...ev }) + '\n'); };
  const t0 = Date.now();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ward-encoded-'));
  let chrome = null;
  const cleanup = async () => {
    try { if (chrome && !chrome.killed) chrome.kill('SIGTERM'); } catch {}
    try { await ward.close(); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    try { if (log) await new Promise((r) => log.end(r)); } catch {}
  };
  process.on('SIGTERM', () => cleanup().then(() => process.exit(0)));
  process.on('SIGINT', () => cleanup().then(() => process.exit(130)));

  const wardUrl = `${ward.url}?raster=${encodeURIComponent(args.raster)}`;
  chrome = spawn(chromePath, [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-angle=metal',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    `--remote-debugging-port=${args.cdpPort}`,
    wardUrl,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  chrome.stdout.on('data', () => {});
  chrome.stderr.on('data', () => {});
  let chromeGone = false;
  chrome.on('exit', () => { chromeGone = true; });

  const readyTimeoutMs = 90000;
  const deadline = Date.now() + readyTimeoutMs + args.maxSec * 1000;
  let tab = null;
  while (Date.now() < deadline) {
    try {
      const port = args.cdpPort || Number(fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      tab = list.find((t) => t.type === 'page' && t.url === wardUrl && t.webSocketDebuggerUrl);
      if (tab) break;
    } catch {}
    if (chromeGone) { await cleanup(); throw Error('BLOCKER ward-encoded: Chrome exited before ward tab appeared'); }
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!tab) { await cleanup(); throw Error('BLOCKER ward-encoded: ward tab never appeared on CDP (headed Chrome required)'); }

  const driverSrc = fs.readFileSync(checked.driverPath, 'utf8');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const tm = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
    ws.addEventListener('open', () => { clearTimeout(tm); resolve(); }, { once: true });
    ws.addEventListener('error', (e) => { clearTimeout(tm); reject(e); }, { once: true });
  });
  let documentReady = false;
  while (Date.now() < deadline) {
    try {
      const st = await cdpCall(ws, 4, 'Runtime.evaluate', {
        expression: "document.readyState === 'complete' && typeof window.lane72bWard?.render === 'function'",
        returnByValue: true,
      });
      if (st?.result?.value === true) { documentReady = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!documentReady) {
    ws.close(); await cleanup();
    throw Error('BLOCKER ward-encoded: Ward document never reached its render facade');
  }
  await cdpCall(ws, 1, 'Runtime.evaluate', {
    expression: driverSrc, returnByValue: true, awaitPromise: false,
  });
  const pageOpts = {
    poseDriven: process.env.Q72_WARD_LIVE_PACER === "pose",
    longPoll: process.env.Q72_WARD_LIVE_POLL === "long",
    encodeDepth: process.env.Q72_WARD_ENCODE_DEPTH === "3" ? 3 : 2,
    rate: args.rate, bitrateMbps: args.bitrateMbps, yawCycle: checked.yaw,
    yawPeriodSec: args.yawPeriodSec, ownerToken: args.ownerToken,
    pairPath: args.pairPath, maxSec: args.maxSec,
  };
  const kick = await cdpCall(ws, 2, 'Runtime.evaluate', {
    expression: `(window.__wardEncoded ? window.__wardEncoded.start(${JSON.stringify(args.driverBase.replace(/\/$/, ''))}, ${JSON.stringify(pageOpts)}) : Promise.resolve({ok:false,reason:'no-driver'}))`,
    returnByValue: true, awaitPromise: true,
  });
  // Never echo the owner token: strip it from any logged kick value.
  if (kick?.exceptionDetails || kick?.result?.value?.ok !== true) {
    ws.close(); await cleanup();
    throw Error(`BLOCKER ward-encoded: driver injection failed: ${JSON.stringify(kick?.exceptionDetails || kick?.result?.value)}`);
  }
  console.error('ward-encoded: driver injected (ok)');
  emit({ ev: 'injected', driverBase: '(redacted)', pageOpts: { ...pageOpts, ownerToken: pageOpts.ownerToken ? '(set)' : null } });

  // Watchdog: 1 Hz status ticks until max-sec window elapses or page stops.
  const endAt = Date.now() + args.maxSec * 1000;
  let last = null, finalStatus = null;
  while (Date.now() < endAt + 15000) {
    await new Promise((r) => setTimeout(r, 1000));
    if (chromeGone) break;
    let value = null;
    try {
      const check = await cdpCall(ws, 3, 'Runtime.evaluate', {
        expression: `({s:window.__wardEncoded?.status(), stage:document.querySelector('#status')?.textContent})`,
        returnByValue: true,
      });
      value = check?.result?.value || null;
    } catch { break; }
    if (!value || !value.s) break;
    finalStatus = value.s;
    const sig = [value.s.readyOk, value.s.failReason, value.s.admittedPairs, value.s.post409].join('|');
    if (sig !== last) {
      console.error(`ward-encoded: tick ready=${value.s.readyOk} offered=${value.s.offeredPairs} admitted=${value.s.admittedPairs} 409=${value.s.post409} err=${value.s.failReason || value.s.lastError || '-'}`);
      last = sig;
    }
    const { ownerToken: _drop, ...safe } = value.s;
    void _drop;
    emit({ ev: 'tick', tMs: Date.now() - t0, ...safe });
    if (value.s.running === false) break;
    if (Date.now() >= endAt && value.s.admittedPairs > 0) {
      try {
        await cdpCall(ws, 5, 'Runtime.evaluate', {
          expression: `window.__wardEncoded.stop()`, returnByValue: true,
        });
      } catch {}
    }
  }
  try { ws.close(); } catch {}
  const summary = {
    scope: 'live-encoded', kind: 'ward-encoded-live', valid: !!(finalStatus && finalStatus.readyOk && !finalStatus.failReason),
    failReason: (finalStatus && (finalStatus.failReason || null)) || (chromeGone ? 'chrome-exited' : 'no-status'),
    driverBase: '(redacted)', raster: args.raster, rate: args.rate,
    bitrateMbpsPerEye: args.bitrateMbps, yawCycle: checked.yaw,
    yawPeriodSec: args.yawPeriodSec, maxSec: args.maxSec, pairPath: args.pairPath,
    elapsedMs: Date.now() - t0,
    counters: finalStatus ? {
      offeredPairs: finalStatus.offeredPairs, admittedPairs: finalStatus.admittedPairs,
      admittedRate: finalStatus.admittedPairs / Math.max(1, args.maxSec),
      postOk: finalStatus.postOk, post409: finalStatus.post409,
      postErrors: finalStatus.postErrors, recoveries: finalStatus.recoveries,
      droppedPreAdmission: finalStatus.droppedPreAdmission,
      droppedMismatch: finalStatus.droppedMismatch, hvcCMissing: finalStatus.hvcCMissing,
      backpressureSkips: finalStatus.backpressureSkips,
      pendingOverflows: finalStatus.pendingOverflows,
      polls: finalStatus.polls, pollEmpty: finalStatus.pollEmpty,
      pollErrors: finalStatus.pollErrors, idleTicks: finalStatus.idleTicks,
      rendered: finalStatus.rendered, encodeCalls: finalStatus.encodeCalls,
      callbacksL: finalStatus.callbacksL, callbacksR: finalStatus.callbacksR,
      epoch: finalStatus.epoch, firstSeq: finalStatus.firstSeq,
      lastAdmittedSeq: finalStatus.lastAdmittedSeq,
      synthFallbackUsed: finalStatus.synthFallbackUsed,
      laterEyeMs: finalStatus.laterEyeMs,
    } : null,
    captureProof: finalStatus && finalStatus.firstMatrices
      ? { firstSeq: finalStatus.firstSeq, matrices: finalStatus.firstMatrices } : null,
  };
  emit({ ev: 'summary', ...summary });
  console.log(JSON.stringify({ scope: summary.scope, valid: summary.valid,
    offered: summary.counters?.offeredPairs ?? null,
    admitted: summary.counters?.admittedPairs ?? null,
    failReason: summary.failReason }));
  await cleanup();
}

main().catch((e) => { console.error(`ward-encoded: FATAL ${e && e.message ? e.message : e}`); process.exit(1); });
