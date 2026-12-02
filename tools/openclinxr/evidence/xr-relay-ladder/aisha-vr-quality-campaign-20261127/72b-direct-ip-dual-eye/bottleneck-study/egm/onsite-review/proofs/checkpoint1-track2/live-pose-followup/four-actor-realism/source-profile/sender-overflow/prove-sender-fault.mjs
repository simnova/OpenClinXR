// prove-sender-fault.mjs — CPU proof for the bounded producer fault envelope.
// Reads the REAL stock driver; generates fault / overflow / fault+overflow
// copies via the owned appliers (patch-time env for small OFF in test);
// asserts baseline parity + flag counts + anchor survival on the timing-overlay
// copy; then EXECUTES the generated stock+fault vs overflow+fault code with
// mocked browser/POST/timers (no device/browser/GPU/board/git).
// Also measures the gateway-stall-only shape (POST hold + admit-gate) to show
// why the producer envelope is necessary: with the stock backpressure gate,
// a pure POST hold blocks new admits, so overflow needs pre-queued captures
// completing mid-hold — exactly what the bounded joint release provides.
// Causality scope: fixture injects holds to test the mechanism; NOT a claim
// the real field event was POST-held.
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const STOCK = get('--stock');
const TIMED = get('--timed');
const OUT = get('--out');
const HERE = path.dirname(new URL(import.meta.url).pathname);
const FAULT_APPLIER = path.join(HERE, 'apply-sender-fault.mjs');
const OVERFLOW_APPLIER = path.join(HERE, 'apply-sender-overflow.mjs');
if (!STOCK || !OUT) {
  console.error('usage: --stock F [--timed F] --out F');
  process.exit(2);
}

const out = [];
const log = (s) => { out.push(s); console.log(s); };
const STEP_US = 8333;
const HOOK_ANCHOR = '  return { start: start, stop: stop, status: status };';
const HOOK_ADD =
  '  try { globalThis.__hook = () => ({ state, pendL, pendR, captures, pendingPairs, pumpPairs, pumpPost, postPair, onChunk, senderFaultBuf: (typeof senderFaultBuf !== "undefined" ? senderFaultBuf : undefined) }); } catch (e) {}\n' +
  '  return { start: start, stop: stop, status: status };';

