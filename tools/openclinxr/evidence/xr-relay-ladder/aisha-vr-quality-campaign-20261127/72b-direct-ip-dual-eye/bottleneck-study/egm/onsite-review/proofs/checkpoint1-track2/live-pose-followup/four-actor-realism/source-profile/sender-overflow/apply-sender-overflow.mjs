// apply-sender-overflow.mjs — bounded sender-overflow treatment applier.
// Scope: four-actor-realism/source-profile/sender-overflow only. Patches
// PRIVATE driver copies only (per-job TMPDIR). Sealed trees and stock live
// files are read-only inputs; never patched in place.
//
// Modes:
//   baseline: byte-exact copy (no functional change; anchors verified).
//   overflow: hold existing complete pairs on cap without reorder or new
//             buffers; after POST finally drain deferred maps; 50ms
//             completed-age budget with tagged deliberate reset; bounded
//             scalar counters + fixed 6-bucket hist.
//
// Anchors are minimal lines that survive BOTH the stock driver and the
// timing-overlay copy (instrument/apply-timing-overlay.mjs), so --check
// passes on either input. The timing overlay touches the offeredPairs push
// region and the finally gwMs region; this applier deliberately does NOT
// touch those regions (early cap-check makes the late check dead but
// harmless; finally anchor is the minimal 3-line suffix shared by both).
//
// Usage:
//   node apply-sender-overflow.mjs --check --in DRIVER.js
//   node apply-sender-overflow.mjs --mode baseline|overflow --in DRIVER.js --out DRIVER.out.js
import fs from 'node:fs';

const ANCHORS = [
  '  function pumpPairs() {\n    // Pair same-ts outputs; enforce paired keyness + epoch identity.',
  '        const L = pendL.get(ts), R = pendR.get(ts);\n        pendL.delete(ts); pendR.delete(ts);\n        const cap = captures.get(ts);\n        if (!cap || cap.epoch !== state.epoch) continue; // stale epoch: drop\n        captures.delete(ts);',
  '  async function postPair(p) {\n    state.postInFlight = true;\n    const cap = p.cap;',
  '      state.postInFlight = false;\n      pumpPost();\n    }',
  '  const captures = new Map();',
  '    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,',
];

const STATE_OLD = '    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,';
const STATE_ADD =
  '    laterEyeMs: [], firstSeq: 0, firstMatrices: null, lastAdmittedSeq: 0,\n' +
  '    pendingDeferred: 0, staleAgeDrops: 0, deferAgeBuckets: [0,0,0,0,0,0], lastDeferAgeMs: -1, // SENDER-OVERFLOW-V1 bounded counters (scalars + fixed 6-bucket hist)';

const PUMP_HEAD_OLD =
  '  function pumpPairs() {\n    // Pair same-ts outputs; enforce paired keyness + epoch identity.';
const PUMP_HEAD_ADD =
  '  function pumpPairs() {\n' +
  '    // Pair same-ts outputs; enforce paired keyness + epoch identity.\n' +
  '    pumpPost(); // SENDER-OVERFLOW-V1 dispatch-first: free one slot when idle before forming new pairs';

const DEFER_OLD =
  '        const L = pendL.get(ts), R = pendR.get(ts);\n' +
  '        pendL.delete(ts); pendR.delete(ts);\n' +
  '        const cap = captures.get(ts);\n' +
  '        if (!cap || cap.epoch !== state.epoch) continue; // stale epoch: drop\n' +
  '        captures.delete(ts);';
const DEFER_ADD =
  '        if (pendingPairs.length >= PENDING_CAP) { // SENDER-OVERFLOW-V1 hold complete pairs on cap (no reorder, no new buffers)\n' +
  '          if (state.postInFlight) {\n' +
  '            state.pendingDeferred++;\n' +
  '            bucketDeferAge(captures.get(ts));\n' +
  '            pumpPost();\n' +
  '            return;\n' +
  '          }\n' +
  '          state.pendingOverflows++;\n' +
  "          resetBoth('pending-overflow');\n" +
  '          return;\n' +
  '        }\n' +
  '        const L = pendL.get(ts), R = pendR.get(ts);\n' +
  '        const cap = captures.get(ts);\n' +
  '        if (!cap || cap.epoch !== state.epoch) continue; // stale epoch: drop\n' +
  '        pendL.delete(ts); pendR.delete(ts);\n' +
  '        captures.delete(ts);';

const HELPER_ANCHOR = '  const captures = new Map();';
const HELPER_ADD =
  '  function bucketDeferAge(cap) { // SENDER-OVERFLOW-V1 bounded hist (fixed 6 buckets, no alloc)\n' +
  '    if (!cap || !Number.isFinite(cap.encodeStartMs)) return;\n' +
  '    const age = performance.now() - cap.encodeStartMs;\n' +
  '    const edges = [10, 25, 50, 100, 200];\n' +
  '    let i = 0;\n' +
  '    while (i < edges.length && age > edges[i]) i++;\n' +
  '    state.deferAgeBuckets[i]++;\n' +
  '    state.lastDeferAgeMs = age;\n' +
  '  }\n' +
  '  const captures = new Map();';

const POST_HEAD_OLD =
  '  async function postPair(p) {\n    state.postInFlight = true;\n    const cap = p.cap;';
