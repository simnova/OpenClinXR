// quality-shot.mjs — one deterministic static screenshot via CDP (visual-lab/).
// Control plane ONLY for capture: headed system Chrome (ANGLE Metal) renders
// the staged Ward, quality-driver.js performs fixed-time warm draws + a single
// toDataURL capture, this process pulls the PNG in chunks and writes files.
// No pacing loop, no VideoEncoder, no per-frame readback, no perf claims.
//
//   node quality-shot.mjs --ward-server PATH --body-time 1.9 --speech-time 1.1 \
//     --yaw-deg 0 --warm-draws 6 --frame 1001 --pose a --label base \
//     --out-dir runs/ [--raster 1792x1792] [--views-json PATH]
//     [--chrome-path P] [--cdp-port N] [--driver PATH]
//
// Exit 0 writes <out-dir>/<label>.<pose>.png + .json. Refuses --headless.
// Worker runs --help / --preflight / node --check only; coordinator owns runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function usage() {
  return [
    'quality-shot.mjs: deterministic static Ward screenshot (control plane)',
    '',
    '  node quality-shot.mjs --ward-server PATH --body-time S --speech-time S',
    '      --yaw-deg D --warm-draws N --frame F --pose NAME --label ARM',
    '      --out-dir DIR [--raster 1792x1792] [--views-json PATH]',
    '      [--chrome-path P] [--cdp-port N] [--driver PATH]',
    '',
    '  --ward-server PATH  staged ward-server.mjs (serves the variant ward.mjs)',
    '  --body-time S       fixed sealed body seconds, finite >= 0',
    '  --speech-time S     fixed sealed speech seconds, finite >= 0',
    '  --yaw-deg D         fixed local-Y capture yaw (default 0)',
    '  --warm-draws N      fixed-pose warm draws, integer >= 2 (default 6)',
    '  --frame F           fixed shot frame uint32 (same across A/B arms)',
    '  --pose NAME         pose id string (file naming + metadata)',
    '  --label ARM         arm label string (file naming)',
    '  --out-dir DIR       output dir (created)',
    '  --raster R          1792x1792 (default; fixed 4x target geometry)',
    '  --views-json PATH   optional explicit per-eye {left,right} matrices',
    '  --chrome-path P     system Chrome (default $CHROME_PATH or /Applications/...)',
    '  --cdp-port N        loopback CDP port, 0 = ephemeral (default 0)',
    '  --driver PATH       quality-driver.js path (default ./quality-driver.js)',
    '  --preflight         arg/file/chrome checks only (no server/browser/GPU)',
    '  --help              this text (CPU-only, no browser)',
    '',
    'Refuses any --headless flag. Headed Chrome only.',
  ].join('\n');
}

function parseArgs(argv) {
  const o = {
    wardServer: null, bodyTime: null, speechTime: null, yawDeg: 0,
    warmDraws: 6, frame: null, pose: null, label: null, outDir: null,
    raster: '1792x1792', viewsJson: null, chromePath: null, cdpPort: 0,
    driver: path.join(HERE, 'quality-driver.js'),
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
    else if (a === '--frame') o.frame = Number(argv[++i]);
    else if (a === '--pose') o.pose = argv[++i] ?? null;
    else if (a === '--label') o.label = argv[++i] ?? null;
    else if (a === '--out-dir') o.outDir = argv[++i] ?? null;
    else if (a === '--raster') o.raster = argv[++i] ?? null;
    else if (a === '--views-json') o.viewsJson = argv[++i] ?? null;
    else if (a === '--chrome-path') o.chromePath = argv[++i] ?? null;
    else if (a === '--cdp-port') o.cdpPort = Number(argv[++i]);
    else if (a === '--driver') o.driver = argv[++i] ?? null;
    else if (/^--headless/.test(a)) throw Error('BLOCKER quality-shot: headless flags refused (mask GPU/AA support)');
    else throw Error(`unknown arg ${a}`);
  }
  return o;
}

