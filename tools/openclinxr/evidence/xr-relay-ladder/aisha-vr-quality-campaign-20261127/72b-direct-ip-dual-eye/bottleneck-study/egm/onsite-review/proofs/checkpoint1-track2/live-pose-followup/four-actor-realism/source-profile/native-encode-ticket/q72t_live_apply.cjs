'use strict';
// q72t_live_apply.cjs — staged source transformation for the full32 live producer.
// READ-ONLY toward siblings: never edits native-encode-guard / native-encode-bridge.
// Reuses the canonical helper ABI: node ../native-encode-guard/q72gp_apply.cjs --out <dir>.
// Then applies narrow full32-direct + at-most-once done-ring deltas with EXACT
// anchors (no silent arbitrary replaces). Ticket book (submit2) is NOT staged
// in this slice: cost is reserve-duplication + N-API + gate book scan across
// 3 sites; see --stale-ticket 1 deferral below. Direct full32 + done-ring is
// the runnable small proof (depth2 preserved, exact full32 identity, no re-encode).
//
// Usage:
//   node q72t_live_apply.cjs --out <private-dir> [--stale-ticket 0]
//   node q72t_live_apply.cjs --check [--stale-ticket 0|1]
//   node q72t_live_apply.cjs --out <dir> --stale-ticket 1  -> deferred (exit 2)
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HERE = __dirname;
const GUARD = path.join(HERE, '..', 'native-encode-guard');
const BRIDGE = path.join(HERE, '..', 'native-encode-bridge');
const read = (p) => fs.readFileSync(p, 'utf8');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 ? args[outIdx + 1] : null;
const CHECK = args.includes('--check');
let staleTicket = '0';
const stIdx = args.indexOf('--stale-ticket');
if (stIdx >= 0 && args[stIdx + 1] !== undefined) staleTicket = String(args[stIdx + 1]);
if (staleTicket !== '0' && staleTicket !== '1') {
  console.error('usage: q72t_live_apply.cjs --out <private-dir> [--stale-ticket 0] | --check [--stale-ticket 0|1]');
  console.error('reason: --stale-ticket must be 0|1');
  process.exit(2);
}
if (!OUT && !CHECK) {
  console.error('usage: q72t_live_apply.cjs --out <private-dir> [--stale-ticket 0] | --check');
  process.exit(2);
}

function repAll(s, from, to) {
  let n = 0, i = 0;
  let out = '';
  let k = s.indexOf(from);
  while (k >= 0) {
    n++;
    out += s.slice(0, k) + to;
    s = s.slice(k + from.length);
    k = s.indexOf(from);
  }
  return [out + s, n];
}

const report = { rules: [], pass: true, staleTicket };
function rule(name, ok, detail) {
  report.rules.push({ name, ok, detail: String(detail).slice(0, 220) });
  if (!ok) report.pass = false;
}

// Ticket-1 deferral: narrow/robust gate. Book needs submit2 + 3-site reserve
// duplication + gate book scan; cost is high for this slice vs direct full32
// + done-ring (few exact replaces). Fail closed, no silent staging.
if (staleTicket === '1' && OUT && !CHECK) {
  console.log(JSON.stringify({
    staged: false,
    staleTicket: 1,
    deferred: true,
    reason: 'ticket native deferred: book/submit2 + 3-site reserve duplication + gate book scan cost is high for this slice; direct full32 + done-ring is the runnable small proof (depth2, exact identity, no re-encode). CPU ticket model (q72t_proof.cjs 20/20) proves recovery logic with no live claim; live book effectiveness remains unproven.',
    next: 'coordinator: stage P1..P6 book/submit2 on top of this direct full32 OUT as a follow-up slice with its own compile + CPU gate; do not widen acceptance (consecutive window K<=4, done-ring, no re-encode).',
  }, null, 1));
  process.exit(2);
}

