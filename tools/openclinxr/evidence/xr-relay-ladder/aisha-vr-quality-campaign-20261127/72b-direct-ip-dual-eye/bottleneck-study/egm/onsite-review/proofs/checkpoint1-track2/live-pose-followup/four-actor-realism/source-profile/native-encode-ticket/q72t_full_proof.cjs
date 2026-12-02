'use strict';
// q72t_full_proof.cjs — scoped deterministic CPU proof for the full-32 guard.
// No GPU/browser/services/pack edits. Run: node q72t_full_proof.cjs
// Proves DONE: unsigned high bit, zero portrait cells, stale old seq with the
// same low12 rejected, step cadence unchanged; plus the K-ticket critique.
const G = require('./q72t_full_guard.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name} ${detail}`); }
  else { fail++; console.log(`FAIL ${name} ${detail}`); }
};

// 1. Unsigned high bit (xor 0x80000000 with unsigned ops, no sign bug).
{
  ok('u32-xor-const', (G.XOR_R >>> 0) === 2147483648, `xor=${G.XOR_R >>> 0}`);
  ok('u32-neg-one', ((-1) >>> 0) === 0xFFFFFFFF, '(-1>>>0)==0xFFFFFFFF');
  const seqs = [1, 5000, 9096, 0x7FFFFFFF, 0x80000000, 0x80000005, 0xFFFFFFFF, 0x12345678];
  let allOk = true;
  for (const s of seqs) {
    const e = s >>> 0;
    const L = G.expL(e), R = G.expR(e);
    // R flips bit31 only: R === L ^ 0x80000000 unsigned.
    const flipOk = (R === (((L ^ 0x80000000) >>> 0))) && (((L ^ R) >>> 0) === 0x80000000);
    const rt = G.roundTrip(e);
    if (!(flipOk && rt.L === L && rt.R === R)) { allOk = false; break; }
  }
  ok('high-bit-roundtrip-unsigned', allOk, seqs.map((s) => '0x' + (s >>> 0).toString(16)).join(','));
  // Bit-31 specifically: seq 0x80000005 -> L bit31=1, R bit31=0.
  ok('bit31-flips', G.bitOfU32(0x80000005, 31) === 1 && G.bitOfU32(G.expR(0x80000005), 31) === 0, '');
  // C-side contract mirror: `1u << 31` is defined unsigned 0x80000000.
  ok('c-1u-shift31', ((1 >>> 0) * Math.pow(2, 31) >>> 0) === 0x80000000, '1u<<31==0x80000000');
}

// 2. Zero portrait cells: all 64 squares sit fully in guard rows, never eyes.
{
  ok('portrait-cells-zero', G.portraitCellCount() === 0, `portrait=${G.portraitCellCount()}`);
  let originsOk = true;
  for (let eye = 0; eye < 2; eye++) for (let b = 0; b < 32; b++) {
    if (G.stampOriginOk(eye, b, G.STAMP_Y_TOP) !== 1) originsOk = false;
  }
  ok('origins-top-guard-64', originsOk, '2 eyes x 32 bits, y=4..11');
  ok('max-x-fits-eye', G.maxPaintedX() < G.EYE_W, `maxX=${G.maxPaintedX()}<1792`);
  ok('eye-rows-untouched', G.EYE_Y0 === 16 && G.STAMP_Y_TOP + G.STAMP_SQ <= G.EYE_Y0 - 4, '5px gap');
  ok('composed-unchanged', G.composedOk(3584, 1824) === 1 && G.composedOk(3584, 1792) === 0, '3584x1824 only');
  ok('eye-rects', G.eyeRectOk(0, 16, 1792, 1792) === 1 && G.eyeRectOk(1792, 16, 1792, 1792) === 1
    && G.eyeRectOk(0, 0, 1792, 1792) === 0, '');
  ok('crop-origins', G.cropOriginOk(0, 0, 16) === 1 && G.cropOriginOk(1, 1792, 16) === 1
    && G.cropOriginOk(0, 0, 0) === 0, 'L(0,16) R(1792,16)');
  ok('readback-bounded', G.SAMPLES === 64 && G.STRIDE === 256 && G.READBACK_BYTES === 16384,
    '64x256B, same stride, no surface map');
}

