// cost-shot.mjs — one bounded source-cost run via CDP (cost-lab/).
// Control plane ONLY: headed system Chrome (ANGLE Metal) renders the staged
// Ward, cost-driver.js performs fixed-time warm draws + N timed synchronous
// renders (no screenshot, no readback, no VideoEncoder, no pacing loop), this
// process writes one JSON record. No performance claims beyond the
// source-local numbers in the record.
//
//   node cost-shot.mjs --ward-server PATH --body-time 1.9 --speech-time 1.1 \
//     --yaw-deg 0 --warm-draws 6 --draws 40 --gpu-every 2 --frame 1001 \
//     --pose a --label base --out-dir runs/ [--raster 1792x1792]
//     [--views-json PATH] [--chrome-path P] [--cdp-port N] [--driver PATH]
//
// Exit 0 writes <out-dir>/<label>.<pose>.json. Refuses --headless.
// Worker runs --help / node --check only; coordinator owns runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function usage() {
  return [
    'cost-shot.mjs: bounded source render-cost run (control plane)',
    '',
    '  node cost-shot.mjs --ward-server PATH --body-time S --speech-time S',
    '      --yaw-deg D --warm-draws N --draws N --gpu-every N --frame F',
    '      --pose NAME --label ARM --out-dir DIR [--raster 1792x1792]',
    '      [--views-json PATH] [--chrome-path P] [--cdp-port N] [--driver PATH]',
    '',
    '  --ward-server PATH  staged ward-server.mjs (serves the variant ward.mjs)',
    '  --body-time S       fixed sealed body seconds, finite >= 0',
    '  --speech-time S     fixed sealed speech seconds, finite >= 0',
    '  --yaw-deg D         fixed local-Y capture yaw (default 0)',
    '  --warm-draws N      fixed-pose warm draws, integer 2..64 (default 6)',
    '  --draws N           timed draws, integer 1..120 (default 40)',
    '  --gpu-every N       dense GPU query period, integer 1..120 (default 2; >=20 samples/arm when supported)',
    '  --frame F           fixed shot frame uint32 (same across A/B arms)',
    '  --pose NAME         pose id string (file naming + metadata)',
    '  --label ARM         arm label string (file naming)',
    '  --out-dir DIR       output dir (created)',
    '  --raster R          1792x1792 (default; fixed 4x target geometry)',
    '  --views-json PATH   optional per-eye {left,right} matrices',
    '  --chrome-path P     system Chrome (default $CHROME_PATH or /Applications/...)',
    '  --cdp-port N        loopback CDP port, 0 = ephemeral (default 0)',
    '  --driver PATH       cost-driver.js path (default ./cost-driver.js)',
    '  --preflight         arg/file/chrome checks only (no server/browser/GPU)',
    '  --help              this text (CPU-only, no browser)',
    '',
    'Refuses any --headless flag. Headed Chrome only.',
  ].join('\n');
}

function parseArgs(argv) {
  const o = {
    wardServer: null, bodyTime: null, speechTime: null, yawDeg: 0,
    warmDraws: 6, draws: 40, gpuEvery: 2, frame: null, pose: null,
    label: null, outDir: null, raster: '1792x1792', viewsJson: null,
    chromePath: null, cdpPort: 0,
    driver: path.join(HERE, 'cost-driver.js'),
    preflight: false, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--preflight') o.preflight = true;
    else if (a === '--ward-server') o.wardServer = argv[++i] ?? null;
    else if (a === '--body-time') o.bodyTime = Number(argv[++i]);
    else if (a === '--speech-time') o.speechTime = Number(argv[++i]);
    else if (a === '--yaw-deg') o.yawDeg = Number(argv[++i]);
    else if (a === '--warm-draws') o.warmDraws = Number(argv[++i]);
    else if (a === '--draws') o.draws = Number(argv[++i]);
    else if (a === '--gpu-every') o.gpuEvery = Number(argv[++i]);
    else if (a === '--frame') o.frame = Number(argv[++i]);
    else if (a === '--pose') o.pose = argv[++i] ?? null;
    else if (a === '--label') o.label = argv[++i] ?? null;
    else if (a === '--out-dir') o.outDir = argv[++i] ?? null;
    else if (a === '--raster') o.raster = argv[++i] ?? null;
    else if (a === '--views-json') o.viewsJson = argv[++i] ?? null;
    else if (a === '--chrome-path') o.chromePath = argv[++i] ?? null;
    else if (a === '--cdp-port') o.cdpPort = Number(argv[++i]);
    else if (a === '--driver') o.driver = argv[++i] ?? null;
    else if (/^--headless/.test(a)) throw Error('BLOCKER cost-shot: headless flags refused (mask GPU/AA support)');
    else throw Error(`unknown arg ${a}`);
  }
  return o;
}

