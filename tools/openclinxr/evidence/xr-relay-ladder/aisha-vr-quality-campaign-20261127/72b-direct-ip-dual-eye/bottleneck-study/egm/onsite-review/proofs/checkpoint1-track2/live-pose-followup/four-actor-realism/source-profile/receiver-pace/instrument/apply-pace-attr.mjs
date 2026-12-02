#!/usr/bin/env node
// Exact-anchor applier for the XR receiver-pacing attribution probe.
// Target: q72-viewer.mjs (stock). Idempotent: skips blocks already present.
// Verifies each anchor is present exactly once, else fails loudly.
// Usage: node apply-pace-attr.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-pace-attr.mjs <viewer-dir>'); process.exit(2); }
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

const A = `// Default-off XR receiver-pacing attribution: explicit page query paceAttr=1 only,
// honored ONLY in xr mode. Default absent: zero behavior change (no extra timing,
// no extra rings, no GPU queries, no skipped draws).
export function hasPaceAttrFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('paceAttr') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

// ---- Receiver-pacing attribution helpers (bounded, CPU-only default) ----
const PACE_CAP = 512; // bounded per-class rings (no per-frame remote observation)
function pacePush(arr, v) { arr.push(v); if (arr.length > PACE_CAP) arr.shift(); }
export function paceQ(a, p) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
export function paceMean(a) { if (!a.length) return 0; let s = 0; for (const v of a) s += v; return s / a.length; }

`;

// A: unique comment line directly above readFrameStream in stock viewer.
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

const B = `
    // Receiver-pacing attribution (opt-in ?paceAttr=1, xr-only). Default off:
    // flag false, rings empty, counters zero. Separation is by receipts
    // (zero-shift identity): fresh draws are NEVER skipped by this probe.
    this.paceAttr = hasPaceAttrFlag(globalThis.location?.search) && this.mode === 'xr';
    this.paceGpu = new URLSearchParams(globalThis.location?.search).get('paceGpu') === '1' && this.paceAttr;
    this.paceXrDt = [];
    this.paceSampleDt = [];
    this.paceFreshWall = [];
    this.paceHeldWall = [];
    this.paceDecodeLag = [];
    this.paceNextAfterFresh = [];
    this.paceNextAfterHeld = [];
    this.paceNextAfterNone = [];
    this.paceFreshN = 0; this.paceHeldN = 0; this.paceNoneN = 0;
    this.paceGpuUnsupported = null;
    this.paceGpuSparseN = 0;
    this._pacePrevT = 0; this._pacePrevSample = 0; this._pacePrevClass = '';
    this._paceLastClass = 'none';`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B);

// C: decode-callback lag per eye.
insertOnce('decode-lag',
  '    frame._poseSeq = h.poseSeq; frame._epoch = h.epoch;',
  '\n    if (this.paceAttr) { try { pacePush(this.paceDecodeLag, now - (h._recvMs ?? now)); } catch { /* bounded only */ } }',
  { before: true, sentinel: 'pacePush(this.paceDecodeLag' });

// D1: interval capture at RAF entry (zero-shift: attribute NEXT interval to CURRENT class later).
insertOnce('raf-entry',
  '    const sampleMs = performance.now();',
  `
    if (this.paceAttr && this._pacePrevT) {
      try {
        const dt = t - this._pacePrevT, sdt = sampleMs - this._pacePrevSample;
        if (Number.isFinite(dt) && dt > 0 && dt < 250) {
          pacePush(this.paceXrDt, dt);
          pacePush(this.paceSampleDt, sdt);
          if (this._pacePrevClass === 'fresh') pacePush(this.paceNextAfterFresh, dt);
          else if (this._pacePrevClass === 'held') pacePush(this.paceNextAfterHeld, dt);
          else pacePush(this.paceNextAfterNone, dt);
        }
      } catch { /* never gates RAF */ }
    }`);

// D2: advance prev at RAF exit (covers both tracked and untracked frames).
replaceOnce('raf-exit',
  '    } else {\n      // Tracked RAF with no views: no draw, no pose uplink beyond latest.\n    }',
  '    } else {\n      // Tracked RAF with no views: no draw, no pose uplink beyond latest.\n      if (this.paceAttr) this._paceLastClass = ' + "'none'" + ';\n    }\n    if (this.paceAttr) {\n      if (this._paceLastClass === ' + "'none'" + ') this.paceNoneN++;\n      this._pacePrevT = t; this._pacePrevSample = sampleMs; this._pacePrevClass = this._paceLastClass;\n    }',
  { sentinel: 'this._pacePrevClass = this._paceLastClass' });