function runApplier(applier, mode, fin, fout, envExtra) {
  execFileSync('node', [applier, '--mode', mode, '--in', fin, '--out', fout], {
    env: { ...process.env, ...(envExtra || {}) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function loadHooked(file) {
  const src = fs.readFileSync(file, 'utf8');
  if (src.includes('__hook')) throw new Error('input already hook-injected: ' + file);
  if (!src.includes(HOOK_ANCHOR)) throw new Error('hook anchor drift: ' + file);
  const injected = src.replace(HOOK_ANCHOR, HOOK_ADD);
  let nowMs = 0;
  const timers = [];
  const fetchCalls = [];
  let holdFirst = false;
  let heldResolve = null;
  const sandbox = {
    window: {},
    document: { getElementById: () => null },
    performance: { now: () => nowMs },
    AbortController,
    VideoEncoder: class { configure() {} close() {} encode() {} get encodeQueueSize() { return 0; } },
    VideoFrame: class { close() {} },
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, at: nowMs + (ms || 0), fn }); return id; },
    clearTimeout: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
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
  const api = {
    hook, sandbox, fetchCalls,
    getNow: () => nowMs,
    setNow: (v) => { nowMs = v; },
    advance: (ms) => {
      const target = nowMs + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const nxt = timers[0];
        if (!nxt || nxt.at > target) break;
        nowMs = nxt.at;
        timers.shift();
        try { nxt.fn(); } catch (e) {}
      }
      nowMs = target;
    },
    pendingTimers: () => timers.length,
    setHoldFirst: (v) => { holdFirst = v; },
    resolveHeld: (v) => { const r = heldResolve; heldResolve = null; if (r) r(v); },
  };
  return api;
}

const flush = async (n = 6) => { for (let i = 0; i < (n || 6); i++) await new Promise((r) => setImmediate(r)); };
const mkChunk = (ts) => ({ timestamp: ts, type: 'delta', byteLength: 8, copyTo: (dst) => { dst.fill(7); } });

async function runFaultBurst(file, label) {
  const h = loadHooked(file);
  h.hook.state.running = true;
  h.hook.state.base = 'http://127.0.0.1';
  h.hook.state.pairPath = 'pair';
  h.hook.state.stepUs = STEP_US;
  h.setHoldFirst(true);
  // firstSeq must be set for the fault window (base+OFF). Use base=1, OFF=2 -> window seq 3..8.
  h.hook.state.firstSeq = 1;
  let seq = 1;
  const admit = (s) => {
    const ts = s * STEP_US;
    h.hook.captures.set(ts, { seq: s, epoch: h.hook.state.epoch, isKey: false,
      prevL: s - 1, prevR: s - 1, sampleMs: s * 8.333, generation: 'g1', yawDeg: 0,
      synth: false, lcw: new Float32Array(16), lp: new Float32Array(16),
      rcw: new Float32Array(16), rp: new Float32Array(16), encodeStartMs: h.getNow() });
    return ts;
  };
  for (let k = 0; k < 2; k++, seq++) {
    const ts = admit(seq);
    h.setNow(h.getNow() + 1);
    h.hook.onChunk(0, mkChunk(ts), {});
    h.hook.onChunk(1, mkChunk(ts), {});
    await flush(4);
  }
  for (let k = 0; k < 6; k++, seq++) {
    const ts = admit(seq);
    h.setNow(h.getNow() + 3);
    h.hook.onChunk(0, mkChunk(ts), {});
    h.setNow(h.getNow() + 1);
    h.hook.onChunk(1, mkChunk(ts), {});
    await flush(2);
  }
  // Joint release fires on the fault timer (138ms). Advance past it.
  h.advance(200);
  await flush(6);
  const during = { epoch: h.hook.state.epoch, overflows: h.hook.state.pendingOverflows,
    deferred: h.hook.state.pendingDeferred ?? -1, offered: h.hook.state.offeredPairs,
    held: h.hook.state.senderFaultHeld ?? -1, released: h.hook.state.senderFaultReleased ?? -1,
    fired: !!h.hook.state.senderFaultFired,
    pendPairs: h.hook.pendingPairs.length };
  h.setHoldFirst(false);
  h.resolveHeld({ status: 200 });
  await flush();
  let guard = 0;
  while (guard++ < 80) {
    await flush(3);
    h.advance(5);
    await flush(2);
    if (!h.hook.state.postInFlight && h.hook.pendingPairs.length === 0 && h.pendingTimers() === 0) break;
  }
  await flush(6);
  const admittedOrder = h.fetchCalls.map((c) => c.seq).filter((s) => s > 0);
  const fin = { epoch: h.hook.state.epoch, admitted: h.hook.state.admittedPairs,
    offered: h.hook.state.offeredPairs, pendingPairs: h.hook.pendingPairs.length,
    inFlight: h.hook.state.postInFlight, caps: h.hook.captures.size,
    L: h.hook.pendL.size, R: h.hook.pendR.size, posts: h.fetchCalls.length,
    overflows: h.hook.state.pendingOverflows, deferred: h.hook.state.pendingDeferred ?? -1,
    staleDrops: h.hook.state.staleAgeDrops ?? -1,
    lastError: String(h.hook.state.lastError ?? '') };
  // Post-fault clean stop: with running=false, pumpPost must issue no upload.
  const postsBefore = h.fetchCalls.length;
  h.hook.state.running = false;
  try { h.hook.pumpPost(); } catch (e) {}
  await flush(4);
  h.advance(20);
  await flush(4);
  const clean = { newAdmitted: 0, newOverflows: 0, epoch: h.hook.state.epoch,
    postsBefore, postsAfter: h.fetchCalls.length,
    stopClean: h.fetchCalls.length === postsBefore };
  return { during, fin, admittedOrder, clean };
}

async function runGatewayOnlyShape(file) {
  // POST hold + strict admit-gate (no pre-queued bypass): new admits block
  // once full, so no burst arrives mid-hold. Returns admits blocked count.
  const h = loadHooked(file);
  h.hook.state.running = true;
  h.hook.state.base = 'http://127.0.0.1';
  h.setHoldFirst(true);
  const admitGate = (s) => {
    if ((h.hook.pendingPairs.length + (h.hook.state.postInFlight ? 1 : 0)) >= 2) return false;
    if (h.hook.captures.size >= 2 + 3) return false;
    const ts = s * STEP_US;
    h.hook.captures.set(ts, { seq: s, epoch: h.hook.state.epoch, isKey: false,
      prevL: s - 1, prevR: s - 1, sampleMs: s * 8.333, generation: 'g1', yawDeg: 0,
      synth: false, lcw: new Float32Array(16), lp: new Float32Array(16),
      rcw: new Float32Array(16), rp: new Float32Array(16), encodeStartMs: h.getNow() });
    return ts;
  };
  let seq = 1, blocked = 0;
  for (let k = 0; k < 2; k++, seq++) {
    const ts = admitGate(seq);
    h.setNow(h.getNow() + 1);
    h.hook.onChunk(0, mkChunk(ts), {});
    h.hook.onChunk(1, mkChunk(ts), {});
    await flush(3);
  }
  // Try 6 more admits through the gate during the hold (no bypass).
  for (let k = 0; k < 6; k++, seq++) {
    const ts = admitGate(seq);
    if (ts === false) { blocked++; continue; }
    h.setNow(h.getNow() + 3);
    h.hook.onChunk(0, mkChunk(ts), {});
    h.setNow(h.getNow() + 1);
    h.hook.onChunk(1, mkChunk(ts), {});
    await flush(2);
  }
  return { blocked, overflows: h.hook.state.pendingOverflows, pendPairs: h.hook.pendingPairs.length };
}

try {
  const stock = fs.readFileSync(STOCK, 'utf8');
  log('stock-bytes: ' + stock.length);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sender-fault-proof-'));
  const fBase = path.join(tmp, 'driver.faultbase.js');
  const fFault = path.join(tmp, 'driver.fault.js');
  const fOver = path.join(tmp, 'driver.over.js');
  const fBoth = path.join(tmp, 'driver.both.js');
  const fBothRev = path.join(tmp, 'driver.bothrev.js');
  runApplier(FAULT_APPLIER, 'baseline', STOCK, fBase, {});
  const base = fs.readFileSync(fBase, 'utf8');
  log('fault-baseline-byte-exact: ' + (base === stock ? 'OK ' + base.length : 'FAIL'));
  if (base !== stock) process.exitCode = 1;
  // Test envelope uses small OFF so the 8-frame fixture hits the window.
  runApplier(FAULT_APPLIER, 'fault', STOCK, fFault, { Q72_SENDER_FAULT_OFF: '2', Q72_SENDER_FAULT_SPAN: '6', Q72_SENDER_FAULT_HOLD_MS: '138' });
  const fault = fs.readFileSync(fFault, 'utf8');
  const ff = (fault.match(/SENDER-FAULT-V1/g) || []).length;
  log('fault-flags: SENDER-FAULT-V1 x' + ff + (ff === 6 ? ' OK' : ' FAIL want 6'));
  if (ff !== 6) process.exitCode = 1;
  runApplier(OVERFLOW_APPLIER, 'overflow', fFault, fBoth, {});
  const both = fs.readFileSync(fBoth, 'utf8');
  const bf = (both.match(/SENDER-FAULT-V1/g) || []).length;
  const bo = (both.match(/SENDER-OVERFLOW-V1/g) || []).length;
  log('fault+overflow-stack: FAULT x' + bf + ' OVERFLOW x' + bo + ((bf === 6 && bo === 6) ? ' OK' : ' FAIL want 6+6'));
  if (bf !== 6 || bo !== 6) process.exitCode = 1;
  // Reverse order must also compose.
  runApplier(OVERFLOW_APPLIER, 'overflow', STOCK, fOver, {});
  runApplier(FAULT_APPLIER, 'fault', fOver, fBothRev, { Q72_SENDER_FAULT_OFF: '2', Q72_SENDER_FAULT_SPAN: '6', Q72_SENDER_FAULT_HOLD_MS: '138' });
  const bothRev = fs.readFileSync(fBothRev, 'utf8');
  const rf = (bothRev.match(/SENDER-FAULT-V1/g) || []).length;
  const ro = (bothRev.match(/SENDER-OVERFLOW-V1/g) || []).length;
  log('overflow+fault-stack: FAULT x' + rf + ' OVERFLOW x' + ro + ((rf === 6 && ro === 6) ? ' OK' : ' FAIL want 6+6'));
  if (rf !== 6 || ro !== 6) process.exitCode = 1;
  nodeCheck(fFault); nodeCheck(fBoth); nodeCheck(fBothRev);
  function nodeCheck(f) {
    execFileSync('node', ['--check', f], { stdio: ['ignore', 'pipe', 'pipe'] });
  }
  if (TIMED) {
    const timed = fs.readFileSync(TIMED, 'utf8');
    runApplier(FAULT_APPLIER, 'fault', TIMED, path.join(tmp, 'timed.fault.js'), { Q72_SENDER_FAULT_OFF: '1000', Q72_SENDER_FAULT_SPAN: '6', Q72_SENDER_FAULT_HOLD_MS: '138' });
    execFileSync('node', ['--check', path.join(tmp, 'timed.fault.js')], { stdio: ['ignore', 'pipe', 'pipe'] });
    log('timed-copy-fault: OK anchors survive timing overlay');
  }
  for (const pin of ['const PENDING_CAP = 2;', 'const MAX_QUEUE = 2;', 'setTimeout(() => { ctl.abort(); }, 10000)']) {
    const ok = both.includes(pin);
    log('pin ' + JSON.stringify(pin.slice(0, 40)) + ': ' + (ok ? 'OK' : 'FAIL'));
    if (!ok) process.exitCode = 1;
  }
  if (both.includes('withIntraActorSkeletonShare')) { log('cross-scope: FAIL'); process.exitCode = 1; }
  else log('cross-scope: OK no skeleton wrapper');

  const gwOnly = await runGatewayOnlyShape(STOCK);
  log('gateway-stall-only: blockedAdmits=' + gwOnly.blocked + ' overflows=' + gwOnly.overflows + ' pendPairs=' + gwOnly.pendPairs +
    (gwOnly.blocked >= 4 && gwOnly.overflows === 0 ? ' OK (hold alone blocks admits; burst needs pre-queued completions)' : ' NOTE (admits not fully blocked in this timing)'));

  const s = await runFaultBurst(fFault, 'stock+fault');
  const c = await runFaultBurst(fBoth, 'overflow+fault');
  log('stock+fault: held=' + s.during.held + ' released=' + s.during.released + ' epoch=' + s.during.epoch + ' overflows=' + s.during.overflows + ' offered=' + s.during.offered);
  log('overflow+fault: held=' + c.during.held + ' released=' + c.during.released + ' epoch=' + c.during.epoch + ' overflows=' + c.during.overflows + ' deferred=' + c.during.deferred + ' offered=' + c.during.offered);
  const reproduced = s.during.fired && s.during.held === 6 && s.during.released === 6 && s.during.overflows >= 1;
  log('fault-reproduces-overflow: ' + (reproduced ? 'OK stock overflows under bounded joint release' : 'FAIL held/released/overflow mismatch'));
  if (!reproduced) process.exitCode = 1;
  const contained = c.during.overflows === 0 && c.during.deferred >= 1 && c.fin.staleDrops >= 1 &&
    c.fin.lastError.includes('[SENDER-OVERFLOW-AGE50]');
  log('fault-contained-by-overflow: ' + (contained ? 'OK no pending-overflow, deferred counted, stale 138ms pairs age-dropped tagged (epoch ' + c.fin.epoch + ')' : 'FAIL overflows=' + c.fin.overflows + ' deferred=' + c.fin.deferred + ' stale=' + c.fin.staleDrops));
  if (!contained) process.exitCode = 1;
  const drained = c.fin.pendingPairs === 0 && !c.fin.inFlight && c.fin.caps === 0 && c.fin.L === 0 && c.fin.R === 0;
  log('overflow+fault-final: epoch=' + c.fin.epoch + ' admitted=' + c.fin.admitted + ' offered=' + c.fin.offered +
    ' pendingPairs=' + c.fin.pendingPairs + ' inFlight=' + c.fin.inFlight + ' caps=' + c.fin.caps +
    ' L/R=' + c.fin.L + '/' + c.fin.R + ' posts=' + c.fin.posts + ' staleDrops=' + c.fin.staleDrops);
  log('overflow+fault-drained: ' + (drained ? 'OK stale burst contained, maps empty' : 'FAIL residual state'));
  if (!drained) process.exitCode = 1;
  const cleanOk = c.clean.stopClean === true;
  log('overflow+fault-stop-clean: postsBefore=' + c.clean.postsBefore + ' postsAfter=' + c.clean.postsAfter +
    ' ' + (cleanOk ? 'OK no upload after stop (live two-clean-frames measured by scorer)' : 'FAIL upload after stop'));
  if (!cleanOk) process.exitCode = 1;
  const stockCleanNote = 'stock-stop-clean: postsBefore=' + s.clean.postsBefore + ' postsAfter=' + s.clean.postsAfter;
  log(stockCleanNote);

  log('causality-scope: fixture holds first POST + joint R release to test cap-full+flight-held; NOT a claim the real 138ms field event was POST-held');
  fs.writeFileSync(OUT, out.join('\n') + '\n');
  fs.rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  console.error('PROOF-FAIL ' + (e && e.stack || e));
  process.exit(1);
}
