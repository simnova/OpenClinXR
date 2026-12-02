'use strict';
// q72t_patch.cjs — smallest safe implementation spec for ticket-book stale recovery.
// READ-ONLY toward siblings: never edits native-encode-guard / native-encode-bridge.
// Usage: node q72t_patch.cjs --check   (CPU only: anchor grep + proof rerun, no edits)
// The coordinator/owner applies PATCHES below (exact old->new) to the live files.
// Design decision (from proof): pass latest+book (K<=4 consecutive window) at submit;
// native matches OBSERVED marker against the book and re-keys the SAME slot.
// Gate-first pull (no seq at submit) rejected: needs new N-API shape + reserve-after-
// GPU lifecycle touching surface/PTS ownership; book-passing needs no extra GPU work,
// no extra slot, O(K) compares under the same lock. Critical path unchanged.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HERE = __dirname;
const GUARD = path.join(HERE, '..', 'native-encode-guard');
const BRIDGE = path.join(HERE, '..', 'native-encode-bridge');
const read = (p) => fs.readFileSync(p, 'utf8');

const PATCHES = [
  {
    id: 'P1-slot-book-and-done-ring',
    file: 'native-encode-bridge/q72b_bridge.m',
    old: 'typedef struct {\n  int used;\n  uint32_t seq;',
    new: 'typedef struct {\n  int used;\n  uint32_t seq;\n  uint32_t book[4];\n  int nbook; // caller-attested consecutive window [latest-K+1..latest]',
  },
  {
    id: 'P2-done-ring-field',
    file: 'native-encode-bridge/q72b_bridge.m',
    old: '  q72b_pend_t slots[Q72B_MAX_INFLIGHT];',
    new: '  q72b_pend_t slots[Q72B_MAX_INFLIGHT];\n  uint32_t done[64];\n  int doneHead; // at-most-once ring: completed full seqs never re-reserved',
  },
  {
    id: 'P3-done-check-on-reserve',
    file: 'native-encode-bridge/q72b_bridge.m',
    old: '    // Unambiguous pair_id: refuse a duplicate live seq (masked or full) so\n    // gate/VT lookups stay one-to-one at any depth.',
    new: '    // At-most-once: a completed full seq is never re-encoded (no source repeat).\n    // Unambiguous pair_id: refuse a duplicate live seq (masked or full) so\n    // gate/VT lookups stay one-to-one at any depth.',
    note: 'apply at all 3 reserve sites: insert done-ring scan + book copy next to each dup loop',
  },
  {
    id: 'P4-gate-book-match',
    file: 'native-encode-bridge/q72b_bridge.m',
    old: '  uint32_t want = seq & Q72B_MASK12;\n  pthread_mutex_lock(&e->lock);\n  int idx = -1;\n  for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {\n    if (e->slots[i].used && (e->slots[i].slot.seq & Q72B_MASK12) == want) {',
    oldActual: '  uint32_t want = seq & Q72B_MASK12;\n  pthread_mutex_lock(&e->lock);\n  int idx = -1;\n  for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {\n    if (e->slots[i].used && (e->slots[i].seq & Q72B_MASK12) == want) {',
    new: '  pthread_mutex_lock(&e->lock);\n  int idx = -1;\n  for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {\n    if (e->slots[i].used && e->slots[i].seq == seq) { // exact full32: reserve guarantees unique',
    note: 'then replace bitsOk-only-slot block with book scan: hit = unique book member with low12==observed && !done && no live twin; on hit p->seq=p->pair=hit (same surf/PTS); else existing stale retire',
  },
  {
    id: 'P5-submit2-entry',
    file: 'native-encode-bridge/q72b_bridge.h',
    old: 'int q72b_submit_atlas(q72b_t e, void *iosurface, uint32_t seq, void *ctx, q72b_cb cb);',
    new: 'int q72b_submit_atlas(q72b_t e, void *iosurface, uint32_t seq, void *ctx, q72b_cb cb);\n// Ticketed submit: book[0..nbook) is the consecutive window [seq-K+1..seq], K<=4.\n// nbook==0 behaves exactly like q72b_submit_atlas (backward compatible).\nint q72b_submit_atlas2(q72b_t e, void *iosurface, uint32_t seq, const uint32_t *book, int nbook, void *ctx, q72b_cb cb);',
  },
  {
    id: 'P6-node-optional-book-arg',
    file: 'native-encode-bridge/q72b_node.m',
    old: '    if (argc != 3) return q72b_fail(env, "submit(handleBuffer, seq, callback) requires 3 args");',
    new: '    if (argc != 3 && argc != 4) return q72b_fail(env, "submit(handleBuffer, seq, callback[, bookArray]) requires 3..4 args");',
    note: 'argc==4: read Uint32Array/bookArray (<=4) -> q72b_submit_atlas2; echo both claim and corrected seq in result object (add claim field)',
  },
  {
    id: 'P7-apply-rules',
    file: 'native-encode-guard/q72gp_apply.cjs',
    old: '// 6. Absence checks:',
    new: '// 7. Ticket book (stale recovery): rename-carry P1..P5 (q72b_ -> q72gp_) + gate book-match;\n//    wrap-guard sites (rule wrap-guard-3sites) gain the done-ring scan; geometry/crop rules unchanged.\n// 6. Absence checks:',
  },
  {
    id: 'P8-js-book-and-ledger',
    file: 'native-encode-guard/q72gp_ward.cjs',
    old: '        const seqOffer = latestStampedFull;',
    new: '        const seqOffer = latestStampedFull; // + book = last<=4 issued (pendingPaced keys + latest); submit(surf, seqOffer, book, cb); skip iff seqOffer===lastOffered && lastAck===seqOffer; ledger fullSeq->dispatchTs/views retained per seq; lookup pend by res.claim, dispatchTs by res.seq',
    note: 'JS owned by guard worker: spec only here. Keeps exact camera views per seq (drawLedger), claim-vs-corrected split, no widened acceptance',
  },
];