// 3. Stale old seq with the SAME low12 rejected (the unbounded-alias closure).
{
  const oldSeq = 5000, newSeq = 5000 + 4096; // 9096: same low12, 45.5 s apart at 90 Hz
  ok('low12-collides', (oldSeq & 0xFFF) === (newSeq & 0xFFF), `low12=0x${(oldSeq & 0xFFF).toString(16)}`);
  ok('full32-differs', G.expL(oldSeq) !== G.expL(newSeq) && G.expR(oldSeq) !== G.expR(newSeq), '');
  // Paused-surface scenario: surface holds oldSeq bits, latest claimed is newSeq.
  const held = G.stampValues(oldSeq);
  const r = G.gate(newSeq, held.L, held.R);
  ok('stale-old-rejected', r.verdict === 'stale-mismatch' && r.encodeSeq === 0, JSON.stringify(r));
  // Converse: fresh surface for newSeq accepted.
  const fresh = G.stampValues(newSeq);
  const r2 = G.gate(newSeq, fresh.L, fresh.R);
  ok('fresh-new-accepted', r2.verdict === 'accepted' && r2.encodeSeq === (newSeq >>> 0), JSON.stringify(r2));
  // Old seq presented as old seq still accepted (no identity loss, exact match).
  const r3 = G.gate(oldSeq, held.L, held.R);
  ok('exact-old-still-exact', r3.verdict === 'accepted' && r3.encodeSeq === (oldSeq >>> 0), '');
  // K-ticket critique: low12-only gate false-accepts the paused surface here.
  // Under the CURRENT 12-bit scheme the old surface carries L12/R12 below;
  // both equal newSeq's 12-bit expectation, so a masked gate (or a K-book
  // low12 match containing latest) authenticates stale pixels as latest.
  const L12old = (oldSeq & 0xFFF), R12old = ((oldSeq ^ 0x800) & 0xFFF);
  const L12new = (newSeq & 0xFFF), R12new = ((newSeq ^ 0x800) & 0xFFF);
  const low12accept = (L12old === L12new) && (R12old === R12new);
  ok('critique-ticket-would-alias', low12accept === true, 'low12 gate cannot tell 5000 from 9096 -> K book hits latest, encodes stale');
}

// 4. Step cadence unchanged: no multi-lane transform, same row/width/stride.
{
  ok('tick-unchanged', G.TICK_MS === 1000 / 90, `${G.TICK_MS}ms`);
  ok('same-row', G.SAMPLE_Y_TOP === 8 && G.STAMP_Y_TOP === 4 && G.STAMP_SQ === 8, 'y=4..11 sampled y=8');
  ok('same-pixel-width', G.STAMP_SQ === 8 && G.STAMP_X0 === 12, '8px squares from x0=12');
  ok('same-stride', G.STRIDE === 256, '256 B stride kept');
  ok('no-fragile-lanes', G.BITS === 32 && G.maxPaintedX() === 268 && G.COMP_W === 3584,
    'single-row horizontal extension only; no new canvas/layer/scale/crop/encoder change');
  // Alias horizon: full32 vs low12.
  const low12h = 4096 / 90, full32h = Math.pow(2, 32) / 90;
  ok('alias-horizon', low12h < 46 && full32h > 365 * 24 * 3600, `low12~${low12h.toFixed(1)}s full32~${(full32h / 31557600).toFixed(2)}y`);
}

// 5. Live-anchor check (read-only): spec targets the exact current seams.
{
  const fs = require('node:fs'), path = require('node:path');
  const dir = (n) => path.join(__dirname, '..', n);
  const ward = fs.readFileSync(path.join(dir('native-encode-guard'), 'q72gp_ward.cjs'), 'utf8');
  const gm = fs.readFileSync(path.join(dir('native-encode-guard'), 'q72g_guard.m'), 'utf8');
  const gh = fs.readFileSync(path.join(dir('native-encode-guard'), 'q72g_guard.h'), 'utf8');
  ok('anchor-ward-width-select', ward.includes('for (let bit = 0; bit < MARKER_BITS; bit++)'), 'renderer loop obeys selected marker width');
  ok('anchor-ward-mask', ward.includes('const m = (seqFull & MARKER_MASK) >>> 0;'), 'renderer retains unsigned 32-bit marker');
  ok('anchor-guard-bits12', gh.includes('Q72G_BITS 12'), 'header BITS to 32');
  ok('anchor-guard-xor', gh.includes('Q72G_XOR_R 0x800u'), 'header XOR to 0x80000000u');
  ok('anchor-guard-blits', gm.includes('for (int i = 0; i < Q72G_BITS; i++)'), 'blit loop scales via BITS');
  ok('anchor-guard-samples', gm.includes('Q72G_SAMPLES * Q72G_STRIDE'), 'readback scales via SAMPLES');
}

console.log(JSON.stringify({ pass, fail, ok: fail === 0 }));
process.exitCode = fail ? 1 : 0;
