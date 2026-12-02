#!/usr/bin/env node
// Exact-anchor applier for the frozen-upload render-only control diagnostic.
// Target: q72-viewer.mjs on the FULL cumulative receiver chain (stock viewer
// patch + projection-integrated + pace-attr applier + tex-reuse applier +
// live-viewer.patch + ward-live.patch + upload-census applier, in that order).
// Idempotent: skips blocks already present. Verifies each anchor present
// exactly once, else fails loudly (fail-closed: never half-applies).
// Usage: node apply-frozen-upload.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
// Flag: ?frozenUpload=1, honored ONLY in xr mode. Optional gate ?frozenAfter=N
// (default 30, clamped 1..100000). Default absent: zero behavior change.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-frozen-upload.mjs <viewer-dir>'); process.exit(2); }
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

const A = `// Default-off frozen-upload render-only control: explicit page query
// frozenUpload=1 only, honored ONLY in xr mode. Optional gate frozenAfter=N
// (default 30 verified fresh uploads, clamped 1..100000). Default absent:
// zero behavior change (single flag check per RAF, no extra textures, no new
// queues, no skipped/delayed draws before latch). After latch (arm B): new
// fresh pairs are counted as would-be-fresh, closed safely, never uploaded,
// never admitted as fresh; held draws reuse the frozen GPU textures with the
// current per-eye H projection. No quality or fresh-rate claim on B.
export function hasFrozenUploadFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('frozenUpload') === '1') return true;
  } catch { /* no page query */ }
  return false;
}
export function frozenAfterN(pageSearch, dflt = 30) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    const raw = q.get('frozenAfter');
    if (raw === null) return dflt;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(100000, Math.max(1, n));
  } catch { return dflt; }
}

// Bounded frozen witness (never gates draws, never per-frame remote I/O).
const FROZEN_CAP = 512;
function frozenPush(arr, v) { arr.push(v); if (arr.length > FROZEN_CAP) arr.shift(); }

`;

// A: unique comment line directly above readFrameStream (untouched by
// pace/tex/live/ward/census stages: composes after them either way).
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

const B = `
    // Frozen-upload render-only control (?frozenUpload=1, xr-only). Default off:
    // flag false, latch false, counters zero, receipts empty. No new GL textures,
    // no new queues, no opaque XR texture transfer. Gate counts verified fresh
    // uploads only (both textures installed via uploadEyeTexture + both drawEye
    // returns on the same fresh epoch/poseSeq). One-way latch, teardown-safe.
    this.frozenUpload = hasFrozenUploadFlag(globalThis.location?.search) && this.mode === 'xr';
    this.frozenAfter = frozenAfterN(globalThis.location?.search, 30);
    this.frozenActive = false; // latched once gate met + cachedPair installed
    this.frozenWouldBeFresh = 0; // arriving fresh pairs skipped post-latch (closed, never uploaded)
    this.frozenHeldDraws = 0; // held draws from frozen GPU textures post-latch (current-H)
    this.frozenOutOfRange = 0; // frozen held coverage rejects (fixed capture vs moving head)
    this.frozenPoseSeq = 0; // frozen source identity: fixed capture pose at latch
    this.frozenEpoch = 0;
    this.frozenReceipts = []; // bounded witness (FROZEN_CAP), CDP-once via summary
    this.frozenReceiptCap = FROZEN_CAP;`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B,
  { sentinel: 'this.frozenUpload = hasFrozenUploadFlag' });

