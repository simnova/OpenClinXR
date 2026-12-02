// prove-sender-overflow.mjs — 8-frame generated-code proof with mocked browser/POST contention.
// Reads the REAL stock driver, baseline copy, overflow copy, and timing-overlay
// copy; asserts baseline byte-parity and anchors; then EXECUTES the generated
// stock vs overflow code (hook injected inside the IIFE closure) with mocked
// performance/fetch timers — no device/browser/GPU/board/git.
// Causality scope: the fixture INJECTS prior POST delays to reproduce the
// mechanism (cap-full + flight-held -> pending-overflow). It does NOT prove the
// real 141ms field event was POST-held; the sender only sees pending-overflow
// and a later callback.
import fs from 'node:fs';
import vm from 'node:vm';

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const STOCK = get('--stock');
const BASELINE = get('--baseline');
const OVERFLOW = get('--overflow');
const TIMED = get('--timed');
const OUT = get('--out');
const CAP_S = get('--cap-s') ?? '0';
if (!STOCK || !BASELINE || !OVERFLOW || !OUT) {
  console.error('usage: --stock F --baseline F --overflow F [--timed F] --out F [--cap-s N]');
  process.exit(2);
}

const out = [];
const log = (s) => { out.push(s); console.log(s); };
const STEP_US = 8333; // 120Hz sustained source
const HOOK_ANCHOR = '  return { start: start, stop: stop, status: status };';
const HOOK_ADD =
  '  try { globalThis.__hook = () => ({ state, pendL, pendR, captures, pendingPairs, pumpPairs, pumpPost, postPair, onChunk, resetBoth, bucketDeferAge: (typeof bucketDeferAge !== "undefined" ? bucketDeferAge : undefined) }); } catch (e) {}\n' +
  '  return { start: start, stop: stop, status: status };';