if (CHECK) {
  let pass = 0, fail = 0;
  const ck = (name, cond, detail = '') => {
    if (cond) { pass++; console.log(`PASS anchor:${name} ${detail}`); }
    else { fail++; console.log(`FAIL anchor:${name} ${detail}`); }
  };
  try {
    const gh = read(path.join(GUARD, 'q72g_guard.h'));
    ck('guard-bits12', gh.includes('#define Q72G_BITS 12'), 'F3 target');
    ck('guard-xor800', gh.includes('#define Q72G_XOR_R 0x800u'), 'F3 target');
    ck('guard-mask12', gh.includes('#define Q72G_MASK12 0xFFFu'), 'compat retained');
    const gm = read(path.join(GUARD, 'q72g_guard.m'));
    ck('guard-samples24', gm.includes('#define Q72G_SAMPLES 24'), 'M1 target');
    ck('guard-readback12', gm.includes('if (p[(12 + i) * Q72G_STRIDE + 2] >= 128) right |= (1u << i);'), 'M3 target');
    ck('guard-blit-loops-scale', (gm.match(/for \(int i = 0; i < Q72G_BITS; i\+\+\)/g) || []).length === 2, 'scales via BITS');
    ck('guard-accept-full-generic', gm.includes('int accepted = (left == seqv && right == (seqv ^ xorv)) ? 1 : 0;'), 'no edit needed');
    const bm = read(path.join(BRIDGE, 'q72b_bridge.m'));
    ck('bridge-submit-masked', bm.includes('int rc = q72s_submit(e->stamp, surf, seq & Q72B_MASK12, Q72B_XOR_R, e, q72b_on_gate);'), 'direct target');
    ck('bridge-gate-masked', bm.includes('uint32_t want = seq & Q72B_MASK12;'), 'direct target');
    ck('bridge-wrap-guard-clean-seam', !bm.includes('wrap guard: low12 already live'), 'base helper adds 3x (verified on stage)');
    ck('bridge-dup-full-present', bm.includes('if (e->slots[i].used && e->slots[i].seq == seq)'), '3 reserve sites');
    const bh = read(path.join(BRIDGE, 'q72b_bridge.h'));
    ck('bridge-bits12', bh.includes('#define Q72B_BITS 12'), 'H1 target');
    ck('bridge-exp-left-masked', bh.includes('return seq & Q72B_MASK12;'), 'H3 target');
    ck('bridge-exp-right-masked', bh.includes('return (seq ^ Q72B_XOR_R) & Q72B_MASK12;'), 'H4 target');
    const nm = read(path.join(BRIDGE, 'q72b_node.m'));
    ck('node-argc3', nm.includes('if (argc != 3) return q72b_fail(env, "submit(handleBuffer, seq, callback) requires 3 args");'), 'N-API keeps u32, no change');
    // Existing CPU models still pass (inputs, no live claim).
    execFileSync(process.execPath, [path.join(HERE, 'q72t_full_proof.cjs')], { stdio: 'inherit' });
    ck('proof-full32-rerun', true, '31/31 model');
    execFileSync(process.execPath, [path.join(HERE, 'q72t_proof.cjs')], { stdio: 'inherit' });
    ck('proof-ticket-model-rerun', true, '20/20 model (CPU only, no live claim)');
    if (staleTicket === '1') {
      console.log(JSON.stringify({ check: { pass, fail }, staleTicket: 1, deferred: true, reason: 'ticket native deferred (see --out deferral); CPU model above is the only ticket evidence, no live effectiveness claimed.', ok: fail === 0 }));
    } else {
      console.log(JSON.stringify({ check: { pass, fail }, staleTicket: 0, ok: fail === 0 }));
    }
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    console.error(String((e && e.stack) || e).slice(0, 800));
    process.exit(1);
  }
  return;
}

