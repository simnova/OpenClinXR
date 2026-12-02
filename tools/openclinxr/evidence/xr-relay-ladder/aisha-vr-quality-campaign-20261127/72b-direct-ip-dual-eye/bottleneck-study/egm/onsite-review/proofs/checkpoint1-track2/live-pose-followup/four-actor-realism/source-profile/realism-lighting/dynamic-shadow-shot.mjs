// dynamic-shadow-shot.mjs — one-shot two-phase motion capture via CDP (realism-lighting/).
// Control plane ONLY for capture: headed system Chrome (ANGLE Metal) renders
// the staged Ward, dynamic-shadow-driver.js performs resync + W warm draws at
// the initial onset T0, captures PNG_initial, then ONE motion draw at the final
// onset T1 and captures PNG_motion in the same task. This process pulls both
// PNGs in chunks and writes files. No pacing loop, no VideoEncoder, no per-frame
// readback beyond the two phase captures, no perf claims.
//
//   node dynamic-shadow-shot.mjs --ward-server PATH --body-time-0 1.9 --speech-time-0 1.1 \
//     --body-time-1 2.3 --speech-time-1 1.1 --yaw-deg 0 --warm-draws 7 \
//     --frame-0 1001 --frame-1 1002 --pose m --label base \
//     --out-dir runs-dynamic/ [--raster 1792x1792] [--views-json PATH]
//     [--chrome-path P] [--cdp-port N] [--driver PATH]
//
// Exit 0 writes <out-dir>/<label>.<pose>.initial.png + .json and
// <out-dir>/<label>.<pose>.motion.png + .json. Refuses --headless.
// Worker runs --help / --preflight / node --check only; coordinator owns runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function usage() {
  return [
    'dynamic-shadow-shot.mjs: one-shot two-phase motion Ward capture (control plane)',
    '',
    '  node dynamic-shadow-shot.mjs --ward-server PATH --body-time-0 S --speech-time-0 S',
    '      --body-time-1 S --speech-time-1 S --yaw-deg D --warm-draws N',
    '      --frame-0 F --frame-1 F --pose NAME --label ARM',
    '      --out-dir DIR [--raster 1792x1792] [--views-json PATH]',
    '      [--chrome-path P] [--cdp-port N] [--driver PATH]',
    '',
    '  --ward-server PATH  staged ward-server.mjs (serves the variant ward.mjs)',
    '  --body-time-0 S     initial-onset sealed body seconds, finite >= 0',
    '  --speech-time-0 S   initial-onset sealed speech seconds, finite >= 0',
    '  --body-time-1 S     final-onset sealed body seconds, finite >= 0',
    '  --speech-time-1 S   final-onset sealed speech seconds, finite >= 0',
    '  --yaw-deg D         fixed local-Y capture yaw (default 0)',
    '  --warm-draws N      initial-onset warm draws, ODD integer 3..63 (default 7)',
    '  --frame-0 F         fixed initial shot frame uint32 (same across A/B arms)',
    '  --frame-1 F         fixed motion shot frame uint32 (same across A/B arms, != frame-0)',
    '  --pose NAME         pose id string (file naming + metadata)',
    '  --label ARM         arm label string (file naming)',
    '  --out-dir DIR       output dir (created)',
    '  --raster R          1792x1792 (default; fixed 4x target geometry)',
    '  --views-json PATH   optional explicit per-eye {left,right} matrices',
    '  --chrome-path P     system Chrome (default $CHROME_PATH or /Applications/...)',
    '  --cdp-port N        loopback CDP port, 0 = ephemeral (default 0)',
    '  --driver PATH       dynamic-shadow-driver.js path (default ./dynamic-shadow-driver.js)',
    '  --preflight         arg/file/chrome checks only (no server/browser/GPU)',
    '  --help              this text (CPU-only, no browser)',
    '',
    'Refuses any --headless flag. Headed Chrome only.',
  ].join('\n');
}

function parseArgs(argv) {
  const o = {
    wardServer: null, bodyTime0: null, speechTime0: null, bodyTime1: null, speechTime1: null,
    yawDeg: 0, warmDraws: 7, frame0: null, frame1: null, pose: null, label: null, outDir: null,
    raster: '1792x1792', viewsJson: null, chromePath: null, cdpPort: 0,
    driver: path.join(HERE, 'dynamic-shadow-driver.js'),
    preflight: false, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--preflight') o.preflight = true;
    else if (a === '--ward-server') o.wardServer = argv[++i] ?? null;
    else if (a === '--body-time-0') o.bodyTime0 = Number(argv[++i]);
    else if (a === '--speech-time-0') o.speechTime0 = Number(argv[++i]);
    else if (a === '--body-time-1') o.bodyTime1 = Number(argv[++i]);
    else if (a === '--speech-time-1') o.speechTime1 = Number(argv[++i]);
    else if (a === '--yaw-deg') o.yawDeg = Number(argv[++i]);
    else if (a === '--warm-draws') o.warmDraws = Number(argv[++i]);
    else if (a === '--frame-0') o.frame0 = Number(argv[++i]);
    else if (a === '--frame-1') o.frame1 = Number(argv[++i]);
    else if (a === '--pose') o.pose = argv[++i] ?? null;
    else if (a === '--label') o.label = argv[++i] ?? null;
    else if (a === '--out-dir') o.outDir = argv[++i] ?? null;
    else if (a === '--raster') o.raster = argv[++i] ?? null;
    else if (a === '--views-json') o.viewsJson = argv[++i] ?? null;
    else if (a === '--chrome-path') o.chromePath = argv[++i] ?? null;
    else if (a === '--cdp-port') o.cdpPort = Number(argv[++i]);
    else if (a === '--driver') o.driver = argv[++i] ?? null;
    else if (/^--headless/.test(a)) throw Error('BLOCKER dynamic-shadow-shot: headless flags refused (mask GPU/AA support)');
    else throw Error(`unknown arg ${a}`);
  }
  return o;
}