function loadHooked(file) {
  const src = fs.readFileSync(file, 'utf8');
  if (src.includes('__hook')) throw new Error('input already hook-injected: ' + file);
  if (!src.includes(HOOK_ANCHOR)) throw new Error('hook anchor drift: ' + file);
  const injected = src.replace(HOOK_ANCHOR, HOOK_ADD);
  let nowMs = 0;
  const fetchCalls = [];
  let heldResolve = null;
  let holdFirst = false;
  const sandbox = {
    window: {},
    document: { getElementById: () => null },
    performance: { now: () => nowMs },
    AbortController,
    VideoEncoder: class { configure() {} close() {} encode() {} get encodeQueueSize() { return 0; } },
    VideoFrame: class { close() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: (url, opts) => {
      let seqGuess = 0;
      try {
        const b = opts && opts.body;
        if (b && b.length >= 12) seqGuess = (b[8] | (b[9] << 8) | (b[10] << 16) | (b[11] << 24)) >>> 0;
      } catch (e) {}
      fetchCalls.push({ url, seq: seqGuess });
      if (holdFirst && fetchCalls.length === 1) {
        return new Promise((res) => { heldResolve = res; });
      }
      return Promise.resolve({ status: 200 });
    },
    globalThis: null,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(injected, sandbox, { filename: file });
  const hook = sandbox.__hook();
  return { hook, sandbox, fetchCalls, getNow: () => nowMs, setNow: (v) => { nowMs = v; },
    setHoldFirst: (v) => { holdFirst = v; }, resolveHeld: (v) => { const r = heldResolve; heldResolve = null; if (r) r(v); } };
}

const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const mkChunk = (ts) => ({ timestamp: ts, type: 'delta', byteLength: 8, copyTo: (dst) => { dst.fill(7); } });

async function runBurst(file, label) {
  const h = loadHooked(file);
  h.hook.state.running = true;
  h.hook.state.base = 'http://127.0.0.1';
  h.hook.state.pairPath = 'pair';
  h.setHoldFirst(true);
  let seq = 1;
  const admit = (s) => {
    const ts = s * STEP_US;
    h.hook.captures.set(ts, { seq: s, epoch: h.hook.state.epoch, isKey: false,
      prevL: s - 1, prevR: s - 1, sampleMs: s * 8.333, generation: 'g1', yawDeg: 0,
      synth: false, lcw: new Float32Array(16), lp: new Float32Array(16),
      rcw: new Float32Array(16), rp: new Float32Array(16), encodeStartMs: h.getNow() });
    return ts;
  };
  // 2 warm pairs: first POST held in flight, second pending.
  // Mocked clock is tight (~26ms total span) so the 50ms completed-age
  // budget does not fire during the drain phase; the injected POST hold
  // tests the cap-full+flight-held mechanism (causality scoped), while a
  // separate 80ms case below proves budget enforcement.
  for (let k = 0; k < 2; k++, seq++) {
    const ts = admit(seq);
    h.setNow(h.getNow() + 1);
    h.hook.onChunk(0, mkChunk(ts), {});
    h.hook.onChunk(1, mkChunk(ts), {});
    await flush(4);
  }
  // Burst: 6 more pairs complete while the first POST is held (~12 callbacks).
  const admitEpochs = [];
  for (let k = 0; k < 6; k++, seq++) {
    const ts = admit(seq);
    admitEpochs.push(h.hook.state.epoch);
    h.setNow(h.getNow() + 3);
    h.hook.onChunk(0, mkChunk(ts), {});
    h.setNow(h.getNow() + 1);
    h.hook.onChunk(1, mkChunk(ts), {});
    await flush(2);
  }
  const during = { epoch: h.hook.state.epoch, overflows: h.hook.state.pendingOverflows,
    deferred: h.hook.state.pendingDeferred ?? -1, offered: h.hook.state.offeredPairs,
    pendL: h.hook.pendL.size, pendR: h.hook.pendR.size, caps: h.hook.captures.size,
    pendPairs: h.hook.pendingPairs.length,
    buckets: h.hook.state.deferAgeBuckets ? JSON.stringify(h.hook.state.deferAgeBuckets) : 'n/a' };
  // Resolve held POSTs with 200s; each resolution runs finally -> pumpPairs (overflow) or pumpPost (stock).
  // Dispatch order = fetch-call order (each postPair dispatch issues exactly
  // one fetch with the Q72F poseSeq decoded at body offset 8).
  let guard = 0;
  h.setHoldFirst(false);
  h.resolveHeld({ status: 200 });
  await flush();
  while (guard++ < 60) {
    await flush(3);
    await flush(2);
    if (!h.hook.state.postInFlight && h.hook.pendingPairs.length === 0) break;
    if (guard > 50) break;
  }
  await flush(6);
  const admittedOrder = h.fetchCalls.map((c) => c.seq).filter((s) => s > 0);
  const fin = { epoch: h.hook.state.epoch, admitted: h.hook.state.admittedPairs,
    offered: h.hook.state.offeredPairs, pendingPairs: h.hook.pendingPairs.length,
    inFlight: h.hook.state.postInFlight, caps: h.hook.captures.size,
    L: h.hook.pendL.size, R: h.hook.pendR.size, posts: h.fetchCalls.length,
    lastAdmitted: h.hook.state.lastAdmittedSeq, overflows: h.hook.state.pendingOverflows,
    deferred: h.hook.state.pendingDeferred ?? -1,
    staleDrops: h.hook.state.staleAgeDrops ?? -1 };
  return { during, fin, admittedOrder, admitEpochs };
}

async function runStaleAge(file) {
  const h = loadHooked(file);
  h.hook.state.running = true;
  h.hook.state.base = 'http://127.0.0.1';
  const before = h.fetchCalls.length;
  const ts = 99 * STEP_US;
  h.hook.captures.set(ts, { seq: 99, epoch: h.hook.state.epoch, isKey: false,
    prevL: 0, prevR: 0, sampleMs: 0, generation: 'g1', yawDeg: 0, synth: false,
    lcw: new Float32Array(16), lp: new Float32Array(16),
    rcw: new Float32Array(16), rp: new Float32Array(16), encodeStartMs: h.getNow() - 80 });
  h.hook.state.postInFlight = true;
  h.hook.onChunk(0, mkChunk(ts), {});
  h.hook.onChunk(1, mkChunk(ts), {});
  h.setNow(h.getNow() + 80);
  h.hook.state.postInFlight = false;
  h.hook.pumpPost();
  await flush(8);
  return { fetchDelta: h.fetchCalls.length - before, staleDrops: h.hook.state.staleAgeDrops ?? -1,
    lastError: String(h.hook.state.lastError ?? ''), epoch: h.hook.state.epoch,
    needKey: !!h.hook.state.needKey };
}

async function runStop(file) {
  const h = loadHooked(file);
  h.hook.state.running = true;
  h.hook.state.base = 'http://127.0.0.1';
  h.setHoldFirst(true);
  for (let s = 1; s <= 3; s++) {
    const ts = s * STEP_US;
    h.hook.captures.set(ts, { seq: s, epoch: 1, isKey: false, prevL: 0, prevR: 0,
      sampleMs: 0, generation: 'g1', yawDeg: 0, synth: false,
      lcw: new Float32Array(16), lp: new Float32Array(16),
      rcw: new Float32Array(16), rp: new Float32Array(16), encodeStartMs: h.getNow() });
    h.setNow(h.getNow() + 4);
    h.hook.onChunk(0, mkChunk(ts), {});
    h.hook.onChunk(1, mkChunk(ts), {});
    await flush(3);
  }
  const before = h.fetchCalls.length;
  h.hook.state.running = false;
  h.hook.pumpPost();
  await flush(4);
  return { before, after: h.fetchCalls.length };
}

try {
  const stock = fs.readFileSync(STOCK, 'utf8');
  const baseline = fs.readFileSync(BASELINE, 'utf8');
  const overflow = fs.readFileSync(OVERFLOW, 'utf8');
  log('stock-bytes: ' + stock.length);
  log('baseline-byte-exact: ' + (baseline === stock ? 'OK ' + baseline.length : 'FAIL stock=' + stock.length + ' base=' + baseline.length));
  if (baseline !== stock) process.exitCode = 1;
  const flags = (overflow.match(/SENDER-OVERFLOW-V1/g) || []).length;
  const ageTags = (overflow.match(/\[SENDER-OVERFLOW-AGE50\]/g) || []).length;
  log('overflow-flags: SENDER-OVERFLOW-V1 x' + flags + (flags === 6 ? ' OK' : ' FAIL want 6'));
  log('overflow-age-tags: [SENDER-OVERFLOW-AGE50] x' + ageTags + (ageTags === 2 ? ' OK' : ' FAIL want 2'));
  if (flags !== 6 || ageTags !== 2) process.exitCode = 1;
  for (const pin of ['const PENDING_CAP = 2;', 'const MAX_QUEUE = 2;', 'setTimeout(() => { ctl.abort(); }, 10000)']) {
    const ok = overflow.includes(pin);
    log('pin ' + JSON.stringify(pin.slice(0, 40)) + ': ' + (ok ? 'OK' : 'FAIL'));
    if (!ok) process.exitCode = 1;
  }
  if (TIMED) {
    const timed = fs.readFileSync(TIMED, 'utf8');
    const anchors = [
      '  function pumpPairs() {',
      '  async function postPair(p) {',
      '  const captures = new Map();',
      '    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,',
    ];
    const bad = anchors.filter((a) => timed.split(a).length - 1 !== 1);
    log('timed-copy-anchors: ' + (bad.length ? 'FAIL ' + bad.join('|') : 'OK 4/4 survive timing overlay'));
    if (bad.length) process.exitCode = 1;
  }

  const s = await runBurst(STOCK, 'stock');
  const c = await runBurst(OVERFLOW, 'overflow');
  log('stock-burst: epoch=' + s.during.epoch + ' overflows=' + s.during.overflows + ' offered=' + s.during.offered);
  log('overflow-burst: epoch=' + c.during.epoch + ' overflows=' + c.during.overflows + ' deferred=' + c.during.deferred +
    ' offered=' + c.during.offered + ' held(L/R/caps/pairs)=' + c.during.pendL + '/' + c.during.pendR + '/' + c.during.caps + '/' + c.during.pendPairs +
    ' buckets=' + c.during.buckets);
  const fewer = (c.fin.epoch <= 1) && (s.fin.overflows >= 1 || s.during.overflows >= 1) && (c.during.overflows === 0);
  log('fewer-resets: ' + (fewer ? 'OK' : 'FAIL') + ' stockOverflows=' + s.fin.overflows + ' overflowOverflows=' + c.fin.overflows);
  if (!fewer) process.exitCode = 1;
  const drained = c.fin.pendingPairs === 0 && !c.fin.inFlight && c.fin.caps === 0 && c.fin.L === 0 && c.fin.R === 0;
  log('overflow-final: epoch=' + c.fin.epoch + ' admitted=' + c.fin.admitted + ' offered=' + c.fin.offered +
    ' pendingPairs=' + c.fin.pendingPairs + ' inFlight=' + c.fin.inFlight + ' caps=' + c.fin.caps +
    ' L/R=' + c.fin.L + '/' + c.fin.R + ' posts=' + c.fin.posts);
  log('overflow-drained: ' + (drained ? 'OK all maps empty, pairs drained FIFO' : 'FAIL residual state'));
  if (!drained) process.exitCode = 1;
  const fifo = c.admittedOrder.length === 8 && c.admittedOrder.every((v, i) => v === i + 1);
  log('overflow-order: [' + c.admittedOrder.join(',') + '] ' + (fifo ? 'OK FIFO 1..8' : 'FAIL want 1..8'));
  if (!fifo) process.exitCode = 1;
  const epochMatch = c.admitEpochs.every((e) => e === 1) && c.fin.epoch === 1;
  log('rolling-epoch-match: ' + (epochMatch ? 'OK requested epoch 1 held across 8 frames' : 'FAIL admitEpochs=' + c.admitEpochs.join(',') + ' finEpoch=' + c.fin.epoch));
  if (!epochMatch) process.exitCode = 1;

  const stale = await runStaleAge(OVERFLOW);
  const staleOk = stale.fetchDelta === 0 && stale.staleDrops === 1 &&
    stale.lastError.includes('[SENDER-OVERFLOW-AGE50]') && stale.epoch === 2 && stale.needKey === true;
  log('age50-budget: fetchDelta=' + stale.fetchDelta + ' drops=' + stale.staleDrops +
    ' err=' + JSON.stringify(stale.lastError) + ' epoch=' + stale.epoch + ' needKey=' + stale.needKey +
    ' ' + (staleOk ? 'OK stale never sent, tagged deliberate reset' : 'FAIL'));
  if (!staleOk) process.exitCode = 1;

  const stop = await runStop(OVERFLOW);
  log('stop-clean: issuedBefore=' + stop.before + ' issuedAfter=' + stop.after +
    ' ' + (stop.after === stop.before ? 'OK no upload after stop' : 'FAIL upload after stop'));
  if (stop.after !== stop.before) process.exitCode = 1;

  log('causality-scope: fixture injects prior POST delays to test cap-full+flight-held mechanism; sender sees pending-overflow + later callback; NOT a claim the real 141ms field event was POST-held');
  log('integrated-cap: ' + (CAP_S === '120' ? '120s planned integrated cap opted in (coordinator-owned hardware run)' : 'cpu-preflight only (no 120s hardware run here)'));
  fs.writeFileSync(OUT, out.join('\n') + '\n');
} catch (e) {
  console.error('PROOF-FAIL ' + (e && e.stack || e));
  process.exit(1);
}
