#!/usr/bin/env node
// Exact-anchor applier for the texture-bank optical quality witness.
// Target: q72-viewer.mjs AFTER the FULL cumulative receiver chain +
// apply-tex-bank-early.mjs LAST (census / frozen / draw-census / early-raf
// siblings compose: anchors below live outside their hunks). FAILS CLOSED
// (ANCHOR_MISSING, non-zero exit, no partial edit) when the bank stage is
// absent, so the witness can never run without the actual bank paths pinned.
// Idempotent: skips blocks already present. Verifies each anchor present
// exactly once.
// Usage: node apply-tex-bank-optical.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
// Flags: ?texBankEarly=1 (bank, xr-only) + ?texBankOptical=1 (this witness,
// xr-only). Default absent: zero behavior change (two flag checks per fresh
// draw at most, no extra textures, no new queues, no skipped/delayed draws,
// no per-frame remote I/O, no XR opaque target touch).
//
// Design (after-dwell, CDP-armed, hit-only, once per session):
// - ARM (after scored dwell, coordinator CDP only):
//     window.__q72.armTexBankOptical() -> {ok:true} once; second arm or arm
//     when opted out / already done -> {ok:false, reason}. No auto-arm, no
//     per-frame arm, no queue change.
// - FIRE (inside RAF, after verified fresh draw where the bank hit marker is
//   true): at the first fresh success with _tbHit===true while armed and not
//   yet done, run texBankOpticalWitness(fresh) BEFORE the owner closes the
//   VideoFrames (same current pair objects, still open). All other draws run
//   untouched. Miss / unarmed / already-done -> stock path verbatim.
// - WITNESS (synchronous, private ordinary FBO only, never the XR opaque
//   target): upload the SAME current VideoFrames (same objects) into two
//   private reference textures with the SAME SRGB8_ALPHA8 texImage2D command
//   as stock/bank; attach actual sample-bound rtex[0/1] and reference
//   textures to a private FBO with the SAME viewport; readPixels both;
//   byte equality + per-eye FNV digest + nonblack; store only a compact
//   receipt (no pixel retention). Validate + restore GL state/attachments/
//   viewport/pack alignment; release the FBO + reference textures exactly
//   once; never assign references into rtex (no re-use in drawn output).
// - IDENTITY: same source pixel tuple (SRGB8_ALPHA8/RGBA/UNSIGNED_BYTE),
//   same viewport W/H for actual vs reference, exact (epoch,poseSeq,
//   capDigest) pinned per eye-pair. capDigest is FNV over the fresh frames'
//   capture matrices when present, else "seq:epoch" (same objects => exact).
// - BUDGET: try full W/H once (W/H from codedWidth/codedHeight when finite
//   else 1792). On any full-readback failure, fall back to a predeclared
//   crop (full width x TBO_CROP_H=128 rows, origin 0,0) and record
//   full:false/cropped:true: NEVER claims full parity from a crop. Receipt
//   carries which path proved equality.
// - No GPU/timing claims here: CPU proof only (anchors, idempotency,
//   default-inert, mismatch detection, dispose, fail-closed). Device numbers
//   belong to the coordinator's headset-host run.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-tex-bank-optical.mjs <viewer-dir>'); process.exit(2); }
const file = join(dir, 'q72-viewer.mjs');
let src = readFileSync(file, 'utf8');
let applied = 0;

