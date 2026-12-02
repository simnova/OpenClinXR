#!/usr/bin/env node
// Exact-anchor applier for the XR draw-census (first-eye wall split) diagnostic.
// Target: q72-viewer.mjs after the FULL live chain:
//   viewer.patch + projection-integrated.patch + live-viewer.patch +
//   ward-live/integrated/ward-live.patch (drawEye body untouched by all four,
//   so every anchor below matches the cumulative chain; also composes with the
//   sibling upload-census/tex-reuse/pace-attr stages, whose anchors live in
//   drawTrackedPair-fresh-section / uploadEyeTexture and never in drawEye).
// Idempotent: skips blocks already present. Verifies each anchor exactly once.
// Usage: node apply-draw-census.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
// Flag: ?drawCensus=1, honored ONLY in xr mode. Default absent: stock
// drawTrackedPair/drawEye order and calls byte-identical (one branch check
// per drawEye + one sampler block per drawTrackedPair call; performance.now
// runs ONLY on sampled draws, every 11th drawable pair).
// Stages (CPU wall only, original GL calls preserved in order):
//   sub = getViewSubImage (+ pre-existing validation checks up to bind)
//   fbo = bindFramebuffer + framebufferTexture2D attach
//   chk = checkFramebufferStatus (+ its completeness throw check)
//   ras = pre-existing probeAttachmentEncodingOnce + viewport/state/uniform/drawArrays
//   err = the ONE original getError (no added getError, no new GL calls, no fences)
// Freshness: explicit marker set in drawTrackedPair (isFresh ? 1 : 0) and read
// by drawEye; rows recorded ONLY after the original GL-error throw guard, so a
// failed draw never leaves a valid receipt.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-draw-census.mjs <viewer-dir>'); process.exit(2); }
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

const A = `// Default-off XR draw census: explicit page query drawCensus=1 only,
// honored ONLY in xr mode. Default absent: stock drawTrackedPair/drawEye run
// with byte-identical order and calls (one branch check only, no extra
// timing, no new GL calls, no skipped/delayed draws).
export function hasDrawCensusFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('drawCensus') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

// Bounded per-eye stage rows for the draw census (CPU wall only, never gates draws).
// One row per successful sampled drawEye return: {e:0|1, f:1 fresh|0 held,
// sub/fbo/chk/ras/err ms}. DCAP=512 rows (~256 sampled pairs); oldest evicted.
const DCAP = 512;
function dcQ(a, p) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

`;

// A: unique comment line directly above readFrameStream in stock viewer
// (untouched by viewer/proj/live/ward/upload/tex/pace stages).
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

const B = `
    // Opt-in draw census (?drawCensus=1, xr-only). Default off: flag false,
    // zero rows, pair counter zero. No new GL textures, no new queues,
    // no skipped/delayed draws. Same order/calls as stock when enabled;
    // detailed stage timing runs ONLY on every 11th drawable pair.
    this.drawCensus = hasDrawCensusFlag(globalThis.location?.search) && this.mode === 'xr';
    this._dcPairs = 0; this._dcSample = false; this._dcFresh = 0;
    this.dcRows = [];`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B,
  { sentinel: 'this.drawCensus = hasDrawCensusFlag' });

// C: sampler + explicit freshness marker, right after the isFresh sample in
// drawTrackedPair (present once; live/ward gates sit below it, upload-census
// replacement sits below it, so this composes either way).
replaceOnce('sampler',
  `      const isFresh = fresh && (!this.cachedPair || fresh.poseSeq !== this.cachedPair.poseSeq);`,
  `      const isFresh = fresh && (!this.cachedPair || fresh.poseSeq !== this.cachedPair.poseSeq);
      // Draw census sampling (?drawCensus=1, xr-only): every 11th drawable
      // pair only (prime vs 90 Hz cadence; bounds sync observer perturbation).
      // Explicit freshness marker for the drawEye calls below: 1 = fresh
      // pair path, 0 = held-cache reproject path. Non-drawing calls
      // (coverage rejects, fixture/live early returns) consume a sample slot
      // but push no rows; rows are pushed only by drawEye on success.
      try {
        const _dcWillDraw = !!isFresh || !!(this.cachedPair && this.glReady);
        if (_dcWillDraw) this._dcPairs = (this._dcPairs || 0) + 1;
        this._dcSample = !!this.drawCensus && _dcWillDraw && (this._dcPairs % 11 === 0);
        this._dcFresh = isFresh ? 1 : 0;
      } catch { this._dcSample = false; }`,
  { sentinel: 'Draw census sampling (?drawCensus=1' });

// D1: timer decl + sub-stage start (original call + order preserved exactly).
replaceOnce('draweye-sub-start',
  `    const sub = this.xrBinding.getViewSubImage(this.projLayer, view);`,
  `    const _dc = this.drawCensus && this._dcSample;
    let _dcT = 0, _dcSub = 0, _dcFbo = 0, _dcChk = 0, _dcRas = 0, _dcErr = 0;
    if (_dc) _dcT = performance.now();
    const sub = this.xrBinding.getViewSubImage(this.projLayer, view);`,
  { sentinel: 'const _dc = this.drawCensus && this._dcSample' });