const POST_HEAD_ADD =
  '  async function postPair(p) {\n' +
  '    state.postInFlight = true;\n' +
  '    const cap = p.cap;\n' +
  '    const completedMs = Math.max(p.L.perfMs, p.R.perfMs);\n' +
  '    if (Number.isFinite(completedMs) && performance.now() - completedMs > 50) { // SENDER-OVERFLOW-V1 completed-pair queue age\n' +
  '      state.staleAgeDrops++;\n' +
  "      state.lastError = 'stale-age-50ms seq=' + cap.seq + ' [SENDER-OVERFLOW-AGE50]';\n" +
  '      state.postInFlight = false;\n' +
  "      resetBoth('stale-age-50ms seq=' + cap.seq + ' [SENDER-OVERFLOW-AGE50]');\n" +
  '      pumpPost();\n' +
  '      return;\n' +
  '    }';

const FINALLY_OLD =
  '      state.postInFlight = false;\n      pumpPost();\n    }';
const FINALLY_ADD =
  '      state.postInFlight = false;\n' +
  '      pumpPairs(); // SENDER-OVERFLOW-V1 resume deferred drain after each POST (stock: pumpPost)\n' +
  '    }';

const PRESERVED = [
  'const PENDING_CAP = 2;',
  'const MAX_QUEUE = 2;',
  'setTimeout(() => { ctl.abort(); }, 10000)',
  "resetBoth('stale-dependency seq=' + cap.seq)",
];

function countOccurrences(haystack, needle) {
  let n = 0;
  let i = 0;
  for (;;) {
    const j = haystack.indexOf(needle, i);
    if (j === -1) return n;
    n++;
    i = j + needle.length;
  }
}

function checkText(text) {
  const counts = {};
  for (const a of ANCHORS) counts[a.slice(0, 48)] = countOccurrences(text, a);
  return counts;
}

function applyOverflow(text) {
  for (const a of ANCHORS) {
    const n = countOccurrences(text, a);
    if (n !== 1) throw new Error(`sender-overflow anchor drift (x${n} want x1): ${JSON.stringify(a.slice(0, 72))}`);
  }
  if (text.includes('SENDER-OVERFLOW-V1')) throw new Error('input already patched (SENDER-OVERFLOW-V1 present)');
  text = text.replace(STATE_OLD, STATE_ADD);
  text = text.replace(PUMP_HEAD_OLD, PUMP_HEAD_ADD);
  text = text.replace(DEFER_OLD, DEFER_ADD);
  text = text.replace(HELPER_ANCHOR, HELPER_ADD);
  text = text.replace(POST_HEAD_OLD, POST_HEAD_ADD);
  text = text.replace(FINALLY_OLD, FINALLY_ADD);
  const flags = countOccurrences(text, 'SENDER-OVERFLOW-V1');
  if (flags !== 6) throw new Error(`sender-overflow flag drift: ${flags}x (want 6)`);
  const age = countOccurrences(text, '[SENDER-OVERFLOW-AGE50]');
  if (age !== 2) throw new Error(`sender-overflow age-tag drift: ${age}x (want 2)`);
  for (const p of PRESERVED) {
    const c = countOccurrences(text, p);
    if (c < 1) throw new Error(`sender-overflow preserved-pin lost: ${JSON.stringify(p.slice(0, 48))}`);
  }
  const pendOverflow = countOccurrences(text, "resetBoth('pending-overflow')");
  if (pendOverflow !== 3) throw new Error(`sender-overflow pending-overflow path drift: ${pendOverflow}x (want 3: onChunk guard + early idle reset + dead late idle guard left for timing-overlay compat)`);
  if (text.includes('withIntraActorSkeletonShare')) throw new Error('cross-scope contamination: skeleton wrapper in sender overlay');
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
    const counts = {};
    let ok = true;
    for (const a of ANCHORS) {
      const n = countOccurrences(t, a);
      counts[a.slice(0, 40)] = n;
      if (n !== 1) ok = false;
    }
    console.log(JSON.stringify({ scope: 'sender-overflow-check', in: f, counts }));
    process.exit(ok ? 0 : 1);
  }
  const mode = get('--mode');
  const fin = get('--in');
  const fout = get('--out');
  if (!mode || !fin || !fout) throw new Error('usage: --mode baseline|overflow --in FILE --out FILE');
  if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
  const src = fs.readFileSync(fin, 'utf8');
  if (mode === 'baseline') {
    for (const a of ANCHORS) {
      const n = countOccurrences(src, a);
      if (n !== 1) throw new Error(`sender-overflow anchor drift (x${n} want x1): ${JSON.stringify(a.slice(0, 72))}`);
    }
    if (src.includes('SENDER-OVERFLOW-V1')) throw new Error('baseline contaminated: treatment marker in stock input');
    fs.writeFileSync(fout, src);
    console.log(JSON.stringify({ scope: 'sender-overflow-apply', mode, in: fin, out: fout, bytes: src.length }));
  } else if (mode === 'overflow') {
    fs.writeFileSync(fout, applyOverflow(src));
    console.log(JSON.stringify({ scope: 'sender-overflow-apply', mode, in: fin, out: fout }));
  } else {
    throw new Error(`mode must be baseline|overflow (got ${mode})`);
  }
} catch (e) {
  console.error(`apply-sender-overflow: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