function insertOnce(name, anchor, block, { before = false, sentinel = null } = {}) {
  const sig = sentinel ?? block.slice(0, 64);
  if (src.includes(sig)) { console.log(`SKIP ${name} (already present)`); return; }
  const idx = src.indexOf(anchor);
  if (!anchor || idx < 0) { console.error(`ANCHOR_MISSING ${name}`); process.exit(1); }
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

// Fail closed: the bank stage must already be patched (pins actual paths:
// queue/match/age retain + staged swap + commit/restore). Without it the
// _tbHit marker and rtex bank semantics do not exist.
if (!src.includes('Tex-bank-early consume (?texBankEarly=1, xr-only)')) {
  console.error('ANCHOR_MISSING tex-bank-early consume (apply tex-bank-early first, LAST)');
  process.exit(1);
}
if (!src.includes('try { this.texBankCommit(); }')) {
  console.error('ANCHOR_MISSING texBankCommit (bank fresh-commit required)');
  process.exit(1);
}

// ---------------------------------------------------------------- helpers
const A = `// Default-off texture-bank optical witness: explicit page query
// texBankOptical=1 only, honored ONLY in xr mode, fires ONLY on a verified
// bank-hit fresh draw AFTER a one-shot CDP arm (post-scored-dwell). Default
// absent: stock retain/RAF run with byte-identical order and calls (flag
// checks only, no spare/reference textures, no FBO, no readPixels, no new
// queues, no skipped/delayed draws, no XR opaque target touch).
export function hasTexBankOpticalFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('texBankOptical') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

// Predeclared crop height for the budget fallback (full width x TBO_CROP_H,
// origin 0,0). A cropped receipt NEVER claims full parity (full:false).
const TBO_CROP_H = 128;
// Compact FNV-1a over bytes -> 8-hex digest (receipts only, no pixels kept).
export function tboDigest(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
}

`;
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

// ---------------------------------------------------------------- ctor state
const B = `
    // Tex-bank optical witness (?texBankOptical=1, xr-only, bank-hit-only).
    // Default off: flag false, never armed, never fired, receipt null, no
    // private FBO/reference textures ever allocated. Opt-in: armable once
    // per session via armTexBankOptical() (CDP, after scored dwell); fires at
    // most once, at the first verified fresh draw with _tbHit true, before
    // the owner closes the current VideoFrames. Counters kept for final CDP.
    this.texBankOptical = hasTexBankOpticalFlag(globalThis.location?.search) && this.mode === 'xr';
    this._tboArmed = false;  // CDP arm latched (one-shot per session)
    this._tboDone = false;   // witness ran or failed once (never re-runs)
    this._tboFbo = null; this._tboRef = null; // private witness allocations (released once, never drawn)
    this.texBankOpticalRuns = 0;   // witness executions (0 or 1)
    this.texBankOpticalErrors = 0; // witness failures (attach/read/validate)
    this.texBankOpticalReceipt = null; // compact receipt only (no pixels)`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B,
  { sentinel: 'this.texBankOptical = hasTexBankOpticalFlag' });

// ------------------------------------------------------- RAF hit-only fire
// Anchor is the bank fresh-commit line (unique: only the bank stage writes
// it). At this point _tbHit is in scope (defined at consume), the draws
// succeeded, rtex points at the staged bank on a hit, and fresh.L/R are
// still open (owner closes below). Witness runs synchronously here, once.
replaceOnce('optical-fire',
  `        try { this.texBankCommit(); } catch { /* never gates success */ }`,
  `        try { this.texBankCommit(); } catch { /* never gates success */ }
        // Tex-bank optical witness (after-dwell, CDP-armed once, hit-only):
        // first verified fresh draw with _tbHit true runs the private-FBO
        // actual-vs-reference comparison on the SAME current VideoFrames
        // before the owner closes them below. Unarmed / already-done / miss
        // falls through with zero behavior change.
        try { if (this._tboArmed && !this._tboDone && _tbHit) { try { this.texBankOpticalWitness(fresh); } catch { /* counted inside */ } } } catch { /* never gates success */ }`,
  { sentinel: 'Tex-bank optical witness (after-dwell, CDP-armed once, hit-only)' });

