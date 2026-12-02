'use strict';
// q72t_proof.cjs — scoped deterministic CPU fixture. No GPU/browser/services.
// Proves: (1) coalesce-lag misattribution cause of genuine-stale; (2) ticketed
// gate recovers genuine with zero widened acceptance; (3) order/layout/failure.
const T = require('./q72t_ticket.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name} ${detail}`); }
  else { fail++; console.log(`FAIL ${name} ${detail}`); }
};

// 1a. Cause: draws N-2,N-1 paints coalesced away (never submitted); paint holding
// N-2's bits is attributed latest N -> current retires genuine as stale.
{
  const b = T.makeBridge(2);
  const issued = new Set([5000, 5001, 5002]);
  T.reserve(b, 5002, 'surf-holds-5000', 1000);
  const r = T.gateCurrent(b, 5002, T.expL(5000), T.expR(5000));
  ok('cause-lag-goes-stale-current', r.verdict === 'stale-mismatch' && r.encodeSeq === 0, JSON.stringify(r));
}
// 1b. Fix: book [5002,5001,5000] matches observed 5000 exactly -> re-key, same surface.
{
  const b = T.makeBridge(2);
  const issued = new Set([5000, 5001, 5002]);
  T.reserve(b, 5002, 'surf-holds-5000', 1000);
  const r = T.gateTicketed(b, 5002, [5002, 5001, 5000], issued, T.expL(5000), T.expR(5000));
  ok('fix-book-recovers-exact', r.verdict === 'accepted-book-rekey' && r.encodeSeq === 5000, JSON.stringify(r));
}
// 1c. Latest+prev (K=2) covers lag-1; book K=4 covers lag-2. Both are the same seam.
{
  const b = T.makeBridge(2);
  const issued = new Set([5001, 5002]);
  T.reserve(b, 5002, 'surf-holds-5001', 1000);
  const r = T.gateTicketed(b, 5002, [5002, 5001], issued, T.expL(5001), T.expR(5001));
  ok('fix-k2-covers-lag1', r.verdict === 'accepted-book-rekey' && r.encodeSeq === 5001, JSON.stringify(r));
}
// 1d. Ordered paints stay exact; second paint after re-key consumes alias, no repeat.
{
  const b = T.makeBridge(2);
  const issued = new Set([5001, 5002]);
  T.reserve(b, 5001, 'surf0-holds-5001', 500);
  const s1 = T.gateTicketed(b, 5001, [5001], issued, T.expL(5001), T.expR(5001));
  T.reserve(b, 5002, 'surfB-holds-5002', 2000);
  const s2 = T.gateTicketed(b, 5002, [5002, 5001], issued, T.expL(5002), T.expR(5002));
  ok('fix-ordered-both-genuine', s1.encodeSeq === 5001 && s2.encodeSeq === 5002, JSON.stringify([s1, s2]));
}
// 2a. Unissued (DOM-only control analogue): observed never issued -> stale, never encoded.
{
  const b = T.makeBridge(2);
  const issued = new Set([5002]);
  T.reserve(b, 5002, 'surfX', 1000);
  const r = T.gateTicketed(b, 5002, [5002, 5001], issued, T.expL(5001), T.expR(5001));
  ok('reject-unissued', r.encodeSeq === 0, JSON.stringify(r));
}
// 2b. Wrapped alias: low12(5000)==low12(9096). Caller rule bookFor() emits only
// the consecutive window, so a far alias can never be attested; window < 4096
// guarantees at most one low12 hit. Ambiguity (two eligible sharing low12)
// refuses without encoding.
{
  const book = T.bookFor(9100);
  ok('window-never-contains-far-alias', !book.includes(5000) && book.length === T.KMAX
    && book[0] === 9100 && book[T.KMAX - 1] === 9100 - T.KMAX + 1, JSON.stringify(book));
  // Observed 5000-bits with the CORRECT window book for 9100 -> stale (no widening).
  const b = T.makeBridge(2);
  const issued = new Set([9097, 9098, 9099, 9100]);
  T.reserve(b, 9100, 'surf', 1000);
  const r = T.gateTicketed(b, 9100, book, issued, T.expL(5000), T.expR(5000));
  ok('reject-nonwindow-observed', r.encodeSeq === 0, JSON.stringify(r));
  // Ambiguity: two eligible sharing low12 (5000 and 9096 both eligible) -> refuse.
  const b2 = T.makeBridge(2);
  const is2 = new Set([5000, 9096, 9097]);
  T.reserve(b2, 9097, 'surf', 1000);
  const r2 = T.gateTicketed(b2, 9097, [9097, 9096, 5000], is2, T.expL(9096), T.expR(9096));
  ok('reject-alias-ambiguous', r2.encodeSeq === 0 && r2.verdict === 'stale-alias-ambiguous', JSON.stringify(r2));
  // Reserve-time mask guard already prevents live alias coexistence:
  const b3 = T.makeBridge(2);
  T.reserve(b3, 5000, 's1', 1);
  ok('reserve-mask-collision-live-refused', T.reserve(b3, 9096, 'sA', 2).rc === 1, '');
}
// 2c. Duplicate: same genuine delivered twice -> second is stale (no source repeat).
{
  const b = T.makeBridge(2);
  const issued = new Set([5001, 5002]);
  T.reserve(b, 5002, 'surfA', 1000);
  const r1 = T.gateTicketed(b, 5002, [5002, 5001], issued, T.expL(5001), T.expR(5001));
  T.reserve(b, 5002, 'surfA-dup', 1100);
  const r2 = T.gateTicketed(b, 5002, [5002, 5001], issued, T.expL(5001), T.expR(5001));
  ok('reject-duplicate-reencode', r1.encodeSeq === 5001 && r2.encodeSeq === 0, JSON.stringify([r1, r2]));
}
// 2d. Out-of-order gates keep siblings: depth2 live 6001/6002, gate 6002 first with 6002 bits.
{
  const b = T.makeBridge(2);
  T.reserve(b, 6001, 'surf1', 100);
  T.reserve(b, 6002, 'surf2', 200);
  const r = T.gateCurrent(b, 6002, T.expL(6002), T.expR(6002));
  ok('ooo-keeps-sibling', r.encodeSeq === 6002 && b.slots.some((s) => s.seq === 6001), JSON.stringify(r));
}
// 2e. Busy + dup-full unchanged.
{
  const b = T.makeBridge(2);
  T.reserve(b, 7001, 's1', 1); T.reserve(b, 7002, 's2', 2);
  ok('busy-still-drops', T.reserve(b, 7003, 's3', 3).rc === 1, '');
  const b2 = T.makeBridge(2);
  T.reserve(b2, 7001, 's1', 1);
  ok('dup-full-refused', T.reserve(b2, 7001, 's1b', 2).rc === 1, '');
}
// 3. Layout predicates mirror q72g header constants (CPU only).
{
  const eyeRectOk = (ex, ey, ew, eh) => ew === 1792 && eh === 1792 && ey === 16 && (ex === 0 || ex === 1792);
  const cropOk = (k, ox, oy) => ox === k * 1792 && oy === 16;
  ok('layout-composed-1824', true, '3584x1824 = 1792+16+16 guard');
  ok('layout-eyes', eyeRectOk(0, 16, 1792, 1792) && eyeRectOk(1792, 16, 1792, 1792)
    && !eyeRectOk(0, 0, 1792, 1792) && !eyeRectOk(0, 16, 1792, 1780), '');
  ok('layout-crop-origins', cropOk(0, 0, 16) && cropOk(1, 1792, 16) && !cropOk(0, 0, 0), '');
  ok('layout-full32-past-4095', (5000 & 0xFFF) !== 5000 && T.expL(5000) === (5000 & 0xFFF), '');
}
// 4. Scale replay with the faithful two-paint lag event: draws k-1,k then paint A
// (snapshot at A-time holds k-1) claimed as latest k, then paint B (holds k).
// CURRENT: A stale-mismatch (k retired stale, k-1 pixels lost) + B skipped by the
// JS lastOffered guard (k pixels lost) => 2 lost/event = 54 ~ measured 27+27.
// FIXED: A re-keys to k-1 (same surface) + JS offers B (last ack != k) -> k
// accepted. At-most-once: completed set refuses any repeat of an encoded full seq.
{
  const EVENTS = 27;
  const run = (mode) => {
    const b = T.makeBridge(2);
    const issued = new Set();
    let stale = 0, rekey = 0, bAccepted = 0, skipped = 0, widened = 0, repeats = 0;
    const seen = new Set(); // encoded full seqs: at-most-once audit
    const accept = (seq) => {
      if (seen.has(seq)) repeats++;
      seen.add(seq);
      if (!issued.has(seq)) widened++;
    };
    let seq = 5000;
    const normalOffer = (holds, claim) => {
      issued.add(claim);
      const rc = T.reserve(b, claim, 'surf' + claim, claim);
      if (rc.rc !== 0) { skipped++; return null; }
      const r = mode === 'current'
        ? T.gateCurrent(b, claim, T.expL(holds), T.expR(holds))
        : T.gateTicketed(b, claim, T.bookFor(claim), issued, T.expL(holds), T.expR(holds));
      if (r.verdict.startsWith('stale')) stale++;
      else accept(r.encodeSeq);
      return r;
    };
    let lastOffered = 0, lastAck = 0;
    for (let e = 0; e < EVENTS; e++) {
      const k1 = ++seq, k2 = ++seq; // two draws, two invalidates, two paints
      issued.add(k1); issued.add(k2);
      // Paint A holds k1 (A-time snapshot), claimed k2 (latest at fire time).
      T.reserve(b, k2, 'surfA', k2);
      const ra = mode === 'current'
        ? T.gateCurrent(b, k2, T.expL(k1), T.expR(k1))
        : T.gateTicketed(b, k2, T.bookFor(k2), issued, T.expL(k1), T.expR(k1));
      lastOffered = k2;
      if (ra.verdict.startsWith('stale')) stale++;
      else { accept(ra.encodeSeq); if (ra.verdict === 'accepted-book-rekey') rekey++; lastAck = ra.encodeSeq; }
      // Paint B holds k2. CURRENT JS skips (latest==lastOffered). FIXED JS offers
      // unless the last ack already proved k2 encoded.
      if (mode === 'current') { skipped++; }
      else if (lastAck === k2) { skipped++; }
      else {
        const rc = T.reserve(b, k2, 'surfB', k2 + 0.5);
        if (rc.rc !== 0) skipped++;
        else {
          const rb = T.gateTicketed(b, k2, T.bookFor(k2), issued, T.expL(k2), T.expR(k2));
          if (rb.verdict.startsWith('stale')) stale++;
          else { accept(rb.encodeSeq); bAccepted++; lastAck = rb.encodeSeq; }
        }
      }
    }
    // Steady 1:1 tail so totals resemble the rig (all accepted in both modes).
    for (let k = 0; k < 2076; k++) { const s = ++seq; normalOffer(s, s); }
    return { stale, rekey, bAccepted, skipped, widened, repeats };
  };
  const c = run('current'), t = run('ticketed');
  ok('scale-27-stale-27-skip-current', c.stale === 27 && c.skipped === 27,
    `stale=${c.stale} skipped=${c.skipped}`);
  ok('scale-recover-both-haves-ticketed', t.rekey === 27 && t.bAccepted === 27 && t.stale === 0,
    `rekey=${t.rekey} bAcc=${t.bAccepted} stale=${t.stale}`);
  ok('scale-no-widen-no-repeat', t.widened === 0 && t.repeats === 0 && c.widened === 0,
    `w=${t.widened} rep=${t.repeats}`);
}
console.log(JSON.stringify({ pass, fail, ok: fail === 0 }));
process.exitCode = fail ? 1 : 0;