// C: frozen intercept at fresh-pair entry (FULL-chain triple anchor, unique).
// Pre-freeze: falls through to the stock fresh path untouched (fixture/live/
// census/pace/tex behavior preserved). Post-latch: closes the arriving pair
// safely (decode/deps/ack untouched: VideoFrames closed, latestPair cleared,
// ingress decoders/slots/transport never removed), counts would-be-fresh,
// then draws held from the frozen GPU textures with the current per-eye H.
replaceOnce('frozen-intercept',
  `      const fresh = this.latestPair;
      const isFresh = fresh && (!this.cachedPair || fresh.poseSeq !== this.cachedPair.poseSeq);
      if (isFresh) {`,
  `      const fresh = this.latestPair;
      const isFresh = fresh && (!this.cachedPair || fresh.poseSeq !== this.cachedPair.poseSeq);
      // Frozen-upload arm B (?frozenUpload=1, xr-only, post-latch only).
      // Default off / pre-latch: falls through to the stock fresh path below
      // untouched. Post-latch: never calls uploadEyeTexture, never admits fresh
      // (no submittedPairs/freshUploads/drawTimes/live drawn receipts), never
      // touches projection glyph defaults (same computeReprojectHomography +
      // homographyCoversViewport as the stock held path, same XR FBO via drawEye).
      if (this.frozenUpload && this.frozenActive && isFresh) {
        const _fzSeq = fresh.poseSeq, _fzEpoch = fresh.epoch, _fzXr = this.xrFrames;
        try { fresh.L.close(); } catch { /* noop */ }
        try { fresh.R.close(); } catch { /* noop */ }
        this.latestPair = null;
        try { this.frozenWouldBeFresh++; } catch { /* never gates draw */ }
        if (this.cachedPair && this.glReady) {
          let _fzHs = null, _fzOk = false;
          try {
            _fzHs = views.map((view, eye) => computeReprojectHomography(
              eye === 0 ? this.cachedPair.capC2W_L : this.cachedPair.capC2W_R,
              eye === 0 ? this.cachedPair.capProj_L : this.cachedPair.capProj_R,
              view.transform.matrix, view.projectionMatrix,
            ));
            _fzOk = _fzHs.every(homographyCoversViewport);
          } catch { _fzOk = false; }
          if (!_fzOk) {
            try { this.outOfRange++; } catch { /* never gates draw */ }
            try { this.frozenOutOfRange++; } catch { /* never gates draw */ }
            try { this.recordFrozenReceipt({ seq: _fzSeq, epoch: _fzEpoch, xrFrame: _fzXr, outcome: 'frozen-held-out-of-range', heldDrawn: false, outOfRange: true }); } catch { /* witness-only */ }
            return;
          }
          try {
            for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], _fzHs[eye]);
          } catch (e) { try { this.noteDrawError(e); } catch { /* never gates */ } return; }
          try { this.reprojectDraws++; } catch { /* never gates draw */ }
          try { this.frozenHeldDraws++; } catch { /* never gates draw */ }
          if (this.paceAttr) { try { this._paceLastClass = 'held'; this.paceHeldN++; } catch { /* never gates draw */ } }
          try { this.recordFrozenReceipt({ seq: _fzSeq, epoch: _fzEpoch, xrFrame: _fzXr, outcome: 'frozen-held-draw', heldDrawn: true, outOfRange: false }); } catch { /* witness-only */ }
        } else {
          try { this.recordFrozenReceipt({ seq: _fzSeq, epoch: _fzEpoch, xrFrame: _fzXr, outcome: 'frozen-no-textures', heldDrawn: false, outOfRange: false }); } catch { /* witness-only */ }
        }
        return;
      }
      if (isFresh) {`,
  { sentinel: 'Frozen-upload arm B (?frozenUpload=1' });

// D: one-way latch after a verified fresh install (both textures live in rtex).
// Anchor is the fresh-success cache write (unique: only fresh success installs).
replaceOnce('frozen-latch',
  `        this.cachedPair = {
          poseSeq: fresh.poseSeq, epoch: fresh.epoch,
          capC2W_L: fresh.L._capC2W.slice(), capProj_L: fresh.L._capProj.slice(),
          capC2W_R: fresh.R._capC2W.slice(), capProj_R: fresh.R._capProj.slice(),
        };`,
  `        this.cachedPair = {
          poseSeq: fresh.poseSeq, epoch: fresh.epoch,
          capC2W_L: fresh.L._capC2W.slice(), capProj_L: fresh.L._capProj.slice(),
          capC2W_R: fresh.R._capC2W.slice(), capProj_R: fresh.R._capProj.slice(),
        };
        // Frozen-upload latch (arm B): only after a verified fresh upload+draw
        // installed both textures (both uploadEyeTexture + both drawEye returned
        // above; throws would have skipped this write). Gate: N verified fresh
        // uploads (?frozenAfter=N, default 30). One-way; never unlatches mid-run.
        if (this.frozenUpload && !this.frozenActive) {
          try {
            if ((this.freshUploads >= this.frozenAfter) && this.cachedPair) {
              this.frozenActive = true;
              this.frozenPoseSeq = fresh.poseSeq; this.frozenEpoch = fresh.epoch;
              try { this.recordFrozenReceipt({ seq: fresh.poseSeq, epoch: fresh.epoch, xrFrame: this.xrFrames, outcome: 'frozen-latched', heldDrawn: false, outOfRange: false }); } catch { /* witness-only */ }
            }
          } catch { /* never gates draw */ }
        }`,
  { sentinel: 'Frozen-upload latch (arm B)' });