// ------------------------------------------------------------------ methods
const F = `  armTexBankOptical() {
    // One-shot CDP arm, callable after scored dwell only (coordinator).
    // Returns {ok:true} exactly once per session; every other call returns
    // {ok:false, reason} and changes nothing. Never allocates, never draws,
    // never touches queues or XR targets.
    try {
      if (!this.texBankOptical) return { ok: false, reason: 'opt-out' };
      if (this._tboDone) return { ok: false, reason: 'already-done' };
      if (this._tboArmed) return { ok: false, reason: 'already-armed' };
      this._tboArmed = true;
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'arm-throw' }; }
  }

  tboCapDigest(fresh) {
    // Exact pair identity: FNV over capture matrices when present, else
    // "seq:epoch". Same VideoFrame objects => same digest by construction;
    // any supersede/alias changes the digest and fails the receipt match.
    try {
      const parts = [String(fresh.epoch), String(fresh.poseSeq)];
      for (const fr of [fresh.L, fresh.R]) {
        try {
          if (fr && fr._capC2W && fr._capProj) parts.push([].join.call(fr._capC2W, ',') + '|' + [].join.call(fr._capProj, ','));
          else if (fr && fr._capC2W) parts.push([].join.call(fr._capC2W, ','));
        } catch { parts.push('unknown'); }
      }
      const s = parts.join(';');
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
      return ('0000000' + (h >>> 0).toString(16)).slice(-8);
    } catch { return 'error'; }
  }

  tboFrameWH(frame) {
    // Full-raster W/H: coded size when finite, else visible rect, else 1792
    // (the pinned eye raster). Same W/H drives actual + reference viewports.
    try {
      const cw = frame && frame.codedWidth, ch = frame && frame.codedHeight;
      if (Number.isFinite(cw) && Number.isFinite(ch) && cw > 0 && ch > 0) return [cw | 0, ch | 0];
      const vr = frame && frame.visibleRect;
      if (vr && Number.isFinite(vr.width) && Number.isFinite(vr.height) && vr.width > 0 && vr.height > 0) return [vr.width | 0, vr.height | 0];
    } catch { /* fall through */ }
    return [1792, 1792];
  }

  texBankOpticalWitness(fresh) {
    // After-dwell hit-only comparison: actual sample-bound rtex[0/1] vs two
    // reference conventional same-current-VideoFrame texImage2D uploads, on
    // a private ordinary FBO (never the XR opaque target). Same source
    // pixel tuple (SRGB8_ALPHA8/RGBA/UNSIGNED_BYTE), same viewport, exact
    // (epoch,poseSeq,capDigest). Reads pixels both sides, records byte
    // equality + per-eye digest/nonblack, keeps only the compact receipt.
    // Validates + restores GL state/attachments/viewport/pack alignment,
    // releases allocations exactly once, never re-uses references in drawn
    // output, never closes frames (owner closes below), never touches XR
    // opaque layer textures (no opaque-target access anywhere in this method).
    if (this._tboDone) return;
    this._tboDone = true; // once per session even on failure (fail closed)
    this._tboArmed = false;
    const receipt = { fired: true, ok: false, full: false, cropped: false, w: 0, h: 0, epoch: 0, poseSeq: 0, capDigest: null, eyes: [], error: null };
    try {
      if (!this.texBankOptical) { receipt.error = 'opt-out'; throw new Error('opt-out'); }
      if (!fresh || !fresh.L || !fresh.R) { receipt.error = 'bad-pair'; throw new Error('bad-pair'); }
      const gl = this.gl;
      if (!gl || !this.glReady || !this.rtex || !this.rtex[0] || !this.rtex[1]) { receipt.error = 'gl-not-ready'; throw new Error('gl-not-ready'); }
      const epoch = fresh.epoch, seq = fresh.poseSeq;
      const capDigest = this.tboCapDigest(fresh);
      let W = 1792, H = 1792;
      try { const wh = this.tboFrameWH(fresh.L); W = wh[0]; H = wh[1]; } catch { /* pinned fallback */ }
      receipt.w = W; receipt.h = H; receipt.epoch = epoch; receipt.poseSeq = seq; receipt.capDigest = capDigest;
      // Save GL state touched below (bindings + viewport + pack/unpack).
      let prevFb = null, prevTx = null, prevVp = null, prevPack = 4, prevUnpack = 4;
      try { prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING); } catch { prevFb = null; }
      try { prevTx = gl.getParameter(gl.TEXTURE_BINDING_2D); } catch { prevTx = null; }
      try { prevVp = gl.getParameter(gl.VIEWPORT); } catch { prevVp = null; }
      try { prevPack = gl.getParameter(gl.PACK_ALIGNMENT); } catch { prevPack = 4; }
      try { prevUnpack = gl.getParameter(gl.UNPACK_ALIGNMENT); } catch { prevUnpack = 4; }
      // Private witness allocations (never drawn, never assigned to rtex).
      const fbo = gl.createFramebuffer();
      const ref0 = gl.createTexture(), ref1 = gl.createTexture();
      if (!fbo || !ref0 || !ref1) { receipt.error = 'alloc-fail'; throw new Error('alloc-fail'); }
      this._tboFbo = fbo; this._tboRef = [ref0, ref1];
      try {
        for (const t of [ref0, ref1]) {
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        }
        // Reference uploads: SAME conventional command as stock/bank, from
        // the SAME current VideoFrame objects (no clone, no queue change).
        gl.bindTexture(gl.TEXTURE_2D, ref0);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, fresh.L);
        gl.bindTexture(gl.TEXTURE_2D, ref1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, fresh.R);
      } catch (e) { receipt.error = 'ref-upload:' + ((e && e.message) || e); throw new Error(receipt.error); }
      const readOne = (tex, w, h) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('fbo-incomplete:' + st);
        gl.viewport(0, 0, w, h);
        const px = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      };
      const summarize = (px) => {
        let nonBlack = 0;
        for (let i = 0; i < px.length; i += 4) { if (px[i] || px[i + 1] || px[i + 2]) nonBlack++; }
        return { digest: tboDigest(px), nonBlack, n: px.length };
      };
      const eyesEqual = [];
      let usedCrop = false, usedW = W, usedH = H;
      // Try full W/H once after the match; on any failure use the
      // predeclared crop (full width x TBO_CROP_H). Cropped equality NEVER
      // sets full:true (no false full parity claim).
      let fullPx = null;
      try {
        const aL = readOne(this.rtex[0], W, H);
        const rL = readOne(ref0, W, H);
        const aR = readOne(this.rtex[1], W, H);
        const rR = readOne(ref1, W, H);
        fullPx = [aL, rL, aR, rR];
      } catch (e) {
        usedCrop = true; usedW = W; usedH = Math.min(H, TBO_CROP_H);
        receipt.error = 'full-read-fallback:' + ((e && e.message) || e);
      }
      if (!usedCrop) {
        const [aL, rL, aR, rR] = fullPx;
        for (let eye = 0; eye < 2; eye++) {
          const a = eye === 0 ? aL : aR, r = eye === 0 ? rL : rR;
          let eq = a.length === r.length;
          if (eq) { for (let i = 0; i < a.length; i++) { if (a[i] !== r[i]) { eq = false; break; } } }
          const sa = summarize(a), sr = summarize(r);
          eyesEqual.push({ eye, equal: eq && sa.digest === sr.digest, actualDigest: sa.digest, refDigest: sr.digest, nonBlackActual: sa.nonBlack, nonBlackRef: sr.nonBlack, bytes: sa.n });
        }
        receipt.full = true; receipt.cropped = false; usedW = W; usedH = H;
        receipt.ok = eyesEqual.length === 2 && eyesEqual.every((e) => e.equal);
        if (!receipt.ok && !receipt.error) receipt.error = 'byte-mismatch-full';
      } else {
        const aL = readOne(this.rtex[0], usedW, usedH);
        const rL = readOne(ref0, usedW, usedH);
        const aR = readOne(this.rtex[1], usedW, usedH);
        const rR = readOne(ref1, usedW, usedH);
        const arr = [aL, rL, aR, rR];
        for (let eye = 0; eye < 2; eye++) {
          const a = eye === 0 ? arr[0] : arr[2], r = eye === 0 ? arr[1] : arr[3];
          let eq = a.length === r.length;
          if (eq) { for (let i = 0; i < a.length; i++) { if (a[i] !== r[i]) { eq = false; break; } } }
          const sa = summarize(a), sr = summarize(r);
          eyesEqual.push({ eye, equal: eq && sa.digest === sr.digest, actualDigest: sa.digest, refDigest: sr.digest, nonBlackActual: sa.nonBlack, nonBlackRef: sr.nonBlack, bytes: sa.n });
        }
        receipt.full = false; receipt.cropped = true; receipt.w = usedW; receipt.h = usedH;
        receipt.ok = false; // crops never prove full parity
        receipt.cropEqual = eyesEqual.length === 2 && eyesEqual.every((e) => e.equal);
        if (!receipt.error) receipt.error = receipt.cropEqual ? 'cropped-equal-only' : 'byte-mismatch-crop';
      }
      receipt.eyes = eyesEqual;
      // Restore GL state/attachments exactly (private FBO unbound first).
      try { gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb); } catch { /* restore-only */ }
      try { gl.bindTexture(gl.TEXTURE_2D, prevTx); } catch { /* restore-only */ }
      try { if (prevVp) gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]); } catch { /* restore-only */ }
      try { gl.pixelStorei(gl.PACK_ALIGNMENT, prevPack); } catch { /* restore-only */ }
      try { gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevUnpack); } catch { /* restore-only */ }
      // Release private allocations exactly once; never re-use references
      // in drawn output (rtex untouched throughout).
      try { gl.deleteFramebuffer(fbo); } catch { /* release-only */ }
      try { gl.deleteTexture(ref0); } catch { /* release-only */ }
      try { gl.deleteTexture(ref1); } catch { /* release-only */ }
      this._tboFbo = null; this._tboRef = null;
      try { this.texBankOpticalRuns++; } catch { /* counter-only */ }
      if (!receipt.ok && receipt.cropped == false) { try { this.texBankOpticalErrors++; } catch { /* counter-only */ } }
      if (receipt.cropped) { try { this.texBankOpticalErrors++; } catch { /* counter-only */ } }
    } catch (e) {
      if (!receipt.error) receipt.error = String((e && e.message) || e).slice(0, 120);
      try { this.texBankOpticalErrors++; } catch { /* counter-only */ }
      // Best-effort restore + release on failure (never gates draws).
      try {
        const gl = this.gl;
        if (gl) {
          if (this._tboFbo) { try { gl.deleteFramebuffer(this._tboFbo); } catch { /* noop */ } }
          if (this._tboRef) { for (const t of this._tboRef) { try { gl.deleteTexture(t); } catch { /* noop */ } } }
        }
      } catch { /* release-only */ }
      try { this._tboFbo = null; this._tboRef = null; } catch { /* noop */ }
      try { this.texBankOpticalRuns++; } catch { /* counter-only */ }
    }
    try { this.texBankOpticalReceipt = receipt; } catch { /* witness-only */ }
  }

  texBankOpticalSummary() {
    // Compact receipt for the single final CDP readback (no pixels, no
    // per-frame I/O). ok:true ONLY on full-raster byte equality for BOTH
    // eyes on the SAME current pair (same epoch/poseSeq/capDigest).
    return {
      optIn: !!this.texBankOptical,
      armed: !!this._tboArmed,
      done: !!this._tboDone,
      runs: this.texBankOpticalRuns,
      errors: this.texBankOpticalErrors,
      receipt: this.texBankOpticalReceipt,
    };
  }

`;
insertOnce('methods', '  metricsSummary() {', F, { before: true });

