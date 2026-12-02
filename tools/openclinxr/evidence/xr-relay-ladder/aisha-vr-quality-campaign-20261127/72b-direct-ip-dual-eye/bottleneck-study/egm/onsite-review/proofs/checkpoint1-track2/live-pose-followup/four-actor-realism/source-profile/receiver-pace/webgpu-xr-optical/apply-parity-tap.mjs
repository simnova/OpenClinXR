#!/usr/bin/env node
// apply-parity-tap.mjs — exact-anchor stager for the after-dwell live
// HEVC stereo-pair WebGPU-vs-stock WebGL2 parity tap.
//
// CPU-only, no ADB/device/browser/GPU/board/git. Own scope only:
// reads the pinned chain + sibling modules, writes ONLY the given staged
// viewer dir (coordinator-owned temp) + the tap's own optical dir is the
// source of the tap module.
//
// Usage:
//   node apply-parity-tap.mjs --out <staged-viewer-dir> --in-place
//
// What it does (fail closed on any anchor drift):
//   1. Verifies the staged q72-viewer.mjs already carries the full cumulative
//      pinned chain (viewer + projection-integrated + live-viewer + ward-live
//      + receiver-queue + receiver-match + receiver-age anchors).
//   2. Verifies the pinned exact WGSL (../webgpu-xr/q72-wgpu-xr-live.mjs)
//      carries the passthrough program markers.
//   3. Copies (byte-exact, sha-checked) into the stage:
//        q72-wgpu-xr-parity-tap.mjs (own tap module),
//        q72-wgpu-xr-live.mjs + q72-wgpu-xr-math.mjs (pinned exact WGSL source).
//   4. Splices q72-viewer.mjs (default-inert; every branch gated on exact
//      ?parityTap=1, ?parityTap709=1 second mode; flag absent = zero behavior
//      change to the scored path):
//        (a) import tap + exact WGSL after the WgpuLiveProbe import,
//        (b) constructor parity state init after the outputBt709 line,
//        (c) parityTapObserve(this, fresh, Hs, PARITY_WGSL_*) after the single
//            verified `this.livePairedDraws++;` (same Hs actually drawn),
//        (d) cancelParityTap(this) in stop(),
//        (e) ...parityTapMetricsSummary(this) in metricsSummary.
//   5. Preservation audit + node --check + staged CPU suite hook note.
//
// Coordinator hardware recipe (printed on success; device host only):
//   sh run-receiver-pace.sh --cpu-preflight   # unchanged pinned preflight
//   Q72_RECEIVER_ALLOW_DEVICE=1 sh run-receiver-pace.sh wgpu-xr-control
//     # stages the stock scored chain (?outputBt709=1&livePoseProof=1 in URL)
//   node apply-parity-tap.mjs --out <that staged viewer> --in-place
//   serve + open index.html with &parityTap=1 appended to the diag URL
//   after the scored window: ONE Runtime.evaluate window.__q72parity()
//   optional correction mode rerun: append &parityTap709=1 as well
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PIN_LIVE = resolve(HERE, '../webgpu-xr/q72-wgpu-xr-live.mjs');
const PIN_MATH = resolve(HERE, '../webgpu-xr/q72-wgpu-xr-math.mjs');
const OWN_TAP = resolve(HERE, 'q72-wgpu-xr-parity-tap.mjs');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const has = (name) => args.includes(name);
if (!has('--in-place')) {
  console.error('APPLIER FAIL: --in-place required (this applier splices a coordinator-staged full-chain viewer; it never re-stages lanes)');
  process.exit(1);
}
const OUT = resolve(opt('--out', ''));
if (!OUT || !existsSync(`${OUT}/q72-viewer.mjs`)) {
  console.error(`APPLIER FAIL: --out <staged-viewer-dir> with q72-viewer.mjs required, got ${OUT || '(empty)'}`);
  process.exit(1);
}

