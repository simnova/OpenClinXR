#!/usr/bin/env node
// Exact-anchor applier for the receiver tex-bank-early pre-upload prototype.
// Target: q72-viewer.mjs on the ACTIVE cumulative receiver chain:
//   stock viewer.patch + projection-integrated.patch + pace-attr applier +
//   tex-reuse applier + live-viewer.patch + ward-live.patch +
//   upload-census applier (+ draw-census / frozen-upload / early-raf siblings,
//   whose anchors live outside every hunk below), in that order. Works on the
//   stock chain too (fresh-block hunk has a census-aware and a stock variant).
// Idempotent: skips blocks already present. Verifies each anchor present
// exactly once, else fails loudly (fail-closed: never half-applies).
// Usage: node apply-tex-bank-early.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
// Flag: ?texBankEarly=1, honored ONLY in xr mode. Default absent: zero behavior
// change (flag false, spare bank null, counters zero, stock upload/draw order
// byte-identical, no extra textures, no new queues, no skipped draws).
//
// Design (two GL texture banks, JS-reference swap only):
// - STAGE (outside RAF, after a fresh pair is admitted by retainPair): upload
//   the CURRENT candidate this.latestPair (same objects, no clone, no new
//   decode queue, FIFO/age/wire ownership untouched) into a reusable SPARE
//   bank with the SAME SRGB8_ALPHA8 texImage2D commands as stock. Never
//   touches XR opaque textures (sub.colorTexture) here; never touches the
//   committed bank this.rtex; never closes frames (owner still owns them).
//   No getError/finish/checkFramebufferStatus/FBO work outside RAF.
// - CONSUME (inside RAF, after stock Hs validation, before uploads): only when
//   the chosen fresh pair matches staged EXACTLY (same object + epoch + seq +
//   gen + still the current latestPair) does RAF swap the JS references
//   (this.rtex <-> spare; NO gl copy/blit) and skip the synchronous uploads.
//   The existing verified draws run unchanged (same Hs, same drawEye, same
//   coverage/current matrices). Miss -> stock upload path verbatim (same
//   quality, no skip, no default). Draw throw -> restore previous bank in the
//   existing catch (held bank + cachedPair stay consistent); frames still
//   closed exactly once by the existing owner path.
// - Max ONE extra stereo pair ever (spare recycled via swap); released on
//   stop() and on GL-context recreation. Mutual exclusion: staging/consume
//   stay inert when ?texReuse=1 or frozen-upload is armed (no reuse mixing).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-tex-bank-early.mjs <viewer-dir>'); process.exit(2); }
const file = join(dir, 'q72-viewer.mjs');
let src = readFileSync(file, 'utf8');
let applied = 0;

function insertOnce(name, anchor, block, { before = false, sentinel = null } = {}) {
  const sig = sentinel ?? block.slice(0, 64);
  if (src.includes(sig)) { console.log(`SKIP ${name} (already present)`); return; }
  const idx = src.indexOf(anchor);
  if (idx < 0) { console.error(`ANCHOR_MISSING ${name}`); process.exit(1); }
  if (src.indexOf(anchor, idx + 1) >= 0) { console.error(`ANCHOR_AMBIGUOUS ${name}`); process.exit(1); }
  const at = before ? idx : idx + anchor.length;
  src = src.slice(0, at) + block + src.slice(at);
  applied++;
  console.log(`OK ${name}`);
}

function replaceOnce(name, anchor, replacement, { sentinel = null } = {}) {
  const sig = sentinel ?? replacement.slice(0, 64);
  if (src.includes(sig)) { console.log(`SKIP ${name} (already present)`); return; }
  const idx = src.indexOf(anchor);
  if (idx < 0) { console.error(`ANCHOR_MISSING ${name}`); process.exit(1); }
  if (src.indexOf(anchor, idx + 1) >= 0) { console.error(`ANCHOR_AMBIGUOUS ${name}`); process.exit(1); }
  src = src.slice(0, idx) + replacement + src.slice(idx + anchor.length);
  applied++;
  console.log(`OK ${name}`);
}

// ---------------------------------------------------------------- helpers
const A = `// Default-off tex-bank-early pre-upload: explicit page query texBankEarly=1
// only, honored ONLY in xr mode. Default absent: stock retain/RAF run with
// byte-identical order and calls (one flag check only, no spare textures, no
// new queues, no skipped/delayed draws, no XR opaque texture transfer outside
// RAF). Opt-in: after a fresh pair is admitted, stage the CURRENT candidate
// (same VideoFrames, no clone) into a reusable spare stereo bank with the
// same SRGB8_ALPHA8 uploads; at RAF swap JS bank references on exact
// epoch+seq+identity+gen match only, else stock fallback verbatim.
export function hasTexBankEarlyFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('texBankEarly') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

// Bounded staged-pair witness (never gates draws, never per-frame remote I/O).
// Rows: {seq, epoch, readyMs, stageMs, rafMs, outcome}. Counters authoritative.
const TBCAP = 512;
function texBankPush(arr, v) { arr.push(v); if (arr.length > TBCAP) arr.shift(); }

`;
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

