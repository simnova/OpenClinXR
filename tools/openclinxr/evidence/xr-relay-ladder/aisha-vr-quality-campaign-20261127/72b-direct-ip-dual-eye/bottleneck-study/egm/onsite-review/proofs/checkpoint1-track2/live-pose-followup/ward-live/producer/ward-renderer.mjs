// ward-renderer.mjs — Node control plane for the live Ward pose producer.
// Owned, producer/ only. Control plane ONLY: no pixels flow through this
// process (data plane is page<->native direct over loopback HTTP).
//
// Steps: import orig-lane ward-server.mjs (sealed pins resolve in the orig
// checkout) -> spawn headed system Chrome (ANGLE Metal) -> wait for the ward
// tab -> one-shot CDP Runtime.evaluate inject of ward-driver.js with the
// native driver base -> watchdog (Chrome alive + native alive) until SIGTERM.
//
// stdlib only (no playwright): raw CDP over the global WebSocket client.
// Coordinator owns headed runs; worker runs --help / node --check only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIG_WARD = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/ward';

function usage() {
  return [
    'ward-renderer.mjs: control plane for the live Ward pose producer',
    '',
    '  node ward-renderer.mjs --driver-base URL --raster NAME',
    '      [--orig-ward DIR] [--chrome-path P] [--cdp-port N]',
    '      [--ward-port N] [--ready-timeout-sec S]',
    '',
    '  --driver-base URL  native producer data-plane base (from ward-producer stdout)',
    '  --raster NAME      1680x1760 | 1792x1792 (must match native --raster)',
    '  --orig-ward DIR    orig-lane ward/ dir (default: xr-source-bridge lane)',
    '  --chrome-path P    system Chrome (default $CHROME_PATH or /Applications/...)',
    '  --cdp-port N       loopback CDP port, 0 = ephemeral (default 0)',
    '  --help             this text (CPU-only, no browser)',
  ].join('\n');
}

