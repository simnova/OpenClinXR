// encode-isolation.mjs — control plane for the Mac-only A/B encode isolation.
// Coordinator-owned headed runs; worker runs --help / --preflight / node --check
// and prove-isolation-config.mjs only (CPU, no server/browser/GPU).
//
//   node encode-isolation.mjs --ward-server PATH --arm live|cached --rate 90 \
//     --bitrate-mbps 12 --yaw-deg 0 --max-sec 20 --cache-frames 4 \
//     --warmup-pairs 90 --out-dir DIR [--png-out PATH] [--jsonl PATH] \
//     [--chrome-path P] [--cdp-port N] [--driver PATH] \
//     [--matched-sequence] [--seq-frames 16|32] [--park-slot N]
//
// Flow: startWardServer({raster 1792x1792}) -> headed system Chrome (ANGLE Metal)
// -> ward tab -> CDP inject driver -> start({arm,...}) -> 1Hz watchdog until
// max-sec -> stop -> summary JSON (+ optional single final PNG, single
// toDataURL, never per-frame). Refuses --headless and refuses device runs
// unless Q72_ENCISO_ALLOW_DEVICE=1 (worker CPU-only gate).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function usage() {
  return [
    'encode-isolation.mjs: Mac-only A/B encode-residence isolation (control plane)',
    '',
    '  node encode-isolation.mjs --ward-server PATH --arm live|cached --rate 90',
    '      --bitrate-mbps 12 --yaw-deg 0 --max-sec 20 --cache-frames 4',
    '      --warmup-pairs 90 --out-dir DIR [--png-out PATH] [--jsonl PATH]',
    '      [--chrome-path P] [--cdp-port N] [--driver PATH]',
    '',
    '  --ward-server PATH  staged ward-server.mjs (four-actor 4x 2048/s2 lane)',
    '  --arm live|cached   live = real render per tick; cached = K retained',
    '                      bitmaps, zero render() in the measurement window',
    '  --rate N            must be 90 (matched A/B pacing)',
    '  --bitrate-mbps N    per-eye HEVC bitrate (default 12)',
    '  --yaw-deg D         fixed local-Y capture yaw, -15..15 (default 0)',
    '  --max-sec N         run window seconds, 1..120 (default 20)',
    '  --cache-frames K    cached arm retained frames, 1..16 (default 4;',
    '                      matched-sequence pins K=4)',
    '  --warmup-pairs N    admitted pairs excluded from stats, 0..900 (default 90)',
    '  --matched-sequence  deterministic variant: same 16|32 schedule both arms',
    '  --seq-frames N      matched schedule length 16|32 (default 16)',
    '  --park-slot N       matched control slot parked pre-PNG, 0..31 (default 0)',
    '  --out-dir DIR       output dir (summary.json written here)',
    '  --png-out PATH      optional single final PNG witness (default: none)',
    '  --jsonl PATH        optional JSONL event log (ticks + summary)',
    '  --chrome-path P     system Chrome (default $CHROME_PATH or /Applications/...)',
    '  --cdp-port N        loopback CDP port, 0 = ephemeral (default 0)',
    '  --driver PATH       driver path (default ./encode-isolation-driver.js)',
    '  --preflight         arg/file checks only (no server/browser/GPU)',
    '  --help              this text (CPU-only, no browser)',
    '',
    'Refuses any --headless flag. Headed Chrome only.',
    'Device runs require Q72_ENCISO_ALLOW_DEVICE=1 in the environment.',
  ].join('\n');
}