// ---------------------------------------------------------------- ctor state
const B = `
    // Tex-bank-early opt-in (?texBankEarly=1, xr-only). Default off: flag
    // false, spare bank null, staged identity empty, counters zero, witness
    // empty. No extra GL textures until the first staged upload; at most ONE
    // extra stereo pair ever (recycled via reference swap, never reallocated
    // per frame). Staging never overwrites the committed held bank (rtex).
    this.texBankEarly = hasTexBankEarlyFlag(globalThis.location?.search) && this.mode === 'xr';
    this._tbTex = null;   // reusable spare stereo bank [texL, texR] (max 1 extra pair)
    this._tbPair = null;  // staged candidate: SAME object as latestPair (no clone, no ownership)
    this._tbSeq = 0; this._tbEpoch = 0; this._tbGen = -1; // exact staged identity
    this._tbReadyMs = 0; this._tbStageMs = 0; // same-clock admit/stage stamps
    this._tbSwapped = false; // staged bank currently swapped into rtex (same-RAF commit/restore)
    this.texBankStageAttempts = 0; // stage tries with GL ready (flag on)
    this.texBankHits = 0;   // RAF consumed the staged bank (exact match)
    this.texBankMiss = 0;   // RAF fresh with no exact stage (stock fallback drawn)
    this.texBankErrors = 0; // stage-upload failures + post-swap restores
    this.texBankRows = [];  // bounded witness (TBCAP), CDP-once via summary`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B,
  { sentinel: 'this.texBankEarly = hasTexBankEarlyFlag' });

// ------------------------------------------------- GL-recreation invalidate
// Anchor is the stock rtex allocation line (tex-reuse appends its witness
// line after it; inserting directly after the allocation composes either way).
insertOnce('recreate-invalidate',
  '    this.rtex = [gl.createTexture(), gl.createTexture()];',
  '\n    if (this._tbTex) { this._tbTex = null; } // context change invalidates the spare bank (reallocated lazily, max 1 pair)\n    try { this._tbPair = null; this._tbSeq = 0; this._tbEpoch = 0; this._tbGen = -1; this._tbSwapped = false; } catch { /* never gates setup */ }',
  { sentinel: 'context change invalidates the spare bank' });

// ------------------------------------------------------- retainPair staging
// Stage the exact next candidate after the full receiver queue admits it.
replaceOnce('retain-stage',
  `    this.pairedCount++;
    if (this.lastPairMs) {`,
  `    this.pairedCount++;
    // Tex-bank-early stage (?texBankEarly=1, xr-only): stage the queue head
    // the normal RAF selector can consume, leaving exact FIFO/expiry ownership.
    if (this.texBankEarly && this.mode === 'xr' && this.latestPair) {
      const next = this.latestPair;
      try { this.texBankStage(next, next._readyMs ?? now); } catch { /* never gates retain */ }
    }
    if (this.lastPairMs) {`,
  { sentinel: 'Tex-bank-early stage (?texBankEarly=1, xr-only)' });

