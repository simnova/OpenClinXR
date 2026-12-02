#!/usr/bin/env node
// Exact-anchor applier for the XR upload-census diagnostic.
// Target: q72-viewer.mjs (stock, or stock + pace-attr + tex-reuse + live +
// ward-live; all anchors below are untouched by those stages, so the applier
// matches the FULL cumulative receiver chain either way). Idempotent: skips
// blocks already present. Verifies each anchor present exactly once.
// Usage: node apply-upload-census.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
// Flag: ?uploadCensus=1, honored ONLY in xr mode. Default absent: stock loops
// byte-identical order/calls (branch only), no extra timing, no new textures,
// no new queues, no skipped/delayed draws, no prediction.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-upload-census.mjs <viewer-dir>'); process.exit(2); }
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

const A = `// Default-off XR upload census: explicit page query uploadCensus=1 only,
// honored ONLY in xr mode. Default absent: stock upload/draw loops run with
// byte-identical order and calls (single branch check only).
export function hasUploadCensusFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('uploadCensus') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

// Bounded per-operation upload census (CPU wall only, never gates draws).
const UCAP = 512; // per-operation rings (no per-frame remote observation)
function ucPush(arr, v) { arr.push(v); if (arr.length > UCAP) arr.shift(); }
export function ucQ(a, p) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

`;

// A: unique comment line directly above readFrameStream in stock viewer
// (untouched by pace/tex/live stages: composes after them either way).
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

const B = `
    // Opt-in upload census (?uploadCensus=1, xr-only). Default off: flag
    // false, rings empty, counter zero. No new GL textures, no new queues,
    // no skipped/delayed draws. Same order/calls as stock when enabled.
    this.uploadCensus = hasUploadCensusFlag(globalThis.location?.search) && this.mode === 'xr';
    this.ucUpL = []; this.ucUpR = []; this.ucDrawL = []; this.ucDrawR = [];
    this.ucFreshTot = []; this.ucFreshN = 0;`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B,
  { sentinel: 'this.uploadCensus = hasUploadCensusFlag' });

// D: timed fresh upload/draw section. Stock order preserved exactly in both
// branches: upload L, upload R, draw L, draw R. Default branch is the stock
// loops verbatim; enabled branch issues the same four calls with per-op CPU
// walls. Errors propagate to the existing outer catch (same close/cache
// semantics); partial pushes are bounded and never gate the draw.
replaceOnce('fresh-upload-census',
  `        // Both homographies valid -> upload both textures, then draw both.
        for (let eye = 0; eye < 2; eye++) {
          const cap = eye === 0 ? fresh.L : fresh.R;
          this.uploadEyeTexture(eye, cap);
        }
        for (let eye = 0; eye < 2; eye++) {
          this.drawEye(eye, views[eye], Hs[eye]);
        }`,
  `        // Both homographies valid -> upload both textures, then draw both.
        // Upload census (?uploadCensus=1, xr-only): identical order and calls,
        // timed per operation only. Default off runs the stock loops below.
        if (!this.uploadCensus) {
          for (let eye = 0; eye < 2; eye++) {
            const cap = eye === 0 ? fresh.L : fresh.R;
            this.uploadEyeTexture(eye, cap);
          }
          for (let eye = 0; eye < 2; eye++) {
            this.drawEye(eye, views[eye], Hs[eye]);
          }
        } else {
          const _ucT0 = performance.now();
          let _ucT = performance.now();
          this.uploadEyeTexture(0, fresh.L);
          try { ucPush(this.ucUpL, performance.now() - _ucT); } catch { /* never gates draw */ }
          _ucT = performance.now();
          this.uploadEyeTexture(1, fresh.R);
          try { ucPush(this.ucUpR, performance.now() - _ucT); } catch { /* never gates draw */ }
          _ucT = performance.now();
          this.drawEye(0, views[0], Hs[0]);
          try { ucPush(this.ucDrawL, performance.now() - _ucT); } catch { /* never gates draw */ }
          _ucT = performance.now();
          this.drawEye(1, views[1], Hs[1]);
          try { ucPush(this.ucDrawR, performance.now() - _ucT); } catch { /* never gates draw */ }
          try { ucPush(this.ucFreshTot, performance.now() - _ucT0); this.ucFreshN++; } catch { /* never gates draw */ }
        }`,
  { sentinel: 'Upload census (?uploadCensus=1' });

// F: compact per-operation scorer, ahead of metricsSummary.
const F = `  uploadCensusSummary() {
    // Per-operation CPU walls for the fresh upload+draw section only.
    // Homography wall is NOT re-timed here: joint with ?paceAttr=1,
    // homogMs ~= paceFreshWall - censusTotal on the same arm.
    return {
      optIn: !!this.uploadCensus,
      n: this.ucFreshN,
      upLp50Ms: ucQ(this.ucUpL, 0.5), upLp95Ms: ucQ(this.ucUpL, 0.95),
      upRp50Ms: ucQ(this.ucUpR, 0.5), upRp95Ms: ucQ(this.ucUpR, 0.95),
      drawLp50Ms: ucQ(this.ucDrawL, 0.5), drawLp95Ms: ucQ(this.ucDrawL, 0.95),
      drawRp50Ms: ucQ(this.ucDrawR, 0.5), drawRp95Ms: ucQ(this.ucDrawR, 0.95),
      totalP50Ms: ucQ(this.ucFreshTot, 0.5), totalP95Ms: ucQ(this.ucFreshTot, 0.95),
    };
  }

`;
insertOnce('scorer', '  metricsSummary() {', F, { before: true });

// G: expose compact census object in the end-of-run summary (output once).
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      uploadCensus: this.uploadCensus ? this.uploadCensusSummary() : { optIn: false },',
  { sentinel: 'uploadCensus: this.uploadCensus' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