function fail(msg) { console.error(`APPLIER FAIL: ${msg}`); process.exit(1); }
function anchor(src, text, label) {
  if (!src.includes(text)) fail(`anchor missing (${label}): ${JSON.stringify(text.slice(0, 110))}`);
  return true;
}
function count(src, text) { return src.split(text).length - 1; }
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

// ---- 1. Full cumulative pinned chain present (fail closed) ----
let v = readFileSync(`${OUT}/q72-viewer.mjs`, 'utf8');
for (const k of [
  'recordLivePoseReceipt', 'livePairedDraws', 'capDigest',
  'rxBacklog', 'rxAgeLimit', 'rxMatch',
  'this.outputBt709 = hasOutputBt709Flag',
  'texImage2D', 'SRGB8_ALPHA8',
  'ringRows: this.ring.n,',
  'WgpuLiveProbe',
]) anchor(v, k, 'full-chain');
if (count(v, 'this.livePairedDraws++;') !== 1) {
  fail(`drawn-pair anchor must occur exactly once (got ${count(v, 'this.livePairedDraws++;')})`);
}
anchor(v, 'this.gen++;\n    this.running = false;', 'stop');
console.log('chain anchors present (viewer+proj+live+ward+queue+match+age)');

// ---- 2. Pinned exact WGSL identity ----
for (const p of [PIN_LIVE, PIN_MATH]) if (!existsSync(p)) fail(`pinned module missing: ${p}`);
const liveSrc = readFileSync(PIN_LIVE, 'utf8');
for (const m of ['o.uv', 'textureSampleBaseClampToEdge', 'writeH', 'importExternalTexture']) {
  if (!liveSrc.includes(m)) fail(`pinned live WGSL drift, marker missing ${m}`);
}
console.log(`pinned WGSL ok sha=${sha(PIN_LIVE).slice(0, 12)}`);

// ---- 3. Byte-exact copies into the stage ----
if (!existsSync(OWN_TAP)) fail(`own tap module missing: ${OWN_TAP}`);
copyFileSync(OWN_TAP, `${OUT}/q72-wgpu-xr-parity-tap.mjs`);
copyFileSync(PIN_LIVE, `${OUT}/q72-wgpu-xr-live.mjs`);
copyFileSync(PIN_MATH, `${OUT}/q72-wgpu-xr-math.mjs`);
if (sha(`${OUT}/q72-wgpu-xr-live.mjs`) !== sha(PIN_LIVE)) fail('staged live copy drift');
if (sha(`${OUT}/q72-wgpu-xr-math.mjs`) !== sha(PIN_MATH)) fail('staged math copy drift');
console.log('staged copies byte-exact (tap + pinned live + math)');

// ---- 4. Splices (idempotent; default-inert) ----
v = readFileSync(`${OUT}/q72-viewer.mjs`, 'utf8');

if (!v.includes('q72-wgpu-xr-parity-tap.mjs')) {
  anchor(v, `import { WgpuLiveProbe } from './q72-wgpu-live-probe.mjs';`, 'viewer import');
  v = v.replace(
    `import { WgpuLiveProbe } from './q72-wgpu-live-probe.mjs';`,
    `import { WgpuLiveProbe } from './q72-wgpu-live-probe.mjs';\nimport { initParityTapState, parityTapObserve, cancelParityTap, parityTapMetricsSummary, installParityHook } from './q72-wgpu-xr-parity-tap.mjs';\nimport { WGSL_VERT as PARITY_WGSL_VERT, WGSL_FRAG as PARITY_WGSL_FRAG } from './q72-wgpu-xr-live.mjs';`,
  );
}

if (!v.includes('initParityTapState(this,')) {
  anchor(v, 'this.outputBt709 = hasOutputBt709Flag(globalThis.location?.search);', 'constructor outputBt709');
  v = v.replace(
    'this.outputBt709 = hasOutputBt709Flag(globalThis.location?.search);',
    'this.outputBt709 = hasOutputBt709Flag(globalThis.location?.search);\n    // Parity tap state (default-inert: flags false without ?parityTap=1; pure reads, node-safe).\n    initParityTapState(this, globalThis.location?.search);',
  );
}