function validateArgs(o) {
  if (!o.wardServer || !fs.existsSync(o.wardServer)) {
    throw Error('missing/invalid --ward-server PATH (staged ward-server.mjs)');
  }
  if (!fs.existsSync(o.driver)) throw Error(`cost driver not found: ${o.driver}`);
  if (!Number.isFinite(o.bodyTime) || o.bodyTime < 0) throw Error('--body-time must be finite >= 0');
  if (!Number.isFinite(o.speechTime) || o.speechTime < 0) throw Error('--speech-time must be finite >= 0');
  if (!Number.isFinite(o.yawDeg) || Math.abs(o.yawDeg) > 15) throw Error('--yaw-deg must be finite -15..15');
  if (!Number.isInteger(o.warmDraws) || o.warmDraws < 2 || o.warmDraws > 64) {
    throw Error('--warm-draws must be integer 2..64');
  }
  if (!Number.isInteger(o.draws) || o.draws < 1 || o.draws > 120) {
    throw Error('--draws must be integer 1..120 (bounded microbench)');
  }
  if (!Number.isInteger(o.gpuEvery) || o.gpuEvery < 1 || o.gpuEvery > 120) {
    throw Error('--gpu-every must be integer 1..120');
  }
  if (!Number.isInteger(o.frame) || o.frame < 1 || o.frame > 0xffffffff || o.frame === 4000000017) {
    throw Error('--frame must be uint32 >= 1 and != cost resync frame 4000000017');
  }
  if (!o.pose || /[^A-Za-z0-9_-]/.test(o.pose)) throw Error('--pose must be [A-Za-z0-9_-]+');
  if (!o.label || /[^A-Za-z0-9_.-]/.test(o.label)) throw Error('--label must be [A-Za-z0-9_.-]+');
  if (!o.outDir) throw Error('missing --out-dir DIR');
  if (o.raster !== '1792x1792') throw Error(`unsupported --raster ${JSON.stringify(o.raster)} (cost arm is fixed 1792x1792)`);
  let views = null;
  if (o.viewsJson) {
    const doc = JSON.parse(fs.readFileSync(o.viewsJson, 'utf8'));
    const vs = Array.isArray(doc) ? doc : doc.views;
    if (!Array.isArray(vs) || vs.length !== 2) throw Error('--views-json must hold {views:[left,right]} or [left,right]');
    for (const v of vs) {
      if (!v || (v.eye !== 'left' && v.eye !== 'right')) throw Error('--views-json eyes must be left/right');
      for (const k of ['viewMatrix', 'projectionMatrix']) {
        const arr = Array.from(v[k] ?? []);
        if (arr.length !== 16 || !arr.every(Number.isFinite)) throw Error(`--views-json ${v.eye}.${k} must be 16 finite numbers`);
      }
    }
    views = vs;
  }
  return { views };
}