// --------------------------------------------------------------- RAF hunks
const hasCensus = src.includes('Upload census (?uploadCensus=1');
if (hasCensus) {
  // E1: exact-match consume check before EITHER upload branch. Anchor is the
  // census comment (unique: only the census applier writes it). Stock Hs
  // validation + per-frame coverage/current matrices above stay untouched.
  replaceOnce('raf-consume',
    `        // Both homographies valid -> upload both textures, then draw both.
        // Upload census (?uploadCensus=1, xr-only): identical order and calls,`,
    `        // Both homographies valid -> upload both textures, then draw both.
        // Tex-bank-early consume (?texBankEarly=1, xr-only): exact staged
        // epoch+seq+identity+gen match only. Hit swaps the JS bank references
        // (NO gl copy/blit); the verified draws below run unchanged on the
        // pre-uploaded bank. Miss (or flag off) falls through to the stock
        // upload path verbatim (same SRGB8 quality, no skip, no default).
        // Never touches XR opaque textures here (drawEye only, below).
        let _tbHit = false;
        try { _tbHit = this.texBankTrySwap(fresh); } catch { _tbHit = false; }
        // Both homographies valid -> upload both textures, then draw both.
        // Upload census (?uploadCensus=1, xr-only): identical order and calls,`,
    { sentinel: 'Tex-bank-early consume (?texBankEarly=1, xr-only)' });

  // E2: default branch uploads run only on miss (draws below always run).
  replaceOnce('raf-guard-default',
    `        if (!this.uploadCensus) {
          for (let eye = 0; eye < 2; eye++) {
            const cap = eye === 0 ? fresh.L : fresh.R;
            this.uploadEyeTexture(eye, cap);
          }`,
    `        if (!this.uploadCensus) {
          if (!_tbHit) {
            for (let eye = 0; eye < 2; eye++) {
              const cap = eye === 0 ? fresh.L : fresh.R;
              this.uploadEyeTexture(eye, cap);
            }
          }`,
    { sentinel: 'if (!_tbHit) {\n            for (let eye = 0; eye < 2; eye++) {' });

  // E3: census-on branch uploads run only on miss. Draw timings below still
  // run (total wall on a hit is draw-only by construction; upL/upR rings keep
  // fallback-upload walls only and are documented as such in RUN notes).
  replaceOnce('raf-guard-census',
    `          const _ucT0 = performance.now();
          let _ucT = performance.now();
          this.uploadEyeTexture(0, fresh.L);
          try { ucPush(this.ucUpL, performance.now() - _ucT); } catch { /* never gates draw */ }
          _ucT = performance.now();
          this.uploadEyeTexture(1, fresh.R);
          try { ucPush(this.ucUpR, performance.now() - _ucT); } catch { /* never gates draw */ }`,
    `          const _ucT0 = performance.now();
          let _ucT = performance.now();
          if (!_tbHit) {
            this.uploadEyeTexture(0, fresh.L);
            try { ucPush(this.ucUpL, performance.now() - _ucT); } catch { /* never gates draw */ }
            _ucT = performance.now();
            this.uploadEyeTexture(1, fresh.R);
            try { ucPush(this.ucUpR, performance.now() - _ucT); } catch { /* never gates draw */ }
          }`,
    { sentinel: 'if (!_tbHit) {\n            this.uploadEyeTexture(0, fresh.L);' });
} else {
  // Stock-chain variant: same consume check + conditional stock uploads.
  // Anchor is the stock upload comment (absent once census is applied, so the
  // two variants are mutually exclusive by construction).
  replaceOnce('raf-consume-stock',
    `        // Both homographies valid -> upload both textures, then draw both.
        for (let eye = 0; eye < 2; eye++) {
          const cap = eye === 0 ? fresh.L : fresh.R;
          this.uploadEyeTexture(eye, cap);
        }`,
    `        // Both homographies valid -> upload both textures, then draw both.
        // Tex-bank-early consume (?texBankEarly=1, xr-only): exact staged
        // epoch+seq+identity+gen match only. Hit swaps the JS bank references
        // (NO gl copy/blit); the verified draws below run unchanged on the
        // pre-uploaded bank. Miss (or flag off) falls through to the stock
        // upload path verbatim (same SRGB8 quality, no skip, no default).
        // Never touches XR opaque textures here (drawEye only, below).
        let _tbHit = false;
        try { _tbHit = this.texBankTrySwap(fresh); } catch { _tbHit = false; }
        if (!_tbHit) {
          for (let eye = 0; eye < 2; eye++) {
            const cap = eye === 0 ? fresh.L : fresh.R;
            this.uploadEyeTexture(eye, cap);
          }
        }`,
    { sentinel: 'Tex-bank-early consume (?texBankEarly=1, xr-only)' });
}

// ------------------------------------------------------- commit on success
// Anchor is the fresh-success counter pair (unique to the fresh path: the
// noxr retainPair branch has submittedPairs++ without freshUploads++ after
// it; live/pace blocks sit above submittedPairs and never between the two).
// Commit clears the same-RAF restore flag; the swapped-in bank is now the
// committed bank and the previous bank is the recycled spare.
replaceOnce('fresh-commit',
  `        this.submittedPairs++;
        this.freshUploads++;`,
  `        try { this.texBankCommit(); } catch { /* never gates success */ }
        this.submittedPairs++;
        this.freshUploads++;`,
  { sentinel: 'try { this.texBankCommit(); }' });