function validateArgs(o) {
  if (!o.wardServer || !fs.existsSync(o.wardServer)) {
    throw Error('missing/invalid --ward-server PATH (staged ward-server.mjs)');
  }
  if (!fs.existsSync(o.driver)) throw Error(`quality driver not found: ${o.driver}`);
  if (!Number.isFinite(o.bodyTime) || o.bodyTime < 0) throw Error('--body-time must be finite >= 0');
  if (!Number.isFinite(o.speechTime) || o.speechTime < 0) throw Error('--speech-time must be finite >= 0');
  if (!Number.isFinite(o.yawDeg) || Math.abs(o.yawDeg) > 15) throw Error('--yaw-deg must be finite -15..15');
  if (!Number.isInteger(o.warmDraws) || o.warmDraws < 2 || o.warmDraws > 64) {
    throw Error('--warm-draws must be integer 2..64');
  }
  if (!Number.isInteger(o.frame) || o.frame < 1 || o.frame > 0xffffffff || o.frame === 4000000001) {
    throw Error('--frame must be uint32 >= 1 and != 4000000001 (resync frame)');
  }
  if (!o.pose || /[^A-Za-z0-9_-]/.test(o.pose)) throw Error('--pose must be [A-Za-z0-9_-]+');
  if (!o.label || /[^A-Za-z0-9_.-]/.test(o.label)) throw Error('--label must be [A-Za-z0-9_.-]+');
  if (!o.outDir) throw Error('missing --out-dir DIR');
  if (o.raster !== '1792x1792') throw Error(`unsupported --raster ${JSON.stringify(o.raster)} (quality arm is fixed 1792x1792)`);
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
    const tm = setTimeout(() => reject(new Error(`${method} timeout`)), 30000);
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
  if (/--headless/.test(process.argv.join(' '))) throw Error('BLOCKER quality-shot: headless flags refused');
  const checked = validateArgs(args);
  const chromePath = resolveChrome(args.chromePath);
  if (args.preflight) {
    if (!fs.existsSync(chromePath)) throw Error(`BLOCKER quality-shot: Chrome binary not found at ${chromePath}`);
    const driverSrc = fs.readFileSync(args.driver, 'utf8');
    for (const anchor of ['__wardQuality', 'setPreviewTime', 'toDataURL', 'warmDraws', 'RESYNC_FRAME']) {
      if (!driverSrc.includes(anchor)) throw Error(`driver anchor drift: ${anchor}`);
    }
    console.log(JSON.stringify({ preflight: 'ok', raster: args.raster, chromePath }));
    return;
  }
  if (!fs.existsSync(chromePath)) throw Error(`BLOCKER quality-shot: Chrome binary not found at ${chromePath}`);

  const { startWardServer } = await import(pathToFileURL(args.wardServer).href);
  const ward = await startWardServer({ raster: args.raster });
  const wardUrl = `${ward.url}?raster=${encodeURIComponent(args.raster)}`;

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ward-quality-'));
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
      if (chromeGone) throw Error('BLOCKER quality-shot: Chrome exited before ward tab appeared');
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!tab) throw Error('BLOCKER quality-shot: ward tab never appeared on CDP (headed Chrome required)');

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
      if (!facade) throw Error('BLOCKER quality-shot: Ward document never reached its render facade');

      await cdpCall(ws, 1, 'Runtime.evaluate', {
        expression: driverSrc, returnByValue: true, awaitPromise: false,
      });
      const shootExpr = `(window.__wardQuality ? window.__wardQuality.shoot(${JSON.stringify({
        bodyTime: args.bodyTime, speechTime: args.speechTime, yawDeg: args.yawDeg,
        warmDraws: args.warmDraws, frame: args.frame, views: checked.views,
      })}) : Promise.resolve({ok:false,reason:'no-driver'}))`;
      const kick = await cdpCall(ws, 2, 'Runtime.evaluate', {
        expression: shootExpr, returnByValue: true, awaitPromise: true,
      });
      const val = kick?.result?.value;
      if (kick?.exceptionDetails || !val || val.ok !== true) {
        throw Error(`BLOCKER quality-shot: static capture failed: ${JSON.stringify(kick?.exceptionDetails || (val && val.reason) || val)}`);
      }
      const meta = val.meta;

      // Chunked PNG pull (keeps any single CDP message small).
      const lenRes = await cdpCall(ws, 5, 'Runtime.evaluate', {
        expression: 'window.__wardQuality.pngLen()', returnByValue: true, awaitPromise: true,
      });
      const total = lenRes?.result?.value | 0;
      if (!(total > 0)) throw Error('BLOCKER quality-shot: empty PNG');
      const STEP = 4 * 1024 * 1024;
      let dataUrl = '';
      for (let i = 0; i < total; i += STEP) {
        const part = await cdpCall(ws, 6, 'Runtime.evaluate', {
          expression: `window.__wardQuality.chunk(${i}, ${Math.min(STEP, total - i)})`,
          returnByValue: true, awaitPromise: true,
        });
        if (typeof part?.result?.value !== 'string') throw Error(`BLOCKER quality-shot: chunk ${i} missing`);
        dataUrl += part.result.value;
      }
      if (dataUrl.length !== total) throw Error('BLOCKER quality-shot: PNG chunk length mismatch');
      const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
      if (!m) throw Error('BLOCKER quality-shot: PNG data URL shape drift');
      const pngBytes = Buffer.from(m[1], 'base64');

      fs.mkdirSync(args.outDir, { recursive: true });
      const base = path.join(args.outDir, `${args.label}.${args.pose}`);
      fs.writeFileSync(`${base}.png`, pngBytes);
      const record = {
        scope: 'ward-static-quality-shot',
        label: args.label, pose: args.pose,
        raster: args.raster, wardUrl: '(redacted loopback)',
        params: {
          bodyTime: args.bodyTime, speechTime: args.speechTime, yawDeg: args.yawDeg,
          warmDraws: args.warmDraws, frame: args.frame,
          explicitViews: !!checked.views,
          viewsSha256: checked.views
            ? (await import('node:crypto')).createHash('sha256').update(JSON.stringify(checked.views)).digest('hex')
            : null,
        },
        meta,
        png: { bytes: pngBytes.length, path: path.basename(`${base}.png`) },
      };
      fs.writeFileSync(`${base}.json`, JSON.stringify(record, null, 1) + '\n');
      try { ws.close(); } catch {}
      console.log(JSON.stringify({ scope: 'ward-static-quality-shot', ok: true,
        file: `${base}.png`, bytes: pngBytes.length, canvas: meta.canvas,
        actualSamples: meta.actualSamples, fourActor: meta.fourActor }));
    } finally {
      try { ws.close(); } catch {}
    }
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(`quality-shot: FATAL ${e && e.message ? e.message : e}`); process.exit(1); });
