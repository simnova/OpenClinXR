// prove-reject-stop.mjs — CPU-only rejection/stop proof for sender-poll-overlap.
// No device/browser/GPU/network/live. Uses the ACTUAL generated overlap
// driver (via apply-sender-poll-overlap.mjs --mode overlap on the pinned
// stock driver) evaluated in a Node vm sandbox with stubbed browser
// facades (window/document/VideoEncoder/VideoFrame/lane72bWard) and a
// programmable fake fetch. Proves what prove-order.mjs does not:
//   1. a REJECTED pre-issued GET recovers as stock (pollErrors+1, exact
//      fallback re-poll with identical args, sender keeps running)
//   2. a JOINED 204 recovers as stock (pollEmpty+1, sender keeps running)
//   3. stop() with a pending pre-issue aborts the slot cleanly (no stale
//      task, no unhandled rejection, loop exits)
//   4. a JOINED 410 ends the loop exactly as stock (break, no crash)
// Usage: node prove-reject-stop.mjs --driver-in DRIVER.js --applier APPLY.mjs [--json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const DRIVER_IN = get('--driver-in');
const APPLIER = get('--applier');
if (!DRIVER_IN || !APPLIER) {
  console.error('usage: node prove-reject-stop.mjs --driver-in DRIVER.js --applier APPLY.mjs [--json]');
  process.exit(2);
}

const results = {};
let pass = true;
const check = (name, cond, detail) => {
  results[name] = { pass: !!cond, detail: detail ?? null };
  if (!cond) pass = false;
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'poll-overlap-reject-'));
const GEN = path.join(TMP, 'overlap-driver.js');
{
  const r = spawnSync(process.execPath, [APPLIER, '--mode', 'overlap', '--in', DRIVER_IN, '--out', GEN], { encoding: 'utf8' });
  check('gen.applier-rc', r.status === 0, (r.stderr || '').slice(0, 300));
  if (r.status !== 0) {
    console.log(JSON.stringify({ scope: 'sender-poll-overlap-reject-stop-proof', pass: false, results }, null, 1));
    process.exit(1);
  }
}
const genSrc = fs.readFileSync(GEN, 'utf8');
check('gen.flag-x3', genSrc.split('SENDER-POLL-OVERLAP-V1').length - 1 === 3, null);
check('gen.no-stray-tuple-vars', !/pollNextT0|pollNextCtl|pollNextAfter|pollNextSettled/.test(genSrc), null);
check('gen.no-outside-await', !/await pollNext;/.test(genSrc), null);
check('gen.in-try-consume', genSrc.includes('if (pollNext) { __pollSlot = pollNext; pollNext = null; }'), null);
check('gen.stop-release', genSrc.includes('if (!state.running) { try { abortPollNext();'), null);

const unhandled = [];
process.on('unhandledRejection', (e) => { unhandled.push(String((e && e.message) || e)); });

function pose(seq) {
  const m = () => Array.from({ length: 16 }, () => 0);
  return { seq, sample_ms: seq * 11.1, generation: 'g-test', yaw_deg: null, flags: 0, lcw: m(), lp: m(), rcw: m(), rp: m() };
}
function okPose(seq) {
  return { status: 200, ok: true, json: async () => pose(seq) };
}