function resolveChrome(explicit) {
  return explicit || process.env.CHROME_PATH || process.env.DESKTOP_SMOKE_CHROME_PATH
    || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

function cdpCall(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const tm = setTimeout(() => reject(new Error(`${method} timeout`)), 60000);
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
  if (/--headless/.test(process.argv.join(' '))) throw Error('BLOCKER cost-shot: headless flags refused');
  const checked = validateArgs(args);
  const chromePath = resolveChrome(args.chromePath);
  if (args.preflight) {
    if (!fs.existsSync(chromePath)) throw Error(`BLOCKER cost-shot: Chrome binary not found at ${chromePath}`);
    const driverSrc = fs.readFileSync(args.driver, 'utf8');
    for (const anchor of ['__wardCost', 'setPreviewTime', 'TIME_ELAPSED_EXT', 'QUERY_RESULT_AVAILABLE', 'GPU_DISJOINT', 'performance.now']) {
      if (!driverSrc.includes(anchor)) throw Error(`driver anchor drift: ${anchor}`);
    }
    for (const banned of ['toDataURL', 'readPixels', 'getImageData', 'VideoEncoder', 'requestAnimationFrame']) {
      if (driverSrc.includes(banned)) throw Error(`driver banned token present: ${banned}`);
    }
    console.log(JSON.stringify({ preflight: 'ok', raster: args.raster, chromePath }));
    return;
  }
  if (!fs.existsSync(chromePath)) throw Error(`BLOCKER cost-shot: Chrome binary not found at ${chromePath}`);

  const { startWardServer } = await import(pathToFileURL(args.wardServer).href);
  const ward = await startWardServer({ raster: args.raster });
  const wardUrl = `${ward.url}?raster=${encodeURIComponent(args.raster)}`;

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ward-cost-'));
  let chrome = null;
  const cleanup = async () => {
    try { if (chrome && !chrome.killed) chrome.kill('SIGTERM'); } catch {}
    try { await ward.close(); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  };
  process.on('SIGTERM', () => cleanup().then(() => process.exit(0)));
  process.on('SIGINT', () => cleanup().then(() => process.exit(130)));

  try {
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

    const deadline = Date.now() + 120000;
    let tab = null;
    while (Date.now() < deadline) {
      try {
        const port = args.cdpPort || Number(fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        tab = list.find((t) => t.type === 'page' && t.url === wardUrl && t.webSocketDebuggerUrl);
        if (tab) break;
      } catch {}
      if (chromeGone) throw Error('BLOCKER cost-shot: Chrome exited before ward tab appeared');
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!tab) throw Error('BLOCKER cost-shot: ward tab never appeared on CDP (headed Chrome required)');

    const driverSrc = fs.readFileSync(args.driver, 'utf8');
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
      ws.addEventListener('open', () => { clearTimeout(tm); resolve(); }, { once: true });
      ws.addEventListener('error', (e) => { clearTimeout(tm); reject(e); }, { once: true });
    });
    try {
      // Wait for the page render facade (no pixels touched here).
      const readyDeadline = Date.now() + 120000;
      let facade = false;
      while (Date.now() < readyDeadline) {
        try {
          const st = await cdpCall(ws, 4, 'Runtime.evaluate', {
            expression: "document.readyState === 'complete' && typeof window.lane72bWard?.render === 'function'",
            returnByValue: true,
          });
          if (st?.result?.value === true) { facade = true; break; }
        } catch {}
        await new Promise((r) => setTimeout(r, 300));
      }
      if (!facade) throw Error('BLOCKER cost-shot: Ward document never reached its render facade');

      await cdpCall(ws, 1, 'Runtime.evaluate', {
        expression: driverSrc, returnByValue: true, awaitPromise: false,
      });
      const runExpr = `(window.__wardCost ? window.__wardCost.run(${JSON.stringify({
        bodyTime: args.bodyTime, speechTime: args.speechTime, yawDeg: args.yawDeg,
        warmDraws: args.warmDraws, draws: args.draws, gpuEvery: args.gpuEvery,
        frame: args.frame, views: checked.views,
      })}) : Promise.resolve({ok:false,reason:'no-driver'}))`;
      const kick = await cdpCall(ws, 2, 'Runtime.evaluate', {
        expression: runExpr, returnByValue: true, awaitPromise: true,
      });
      const val = kick?.result?.value;
      if (kick?.exceptionDetails || !val || val.ok !== true) {
        throw new Error(`BLOCKER cost-shot: timed run failed: ${JSON.stringify(kick?.exceptionDetails || (val && val.reason) || val)}`);
      }

      fs.mkdirSync(args.outDir, { recursive: true });
      const base = path.join(args.outDir, `${args.label}.${args.pose}`);
      const record = {
        scope: 'ward-source-cost',
        label: args.label, pose: args.pose,
        raster: args.raster, wardUrl: '(redacted loopback)',
        params: {
          bodyTime: args.bodyTime, speechTime: args.speechTime, yawDeg: args.yawDeg,
          warmDraws: args.warmDraws, draws: args.draws, gpuEvery: args.gpuEvery,
          frame: args.frame,
          explicitViews: !!checked.views,
          viewsSha256: checked.views
            ? (await import('node:crypto')).createHash('sha256').update(JSON.stringify(checked.views)).digest('hex')
            : null,
        },
        meta: val.meta,
        summary: val.summary,
        renderMs: val.renderMs,
        gpuMs: val.gpuMs,
      };
      fs.writeFileSync(`${base}.json`, JSON.stringify(record, null, 1) + '\n');
      try { ws.close(); } catch {}
      console.log(JSON.stringify({
        scope: 'ward-source-cost', ok: true, file: `${base}.json`,
        canvas: val.meta.canvas, eye: val.meta.eye,
        actualSamples: val.meta.actualSamples,
        renderMsP50: val.summary.renderMs.p50, renderMsP95: val.summary.renderMs.p95,
        starved: val.summary.starvedOver60ms,
        gpu: val.meta.gpu,
      }));
    } finally {
      try { ws.close(); } catch {}
    }
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(`cost-shot: FATAL ${e && e.message ? e.message : e}`); process.exit(1); });