function parseArgs(argv) {
  const o = {
    driverBase: null, raster: null, origWard: ORIG_WARD, chromePath: null,
    cdpPort: 0, wardPort: 0, readyTimeoutSec: 90, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--driver-base') o.driverBase = argv[++i] ?? null;
    else if (a === '--raster') o.raster = argv[++i] ?? null;
    else if (a === '--orig-ward') o.origWard = argv[++i] ?? null;
    else if (a === '--chrome-path') o.chromePath = argv[++i] ?? null;
    else if (a === '--cdp-port') o.cdpPort = Number(argv[++i]);
    else if (a === '--ward-port') o.wardPort = Number(argv[++i]);
    else if (a === '--ready-timeout-sec') o.readyTimeoutSec = Number(argv[++i]);
    else throw new Error(`unknown arg ${a}`);
  }
  return o;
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
  if (!args.driverBase) throw new Error('missing --driver-base URL');
  if (args.raster !== '1680x1760' && args.raster !== '1792x1792') {
    throw new Error(`unsupported --raster ${JSON.stringify(args.raster)} (want 1680x1760|1792x1792)`);
  }
  const wardServerPath = path.join(args.origWard, 'ward-server.mjs');
  if (!fs.existsSync(wardServerPath)) throw new Error(`orig ward-server.mjs not found: ${wardServerPath}`);
  const driverPath = process.env.Q72_WARD_CAPTURE === 'atlas'
    ? path.join(HERE, '../fast-capture/ward-driver-fast.js')
    : path.join(HERE, 'ward-driver.js');
  if (!fs.existsSync(driverPath)) throw new Error(`ward-driver.js not found: ${driverPath}`);
  const chromePath = resolveChrome(args.chromePath);
  if (!fs.existsSync(chromePath)) throw new Error(`Chrome binary not found at ${chromePath}`);

  const { startWardServer } = await import(pathToFileURL(wardServerPath).href);
  const ward = await startWardServer({ raster: args.raster, port: args.wardPort });
  console.log(`ward-renderer: ward ready at ${ward.url} (raster ${args.raster})`);

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ward-producer-'));
  const cdpPort = args.cdpPort;
  let chrome = null;
  const cleanup = async () => {
    try { if (chrome && !chrome.killed) chrome.kill('SIGTERM'); } catch {}
    try { await ward.close(); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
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
    `--remote-debugging-port=${cdpPort}`,
    wardUrl,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  chrome.stdout.on('data', () => {});
  chrome.stderr.on('data', () => {});
  chrome.on('exit', (code) => {
    console.error(`ward-renderer: Chrome exited code=${code}; shutting down`);
    cleanup().then(() => process.exit(1));
  });

  // Wait for the ward tab on CDP, then inject the driver (one-shot).
  const portFile = path.join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + args.readyTimeoutSec * 1000;
  let tab = null;
  while (Date.now() < deadline) {
    try {
      const port = cdpPort || Number(fs.readFileSync(portFile, "utf8").split("\n")[0]);
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      tab = list.find((t) => t.type === 'page' && t.url === wardUrl && t.webSocketDebuggerUrl);
      if (tab) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!tab) { await cleanup(); throw new Error('ward tab never appeared on CDP (headed Chrome required)'); }
  const driverSrc = fs.readFileSync(driverPath, 'utf8');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const tm = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
    ws.addEventListener('open', () => { clearTimeout(tm); resolve(); }, { once: true });
    ws.addEventListener('error', (e) => { clearTimeout(tm); reject(e); }, { once: true });
  });
  let documentReady = false;
  while (Date.now() < deadline) {
    try {
      const state = await cdpCall(ws, 4, 'Runtime.evaluate', {
        expression: "document.readyState === 'complete' && typeof window.lane72bWard?.render === 'function'",
        returnByValue: true,
      });
      if (state?.result?.value === true) { documentReady = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!documentReady) {
    ws.close();
    await cleanup();
    throw new Error('Ward document never reached its render facade');
  }
  await cdpCall(ws, 1, 'Runtime.evaluate', {
    expression: driverSrc, returnByValue: true, awaitPromise: false,
  });
  // Kick off the detached driver loop (returns immediately; loop runs detached).
  const kick = await cdpCall(ws, 2, 'Runtime.evaluate', {
    expression: `(window.__wardProducer ? window.__wardProducer.start(${JSON.stringify(args.driverBase)}, {raster:${JSON.stringify(args.raster)}}) : Promise.resolve({ok:false,reason:'no-driver'}))`,
    returnByValue: true, awaitPromise: true,
  });
  if (kick?.exceptionDetails || kick?.result?.value?.ok !== true) {
    ws.close();
    await cleanup();
    throw new Error(`Ward driver injection failed: ${JSON.stringify(kick?.exceptionDetails || kick?.result?.value)}`);
  }
  console.log(`ward-renderer: driver injected: ${JSON.stringify(kick && kick.value !== undefined ? kick.value : kick)}`);
  console.log('WARD_RENDERER_INJECTED=1');

  // Watch the renderer without consuming pose requests from the data plane.
  let priorStatus;
  try {
    while (!chrome.killed && chrome.exitCode === null) {
      await new Promise((r) => setTimeout(r, 2000));
      const check = await cdpCall(ws, 3, 'Runtime.evaluate', {
        expression: `({driver:window.__wardProducer?.status(),
          stage:document.querySelector('#status')?.textContent})`,
        returnByValue: true,
      });
      const value = check?.result?.value;
      const signature = [value?.stage,value?.driver?.lastError].join(' | ');
      if (signature !== priorStatus) {
        console.error('ward-renderer: stage', signature);
        priorStatus = signature;
      }
      if (value?.driver?.running === false) break;
    }
  } catch (e) {
    console.error('ward-renderer: watchdog', e.message);
  }
  ws.close();
  await cleanup();
}

main().catch((e) => { console.error(`ward-renderer: FATAL ${e && e.message ? e.message : e}`); process.exit(1); });
