'use strict';
// live-ticket-cpu.cjs — pure-CPU model of the full32 K=2 ticket recovery.
// Mirrors the staged native opt-in exactly (see apply-live-ticket.cjs T-rules):
// - identity full u32; marker L==seq, R==seq^0x80000000; synthetic iff L^R!=XOR or L==0.
// - direct: observed == claimed exact -> accepted.
// - ticket (opt-in, K=2): observed authenticates a real exact frame cand==L;
//   cand must equal claimed-1 (contiguous bounded window [claimed-1,claimed]);
//   cand nonzero, not future (cand<claimed), not done, no live twin,
//   strictly newer than lastAccepted high-water. On hit re-key SAME slot
//   (same surf/PTS/queue), pair follows corrected seq, claim retained.
// - warm-up/negative bypass: ticket==0 behaves exactly as direct (no re-key).
// No GPU/browser/services. Run: node live-ticket-cpu.cjs
const XOR_R = 0x80000000;
const toU32 = (x) => (x >>> 0);
const expL = (s) => toU32(s);
const expR = (s) => toU32(s ^ XOR_R);
const K = 2;

function makeBridge(depth = 2) {
  return { depth, slots: [], completed: new Set(), lastAccepted: 0, ticket: 0 };
}
function reserve(b, seq, surfId, ptsUs) {
  seq = toU32(seq);
  if (seq === 0) return { rc: -1 };
  if (b.completed.has(seq)) return { rc: 1, why: 'dup-done' };
  for (const s of b.slots) if (s.seq === seq) return { rc: 1, why: 'dup-full' };
  for (const s of b.slots) if ((s.seq & 0xFFF) === (seq & 0xFFF) && false) return { rc: 1, why: 'unused-low12' };
  if (b.slots.length >= b.depth) return { rc: 1, why: 'busy' };
  const slot = { seq, claim: seq, surfId, ptsUs };
  b.slots.push(slot);
  return { rc: 0, slot };
}
function retireSlot(b, seq) {
  const i = b.slots.findIndex((s) => s.seq === seq);
  if (i >= 0) b.slots.splice(i, 1);
}
function gateDirect(b, claimed, observedL, observedR) {
  claimed = toU32(claimed);
  const idx = b.slots.findIndex((s) => s.seq === claimed);
  if (idx < 0) return { verdict: 'stale-orphan', encodeSeq: 0 };
  const slot = b.slots[idx];
  if (toU32(observedL) === expL(slot.seq) && toU32(observedR) === expR(slot.seq)) {
    b.slots.splice(idx, 1);
    b.completed.add(slot.seq);
    if (slot.seq > b.lastAccepted) b.lastAccepted = slot.seq;
    return { verdict: 'accepted', encodeSeq: slot.seq, surfId: slot.surfId, claim: slot.claim };
  }
  retireSlot(b, slot.seq);
  return { verdict: 'stale-mismatch', encodeSeq: 0, droppedClaim: slot.claim };
}
// Ticketed gate mirroring native on_gate with e->ticket.
function gateTicketed(b, claimed, observedL, observedR) {
  claimed = toU32(claimed); observedL = toU32(observedL); observedR = toU32(observedR);
  const idx = b.slots.findIndex((s) => s.seq === claimed);
  if (idx < 0) return { verdict: 'stale-orphan', encodeSeq: 0 };
  const slot = b.slots[idx];
  let bitsOk = (observedL === expL(slot.seq) && observedR === expR(slot.seq));
  if (!bitsOk && b.ticket) {
    const obsReal = (observedL !== 0 && toU32(observedL ^ observedR) === XOR_R);
    const cand = observedL; // expL(cand)==cand
    if (obsReal && claimed !== 0 && cand !== 0 && cand === toU32(claimed - 1)) {
      const isDone = b.completed.has(cand);
      const liveTwin = b.slots.some((t, i) => i !== idx && t.seq === cand);
      if (!isDone && !liveTwin && cand > b.lastAccepted) {
        slot.seq = cand; // re-key SAME slot; surf/PTS/queue unchanged
        // pair follows corrected seq; claim retained for pending release
        bitsOk = (observedL === expL(cand) && observedR === expR(cand));
      }
    }
  }
  if (!bitsOk) {
    const dropped = slot.claim;
    retireSlot(b, slot.seq);
    return { verdict: 'stale-mismatch', encodeSeq: 0, droppedClaim: dropped };
  }
  // accepted (direct or re-keyed): high-water max
  const out = { verdict: slot.seq === claimed ? 'accepted-latest' : 'accepted-book-rekey', encodeSeq: slot.seq, surfId: slot.surfId, claim: slot.claim };
  b.slots.splice(idx, 1);
  b.completed.add(out.encodeSeq);
  if (out.encodeSeq > b.lastAccepted) b.lastAccepted = out.encodeSeq;
  return out;
}