// ---------------------------------------------------- restore on RAF error
// Anchor is the drawTrackedPair outer catch (unique: the only catch carrying
// the fresh-upload owner-close comment). Restore runs BEFORE the existing
// error note so a post-swap throw leaves the held bank + cachedPair
// consistent; frames are still closed exactly once by the owner path below.
replaceOnce('error-restore',
  `    } catch (e) {
      this.noteDrawError(e);
      // On failed fresh upload: close exactly once to avoid leaks, keep cache.`,
  `    } catch (e) {
      // Tex-bank-early: restore the previous committed bank after a staged
      // swap so a failed fresh draw never strands rtex on a half-drawn bank.
      // Frames are still closed exactly once by the existing owner path below.
      try { this.texBankRestore(); } catch { /* never gates error path */ }
      this.noteDrawError(e);
      // On failed fresh upload: close exactly once to avoid leaks, keep cache.`,
  { sentinel: 'Tex-bank-early: restore the previous committed bank' });

// ------------------------------------------------------------------ methods
const F = `  texBankEnsureSpare() {
    // Lazily allocate the ONE reusable spare stereo bank (never per frame).
    // Same texture params as buildReprojectGL; same SRGB8 storage upload path
    // as uploadEyeTexture. No getError/finish/FBO work here (RAF-only by
    // rule); allocation failure throws to the stage caller (counted, rtex
    // untouched, frames never closed here).
    if (this._tbTex) return;
    const gl = this.gl;
    if (!gl) throw new Error('GL not ready (spare bank)');
    const tx = [gl.createTexture(), gl.createTexture()];
    for (const t of tx) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    this._tbTex = tx;
  }

  texBankStage(pair, readyMs) {
    // Stage the CURRENT admitted candidate into the spare bank (outside RAF).
    // Same objects as latestPair: no clone, no new decode queue, no ownership
    // transfer (the queue still owns and closes the frames). Both eyes
    // upload with the SAME SRGB8_ALPHA8 texImage2D command as stock; one eye
    // failing invalidates the whole stage (atomic appearance preserved via
    // the stock fallback at RAF). Never writes the committed bank, never
    // touches XR opaque textures, never closes frames here.
    // Inert when: flag off, non-xr, reuse/frozen arms on (no mixing),
    // GL not ready, or malformed pair (all skip silently except counted tries).
    if (!this.texBankEarly || !pair || !pair.L || !pair.R) return;
    if (this._tbPair === pair && this._tbGen === this.gen) return;
    if (this.texReuse || this.frozenUpload) return; // no mixing, fail to stock
    if (!this.gl || !this.glReady || !this.rtex) return;
    try { this.texBankStageAttempts++; } catch { /* counter-only */ }
    try {
      this.texBankEnsureSpare();
    } catch {
      try { this.texBankErrors++; } catch { /* counter-only */ }
      try { this._tbPair = null; this._tbSeq = 0; this._tbEpoch = 0; } catch { /* noop */ }
      return;
    }
    if (!this._tbTex) {
      try { this.texBankErrors++; } catch { /* counter-only */ }
      return;
    }
    try {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this._tbTex[0]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, pair.L);
      gl.bindTexture(gl.TEXTURE_2D, this._tbTex[1]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, pair.R);
    } catch {
      // Stage failure: invalidate (RAF falls back to stock), count once.
      // Committed bank untouched; frames left for the existing owner.
      try { this.texBankErrors++; } catch { /* counter-only */ }
      try { this._tbPair = null; this._tbSeq = 0; this._tbEpoch = 0; } catch { /* noop */ }
      try { this.texBankRecord('stage-error', pair.poseSeq, pair.epoch, readyMs, 0, 0); } catch { /* witness-only */ }
      return;
    }
    this._tbPair = pair;
    this._tbSeq = pair.poseSeq; this._tbEpoch = pair.epoch; this._tbGen = this.gen;
    this._tbReadyMs = readyMs;
    try { this._tbStageMs = performance.now(); } catch { this._tbStageMs = readyMs; }
    try { this.texBankRecord('staged', pair.poseSeq, pair.epoch, this._tbReadyMs, this._tbStageMs, 0); } catch { /* witness-only */ }
  }

  texBankTrySwap(fresh) {
    // RAF consume check (after stock Hs validation, before uploads). Returns
    // true ONLY on exact match: flag on, reuse/frozen arms off, spare bank
    // present, staged identity set, same object still current
    // (latestPair === fresh), same poseSeq + epoch, same generation, GL live.
    // Hit swaps the JS references (NO gl copy/blit): rtex <-> spare, so the
    // pre-uploaded bank draws and the previous bank becomes the recycled
    // spare. Miss returns false (stock fallback) and counts texBankMiss.
    if (!this.texBankEarly) return false;
    if (this.texReuse || this.frozenUpload) return false; // no mixing, silent stock
    if (!fresh || !this._tbTex || !this._tbPair) {
      if (this.texBankEarly && fresh) { try { this.texBankMiss++; } catch { /* counter-only */ } }
      return false;
    }
    const ok = (fresh === this._tbPair)
      && (this.latestPair === fresh)
      && (fresh.poseSeq === this._tbSeq)
      && (fresh.epoch === this._tbEpoch)
      && (this._tbGen === this.gen)
      && !!this.glReady && !!this.rtex;
    if (!ok) {
      try { this.texBankMiss++; } catch { /* counter-only */ }
      return false;
    }
    const prev = this.rtex;
    this.rtex = this._tbTex;
    this._tbTex = prev;
    this._tbSwapped = true;
    let rafMs = 0;
    try { rafMs = performance.now(); } catch { rafMs = this._tbStageMs; }
    try { this.texBankHits++; } catch { /* counter-only */ }
    try { this.texBankRecord('hit', fresh.poseSeq, fresh.epoch, this._tbReadyMs, this._tbStageMs, rafMs); } catch { /* witness-only */ }
    try { this._tbPair = null; this._tbSeq = 0; this._tbEpoch = 0; } catch { /* noop */ }
    return true;
  }

  texBankCommit() {
    // Fresh-draw success after a staged swap: the swapped-in bank is now the
    // committed bank; clear the same-RAF restore flag (previous bank already
    // recycled as spare by the swap). No-op otherwise.
    if (this._tbSwapped) { try { this._tbSwapped = false; } catch { /* noop */ } }
  }

  texBankRestore() {
    // RAF error after a staged swap: swap back so rtex again points at the
    // previous committed bank (consistent with the unchanged cachedPair).
    // Counts one error; frames still closed by the existing owner path.
    if (!this._tbSwapped) return;
    try {
      const cur = this.rtex;
      this.rtex = this._tbTex;
      this._tbTex = cur;
    } catch { /* never gates error path */ }
    try { this._tbSwapped = false; } catch { /* noop */ }
    try { this.texBankErrors++; } catch { /* counter-only */ }
    try { this._tbPair = null; this._tbSeq = 0; this._tbEpoch = 0; } catch { /* noop */ }
  }

  texBankRecord(outcome, seq, epoch, readyMs, stageMs, rafMs) {
    // Bounded same-clock witness: admit (readyMs) -> pre-upload (stageMs) ->
    // RAF consume (rafMs, 0 until hit). Counters authoritative; never gates.
    try {
      if (!outcome) return;
      texBankPush(this.texBankRows, { seq, epoch, readyMs, stageMs, rafMs, outcome });
    } catch { /* witness-only */ }
  }

  texBankSummary() {
    // Counters only (+ bounded last-8 witness). No quality/fresh-rate claim:
    // hits draw the same SRGB8 bytes through the same drawEye; walls belong
    // to the sibling census arms on the same run.
    return {
      optIn: !!this.texBankEarly,
      attempts: this.texBankStageAttempts,
      hits: this.texBankHits,
      misses: this.texBankMiss,
      errors: this.texBankErrors,
      swapped: !!this._tbSwapped,
      receiptN: this.texBankRows.length,
      receiptCap: TBCAP,
      receipts: this.texBankRows.slice(-8),
    };
  }

`;
insertOnce('methods', '  metricsSummary() {', F, { before: true });

