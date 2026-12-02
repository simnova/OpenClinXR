'use strict';
// q72t_ticket.cjs — pure-CPU ticket-book model for the paced stale-recovery decision.
// Mirrors live semantics without GPU/browser:
// - logical identity = full u32 poseSeq; marker carries low12 only (left=seq&mask,
//   right=(seq^XOR)&mask); wrapped low12 NEVER substitutes identity.
// - bridge book: bounded slots (depth2), reserve-before-GPU, busy=1 when full,
//   duplicate live full seq refused, masked-collision refuse while live.
// - gate: async Metal read returns observed (left,right); current code looks up
//   slot by SUBMITTED want and bits-checks only that slot -> coalesce-lag
//   misattribution retires a genuine surface as stale.
// - proposal: submit(surf, latest, book[up to K eligible full seqs]); reserve ONE
//   slot for latest, then on gate match observed low12 against the BOOK (exact
//   full32 membership, ambiguity-refuse on two eligible sharing low12); on hit
//   re-key the SAME slot (same surface retain, same PTS) to the matched full seq
//   and continue down the identical crop/VT path. No extra GPU work, no extra
//   slot, same lock, O(K) integer compares. K=2 is the latest+prev special case;
//   K=4 covers multi-coalesce gaps. Gate-first pull (no seq at submit) needs a
//   new N-API signature + reserve-after-GPU lifecycle: wider seam, rejected.
const MASK12 = 0xFFF;
const XOR_R = 0x800;
const KMAX = 4;
const expL = (s) => s & MASK12;
const expR = (s) => (s ^ XOR_R) & MASK12;

function makeBridge(depth = 2) {
  return { depth, slots: [], completed: new Set() };
}
// slots: [{seq, surfId, ptsUs}]
// At-most-once per full seq: a completed seq is never re-reserved (no repeats).
function reserve(b, seq, surfId, ptsUs) {
  if (!seq) return { rc: -1 };
  if (b.completed.has(seq)) return { rc: 1, why: 'dup-done' };
  for (const s of b.slots) if (s.seq === seq) return { rc: 1, why: 'dup-full' };
  for (const s of b.slots) if ((s.seq & MASK12) === (seq & MASK12)) return { rc: 1, why: 'dup-mask-live' };
  if (b.slots.length >= b.depth) return { rc: 1, why: 'busy' };
  const slot = { seq, surfId, ptsUs };
  b.slots.push(slot);
  return { rc: 0, slot };
}
function retireSlot(b, seq) {
  const i = b.slots.findIndex((s) => s.seq === seq);
  if (i >= 0) b.slots.splice(i, 1);
}
// Caller rule (mirrors JS patch): book is ALWAYS the consecutive window
// [latest-KMAX+1 .. latest]; a non-window full seq is never attested, so a far
// low12 alias can never enter the book. Window < 4096 => at most one low12 hit.
function bookFor(latest, k = KMAX) {
  const out = [];
  for (let i = 0; i < k; i++) out.push(latest - i);
  return out;
}
// CURRENT gate: want = submitted&mask; find slot with (slot.seq&mask)==want;
// bits must equal that slot's expectation.
function gateCurrent(b, submittedSeq, observedL, observedR) {
  const want = submittedSeq & MASK12;
  const slot = b.slots.find((s) => (s.seq & MASK12) === want);
  if (!slot) return { verdict: 'stale-orphan', encodeSeq: 0 };
  if (observedL === expL(slot.seq) && observedR === expR(slot.seq)) {
    retireSlot(b, slot.seq);
    b.completed.add(slot.seq);
    return { verdict: 'accepted', encodeSeq: slot.seq, surfId: slot.surfId };
  }
  retireSlot(b, slot.seq);
  return { verdict: 'stale-mismatch', encodeSeq: 0, droppedClaim: slot.seq };
}
// PROPOSED gate: observed low12 matched against caller-attested book of eligible
// full seqs (issued, uncompleted, no live slot).winning candidate must be unique
// in low12 within the eligible set; else stale (wrapped-alias ambiguity refuse).
function gateTicketed(b, latestSeq, book, issued, observedL, observedR) {
  const idx = b.slots.findIndex((s) => s.seq === latestSeq);
  if (idx < 0) return { verdict: 'stale-orphan', encodeSeq: 0 };
  const slot = b.slots[idx];
  const saneBook = (Array.isArray(book) ? book : []).filter((s) => Number.isFinite(s)).slice(0, KMAX);
  if (!saneBook.includes(latestSeq)) saneBook.unshift(latestSeq);
  const cands = saneBook.filter((s) => issued.has(s) && !b.completed.has(s)
    && !b.slots.some((t) => t !== slot && t.seq === s)
    && expL(s) === observedL && expR(s) === observedR);
  const uniqFull = [...new Set(cands)];
  if (uniqFull.length === 1) {
    const hit = uniqFull[0];
    b.slots.splice(idx, 1);
    b.completed.add(hit); // latest stays uncompleted on re-key: its true surface may still arrive
    return { verdict: hit === latestSeq ? 'accepted-latest' : 'accepted-book-rekey', encodeSeq: hit, surfId: slot.surfId };
  }
  retireSlot(b, slot.seq);
  return { verdict: uniqFull.length > 1 ? 'stale-alias-ambiguous' : 'stale-mismatch', encodeSeq: 0, droppedClaim: slot.seq };
}

module.exports = { MASK12, XOR_R, KMAX, expL, expR, makeBridge, reserve, bookFor, gateCurrent, gateTicketed };