function parseArgs(argv) {
  const o = {
    wardServer: null, arm: null, rate: 90, bitrateMbps: 12, yawDeg: 0,
    maxSec: 20, cacheFrames: 4, warmupPairs: 90, outDir: null, pngOut: null,
    jsonl: null, chromePath: null, cdpPort: 0, matchedSequence: false,
    seqFrames: 16, parkSlot: 0,
    driver: path.join(HERE, 'encode-isolation-driver.js'),
    preflight: false, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--preflight') o.preflight = true;
    else if (a === '--ward-server') o.wardServer = argv[++i] ?? null;
    else if (a === '--arm') o.arm = argv[++i] ?? null;
    else if (a === '--rate') o.rate = Number(argv[++i]);
    else if (a === '--bitrate-mbps') o.bitrateMbps = Number(argv[++i]);
    else if (a === '--yaw-deg') o.yawDeg = Number(argv[++i]);
    else if (a === '--max-sec') o.maxSec = Number(argv[++i]);
    else if (a === '--cache-frames') o.cacheFrames = Number(argv[++i]);
    else if (a === '--warmup-pairs') o.warmupPairs = Number(argv[++i]);
    else if (a === '--out-dir') o.outDir = argv[++i] ?? null;
    else if (a === '--png-out') o.pngOut = argv[++i] ?? null;
    else if (a === '--jsonl') o.jsonl = argv[++i] ?? null;
    else if (a === '--chrome-path') o.chromePath = argv[++i] ?? null;
    else if (a === '--cdp-port') o.cdpPort = Number(argv[++i]);
    else if (a === '--driver') o.driver = argv[++i] ?? null;
    else if (a === '--matched-sequence') o.matchedSequence = true;
    else if (a === '--seq-frames') o.seqFrames = Number(argv[++i]);
    else if (a === '--park-slot') o.parkSlot = Number(argv[++i]);
    else if (/^--headless/.test(a)) throw Error('BLOCKER encode-isolation: headless flags refused (mask codec/GPU support)');
    else throw Error(`unknown arg ${a}`);
  }
  return o;
}