if (process.argv.includes('--check')) {
  let pass = 0, fail = 0;
  const ck = (name, cond, detail = '') => {
    if (cond) { pass++; console.log(`PASS anchor:${name} ${detail}`); }
    else { fail++; console.log(`FAIL anchor:${name} ${detail}`); }
  };
  const bm = read(path.join(BRIDGE, 'q72b_bridge.m'));
  ck('reserve-dup-loop', bm.includes('if (e->slots[i].used && e->slots[i].seq == seq)'), '3 sites');
  ck('gate-masked-lookup', bm.includes('(e->slots[i].seq & Q72B_MASK12) == want'), 'to be replaced by P4');
  ck('slot-struct', bm.includes('q72b_pend_t slots[Q72B_MAX_INFLIGHT];'), 'P2 anchor');
  const bh = read(path.join(BRIDGE, 'q72b_bridge.h'));
  ck('submit-decl', bh.includes('int q72b_submit_atlas(q72b_t e, void *iosurface, uint32_t seq, void *ctx, q72b_cb cb);'), 'P5 anchor');
  ck('no-submit2-yet', !bh.includes('q72b_submit_atlas2'), 'clean seam');
  const nm = read(path.join(BRIDGE, 'q72b_node.m'));
  ck('node-argc3', nm.includes('if (argc != 3) return q72b_fail(env, "submit(handleBuffer, seq, callback) requires 3 args");'), 'P6 anchor');
  const ap = read(path.join(GUARD, 'q72gp_apply.cjs'));
  ck('apply-section6', ap.includes('// 6. Absence checks:'), 'P7 anchor');
  const wd = read(path.join(GUARD, 'q72gp_ward.cjs'));
  ck('js-seqOffer', wd.includes('const seqOffer = latestStampedFull;'), 'P8 anchor');
  ck('js-no-book-yet', !wd.includes('bookFor') && !wd.includes('drawLedger'), 'clean seam');
  // Rerun deterministic proof.
  try {
    execFileSync(process.execPath, [path.join(HERE, 'q72t_proof.cjs')], { stdio: 'inherit' });
    ck('proof-rerun', true, '20/20');
  } catch { ck('proof-rerun', false, 'see above'); }
  console.log(JSON.stringify({ check: { pass, fail }, patches: PATCHES.map((p) => p.id), ok: fail === 0 }));
  process.exitCode = fail ? 1 : 0;
} else {
  console.log(JSON.stringify({ patches: PATCHES, note: 'read-only spec; coordinator applies to live files' }, null, 1));
}
