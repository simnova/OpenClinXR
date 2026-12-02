'use strict';
// q72t_full_guard.cjs — pure-CPU model of the full-32-bit visual guard alternative.
// Mirrors live seams without GPU/browser/services; no edits to siblings.
//
// Live baseline (read, not modified):
// - renderer: q72gp_ward.cjs drawAndStampGuardAsync paints 12 bits/eye in the
//   SAME composited canvas SAME task: squares 8x8 at x=eye*1792+12+bit*8,
//   y=4..11 (top) + parity y=1812..1819; 2D drawImage 3584x1792 at (0,16).
// - native probe: q72g_guard.m blits 24x 1x1 texels (12/eye) at
//   (16+bit*8, 8) / (1792+16+bit*8, 8) into 24x256 B readback, R>=128,
//   accepts iff left==seqv && right==(seqv^xorv) with seqv masked to low12.
// - native bridge: q72b_bridge.m submits seq&MASK to the stamp and looks the
//   slot up by masked want; q72g_hevc.m does the same.
// Alias flaw: low12 repeats every 4096 frames (~45.5 s at 90 Hz). A paused or
// re-emitted sufficiently old surface (exactly N*4096 frames stale) carries
// the SAME low12 as the latest seq, so any low12-only gate — including the
// K-ticket book proposal, which matches observed low12 against a consecutive
// window containing latest — false-accepts stale pixels as the latest seq.
// The K proposal is therefore NEVER certified against that unbounded alias.
//
// Full-32 alternative (this model): stamp all 32 bits in the SAME guard row,
// same 8px squares, same stride; gate compares full uint32 with unsigned ops.
// Horizon becomes 2^32 frames (~1.5 y at 90 Hz): no real session aliases.
// Single-row horizontal extension only — no multi-lane transform, no new
// canvas/layer/scale, compositor/crop/encoder untouched. N-API already moves
// uint32, so it keeps full left/right with no shape change.
const COMP_W = 3584, COMP_H = 1824;
const EYE_W = 1792, EYE_H = 1792, EYE_Y0 = 16;
const STAMP_X0 = 12, STAMP_SQ = 8, STAMP_Y_TOP = 4, STAMP_Y_BOT = 1812;
const SAMPLE_Y_TOP = 8;
const BITS = 32;
const STRIDE = 256; // unchanged readback stride (bytes per texel slot)
const SAMPLES = BITS * 2; // 64 (was 24): same stride, count scales only
const READBACK_BYTES = SAMPLES * STRIDE; // 16384 B, still tiny, no surface map
const XOR_R = 0x80000000; // literal 2147483648; always coerced via >>>0
const TICK_MS = 1000 / 90; // pacer cadence unchanged

const toU32 = (x) => (x >>> 0);
const expL = (seq) => (seq >>> 0);
const expR = (seq) => ((seq ^ XOR_R) >>> 0); // unsigned: flips bit31 only

// Bit i (LSB-first) of the stamped value, using unsigned arithmetic only.
// Avoids JS signed-shift pitfall: (1 << 31) is negative, so accumulate with
// powers of two and coerce with >>>0 (mirrors C `1u << i`, defined for i=31).
function bitOfU32(v, i) {
  return Math.floor((v >>> 0) / Math.pow(2, i)) % 2;
}
// Reconstruct a uint32 from 32 observed bits (0/1, LSB-first), unsigned.
function u32FromBits(bits) {
  let v = 0;
  for (let i = 0; i < 32; i++) if (bits[i]) v += Math.pow(2, i);
  return v >>> 0;
}
// Stamped values for a seq (what the renderer paints per eye).
function stampValues(seq) {
  const L = expL(seq), R = expR(seq);
  return { L, R };
}
// Simulated paint->read round trip through thresholded texels (CPU only).
function roundTrip(seq) {
  const { L, R } = stampValues(seq);
  const lb = [], rb = [];
  for (let i = 0; i < 32; i++) { lb.push(bitOfU32(L, i)); rb.push(bitOfU32(R, i)); }
  return { L: u32FromBits(lb), R: u32FromBits(rb) };
}
// Full-32 gate: exact full equality, nonzero seq. No mask anywhere.
function gate(expectedSeq, observedL, observedR) {
  const e = toU32(expectedSeq);
  if (e === 0) return { verdict: 'stale-zero', encodeSeq: 0 };
  if (toU32(observedL) === expL(e) && toU32(observedR) === expR(e)) {
    return { verdict: 'accepted', encodeSeq: e };
  }
  return { verdict: 'stale-mismatch', encodeSeq: 0 };
}

// Geometry predicates mirroring q72g_guard.h (CPU only, no surface access).
function composedOk(w, h) { return (w === COMP_W && h === COMP_H) ? 1 : 0; }
function eyeRectOk(ex, ey, ew, eh) {
  if (ew !== EYE_W || eh !== EYE_H || ey !== EYE_Y0) return 0;
  return (ex === 0 || ex === EYE_W) ? 1 : 0;
}
function stampOriginOk(eye, bit, y0) {
  if (eye < 0 || eye > 1 || bit < 0 || bit >= BITS) return 0;
  const x0 = eye * EYE_W + STAMP_X0 + bit * STAMP_SQ;
  if (x0 < 0 || x0 + STAMP_SQ > COMP_W) return 0;
  if (y0 === STAMP_Y_TOP) return (y0 >= 0 && y0 + STAMP_SQ <= 16) ? 1 : 0;
  if (y0 === STAMP_Y_BOT) return (y0 >= EYE_Y0 + EYE_H && y0 + STAMP_SQ <= COMP_H) ? 1 : 0;
  return 0;
}
function cropOriginOk(k, ox, oy) {
  if (k < 0 || k > 1) return 0;
  return (ox === k * EYE_W && oy === EYE_Y0) ? 1 : 0;
}
// Cell rect for (eye, bit) in the top guard row; portrait = overlaps eye rows.
function cellRect(eye, bit) {
  return { x0: eye * EYE_W + STAMP_X0 + bit * STAMP_SQ, y0: STAMP_Y_TOP, s: STAMP_SQ };
}
function overlapsEyeRows(r) {
  return (r.y0 < EYE_Y0 + EYE_H && r.y0 + r.s > EYE_Y0) ? 1 : 0;
}
function portraitCellCount() {
  let n = 0;
  for (let eye = 0; eye < 2; eye++) for (let b = 0; b < BITS; b++) n += overlapsEyeRows(cellRect(eye, b));
  return n;
}
// Max painted x extent per eye (right edge of bit-31 square).
function maxPaintedX() { return STAMP_X0 + 31 * STAMP_SQ + STAMP_SQ; } // 268

module.exports = {
  COMP_W, COMP_H, EYE_W, EYE_H, EYE_Y0, STAMP_X0, STAMP_SQ, STAMP_Y_TOP,
  STAMP_Y_BOT, SAMPLE_Y_TOP, BITS, STRIDE, SAMPLES, READBACK_BYTES, XOR_R,
  TICK_MS, toU32, expL, expR, bitOfU32, u32FromBits, stampValues, roundTrip,
  gate, composedOk, eyeRectOk, stampOriginOk, cropOriginOk, cellRect,
  overlapsEyeRows, portraitCellCount, maxPaintedX,
};