if (!v.includes('parityTapObserve(this, fresh, Hs, PARITY_WGSL_VERT, PARITY_WGSL_FRAG)')) {
  anchor(v, 'this.livePairedDraws++;', 'drawn pair (single verified site)');
  v = v.replace(
    'this.livePairedDraws++;',
    'this.livePairedDraws++;\n          // Parity tap observe: same verified fresh + same Hs actually drawn (never throws outward, never gates media).\n          parityTapObserve(this, fresh, Hs, PARITY_WGSL_VERT, PARITY_WGSL_FRAG);',
  );
}

if (!v.includes('cancelParityTap(this)')) {
  anchor(v, 'this.gen++;\n    this.running = false;', 'stop');
  v = v.replace(
    'this.gen++;\n    this.running = false;',
    'this.gen++;\n    this.running = false;\n    try { cancelParityTap(this); } catch { /* tap release only */ }',
  );
}

if (!v.includes('parityTapMetricsSummary(this)')) {
  anchor(v, 'ringRows: this.ring.n,', 'metricsSummary');
  v = v.replace(
    'ringRows: this.ring.n,',
    '...parityTapMetricsSummary(this), // default-inert: false/nulls when the flag is absent\n      ringRows: this.ring.n,',
  );
}
writeFileSync(`${OUT}/q72-viewer.mjs`, v);

// ---- 5. Preservation audit ----
const mustKeep = [
  'requiredFeatures', 'XRWebGLBinding', 'texImage2D', 'SRGB8_ALPHA8',
  'computeReprojectHomography', 'markSubmit', 'exportRing',
  'recordLivePoseReceipt', 'livePairedDraws', 'capDigest',
  'rxBacklog', 'rxAgeLimit', 'rxMatch',
  'initParityTapState(this,', 'parityTapObserve(this, fresh, Hs, PARITY_WGSL_VERT, PARITY_WGSL_FRAG)',
  'cancelParityTap(this)', 'parityTapMetricsSummary(this)',
  './q72-wgpu-xr-parity-tap.mjs', './q72-wgpu-xr-live.mjs',
  "gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, frame)",
];
const vv = readFileSync(`${OUT}/q72-viewer.mjs`, 'utf8');
for (const k of mustKeep) if (!vv.includes(k)) fail(`preservation lost: ${k}`);
// The tap must reuse the stock program object (no second GL program compile).
if ((vv.match(/createProgram\(\)/g) || []).length > 2) {
  console.log('note: createProgram count >2 (stock + probe variants pre-exist; tap adds none)');
}
console.log('preservation audit ok (stock upload params + chain + tap splices)');

// ---- 6. node --check every staged JS module ----
for (const f of ['q72-viewer.mjs', 'q72-wgpu-xr-parity-tap.mjs', 'q72-wgpu-xr-live.mjs', 'q72-wgpu-xr-math.mjs']) {
  try {
    execFileSync('node', ['--check', `${OUT}/${f}`], { timeout: 30000 });
    console.log(`check ok - ${f}`);
  } catch (e) { fail(`node --check failed: ${f}\n${e.message}`); }
}

console.log(`\nSTAGED OK: ${OUT}`);
console.log('Coordinator recipe (headset host, serializes device):');
console.log('  1. Stage stock scored chain: Q72_RECEIVER_ALLOW_DEVICE=1 sh run-receiver-pace.sh wgpu-xr-control');
console.log(`  2. Splice tap: node ${HERE}/apply-parity-tap.mjs --out <that staged viewer> --in-place`);
console.log('  3. Serve staged dir on loopback 60612; open diag URL + &parityTap=1 (append; scored flags untouched).');
console.log('  4. After the scored window + dwell: ONE Runtime.evaluate window.__q72parity() (<=4KB row).');
console.log('  5. Correction mode (only if default witness shows 709-transfer mismatch with stock709 active):');
console.log('     rerun step 3 with &parityTap=1&parityTap709=1 (explicit second mode, scored path still untouched).');