// ------------------------------------------------------------- metrics field
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      texBankOptical: this.texBankOptical ? this.texBankOpticalSummary() : { optIn: false },',
  { sentinel: 'texBankOptical: this.texBankOptical ? this.texBankOpticalSummary()' });

// ------------------------------------------------------------------ stop()
// Anchor on the bank teardown (pins bank-pathed chain): disarm, release any
// private witness allocations, keep the compact receipt + counters for the
// final CDP readback. Never touches committed banks or queues.
replaceOnce('stop-dispose',
  '    if (this._tbTex) { // tex-bank-early teardown: release the ONE spare pair; keep counters for final CDP',
  '    if (this._tboFbo || this._tboRef) { // tex-bank-optical teardown: release private witness allocations once; keep receipt for final CDP\n      try {\n        const _tbogl = this.gl;\n        if (_tbogl) {\n          if (this._tboFbo) { try { _tbogl.deleteFramebuffer(this._tboFbo); } catch { /* noop */ } }\n          if (this._tboRef) { for (const _tbotx of this._tboRef) { try { _tbogl.deleteTexture(_tbotx); } catch { /* noop */ } } }\n        }\n      } catch { /* never gates stop */ }\n      this._tboFbo = null; this._tboRef = null;\n    }\n    try { this._tboArmed = false; } catch { /* never gates stop */ }\n    if (this._tbTex) { // tex-bank-early teardown: release the ONE spare pair; keep counters for final CDP',
  { sentinel: 'tex-bank-optical teardown: release private witness allocations once' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