function validateArgs(o) {
  if (!o.wardServer || !fs.existsSync(o.wardServer)) {
    throw Error('missing/invalid --ward-server PATH (staged ward-server.mjs)');
  }
  if (!fs.existsSync(o.driver)) throw Error(`driver not found: ${o.driver}`);
  if (o.arm !== 'live' && o.arm !== 'cached') throw Error('--arm must be live|cached');
  if (o.rate !== 90) throw Error('--rate must be 90 (matched A/B pacing)');
  if (!Number.isFinite(o.bitrateMbps) || o.bitrateMbps < 1 || o.bitrateMbps > 100) {
    throw Error('--bitrate-mbps must be 1..100');
  }
  if (!Number.isFinite(o.yawDeg) || Math.abs(o.yawDeg) > 15) throw Error('--yaw-deg must be finite -15..15');
  if (!Number.isFinite(o.maxSec) || o.maxSec < 1 || o.maxSec > 120) throw Error('--max-sec must be 1..120');
  if (!Number.isInteger(o.cacheFrames) || o.cacheFrames < 1 || o.cacheFrames > 16) {
    throw Error('--cache-frames must be integer 1..16');
  }
  if (!Number.isInteger(o.warmupPairs) || o.warmupPairs < 0 || o.warmupPairs > 900) {
    throw Error('--warmup-pairs must be integer 0..900');
  }
  if (o.seqFrames !== 16 && o.seqFrames !== 32) {
    throw Error('--seq-frames must be 16|32');
  }
  if (!o.matchedSequence && (o.seqFrames !== 16 || o.parkSlot !== 0)) {
    // Defaults are inert without the flag; explicit seq/park needs the mode.
    if (process.argv.includes('--seq-frames') || process.argv.includes('--park-slot')) {
      throw Error('--seq-frames/--park-slot need --matched-sequence');
    }
  }
  if (o.matchedSequence && o.cacheFrames !== 4) {
    throw Error('--matched-sequence pins --cache-frames 4 (K=poses, VRAM-bounded)');
  }
  if (!Number.isInteger(o.parkSlot) || o.parkSlot < 0 || o.parkSlot > 31) {
    throw Error('--park-slot must be integer 0..31');
  }
  if (!o.outDir) throw Error('missing --out-dir DIR');
  return true;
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
  if (/--headless/.test(process.argv.join(' '))) throw Error('BLOCKER encode-isolation: headless flags refused');
  validateArgs(args);
  const chromePath = resolveChrome(args.chromePath);
  if (args.preflight) {
    if (!fs.existsSync(chromePath)) throw Error(`BLOCKER encode-isolation: Chrome binary not found at ${chromePath}`);
    const src = fs.readFileSync(args.driver, 'utf8');
    const code = src.replace(/\/\/.*$/gm, '');
    for (const anchor of ['__encIso', 'lane72bWard.render', 'prefer-hardware', 'visibleRect',
      'nextDue', 'warmupPairs', 'none-local-only', 'renderCallsMeasurement',
      'parkMatchedSlot', 'MATCHED_POSES', 'matchedPinAndSettle', 'setPreviewTime']) {
      if (!src.includes(anchor)) throw Error(`driver anchor drift: ${anchor}`);
    }
    if (/fetch\s*\(/.test(code)) throw Error('driver must not fetch (no network)');
    if (/buildQ72F|poseSeq|generation/.test(code)) throw Error('driver must not carry relay pose identity');
    console.log(JSON.stringify({ preflight: 'ok', arm: args.arm, rate: args.rate, chromePath }));
    return;
  }
  if (process.env.Q72_ENCISO_ALLOW_DEVICE !== '1') {
    throw Error('BLOCKER encode-isolation: device runs need Q72_ENCISO_ALLOW_DEVICE=1 (worker CPU-only)');
  }
  if (!fs.existsSync(chromePath)) throw Error(`BLOCKER encode-isolation: Chrome binary not found at ${chromePath}`);

  const { startWardServer } = await import(pathToFileURL(args.wardServer).href);
  const ward = await startWardServer({ raster: '1792x1792' });
  const wardUrl = `${ward.url}?raster=${encodeURIComponent('1792x1792')}`;

  fs.mkdirSync(args.outDir, { recursive: true });
  const log = args.jsonl ? fs.createWriteStream(args.jsonl, { flags: 'a' }) : null;
  const emit = (ev) => { if (log) log.write(JSON.stringify({ scope: 'mac-encode-isolation', ...ev }) + '\n'); };
  const t0 = Date.now();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-iso-'));
  let chrome = null;
  const cleanup = async () => {
    try { if (chrome && !chrome.killed) chrome.kill('SIGTERM'); } catch {}
    try { await ward.close(); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    try { if (log) await new Promise((r) => log.end(r)); } catch {}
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
      if (chromeGone) throw Error('BLOCKER encode-isolation: Chrome exited before ward tab appeared');
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!tab) throw Error('BLOCKER encode-isolation: ward tab never appeared on CDP (headed Chrome required)');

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
      if (!facade) throw Error('BLOCKER encode-isolation: Ward document never reached its render facade');

      await cdpCall(ws, 1, 'Runtime.evaluate', { expression: driverSrc, returnByValue: true, awaitPromise: false });
      const startExpr = `(window.__encIso ? window.__encIso.start(${JSON.stringify({
        arm: args.arm, rate: args.rate, bitrateMbps: args.bitrateMbps,
        yawDeg: args.yawDeg, maxSec: args.maxSec, cacheFrames: args.cacheFrames,
        warmupPairs: args.warmupPairs, matchedSequence: args.matchedSequence,
        seqFrames: args.seqFrames,
      })}) : Promise.resolve({ok:false,reason:'no-driver'}))`;
      const kick = await cdpCall(ws, 2, 'Runtime.evaluate', {
        expression: startExpr, returnByValue: true, awaitPromise: true,
      });
      const kval = kick?.result?.value;
      if (kick?.exceptionDetails || !kval || kval.ok !== true) {
        throw Error(`BLOCKER encode-isolation: driver start failed: ${JSON.stringify(kick?.exceptionDetails || (kval && kval.reason) || kval)}`);
      }
      console.error(`encode-isolation: driver started (arm=${args.arm}${args.matchedSequence ? ` matched seq=${args.seqFrames}` : ''})`);
      emit({ ev: 'started', arm: args.arm, matchedSequence: args.matchedSequence, seqFrames: args.seqFrames });

      const endAt = Date.now() + args.maxSec * 1000;
      let last = null, summary = null;
      while (Date.now() < endAt + 30000) {
        await new Promise((r) => setTimeout(r, 1000));
        if (chromeGone) break;
        let value = null;
        try {
          const check = await cdpCall(ws, 3, 'Runtime.evaluate', {
            expression: 'window.__encIso.status()', returnByValue: true, awaitPromise: true,
          });
          value = check?.result?.value || null;
        } catch { break; }
        if (!value) break;
        const sig = [value.admittedPairs, value.failReason, value.running].join('|');
        if (sig !== last) {
          console.error(`encode-isolation: tick arm=${args.arm} admitted=${value.admittedPairs} rendered=${value.rendered} cb=${value.callbacksL}/${value.callbacksR} err=${value.failReason || '-'}`);
          last = sig;
        }
        emit({ ev: 'tick', tMs: Date.now() - t0, admittedPairs: value.admittedPairs, rendered: value.rendered, failReason: value.failReason || null });
        if (value.running === false) break;
        if (Date.now() >= endAt) {
          try {
            await cdpCall(ws, 5, 'Runtime.evaluate', { expression: 'window.__encIso.stop()', returnByValue: true });
          } catch {}
        }
      }
      try {
        const sres = await cdpCall(ws, 6, 'Runtime.evaluate', {
          expression: 'window.__encIso.summary()', returnByValue: true, awaitPromise: true,
        });
        summary = sres?.result?.value || null;
      } catch (e) {
        summary = { scope: 'mac-encode-isolation', arm: args.arm, failReason: 'summary-pull-failed: ' + (e && e.message || e) };
      }
      if (args.pngOut && summary && !summary.failReason) {
        try {
          // Matched-sequence control: park both arms at the SAME slot (after
          // stop, outside the compare rings) before the single final PNG, so
          // the two PNGs are a same-slot control pair. Exactness is recorded
          // (hashes compared offline), never asserted in code.
          if (args.matchedSequence) {
            try {
              await cdpCall(ws, 8, 'Runtime.evaluate', {
                expression: `window.__encIso.parkMatchedSlot(${args.parkSlot | 0})`,
                returnByValue: true, awaitPromise: true,
              });
              summary.parkSlot = args.parkSlot | 0;
            } catch (e) {
              summary.parkSlot = null;
              summary.pngNote = 'parkMatchedSlot failed: ' + (e && e.message || e);
            }
          }
          const pres = await cdpCall(ws, 7, 'Runtime.evaluate', {
            expression: 'window.__encIso.captureFinalPng()', returnByValue: true, awaitPromise: true,
          });
          const url = pres?.result?.value;
          const m = typeof url === 'string' && /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(url);
          if (m) {
            fs.writeFileSync(args.pngOut, Buffer.from(m[1], 'base64'));
            summary.pngOut = args.pngOut;
          } else {
            summary.pngOut = null;
            summary.pngNote = 'final PNG pull failed (shape drift)';
          }
        } catch (e) {
          summary.pngOut = null;
          summary.pngNote = 'final PNG pull failed: ' + (e && e.message || e);
        }
      }
      summary = Object.assign({}, summary, {
        scope: 'mac-encode-isolation', arm: args.arm, driver: '(in-page)',
        raster: '1792x1792', elapsedMs: Date.now() - t0,
        valid: !!(summary && summary.readyOk && !summary.failReason),
      });
      fs.writeFileSync(path.join(args.outDir, `summary-${args.arm}.json`), JSON.stringify(summary, null, 1) + '\n');
      emit({ ev: 'summary', ...summary });
      console.log(JSON.stringify({
        scope: summary.scope, arm: summary.arm, valid: summary.valid,
        admitted: summary.counts?.admittedPairs ?? null,
        admittedPostWarmup: summary.counts?.admittedPostWarmup ?? null,
        failReason: summary.failReason || null,
      }));
      try { ws.close(); } catch {}
    } finally {
      try { ws.close(); } catch {}
    }
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(`encode-isolation: FATAL ${e && e.message ? e.message : e}`); process.exit(1); });