function loadDriver(fetchImpl) {
  const win = {};
  const m = genSrc.match(/EXPECTED_ACTOR_SHA256\s*=\s*'([0-9a-f]+)'/);
  const actorSha256 = (m && m[1]) || 'missing-pin';
  const ctx = {
    window: win,
    document: { getElementById: () => ({ width: 3584, height: 1792 }) },
    fetch: fetchImpl,
    performance, setTimeout, clearTimeout, AbortController, URL, queueMicrotask, console,
    VideoEncoder: class {
      constructor(o) { this.o = o; }
      configure() {}
      close() {}
      get encodeQueueSize() { return 0; }
      encode() {}
      static async isConfigSupported() { return { supported: true }; }
    },
    VideoFrame: class {
      constructor(a, b) { this.timestamp = (b && b.timestamp) || 0; }
      close() {}
    },
  };
  vm.createContext(ctx);
  vm.runInContext(genSrc, ctx, { filename: 'overlap-driver.js' });
  win.lane72bWard = {
    ready: Promise.resolve({
      eye: [1792, 1792], geometry: null, raster: '1792x1792',
      sealed: { actorSha256, sourceAA: { actualSamples: 4 } },
      route: null,
    }),
    render: ({ frame }) => ({ frame }),
  };
  return win.__wardEncoded;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Fake-gateway latency: one macrotask yield per GET so the sender loop can never
// hot-spin microtasks and starve timers (the real long-poll gateway always
// takes real time). Keeps each test to hundreds of turns, not millions.
const tick = () => new Promise((r) => setTimeout(r, 0));
async function startAndSettle(drv) {
  const r = await drv.start('http://127.0.0.1:9', {
    rate: 90, poseDriven: true, longPoll: true, bitrateMbps: 12,
    yawCycle: [], yawPeriodSec: 5, pairPath: 'pair', maxSec: 30, pollOverlap: true,
  });
  if (!r || r.ok !== true) throw new Error('driver start refused: ' + JSON.stringify(r));
  await sleep(120);
}

// ---- Test A: rejected pre-issue recovers as stock ----
{
  const queries = [];
  let n = 0, seq = 0;
  const fetchImpl = async (url, o = {}) => {
    if (String(url).endsWith('/ready')) return { status: 200, ok: true };
    if (o && o.method === 'POST') return { status: 200, ok: true };
    await tick();
    n++;
    queries.push(String(url));
    if (n === 2) throw new Error('simulated gateway reset');
    seq++;
    return okPose(seq);
  };
  const drv = loadDriver(fetchImpl);
  await startAndSettle(drv);
  await sleep(700);
  const s = drv.status();
  drv.stop();
  await sleep(250);
  const s2 = drv.status();
  check('reject.keeps-running', s.running === true, `running=${s.running}`);
  check('reject.stock-error-counted', s.pollErrors >= 1, `pollErrors=${s.pollErrors}`);
  check('reject.fallback-polls-continue', s.polls >= 4, `polls=${s.polls}`);
  const after1 = queries.filter((q) => q.endsWith('/pose?after=1')).length;
  check('reject.exact-fallback-reissue', after1 >= 2, `after=1 calls=${after1}`);
  check('reject.kicks-happened', s.overlapKicks >= 1, `kicks=${s.overlapKicks}`);
  check('reject.no-fail', !s.failReason, `failReason=${s.failReason}`);
  check('reject.loop-exits-on-stop', s2.running === false, `running=${s2.running}`);
}

// ---- Test B: joined 204 recovers as stock ----
{
  let n = 0, seq = 0;
  const fetchImpl = async (url, o = {}) => {
    if (String(url).endsWith('/ready')) return { status: 200, ok: true };
    if (o && o.method === 'POST') return { status: 200, ok: true };
    await tick();
    n++;
    if (n === 2) return { status: 204, ok: false };
    seq++;
    return okPose(seq);
  };
  const drv = loadDriver(fetchImpl);
  await startAndSettle(drv);
  await sleep(700);
  const s = drv.status();
  drv.stop();
  await sleep(200);
  check('empty204.keeps-running', s.running === true, `running=${s.running}`);
  check('empty204.counted', s.pollEmpty >= 1, `pollEmpty=${s.pollEmpty}`);
  check('empty204.polls-continue', s.polls >= 3, `polls=${s.polls}`);
  check('empty204.no-poll-errors', s.pollErrors === 0, `pollErrors=${s.pollErrors}`);
  check('empty204.no-fail', !s.failReason, `failReason=${s.failReason}`);
}

// ---- Test C: stop with a pending pre-issue is clean ----
{
  let n = 0, seq = 0;
  const fetchImpl = async (url, o = {}) => {
    if (String(url).endsWith('/ready')) return Promise.resolve({ status: 200, ok: true });
    if (o && o.method === 'POST') return Promise.resolve({ status: 200, ok: true });
    await tick();
    n++;
    if (n === 2) {
      return new Promise((_, rej) => {
        try { o.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))); }
        catch (e) { rej(e); }
      });
    }
    seq++;
    return Promise.resolve(okPose(seq));
  };
  const drv = loadDriver(fetchImpl);
  await startAndSettle(drv);
  await sleep(400);
  const pre = drv.status();
  drv.stop();
  await sleep(300);
  const post = drv.status();
  const pollsThen = post.polls;
  await sleep(200);
  const post2 = drv.status();
  check('stop.had-pending-kick', pre.overlapKicks >= 1, `kicks=${pre.overlapKicks}`);
  check('stop.running-false', post.running === false, `running=${post.running}`);
  check('stop.loop-exited', post2.polls === pollsThen, `polls=${pollsThen}->${post2.polls}`);
  check('stop.no-fail', !post.failReason, `failReason=${post.failReason}`);
}

// ---- Test D: joined 410 ends the loop exactly as stock ----
{
  let n = 0, seq = 0;
  const fetchImpl = async (url, o = {}) => {
    if (String(url).endsWith('/ready')) return { status: 200, ok: true };
    if (o && o.method === 'POST') return { status: 200, ok: true };
    await tick();
    n++;
    if (n === 2) return { status: 410, ok: false };
    seq++;
    return okPose(seq);
  };
  const drv = loadDriver(fetchImpl);
  await startAndSettle(drv);
  await sleep(500);
  const s = drv.status();
  const p1 = s.polls;
  await sleep(300);
  const s2 = drv.status();
  drv.stop();
  await sleep(100);
  check('gone410.loop-ended-as-stock', s2.polls === p1, `polls=${p1}->${s2.polls}`);
  check('gone410.no-fail', !s2.failReason, `failReason=${s2.failReason}`);
  check('gone410.counted-polls', p1 >= 2, `polls=${p1}`);
}

check('unhandled.none', unhandled.length === 0, unhandled.slice(0, 3).join('; '));

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}

const out = { scope: 'sender-poll-overlap-reject-stop-proof', pass, results };
if (process.argv.includes('--json')) console.log(JSON.stringify(out));
else {
  console.log(JSON.stringify(out, null, 1));
  console.log(pass ? 'SENDER-POLL-OVERLAP-REJECT-STOP-PROOF-PASS' : 'SENDER-POLL-OVERLAP-REJECT-STOP-PROOF-FAIL');
}
process.exit(pass ? 0 : 1);