// E: held-branch frozen counters (FULL-chain anchor incl. pace held snippet,
// unique: only the stock held path has outOfRange+drawEye+paceAttr in sequence).
// No-fresh RAFs post-latch draw from the frozen textures here; counted as held.
replaceOnce('frozen-held-counters',
  `        if (!Hs.every(homographyCoversViewport)) { this.outOfRange++; return; }
        for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], Hs[eye]);
        if (this.paceAttr) {`,
  `        if (!Hs.every(homographyCoversViewport)) { this.outOfRange++; if (this.frozenUpload && this.frozenActive) { try { this.frozenOutOfRange++; } catch { /* never gates draw */ } } return; }
        for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], Hs[eye]);
        if (this.frozenUpload && this.frozenActive) { try { this.frozenHeldDraws++; } catch { /* never gates draw */ } }
        if (this.paceAttr) {`,
  { sentinel: 'if (this.frozenUpload && this.frozenActive) { try { this.frozenHeldDraws' });

// F: bounded witness + compact scorer, ahead of metricsSummary.
const F = `  recordFrozenReceipt(entry) {
    // Bounded per-arrival frozen witness (FROZEN_CAP=512): one small row per
    // would-be-fresh arrival / latch / held outcome post-latch. Witness-only:
    // counters are authoritative, never gates media, never touches timers.
    // Oldest rows evicted past the cap. Never records a fake fresh 'drawn'
    // receipt: outcomes are frozen-* only, invisible to live/fixture scorers.
    try {
      if (!entry) return;
      frozenPush(this.frozenReceipts, entry);
    } catch { /* witness-only */ }
  }

  frozenUploadSummary() {
    // Render-only control summary (one final CDP readback, no per-frame I/O).
    // wouldBeFreshN: arriving fresh pairs skipped post-latch (closed, ack kept).
    // heldDrawsN: held draws from frozen GPU textures post-latch (current-H).
    // Makes NO quality claim (frozen capture is stale by design) and NO fresh
    // rate claim (drawTimes/freshUploads/submittedPairs/live receipts untouched
    // post-latch). Browser-vs-viewer read: XR RAF cadence under B vs A.
    return {
      optIn: !!this.frozenUpload,
      active: !!this.frozenActive,
      gate: this.frozenAfter,
      wouldBeFreshN: this.frozenWouldBeFresh,
      heldDrawsN: this.frozenHeldDraws,
      outOfRangeN: this.frozenOutOfRange,
      poseSeq: this.frozenPoseSeq,
      epoch: this.frozenEpoch,
      receiptN: this.frozenReceipts.length,
      receiptCap: this.frozenReceiptCap,
      receipts: this.frozenReceipts.slice(-8),
    };
  }

`;
insertOnce('scorer', '  metricsSummary() {', F, { before: true });

// G: expose compact frozen object in the end-of-run summary (output once).
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      frozenUpload: this.frozenUpload ? this.frozenUploadSummary() : { optIn: false },',
  { sentinel: 'frozenUpload: this.frozenUpload ? this.frozenUploadSummary()' });

// H: opt-in stop/teardown safety (FULL-chain anchor incl. tex witness line,
// unique: only stop() has wgpuReady+cachedPair+tex-teardown in sequence).
// Counters/receipts are KEPT for the final CDP readback; only the latch resets
// so a later generation never draws frozen. Stock GPU/frame cleanup untouched.
replaceOnce('frozen-stop',
  `    this.wgpuReady = false;
    this.cachedPair = null;
    if (this.texWitness) this.texWitness = [null, null]; // teardown invalidates reuse witness`,
  `    this.wgpuReady = false;
    this.cachedPair = null;
    if (this.texWitness) this.texWitness = [null, null]; // teardown invalidates reuse witness
    if (this.frozenUpload) { try { this.frozenActive = false; } catch { /* never gates stop */ } } // teardown disarms latch; counters kept for final CDP`,
  { sentinel: 'teardown disarms latch' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
