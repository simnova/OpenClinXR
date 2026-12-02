// apply-sender-fault.mjs — bounded producer burst fault envelope (SENDER-FAULT-V1).
// Scope: four-actor-realism/source-profile/sender-overflow only. Patches
// PRIVATE driver copies only (per-job TMPDIR). Sealed trees and stock live
// files are read-only inputs; never patched in place.
//
// Purpose: alternative exact fault envelope within the producer, used ONLY if
// the gateway stall (Q72_FAULT_AFTER_ADMITTED + Q72_FAULT_HOLD_MS on the
// original timeout-recovery/gw-fault) does not reproduce the pending-overflow
// mechanism. Both faults share the same onset/hold (OFF=1000 in-run seq,
// SPAN=6 pairs, HOLD=138ms) and are measured the same way.
//
// Mechanism: hold the R-eye onChunk callbacks for SPAN pairs starting at
// OFF=firstSeq+1000, then release them together after HOLD_MS. L-eye proceeds
// normally, so pendL grows while pendR is held; the joint release completes
// SPAN pairs at once while a POST is typically in flight, hitting the exact
// stock cap-full path (pending-overflow) without touching thresholds, queues,
// epoch/seq/dependency semantics, or byte path. Bounded: fixed buffer cap 12,
// single timer, counters only, default inert outside the window.
//
// Modes:
//   baseline: byte-exact copy (anchors verified, no SENDER-FAULT-V1).
//   fault:    insert bounded hold/release envelope (SENDER-FAULT-V1 x6).
//
// Composes with timing overlay (instrument/apply-timing-overlay.mjs) and with
// apply-sender-overflow.mjs in either order: anchors are disjoint from both
// (onChunk head + pendL decl + state tail). Fails closed on anchor drift.
// Baked constants come from env at patch time (Q72_SENDER_FAULT_OFF/SPAN/HOLD_MS);
// defaults OFF=1000 SPAN=6 HOLD=138 (live). CPU proof uses OFF=3 SPAN=6 HOLD=138.
//
// Usage:
//   node apply-sender-fault.mjs --check --in DRIVER.js
//   node apply-sender-fault.mjs --mode baseline|fault --in DRIVER.js --out DRIVER.out.js
import fs from 'node:fs';

const OFF_DEFAULT = 1000;
const SPAN_DEFAULT = 6;
const HOLD_DEFAULT = 138;
const CAP = 12;

const ANCHORS = [
  '  function onChunk(eye, chunk, md) {',
  '  const pendL = new Map(), pendR = new Map(); // ts -> output record (bounded)',
  '    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,',
  '  const captures = new Map();',
];

const STATE_OLD = '    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,';
const STATE_ADD_PREFIX = '    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,\n' +
  '    senderFaultHeld: 0, senderFaultReleased: 0, senderFaultFired: false, // SENDER-FAULT-V1 bounded counters (scalars only)';

const PEND_OLD = '  const pendL = new Map(), pendR = new Map(); // ts -> output record (bounded)';
function pendAdd(off, span, hold) {
  return '  const pendL = new Map(), pendR = new Map(); // ts -> output record (bounded)\n' +
  '  const senderFaultBuf = []; // SENDER-FAULT-V1 bounded due-callback buffer (cap ' + CAP + ', no alloc beyond)\n' +
  '  let senderFaultTimer = null, senderFaultFlushing = false; // SENDER-FAULT-V1 single timer + re-entry guard\n' +
  '  const SENDER_FAULT_OFF = ' + off + ', SENDER_FAULT_SPAN = ' + span + ', SENDER_FAULT_HOLD_MS = ' + hold + '; // SENDER-FAULT-V1 baked onset/hold (in-run seq off, pairs, ms)';
}

const ONCHUNK_OLD = '  function onChunk(eye, chunk, md) {';
const ONCHUNK_ADD =
  '  function senderFaultFlush() { // SENDER-FAULT-V1 release held R callbacks together (bounded burst)\n' +
  '    if (senderFaultFlushing || !senderFaultBuf.length) return;\n' +
  '    senderFaultFlushing = true;\n' +
  '    const q = senderFaultBuf.splice(0, senderFaultBuf.length);\n' +
  '    try { state.senderFaultReleased += q.length; } catch (e) {}\n' +
  '    for (const r of q) { try { onChunk(r.eye, r.chunk, r.md); } catch (e) { try { state.lastError = \'fault-release ts \'; } catch (x) {} } }\n' +
  '    senderFaultFlushing = false;\n' +
  '    senderFaultTimer = null;\n' +
  '  }\n' +
  '  function senderFaultHold(eye, chunk, md) { // SENDER-FAULT-V1 hold R-eye in window, schedule joint release\n' +
  '    if (senderFaultFlushing || eye !== 1) return false;\n' +
  '    let seq = 0;\n' +
  '    try { const ts = chunk.timestamp; if (Number.isInteger(ts) && state.stepUs) seq = Math.round(ts / state.stepUs); } catch (e) { return false; }\n' +
  '    if (!Number.isInteger(seq) || seq <= 0) return false;\n' +
  '    const base = state.firstSeq || 1;\n' +
  '    if (seq < base + SENDER_FAULT_OFF || state.senderFaultHeld >= SENDER_FAULT_SPAN || (state.senderFaultFired && !senderFaultTimer)) return false;\n' +
  '    if (senderFaultBuf.length >= ' + CAP + ') { try { senderFaultFlush(); } catch (e) {} return false; }\n' +
  '    senderFaultBuf.push({ eye: eye, chunk: chunk, md: md });\n' +
  '    try { state.senderFaultHeld++; state.senderFaultFired = true; } catch (e) {}\n' +
  '    if (!senderFaultTimer) { try { senderFaultTimer = setTimeout(senderFaultFlush, SENDER_FAULT_HOLD_MS); } catch (e) { senderFaultTimer = null; } }\n' +
  '    return true;\n' +
  '  }\n' +
  '  function onChunk(eye, chunk, md) {\n' +
  '    try { if (senderFaultHold(eye, chunk, md)) return; } catch (e) {}';