const RESYNC_FRAME = 4000000033;

function validateArgs(o) {
  if (!o.wardServer || !fs.existsSync(o.wardServer)) {
    throw Error('missing/invalid --ward-server PATH (staged ward-server.mjs)');
  }
  if (!fs.existsSync(o.driver)) throw Error(`dynamic driver not found: ${o.driver}`);
  for (const [k, v] of [['--body-time-0', o.bodyTime0], ['--speech-time-0', o.speechTime0], ['--body-time-1', o.bodyTime1], ['--speech-time-1', o.speechTime1]]) {
    if (!Number.isFinite(v) || v < 0) throw Error(`${k} must be finite >= 0`);
  }
  if (o.bodyTime0 === o.bodyTime1 && o.speechTime0 === o.speechTime1) {
    throw Error('motion step must move: (body-time-1,speech-time-1) != (body-time-0,speech-time-0)');
  }
  if (!Number.isFinite(o.yawDeg) || Math.abs(o.yawDeg) > 15) throw Error('--yaw-deg must be finite -15..15');
  if (!Number.isInteger(o.warmDraws) || o.warmDraws < 3 || o.warmDraws > 63 || (o.warmDraws % 2) !== 1) {
    throw Error('--warm-draws must be an ODD integer 3..63 (parity control)');
  }
  for (const [k, v] of [['--frame-0', o.frame0], ['--frame-1', o.frame1]]) {
    if (!Number.isInteger(v) || v < 1 || v > 0xffffffff || v === RESYNC_FRAME) {
      throw Error(`${k} must be uint32 >= 1 and != resync frame ${RESYNC_FRAME}`);
    }
  }
  if (o.frame0 === o.frame1) throw Error('--frame-0 and --frame-1 must differ (one fixed frame per phase)');
  if (!o.pose || /[^A-Za-z0-9_-]/.test(o.pose)) throw Error('--pose must be [A-Za-z0-9_-]+');
  if (!o.label || /[^A-Za-z0-9_.-]/.test(o.label)) throw Error('--label must be [A-Za-z0-9_.-]+');
  if (!o.outDir) throw Error('missing --out-dir DIR');
  if (o.raster !== '1792x1792') throw Error(`unsupported --raster ${JSON.stringify(o.raster)} (dynamic arm is fixed 1792x1792)`);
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
    const tm = setTimeout(() => reject(new Error(`${method} id=${id} timeout`)), 30000);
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

async function pullPng(ws, idBase, which, total) {
  const STEP = 4 * 1024 * 1024;
  let dataUrl = '';
  for (let i = 0; i < total; i += STEP) {
    const part = await cdpCall(ws, idBase, 'Runtime.evaluate', {
      expression: `window.__wardDynamic.chunk(${JSON.stringify(which)}, ${i}, ${Math.min(STEP, total - i)})`,
      returnByValue: true, awaitPromise: true,
    });
    if (typeof part?.result?.value !== 'string') throw Error(`BLOCKER dynamic-shadow-shot: ${which} chunk ${i} missing`);
    dataUrl += part.result.value;
  }
  if (dataUrl.length !== total) throw Error('BLOCKER dynamic-shadow-shot: PNG chunk length mismatch');
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw Error('BLOCKER dynamic-shadow-shot: PNG data URL shape drift');
  return Buffer.from(m[1], 'base64');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(usage()); return; }
  if (/--headless/.test(process.argv.join(' '))) throw Error('BLOCKER dynamic-shadow-shot: headless flags refused');
  const checked = validateArgs(args);
  const chromePath = resolveChrome(args.chromePath);
  if (args.preflight) {
    if (!fs.existsSync(chromePath)) throw Error(`BLOCKER dynamic-shadow-shot: Chrome binary not found at ${chromePath}`);
    const driverSrc = fs.readFileSync(args.driver, 'utf8');
    for (const anchor of ['__wardDynamic', 'setPreviewTime', 'toDataURL', 'warmDraws', 'RESYNC_FRAME']) {
      if (!driverSrc.includes(anchor)) throw Error(`driver anchor drift: ${anchor}`);
    }
    console.log(JSON.stringify({ preflight: 'ok', raster: args.raster, chromePath }));
    return;
  }
  if (!fs.existsSync(chromePath)) throw Error(`BLOCKER dynamic-shadow-shot: Chrome binary not found at ${chromePath}`);

  const { startWardServer } = await import(pathToFileURL(args.wardServer).href);
  const ward = await startWardServer({ raster: args.raster });
  const wardUrl = `${ward.url}?raster=${encodeURIComponent(args.raster)}`;

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ward-dynamic-'));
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
      if (chromeGone) throw Error('BLOCKER dynamic-shadow-shot: Chrome exited before ward tab appeared');
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!tab) throw Error('BLOCKER dynamic-shadow-shot: ward tab never appeared on CDP (headed Chrome required)');

    const driverSrc = fs.readFileSync(args.driver, 'utf8');
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
      ws.addEventListener('open', () => { clearTimeout(tm); resolve(); }, { once: true });
      ws.addEventListener('error', (e) => { clearTimeout(tm); reject(e); }, { once: true });
    });
    try {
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
      if (!facade) throw Error('BLOCKER dynamic-shadow-shot: Ward document never reached its render facade');

      await cdpCall(ws, 1, 'Runtime.evaluate', {
        expression: driverSrc, returnByValue: true, awaitPromise: false,
      });
      const shootExpr = `(window.__wardDynamic ? window.__wardDynamic.shoot(${JSON.stringify({
        bodyTime0: args.bodyTime0, speechTime0: args.speechTime0,
        bodyTime1: args.bodyTime1, speechTime1: args.speechTime1,
        yawDeg: args.yawDeg, warmDraws: args.warmDraws,
        frame0: args.frame0, frame1: args.frame1, views: checked.views,
      })}) : Promise.resolve({ok:false,reason:'no-driver'}))`;
      const kick = await cdpCall(ws, 2, 'Runtime.evaluate', {
        expression: shootExpr, returnByValue: true, awaitPromise: true,
      });
      const val = kick?.result?.value;
      if (kick?.exceptionDetails || !val || val.ok !== true) {
        throw Error(`BLOCKER dynamic-shadow-shot: two-phase capture failed: ${JSON.stringify(kick?.exceptionDetails || (val && val.reason) || val)}`);
      }
      const meta = val.meta, ledger = val.ledger;

      const lenRes0 = await cdpCall(ws, 5, 'Runtime.evaluate', {
        expression: 'window.__wardDynamic.pngLen("initial")', returnByValue: true, awaitPromise: true,
      });
      const lenRes1 = await cdpCall(ws, 7, 'Runtime.evaluate', {
        expression: 'window.__wardDynamic.pngLen("motion")', returnByValue: true, awaitPromise: true,
      });
      const total0 = lenRes0?.result?.value | 0, total1 = lenRes1?.result?.value | 0;
      if (!(total0 > 0) || !(total1 > 0)) throw Error('BLOCKER dynamic-shadow-shot: empty PNG');
      const png0 = await pullPng(ws, 6, 'initial', total0);
      const png1 = await pullPng(ws, 8, 'motion', total1);

      fs.mkdirSync(args.outDir, { recursive: true });
      const base = path.join(args.outDir, `${args.label}.${args.pose}`);
      fs.writeFileSync(`${base}.initial.png`, png0);
      fs.writeFileSync(`${base}.motion.png`, png1);
      const record = {
        scope: 'ward-dynamic-shadow-shot',
        label: args.label, pose: args.pose,
        raster: args.raster, wardUrl: '(redacted loopback)',
        params: {
          bodyTime0: args.bodyTime0, speechTime0: args.speechTime0,
          bodyTime1: args.bodyTime1, speechTime1: args.speechTime1,
          yawDeg: args.yawDeg, warmDraws: args.warmDraws,
          frame0: args.frame0, frame1: args.frame1,
          explicitViews: !!checked.views,
          viewsSha256: checked.views
            ? (await import('node:crypto')).createHash('sha256').update(JSON.stringify(checked.views)).digest('hex')
            : null,
        },
        meta, ledger,
        png: {
          initial: { bytes: png0.length, path: path.basename(`${base}.initial.png`) },
          motion: { bytes: png1.length, path: path.basename(`${base}.motion.png`) },
        },
      };
      fs.writeFileSync(`${base}.json`, JSON.stringify(record, null, 1) + '\n');
      try { ws.close(); } catch {}
      console.log(JSON.stringify({ scope: 'ward-dynamic-shadow-shot', ok: true,
        files: [`${base}.initial.png`, `${base}.motion.png`],
        canvas: meta.canvas, actualSamples: meta.actualSamples, shadow: meta.shadow }));
    } finally {
      try { ws.close(); } catch {}
    }
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(`dynamic-shadow-shot: FATAL ${e && e.message ? e.message : e}`); process.exit(1); });