module.exports = { XOR_R, K, expL, expR, toU32, makeBridge, reserve, gateDirect, gateTicketed };

if (require.main === module) {
  let pass = 0, fail = 0;
  const ok = (name, cond, detail = '') => {
    if (cond) { pass++; console.log(`PASS ${name} ${detail}`); }
    else { fail++; console.log(`FAIL ${name} ${detail}`); }
  };
  // 1a. Lag-1 cause: paint holds k-1 claimed k -> direct retires stale.
  {
    const b = makeBridge(2);
    reserve(b, 5002, 'surf-holds-5001', 1000);
    const r = gateDirect(b, 5002, expL(5001), expR(5001));
    ok('cause-lag1-direct-stale', r.verdict === 'stale-mismatch' && r.encodeSeq === 0, JSON.stringify(r));
  }
  // 1b. Ticket recovers lag-1, same surface, claim retained.
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5002, 'surf-holds-5001', 1000);
    const r = gateTicketed(b, 5002, expL(5001), expR(5001));
    ok('fix-k2-recovers-lag1', r.verdict === 'accepted-book-rekey' && r.encodeSeq === 5001 && r.surfId === 'surf-holds-5001' && r.claim === 5002, JSON.stringify(r));
  }
  // 1c. Direct latest still exact under ticket==1.
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5002, 'surf-holds-5002', 1000);
    const r = gateTicketed(b, 5002, expL(5002), expR(5002));
    ok('ticket-latest-direct', r.verdict === 'accepted-latest' && r.encodeSeq === 5002, JSON.stringify(r));
  }
  // 1d. Ticket==0 bypasses (warm-up/negative path): lag stays stale.
  {
    const b = makeBridge(2); b.ticket = 0;
    reserve(b, 5002, 'surf-holds-5001', 1000);
    const r = gateTicketed(b, 5002, expL(5001), expR(5001));
    ok('bypass-ticket-off-stays-stale', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2a. Outside K (lag-2 with K=2): refused, no widen.
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5002, 'surf-holds-5000', 1000);
    const r = gateTicketed(b, 5002, expL(5000), expR(5000));
    ok('reject-outside-k2', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2b. Synthetic (L^R != XOR): refused even inside window.
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5002, 'surfX', 1000);
    const r = gateTicketed(b, 5002, 5001, 12345);
    ok('reject-synthetic', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2c. Future (observed > claimed): refused (cand==claimed-1 fails).
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5002, 'surfX', 1000);
    const r = gateTicketed(b, 5002, expL(5003), expR(5003));
    ok('reject-future', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2d. Zero seq refused.
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5002, 'surfX', 1000);
    const r = gateTicketed(b, 5002, 0, XOR_R);
    ok('reject-zero', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2e. Done duplicate refused (already admitted).
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5001, 's1', 1);
    gateTicketed(b, 5001, expL(5001), expR(5001)); // completes 5001, lastAccepted=5001
    reserve(b, 5002, 's2', 2);
    const r = gateTicketed(b, 5002, expL(5001), expR(5001));
    ok('reject-done-reencode', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2f. DOM-only old high-alias: cand <= lastAccepted refused.
  {
    const b = makeBridge(2); b.ticket = 1;
    b.lastAccepted = 5001; // e.g. 5001 already emitted
    reserve(b, 5002, 'surfX', 1000);
    const r = gateTicketed(b, 5002, expL(5001), expR(5001));
    ok('reject-old-not-newer-than-accepted', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2g. Wrapped far alias outside K refused (5000 vs 9096 share low12 but full32 differ; 5000 != 9095).
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 9096, 'surf', 1000);
    const r = gateTicketed(b, 9096, expL(5000), expR(5000));
    ok('reject-far-alias-outside-k', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2h. Live twin refused (other slot already holds cand).
  {
    const b = makeBridge(2); b.ticket = 1;
    reserve(b, 5001, 's1', 1);
    reserve(b, 5002, 's2', 2);
    const r = gateTicketed(b, 5002, expL(5001), expR(5001));
    ok('reject-live-twin', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 2i. Negative diagnostic bypass: claimed NEG 6040, observed retained 1944 -> stale under ticket==1 too.
  {
    const b = makeBridge(2); b.ticket = 1; b.lastAccepted = 1944;
    reserve(b, 6040, 'surfNeg', 1000);
    const r = gateTicketed(b, 6040, expL(1944), expR(1944));
    ok('negative-dom-retained-stale', r.encodeSeq === 0, JSON.stringify(r));
  }
  // 3. Scale replay: 27 lag-1 events + 2076 steady 1:1 tail (mirrors q72t_proof §4).
  {
    const EVENTS = 27;
    const run = (ticket) => {
      const b = makeBridge(2); b.ticket = ticket ? 1 : 0;
      let stale = 0, rekey = 0, bAcc = 0, skipped = 0, widened = 0, repeats = 0;
      const seen = new Set();
      const accept = (seq, issued) => {
        if (seen.has(seq)) repeats++;
        seen.add(seq);
        if (!issued.has(seq)) widened++;
      };
      let seq = 5000;
      const issued = new Set();
      let lastOffered = 0, lastAck = 0;
      for (let e = 0; e < EVENTS; e++) {
        const k1 = ++seq, k2 = ++seq;
        issued.add(k1); issued.add(k2);
        reserve(b, k2, 'surfA', k2);
        const ra = ticket ? gateTicketed(b, k2, expL(k1), expR(k1)) : gateDirect(b, k2, expL(k1), expR(k1));
        lastOffered = k2;
        if (ra.verdict.startsWith('stale')) stale++;
        else { accept(ra.encodeSeq, issued); if (ra.verdict === 'accepted-book-rekey') rekey++; lastAck = ra.encodeSeq; }
        if (!ticket) { skipped++; }
        else if (lastAck === k2) { skipped++; }
        else {
          const rc = reserve(b, k2, 'surfB', k2 + 0.5);
          if (rc.rc !== 0) skipped++;
          else {
            const rb = gateTicketed(b, k2, expL(k2), expR(k2));
            if (rb.verdict.startsWith('stale')) stale++;
            else { accept(rb.encodeSeq, issued); bAcc++; lastAck = rb.encodeSeq; }
          }
        }
      }
      for (let k = 0; k < 2076; k++) {
        const s = ++seq; issued.add(s);
        const rc = reserve(b, s, 'surf' + s, s);
        if (rc.rc !== 0) { skipped++; continue; }
        const r = ticket ? gateTicketed(b, s, expL(s), expR(s)) : gateDirect(b, s, expL(s), expR(s));
        if (r.verdict.startsWith('stale')) stale++;
        else accept(r.encodeSeq, issued);
      }
      return { stale, rekey, bAcc, skipped, widened, repeats };
    };
    const c = run(false), t = run(true);
    ok('scale-direct-27-stale', c.stale === 27, `stale=${c.stale}`);
    ok('scale-ticket-recovers-27plus27', t.rekey === 27 && t.bAcc === 27 && t.stale === 0, `rekey=${t.rekey} bAcc=${t.bAcc} stale=${t.stale}`);
    ok('scale-no-widen-no-repeat', t.widened === 0 && t.repeats === 0, `w=${t.widened} rep=${t.repeats}`);
  }
  console.log(JSON.stringify({ pass, fail, ok: fail === 0 }));
  process.exitCode = fail ? 1 : 0;
}
