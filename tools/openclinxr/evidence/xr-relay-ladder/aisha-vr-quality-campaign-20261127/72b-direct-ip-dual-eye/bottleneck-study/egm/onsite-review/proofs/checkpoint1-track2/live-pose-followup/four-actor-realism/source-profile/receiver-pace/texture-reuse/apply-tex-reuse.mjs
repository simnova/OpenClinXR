#!/usr/bin/env node
// Exact-anchor applier for the Quest texture-reuse diagnostic.
// Target: q72-viewer.mjs (stock, or stock + pace-attr probe; all anchors below
// are untouched by the pace-attr stage, so the applier matches the FULL
// cumulative receiver chain either way). Idempotent: skips blocks present.
// Verifies each anchor present exactly once, else fails loudly.
// Usage: node apply-tex-reuse.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-tex-reuse.mjs <viewer-dir>'); process.exit(2); }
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

const A = `// Default-off Quest texture-reuse diagnostic: explicit page query texReuse=1 only.
// First upload per eye keeps stock texImage2D (SRGB8_ALPHA8); later uploads with
// exactly matching full raster/pixel semantics reuse the allocation via
// texSubImage2D. Any unknown size / letterbox / format change / reconfigure falls
// back to stock texImage2D. No resizing, no color conversion, no new queues.
export function hasTexReuseFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('texReuse') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

// Exact full raster/pixel identity for safe texSubImage2D reuse. Returns a key
// string only when every visible/coded/display dimension is known, finite, and
// exactly equal (no letterbox/crop); otherwise null (caller falls back to stock
// texImage2D). Format is part of the key when known. No resizing here.
export function texFrameKey(frame) {
  try {
    if (!frame) return null;
    const cw = frame.codedWidth ?? null;
    const ch = frame.codedHeight ?? null;
    const dw = frame.displayWidth ?? null;
    const dh = frame.displayHeight ?? null;
    const vr = frame.visibleRect;
    if (!vr) return null;
    const vw = vr.width ?? null, vh = vr.height ?? null;
    if (!Number.isFinite(cw) || !Number.isFinite(ch) || cw <= 0 || ch <= 0) return null;
    if (!Number.isFinite(dw) || !Number.isFinite(dh)) return null;
    if (!Number.isFinite(vw) || !Number.isFinite(vh)) return null;
    if (dw !== cw || dh !== ch) return null; // letterbox/scale -> no reuse
    if (vw !== cw || vh !== ch) return null; // crop/letterbox -> no reuse
    const fmt = frame.format ?? 'null';
    return cw + 'x' + ch + '/' + dw + 'x' + dh + '/' + vw + 'x' + vh + '/' + fmt;
  } catch { return null; }
}

`;

// A: unique comment line directly above readFrameStream in stock viewer
// (untouched by the pace-attr stage: insert composes after it either way).
insertOnce('flag+helpers', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

const B = `
    // Opt-in texture-reuse diagnostic (?texReuse=1, any mode). Default off:
    // flag false, witnesses null, counters zero. Separate eye textures and
    // native GL context/renderer untouched; product path unchanged.
    this.texReuse = hasTexReuseFlag(globalThis.location?.search);
    this.texWitness = [null, null]; // per-eye exact texFrameKey of allocated storage
    this.texReuseAllocs = 0;  // texImage2D allocations on the enabled path only
    this.texReuseSubImgs = 0; // texSubImage2D reuses on the enabled path only
    this.texReuseFallbacks = 0; // enabled-path unknown-size fallbacks to stock allocate`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B);

// C1: invalidate the reuse witness whenever GL textures are recreated.
insertOnce('witness-recreate',
  '    this.rtex = [gl.createTexture(), gl.createTexture()];',
  '\n    if (this.texWitness) this.texWitness = [null, null]; // GL recreation invalidates reuse witness',
  { sentinel: 'GL recreation invalidates reuse witness' });

// C2: invalidate the reuse witness on stop teardown (never reuse across generations).
insertOnce('witness-stop',
  '    this.wgpuReady = false;\n    this.cachedPair = null;',
  '\n    if (this.texWitness) this.texWitness = [null, null]; // teardown invalidates reuse witness',
  { sentinel: 'teardown invalidates reuse witness' });

// D: reuse-aware upload. Stock path (flag off) is byte-for-byte the current
// behavior. Enabled path: exact-key match -> texSubImage2D on the same
// texture; anything else -> stock texImage2D. Subimage failure falls back to
// one stock re-alloc; double failure throws (never silently black).
replaceOnce('upload-reuse',
  `  uploadEyeTexture(eye, frame) {
    const gl = this.gl;
    if (!gl || !this.rtex) throw new Error('GL textures not ready');
    gl.bindTexture(gl.TEXTURE_2D, this.rtex[eye]);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    } catch (e) { throw new Error(\`texImage2D eye\${eye}: \${(e && e.message) || e}\`); }
  }`,
  `  uploadEyeTexture(eye, frame) {
    const gl = this.gl;
    if (!gl || !this.rtex) throw new Error('GL textures not ready');
    gl.bindTexture(gl.TEXTURE_2D, this.rtex[eye]);
    // Stock path (default): exact current behavior, no witness, no counters.
    if (!this.texReuse) {
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      } catch (e) { throw new Error(\`texImage2D eye\${eye}: \${(e && e.message) || e}\`); }
      return;
    }
    if (eye !== 0 && eye !== 1) throw new Error('eye 0/1');
    // Enabled path: reuse allocation only on exact full raster/pixel match.
    const key = texFrameKey(frame);
    const wit = this.texWitness ? this.texWitness[eye] : null;
    if (key !== null && wit !== null && key === wit) {
      try {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      } catch (e) {
        // Proven-fail guard: subimage failed -> one stock re-alloc with the
        // same sRGB storage and params. Double failure throws so GL error
        // gating / result fallback never silently accepts black.
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
        } catch (e2) { throw new Error(\`texSubImage2D+realloc eye\${eye}: \${(e2 && e2.message) || e2} (subimage: \${(e && e.message) || e})\`); }
        this.texReuseAllocs++;
        this.texWitness[eye] = key;
        return;
      }
      this.texReuseSubImgs++;
      return;
    }
    // First upload, raster change, unknown size/letterbox/format, or witness
    // reset: stock texImage2D allocation (preserves sRGB storage, unpack
    // flags, dimensions; pose identity stays caller-owned per-eye frames).
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    } catch (e) { throw new Error(\`texImage2D eye\${eye}: \${(e && e.message) || e}\`); }
    if (key === null) this.texReuseFallbacks++;
    else this.texReuseAllocs++;
    this.texWitness[eye] = key; // null when unknown -> next upload retries stock
  }`,
  { sentinel: 'reuse allocation only on exact full raster' });

// E: expose enabled-path-only counters in the end-of-run summary.
insertOnce('metrics-fields', '      ringRows: this.ring.n,',
  '\n      texReuse: !!this.texReuse,\n      texReuseAllocs: this.texReuseAllocs ?? 0,\n      texReuseSubImgs: this.texReuseSubImgs ?? 0,\n      texReuseFallbacks: this.texReuseFallbacks ?? 0,',
  { sentinel: 'texReuse: !!this.texReuse' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