// ------------------------------------------------------------- metrics field
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      texBankEarly: this.texBankEarly ? this.texBankSummary() : { optIn: false },',
  { sentinel: 'texBankEarly: this.texBankEarly ? this.texBankSummary()' });

// ------------------------------------------------------------------ stop()
// Anchor is the stock wgpu/cachedPair teardown pair (tex/frozen siblings
// append AFTER it, so inserting directly after it composes with all of them).
// Spare GL textures released; staged identity cleared; counters + witness
// kept for the final CDP readback. A later generation never draws staged.
replaceOnce('stop-dispose',
  `    this.wgpuReady = false;
    this.cachedPair = null;`,
  `    this.wgpuReady = false;
    this.cachedPair = null;
    if (this._tbTex) { // tex-bank-early teardown: release the ONE spare pair; keep counters for final CDP
      try {
        const _tbgl = this.gl;
        if (_tbgl) for (const _tbtx of this._tbTex) { try { _tbgl.deleteTexture(_tbtx); } catch { /* noop */ } }
      } catch { /* never gates stop */ }
      this._tbTex = null;
    }
    try { this._tbPair = null; this._tbSeq = 0; this._tbEpoch = 0; this._tbGen = -1; this._tbSwapped = false; } catch { /* never gates stop */ }`,
  { sentinel: 'tex-bank-early teardown: release the ONE spare pair' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