// D2: close sub stage (incl. pre-existing validation checks) at FBO bind.
replaceOnce('draweye-fbo-start',
  `    if (!this.xrFBO) throw new Error('private XR FBO not ready');
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.xrFBO);`,
  `    if (!this.xrFBO) throw new Error('private XR FBO not ready');
    if (_dc) { _dcSub = performance.now() - _dcT; _dcT = performance.now(); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.xrFBO);`,
  { sentinel: '_dcSub = performance.now() - _dcT' });

// D3: close fbo (bind+attach) stage at the framebuffer-status query.
replaceOnce('draweye-chk-start',
  `    const fbStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);`,
  `    if (_dc) { _dcFbo = performance.now() - _dcT; _dcT = performance.now(); }
    const fbStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);`,
  { sentinel: '_dcFbo = performance.now() - _dcT' });

// D4: close chk stage after the completeness guard (original throw kept).
replaceOnce('draweye-ras-start',
  `    if (fbStatus !== gl.FRAMEBUFFER_COMPLETE) throw new Error(\`FBO incomplete: \${fbStatus}\`);`,
  `    if (fbStatus !== gl.FRAMEBUFFER_COMPLETE) throw new Error(\`FBO incomplete: \${fbStatus}\`);
    if (_dc) { _dcChk = performance.now() - _dcT; _dcT = performance.now(); }`,
  { sentinel: '_dcChk = performance.now() - _dcT' });

// D5+D6: close ras (probe + state/uniform + the ONE drawArrays) at getError,
// then close err at the original getError; push ONLY after the original
// GL-error throw guard so a failed draw never leaves a valid receipt.
// Original calls and order preserved; no added GL calls, no added getError.
replaceOnce('draweye-err-push',
  `    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const err = gl.getError();
    if (err !== gl.NO_ERROR) throw new Error(\`GL error eye\${eye}: \${err}\`);`,
  `    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (_dc) { _dcRas = performance.now() - _dcT; _dcT = performance.now(); }
    const err = gl.getError();
    if (_dc) { _dcErr = performance.now() - _dcT; }
    if (err !== gl.NO_ERROR) throw new Error(\`GL error eye\${eye}: \${err}\`);
    if (_dc) { try { this.dcPush(eye, this._dcFresh ? 1 : 0, _dcSub, _dcFbo, _dcChk, _dcRas, _dcErr); } catch { /* never gates draw */ } }`,
  { sentinel: '_dcRas = performance.now() - _dcT' });

// F: row push + compact per-group scorer, ahead of metricsSummary.
const F = `  dcPush(eye, fresh, sub, fbo, chk, ras, err) {
    // One bounded row per successful sampled drawEye return. Witness-only:
    // never throws into the draw path (caller guards with try/catch).
    // CPU wall only: values are performance.now deltas around the original
    // calls; they do NOT imply device/GPU stage completion.
    this.dcRows.push({ e: eye, f: fresh ? 1 : 0, sub, fbo, chk, ras, err });
    while (this.dcRows.length > DCAP) this.dcRows.shift();
  }

  drawCensusSummary() {
    // Per-group stage CPU walls over sampled successful draws only.
    // Groups: Lf = left fresh, Rf = right fresh, Lh = left held, Rh = right held.
    // Homography/upload walls are NOT re-timed here: joint with sibling
    // ?uploadCensus=1 census (upL/upR/drawL/drawR) on the same arm.
    const grp = (e, f) => this.dcRows.filter((r) => r.e === e && r.f === (f ? 1 : 0));
    const walls = (rows, k) => rows.map((r) => r[k]);
    const cell = (e, f) => {
      const rows = grp(e, f);
      const tot = rows.map((r) => r.sub + r.fbo + r.chk + r.ras + r.err);
      return {
        n: rows.length,
        subP50Ms: dcQ(walls(rows, 'sub'), 0.5), subP95Ms: dcQ(walls(rows, 'sub'), 0.95),
        fboP50Ms: dcQ(walls(rows, 'fbo'), 0.5), fboP95Ms: dcQ(walls(rows, 'fbo'), 0.95),
        chkP50Ms: dcQ(walls(rows, 'chk'), 0.5), chkP95Ms: dcQ(walls(rows, 'chk'), 0.95),
        rasP50Ms: dcQ(walls(rows, 'ras'), 0.5), rasP95Ms: dcQ(walls(rows, 'ras'), 0.95),
        errP50Ms: dcQ(walls(rows, 'err'), 0.5), errP95Ms: dcQ(walls(rows, 'err'), 0.95),
        totP50Ms: dcQ(tot, 0.5), totP95Ms: dcQ(tot, 0.95),
      };
    };
    const freshRows = this.dcRows.filter((r) => r.f === 1).length;
    return {
      optIn: !!this.drawCensus,
      sampleEvery: 11,
      pairs: this._dcPairs || 0,
      rows: this.dcRows.length,
      freshRows,
      heldRows: this.dcRows.length - freshRows,
      Lf: cell(0, 1), Rf: cell(1, 1), Lh: cell(0, 0), Rh: cell(1, 0),
      note: 'CPU wall only; does not imply device/GPU stage completion',
    };
  }

`;
insertOnce('scorer', '  metricsSummary() {', F, { before: true });

// G: expose compact census object in the end-of-run summary (output once).
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      drawCensus: this.drawCensus ? this.drawCensusSummary() : { optIn: false },',
  { sentinel: 'drawCensus: this.drawCensus' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