const PRESERVED = [
  'const PENDING_CAP = 2;',
  'const MAX_QUEUE = 2;',
  'setTimeout(() => { ctl.abort(); }, 10000)',
];

function countOccurrences(haystack, needle) {
  let n = 0, i = 0;
  for (;;) {
    const j = haystack.indexOf(needle, i);
    if (j === -1) return n;
    n++; i = j + needle.length;
  }
}

function parseFaultEnv() {
  const off = process.env.Q72_SENDER_FAULT_OFF ? parseInt(process.env.Q72_SENDER_FAULT_OFF, 10) : OFF_DEFAULT;
  const span = process.env.Q72_SENDER_FAULT_SPAN ? parseInt(process.env.Q72_SENDER_FAULT_SPAN, 10) : SPAN_DEFAULT;
  const hold = process.env.Q72_SENDER_FAULT_HOLD_MS ? parseInt(process.env.Q72_SENDER_FAULT_HOLD_MS, 10) : HOLD_DEFAULT;
  if (!Number.isInteger(off) || off < 1 || off > 4000) throw new Error('Q72_SENDER_FAULT_OFF out of range 1..4000');
  if (!Number.isInteger(span) || span < 1 || span > CAP) throw new Error('Q72_SENDER_FAULT_SPAN out of range 1..' + CAP);
  if (!Number.isInteger(hold) || hold < 20 || hold > 500) throw new Error('Q72_SENDER_FAULT_HOLD_MS out of range 20..500');
  return { off, span, hold };
}

function applyFault(text, off, span, hold) {
  for (const a of ANCHORS) {
    const n = countOccurrences(text, a);
    if (n !== 1) throw new Error(`sender-fault anchor drift (x${n} want x1): ${JSON.stringify(a.slice(0, 72))}`);
  }
  if (text.includes('SENDER-FAULT-V1')) throw new Error('input already patched (SENDER-FAULT-V1 present)');
  if (text.includes('withIntraActorSkeletonShare')) throw new Error('cross-scope contamination: skeleton wrapper in sender overlay');
  text = text.replace(STATE_OLD, STATE_ADD_PREFIX);
  text = text.replace(PEND_OLD, pendAdd(off, span, hold));
  text = text.replace(ONCHUNK_OLD, ONCHUNK_ADD);
  const flags = countOccurrences(text, 'SENDER-FAULT-V1');
  if (flags !== 6) throw new Error(`sender-fault flag drift: ${flags}x (want 6)`);
  for (const p of PRESERVED) {
    if (countOccurrences(text, p) < 1) throw new Error(`sender-fault preserved-pin lost: ${JSON.stringify(p.slice(0, 48))}`);
  }
  return text;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (args.includes('--check')) {
    const f = get('--in');
    if (!f) throw new Error('usage: --check --in FILE');
    const t = fs.readFileSync(f, 'utf8');
    let ok = true;
    const counts = {};
    for (const a of ANCHORS) {
      const n = countOccurrences(t, a);
      counts[a.slice(0, 40)] = n;
      if (n !== 1) ok = false;
    }
    console.log(JSON.stringify({ scope: 'sender-fault-check', in: f, counts }));
    process.exit(ok ? 0 : 1);
  }
  const mode = get('--mode');
  const fin = get('--in');
  const fout = get('--out');
  if (!mode || !fin || !fout) throw new Error('usage: --mode baseline|fault --in FILE --out FILE');
  if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
  const src = fs.readFileSync(fin, 'utf8');
  if (mode === 'baseline') {
    for (const a of ANCHORS) {
      const n = countOccurrences(src, a);
      if (n !== 1) throw new Error(`sender-fault anchor drift (x${n} want x1): ${JSON.stringify(a.slice(0, 72))}`);
    }
    if (src.includes('SENDER-FAULT-V1')) throw new Error('baseline contaminated: fault marker in input');
    fs.writeFileSync(fout, src);
    console.log(JSON.stringify({ scope: 'sender-fault-apply', mode, in: fin, out: fout, bytes: src.length }));
  } else if (mode === 'fault') {
    const { off, span, hold } = parseFaultEnv();
    fs.writeFileSync(fout, applyFault(src, off, span, hold));
    console.log(JSON.stringify({ scope: 'sender-fault-apply', mode, in: fin, out: fout, off, span, hold }));
  } else {
    throw new Error(`mode must be baseline|fault (got ${mode})`);
  }
} catch (e) {
  console.error(`apply-sender-fault: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