// E1: wall baseline + default class at draw entry.
replaceOnce('draw-entry',
  '    // timestamps (drawTimes) are distinct from RAF cadence (rafTimes).\n    const now = performance.now();',
  "    // timestamps (drawTimes) are distinct from RAF cadence (rafTimes).\n    const now = performance.now();\n    const paceT0 = this.paceAttr ? now : 0;\n    if (this.paceAttr) this._paceLastClass = 'none';",
  { sentinel: 'const paceT0' });

// E1b: drop the duplicated original line pair produced above (keep exactly one
// `const now` line): collapse the doubled lines back to a single declaration.
{
  const doubled = '    const now = performance.now();\n    const now = performance.now();';
  if (src.includes(doubled)) src = src.replace(doubled, '    const now = performance.now();');
}

// E2: fresh wall after both-eye draws.
replaceOnce('fresh-wall',
  '        for (let eye = 0; eye < 2; eye++) {\n          this.drawEye(eye, views[eye], Hs[eye]);\n        }\n        this.submittedPairs++;',
  "        for (let eye = 0; eye < 2; eye++) {\n          this.drawEye(eye, views[eye], Hs[eye]);\n        }\n        if (this.paceAttr) {\n          try { pacePush(this.paceFreshWall, performance.now() - paceT0); this.notePaceGpuOnce(); } catch { /* never gates draw */ }\n          this._paceLastClass = 'fresh'; this.paceFreshN++;\n        }\n        this.submittedPairs++;",
  { sentinel: 'pacePush(this.paceFreshWall' });

// E3: held wall after reproject draws.
replaceOnce('held-wall',
  '        for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], Hs[eye]);\n        this.reprojectDraws++;',
  "        for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], Hs[eye]);\n        if (this.paceAttr) {\n          try { pacePush(this.paceHeldWall, performance.now() - paceT0); } catch { /* never gates draw */ }\n          this._paceLastClass = 'held'; this.paceHeldN++;\n        }\n        this.reprojectDraws++;",
  { sentinel: 'pacePush(this.paceHeldWall' });

// F: GPU-safe stub + compact scorer, ahead of metricsSummary.
const F = `  notePaceGpuOnce() {
    // Sparse GPU-timer gate: CPU wall is the claim; GPU timers stay OFF in
    // immersive by default (same rules as source: never disturb the XR FBO).
    // With ?paceGpu=1 we probe extension presence exactly once and report,
    // but issue no timer queries around XR draws (unsafe to fence the
    // compositor path). Census string only, never a timing claim.
    if (!this.paceAttr || !this.paceGpu || this.paceGpuUnsupported) return;
    try {
      const gl = this.gl;
      const ext = gl ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
      this.paceGpuUnsupported = ext ? 'deferred-immersive-unsafe (CPU wall only)' : 'no-timer-ext';
    } catch (e) { this.paceGpuUnsupported = 'probe-failed'; }
  }

  paceSummary() {
    // Compact attribution score from bounded rings (XR RAF intervals split by
    // zero-shift identity of the CURRENT frame's work vs the NEXT interval).
    const freshMean = paceMean(this.paceNextAfterFresh);
    const heldMean = paceMean(this.paceNextAfterHeld);
    const delta = freshMean - heldMean;
    const freshWallP95 = paceQ(this.paceFreshWall, 0.95);
    let verdict = 'INSUFFICIENT_N';
    if (this.paceNextAfterFresh.length >= 30 && this.paceNextAfterHeld.length >= 30) {
      if (Math.abs(delta) < 0.3) verdict = 'RECEIVER_IDLE';
      else if (freshWallP95 >= 2) verdict = 'UPLOAD_BOUND';
      else if (delta >= 1) verdict = 'SCHEDULING_LIKELY';
      else verdict = 'MIXED';
    }
    return {
      optIn: !!this.paceAttr,
      nFresh: this.paceFreshN, nHeld: this.paceHeldN, nNone: this.paceNoneN,
      xrDtP50Ms: paceQ(this.paceXrDt, 0.5), xrDtP95Ms: paceQ(this.paceXrDt, 0.95),
      freshWallP50Ms: paceQ(this.paceFreshWall, 0.5), freshWallP95Ms: freshWallP95,
      heldWallP95Ms: paceQ(this.paceHeldWall, 0.95),
      decodeLagP95Ms: paceQ(this.paceDecodeLag, 0.95),
      nextAfterFreshMeanMs: freshMean, nextAfterHeldMeanMs: heldMean,
      attributionDeltaMs: delta, verdict,
      gpu: this.paceGpuUnsupported,
    };
  }

`;
insertOnce('scorer', '  metricsSummary() {', F, { before: true });

// G: expose compact pace object in the end-of-run summary (output once at end).
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      pace: this.paceAttr ? this.paceSummary() : { optIn: false },');

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
