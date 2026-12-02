#!/usr/bin/env node
// Exact-picture-only fresh-draw FBO draw-validation candidate (offline CPU lane).
// Target: q72-viewer.mjs AFTER the FULL live chain + draw-census applier:
//   viewer.patch + projection-integrated.patch + live-viewer.patch +
//   ward-live.patch + apply-draw-census.mjs (drawEye body matches the
//   draw-census PREFLIGHT; uploads/pacing anchors untouched, so this also
//   composes with the sibling upload-census / pace-attr stages whose anchors
//   live in drawTrackedPair-fresh-section / uploadEyeTexture, never in
//   drawEye's status-query region).
// Requires the draw-census sampler marker (this._dcFresh): FAILS CLOSED
// (ANCHOR_MISSING, non-zero exit, no partial edit) when the draw-census
// stage is absent, so freshness is never guessed.
// One factor only: fresh draws skip the explicit synchronous
// checkFramebufferStatus query; held draws (and unknown freshness) keep it.
// The skipped query's verdict arrives via the ONE pre-existing getError
// after drawArrays: WebGL2 validates the draw itself, and drawing to an
// incomplete FBO generates INVALID_FRAMEBUFFER_OPERATION with no pixels
// written (https://registry.khronos.org/webgl/specs/latest/2.0/). The mapped
// FBO-incomplete throw fires BEFORE any census receipt, so a miss can never
// leave a success receipt. No added GL calls, no added getError, no support
// fallback per frame. Default (?fboDrawValidation absent): stock order and
// calls byte-identical (one extra boolean eval per drawEye, no timing).
// Flag: ?fboDrawValidation=1, honored ONLY in xr mode. Default off.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-fbo-draw-validation.mjs <viewer-dir>'); process.exit(2); }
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

// Fail closed on freshness: the draw-census sampler marker must exist, else
// this stage cannot tell fresh from held and must not be staged.
const FRESH_ANCHOR = 'this._dcFresh = isFresh ? 1 : 0;';
if (!src.includes(FRESH_ANCHOR)) { console.error('ANCHOR_MISSING freshness-marker (apply draw-census first)'); process.exit(1); }

const A = `// Default-off fresh-draw FBO draw-validation: explicit page query
// fboDrawValidation=1 only, honored ONLY in xr mode. Default absent: stock
// drawEye order and calls byte-identical (one boolean eval, no extra timing,
// no new GL calls, no skipped/delayed draws). Normative behavior:
// https://registry.khronos.org/webgl/specs/latest/2.0/ (draw-time FBO
// validation; INVALID_FRAMEBUFFER_OPERATION on incomplete draw FBO).
export function hasFboDrawValidationFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('fboDrawValidation') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

`;

// A: unique comment line directly above readFrameStream in stock viewer
// (untouched by viewer/proj/live/ward/upload/tex/pace/draw-census stages).
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

const B = `
    // Opt-in fresh-draw FBO draw-validation (?fboDrawValidation=1, xr-only).
    // Default off: stock query every draw. Enabled: fresh draws skip the
    // explicit checkFramebufferStatus query (draw-time validation + the ONE
    // getError below carries the verdict); held/unknown-freshness draws keep
    // the explicit query (fail closed). No skipped/delayed draws.
    this.fboDrawValidation = hasFboDrawValidationFlag(globalThis.location?.search) && this.mode === 'xr';`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B,
  { sentinel: 'this.fboDrawValidation = hasFboDrawValidationFlag' });

// D: fresh-only query bypass. Replaces the 4-line post-draw-census region
// (fbo-close, query, completeness guard, chk-close) with a branched version.
// Default path (flag off, or held/unknown freshness): query + guard + timing
// identical to the draw-census region it replaces. Bypass path (enabled AND
// fresh): no query; chk stage records 0 so the draw-census Lf/Rf cells show
// the removed query cost explicitly and the validation cost, if any, lands in
// ras (drawArrays/getError) instead. No added GL calls either path.
replaceOnce('draweye-fresh-bypass',
  `    if (_dc) { _dcFbo = performance.now() - _dcT; _dcT = performance.now(); }
    const fbStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (fbStatus !== gl.FRAMEBUFFER_COMPLETE) throw new Error(\`FBO incomplete: \${fbStatus}\`);
    if (_dc) { _dcChk = performance.now() - _dcT; _dcT = performance.now(); }`,
  `    if (_dc) { _dcFbo = performance.now() - _dcT; _dcT = performance.now(); }
    // Fresh-draw FBO draw-validation (?fboDrawValidation=1, xr-only): fresh
    // draws skip the explicit synchronous checkFramebufferStatus query; the
    // draw below still validates (incomplete draw FBO -> the draw generates
    // INVALID_FRAMEBUFFER_OPERATION, no pixels written) and the ONE getError
    // after drawArrays carries the verdict. Held / unknown freshness keeps
    // the explicit query (fail closed). No added GL calls either path.
    const _fvBypass = !!this.fboDrawValidation && this._dcFresh === 1;
    let fbStatus = gl.FRAMEBUFFER_COMPLETE;
    if (!_fvBypass) {
      fbStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (fbStatus !== gl.FRAMEBUFFER_COMPLETE) throw new Error(\`FBO incomplete: \${fbStatus}\`);
    }
    if (_dc) { _dcChk = _fvBypass ? 0 : performance.now() - _dcT; _dcT = performance.now(); }`,
  { sentinel: 'const _fvBypass = !!this.fboDrawValidation' });

// E: map the bypassed verdict. The ONE pre-existing getError is the first and
// only error read after drawArrays (no earlier getError in drawEye clears the
// flag, and checkFramebufferStatus never sets it). Bypass + 0x0506 ->
// same fail-closed FBO-incomplete throw BEFORE any census receipt. Any other
// error (incl. CONTEXT_LOST 0x0507) keeps the stock GL-error throw: no FBO
// claims where GL loses context. A bypassed draw reporting NO_ERROR is NOT
// claimed incomplete here (device conformance cutoff, proven on Quest only).
replaceOnce('draweye-drawerror-map',
  `    const err = gl.getError();
    if (_dc) { _dcErr = performance.now() - _dcT; }
    if (err !== gl.NO_ERROR) throw new Error(\`GL error eye\${eye}: \${err}\`);`,
  `    const err = gl.getError();
    if (_dc) { _dcErr = performance.now() - _dcT; }
    if (_fvBypass && err === gl.INVALID_FRAMEBUFFER_OPERATION) throw new Error(\`FBO incomplete (draw validation) eye\${eye}: \${err}\`);
    if (err !== gl.NO_ERROR) throw new Error(\`GL error eye\${eye}: \${err}\`);`,
  { sentinel: 'FBO incomplete (draw validation)' });

// F: expose the opt-in in the end-of-run summary (readout proves on device
// which arm ran; no per-frame cost).
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      fboDrawValidation: !!this.fboDrawValidation,',
  { sentinel: 'fboDrawValidation: !!this.fboDrawValidation' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