// --out staging (direct full32 + done-ring only; ticket 1 already deferred above).
try {
  fs.mkdirSync(OUT, { recursive: true });
  // 1. Base via canonical helper ABI (never edits siblings; writes private OUT).
  execFileSync(process.execPath, [path.join(GUARD, 'q72gp_apply.cjs'), '--out', OUT], { stdio: 'pipe' });
  // 2. Stage guard copies for widening (OUT shadows GUARD via -I order).
  const gh0 = read(path.join(GUARD, 'q72g_guard.h'));
  const gm0 = read(path.join(GUARD, 'q72g_guard.m'));
  let gh = gh0, gm = gm0;
  let h = read(path.join(OUT, 'q72gp_bridge.h'));
  let m = read(path.join(OUT, 'q72gp_bridge.m'));
  // Guard header full32.
  {
    let k = 0;
    [gh, k] = repAll(gh, '#define Q72G_BITS 12', '#define Q72G_BITS 32');
    rule('G1-bits-32', k === 1, k + 'x');
    [gh, k] = repAll(gh, '#define Q72G_XOR_R 0x800u', '#define Q72G_XOR_R 0x80000000u');
    rule('G2-xor32', k === 1, k + 'x');
    [gh, k] = repAll(gh, '#define Q72G_MASK12 0xFFFu', '#define Q72G_MASK12 0xFFFu // retained for compat only; full32 gate no longer masks identity');
    rule('G3-mask-compat', k === 1, k + 'x');
  }
  // Guard .m full32.
  {
    let k = 0;
    [gm, k] = repAll(gm, '#define Q72G_SAMPLES 24', '#define Q72G_SAMPLES 64 // 32 bits x 2 eyes (was 24); stride Q72G_STRIDE 256 unchanged -> 16384 B readback');
    rule('M1-samples-64', k === 1, k + 'x');
    [gm, k] = repAll(gm, 'toBuffer:dst destinationOffset:(12 + i) * Q72G_STRIDE', 'toBuffer:dst destinationOffset:(32 + i) * Q72G_STRIDE');
    rule('M2-right-offset32', k === 1, k + 'x');
    [gm, k] = repAll(gm, 'if (p[(12 + i) * Q72G_STRIDE + 2] >= 128) right |= (1u << i);', 'if (p[(32 + i) * Q72G_STRIDE + 2] >= 128) right |= (1u << i); // 1u<<31 defined unsigned 0x80000000');
    rule('M3-readback32', k === 1, k + 'x');
    const loops = (gm.match(/for \(int i = 0; i < Q72G_BITS; i\+\+\)/g) || []).length;
    rule('M4-loops-scale-via-BITS', loops === 2, loops + 'x (no edit)');
    rule('M5-accept-generic-kept', gm.includes('int accepted = (left == seqv && right == (seqv ^ xorv)) ? 1 : 0;'), 'full, no edit');
    rule('M6-stride-kept', gm.includes('#define Q72G_STRIDE 256'), '256 B stride unchanged');
  }
  // Blit one contiguous guarded row per eye instead of one command per bit.
  // The CPU samples the same BGRA red-byte coordinates after completion.
  if (process.env.Q72T_GUARD_BATCH === '1') {
    const loopStart = gm.indexOf('    for (int i = 0; i < Q72G_BITS; i++) {');
    const loopEnd = gm.indexOf('    [enc endEncoding];', loopStart);
    rule('B1-pinned-blit-loop', loopStart >= 0 && loopEnd > loopStart, 'guard blit slice');
    if (loopStart < 0 || loopEnd <= loopStart) throw new Error('guard blit anchor drift');
    gm = gm.slice(0, loopStart) + `    for (int eye = 0; eye < 2; eye++) {
      [enc copyFromTexture:held sourceSlice:0 sourceLevel:0
              sourceOrigin:MTLOriginMake(eye * Q72G_EYE_W + 16, Q72G_SAMPLE_Y_TOP, 0)
                sourceSize:MTLSizeMake(Q72G_ROW_PIXELS, 1, 1)
                  toBuffer:dst destinationOffset:eye * Q72G_ROW_BYTES
         destinationBytesPerRow:Q72G_ROW_BYTES destinationBytesPerImage:Q72G_ROW_BYTES];
    }
` + gm.slice(loopEnd);
    let k;
    [gm, k] = repAll(gm, '#define Q72G_STRIDE 256', `#define Q72G_ROW_PIXELS ((Q72G_BITS - 1) * 8 + 1)
#define Q72G_ROW_BYTES (((Q72G_ROW_PIXELS * 4 + 255) / 256) * 256)`);
    rule('B2-one-aligned-row-per-eye', k === 1, k + 'x');
    [gm, k] = repAll(gm, 'Q72G_SAMPLES * Q72G_STRIDE', '2 * Q72G_ROW_BYTES');
    rule('B3-two-row-capacity', k === 1, k + 'x');
    [gm, k] = repAll(gm, 'p[i * Q72G_STRIDE + 2]', 'p[i * 8 * 4 + 2]');
    rule('B4-left-same-centers', k === 1, k + 'x');
    [gm, k] = repAll(gm, 'p[(32 + i) * Q72G_STRIDE + 2]', 'p[Q72G_ROW_BYTES + i * 8 * 4 + 2]');
    rule('B5-right-same-centers', k === 1, k + 'x');
  }
  // Bridge header full32.
  {
    let k = 0;
    [h, k] = repAll(h, '#define Q72GP_BITS 12', '#define Q72GP_BITS 32');
    rule('H1-bits-32', k === 1, k + 'x');
    [h, k] = repAll(h, '#define Q72GP_XOR_R 0x800u', '#define Q72GP_XOR_R 0x80000000u');
    rule('H2-xor32', k === 1, k + 'x');
    [h, k] = repAll(h, 'return seq & Q72GP_MASK12;', 'return seq; // full32 identity; mask retained for compat only');
    rule('H3-exp-left-full', k === 1, k + 'x');
    [h, k] = repAll(h, 'return (seq ^ Q72GP_XOR_R) & Q72GP_MASK12;', 'return (seq ^ Q72GP_XOR_R); // full32 both eyes');
    rule('H4-exp-right-full', k === 1, k + 'x');
    rule('H5-node-keeps-u32', true, 'N-API already uint32, no change (see staged q72gp_node.m)');
  }
  // Bridge .m: done-ring field.
  {
    let k = 0;
    [m, k] = repAll(m, '  q72gp_pend_t slots[Q72GP_MAX_INFLIGHT];', '  q72gp_pend_t slots[Q72GP_MAX_INFLIGHT];\n  uint32_t done[64];\n  int doneHead; // at-most-once: completed full seqs never re-reserved (no source repeat)');
    rule('S2-done-ring-field', k === 1, k + 'x');
  }
  // Bridge .m: done checks at 3 reserve sites (lock held). Keep wrap-guard untouched.
  {
    // Site A: 4-space indent, followed by `    int idx = -1;`
    const aFrom = '      }\n    }\n    int idx = -1;';
    const aTo = '      }\n    }\n    for (int d = 0; d < 64; d++) {\n      if (e->done[d] == seq && seq != 0) {\n        pthread_mutex_unlock(&e->lock);\n        return 1; // at-most-once: completed full seq never re-reserved\n      }\n    }\n    int idx = -1;';
    let k = 0;
    [m, k] = repAll(m, aFrom, aTo);
    rule('S3a-done-check-preHw', k === 1, k + 'x');
    // Sites B/C: 6-space indent, followed by `      idx = -1;` (no int).
    const bcFrom = '        }\n      }\n      idx = -1;';
    const bcTo = '        }\n      }\n      for (int d = 0; d < 64; d++) {\n        if (e->done[d] == seq && seq != 0) {\n          pthread_mutex_unlock(&e->lock);\n          return 1; // at-most-once: completed full seq never re-reserved\n        }\n      }\n      idx = -1;';
    [m, k] = repAll(m, bcFrom, bcTo);
    rule('S3bc-done-check-2sites', k === 2, k + 'x');
  }
  // Bridge .m: submit full32.
  {
    let k = 0;
    [m, k] = repAll(m, 'int rc = q72g_submit(e->stamp, surf, seq & Q72GP_MASK12, Q72GP_XOR_R, e, q72gp_on_gate);', 'int rc = q72g_submit(e->stamp, surf, seq, Q72GP_XOR_R, e, q72gp_on_gate); // full u32 identity; XOR is 0x80000000u');
    rule('S4-submit-full', k === 1, k + 'x');
  }
  // Bridge .m: gate exact full32.
  {
    let k = 0;
    [m, k] = repAll(m, '  uint32_t want = seq & Q72GP_MASK12;\n  pthread_mutex_lock(&e->lock);', '  // full32 direct: exact full seq match (reserve guarantees unique live seq).\n  pthread_mutex_lock(&e->lock);');
    rule('S5a-gate-no-want', k === 1, k + 'x');
    [m, k] = repAll(m, '    if (e->slots[i].used && (e->slots[i].seq & Q72GP_MASK12) == want) {', '    if (e->slots[i].used && e->slots[i].seq == seq) { // exact full32');
    rule('S5b-gate-exact-lookup', k === 1, k + 'x');
    [m, k] = repAll(m, '          !ee->slots[myIdx].used || (ee->slots[myIdx].seq & Q72GP_MASK12) != want ||', '          !ee->slots[myIdx].used || ee->slots[myIdx].seq != mySeq ||');
    rule('S5c-crop-guard-exact', k === 1, k + 'x');
    rule('S5d-exp-helpers-full', h.includes('return seq; // full32 identity') && h.includes('return (seq ^ Q72GP_XOR_R); // full32 both eyes'), 'gate uses full exps');
  }
  // Bridge .m: done record on successful VT pair (both eyes coded).
  {
    const from = '  int st = ok ? 0 : (p->vtStatus[0] ? p->vtStatus[0] : (p->vtStatus[1] ? p->vtStatus[1] : -60));\n  if (p->surf) CFRelease(p->surf);';
    const to = '  int st = ok ? 0 : (p->vtStatus[0] ? p->vtStatus[0] : (p->vtStatus[1] ? p->vtStatus[1] : -60));\n  if (ok) {\n    e->done[e->doneHead % 64] = sq;\n    e->doneHead++; // at-most-once: never re-encode an emitted pair\n  }\n  if (p->surf) CFRelease(p->surf);';
    let k = 0;
    [m, k] = repAll(m, from, to);
    rule('S6-done-record-on-vt-ok', k === 1, k + 'x');
  }
  // Absence / scope checks (no silent widening).
  // Absence / scope checks (no silent widening). Wrap-guard masked checks are
  // INTENTIONALLY kept (3x dead guard in depth2/90Hz window, no removal), so
  // absence rules target the submit/gate identity path only, not every MASK.
  rule('N1-no-masked-submit', !m.includes('q72g_submit(e->stamp, surf, seq & Q72GP_MASK12'), 'gate submit is full seq');
  rule('N2-no-masked-want', !m.includes('uint32_t want = seq & Q72GP_MASK12') && !m.includes('== want'), 'no masked gate lookup via want');
  rule('N3-no-masked-exp', !h.includes('& Q72GP_MASK12;'), 'no masked exp remains (mask define kept for compat only)');
  rule('N4-wrap-guard-kept', (m.match(/wrap guard: low12 already live/g) || []).length === 3, '3x kept (harmless dead guard in depth2/90Hz window, no removal)');
  rule('N5-crop-origins-y16', m.includes('const uint32_t origins[2][2] = {{0, Q72GP_EYE_Y0}, {Q72GP_EYE_W, Q72GP_EYE_Y0}};'), 'L(0,16) R(1792,16) untouched');
  rule('N6-depth-book-kept', m.includes('Q72GP_MAX_INFLIGHT') && h.includes('q72gp_depth_ok'), 'depth 1|2 book preserved');
  rule('N7-no-book-submit2', !h.includes('q72gp_submit_atlas2') && !m.includes('nbook'), 'ticket book NOT staged (deferred, see --stale-ticket 1)');
  rule('N8-sealed-encoder-kept', m.includes('q72e_submit_nv12_pair') && m.includes('q72e_dualvt.h'), 'q72e untouched');
  rule('N9-no-q72s-remains', !/q72s_|Q72S_/.test(m + h), 'gate fully q72g');
  rule('N10-no-straight-crop', !/atlas_to_nv12_72s/.test(m), 'guard kernel only');

  if (!report.pass) {
    console.error('applier rules failed');
    for (const r of report.rules) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} apply:${r.name} ${r.detail}\n`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(OUT, 'q72g_guard.h'), gh);
  fs.writeFileSync(path.join(OUT, 'q72g_guard.m'), gm);
  fs.writeFileSync(path.join(OUT, 'q72gp_bridge.h'), h);
  fs.writeFileSync(path.join(OUT, 'q72gp_bridge.m'), m);
  // q72gp_node.m already staged by base helper (N-API keeps u32, no change).
  for (const r of report.rules) process.stdout.write(`PASS apply:${r.name} ${r.detail}\n`);
  process.stdout.write(`private-out: ${OUT} (q72g_guard.h/.m full32, q72gp_bridge.h/.m full32 direct + done-ring, q72gp_node.m unchanged; never checked in)\n`);
  process.stdout.write(JSON.stringify({ staged: true, staleTicket: 0, mode: 'full32-direct-done-ring', depth: 2, rules: report.rules.length, pass: true }) + '\n');
} catch (e) {
  console.error(String((e && e.stack) || e).slice(0, 1000));
  process.exit(1);
}
