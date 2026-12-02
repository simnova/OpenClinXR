#!/usr/bin/env node
// apply-wgpu-xr-colors.mjs — reversible tiny stager for the distinct opt-in
// corrected live route (?wgpuXrColors=1 on the ?wgpuXr=1 arm).
//
// CPU-only, no ADB/device/browser/GPU/board/git. Own scope only: reads the
// pinned base module + this dir's colors module, writes ONLY the given
// coordinator-staged viewer dir. Base WebGPU + harness files are never
// altered; only staged copies are spliced.
//
// Usage:
//   node apply-wgpu-xr-colors.mjs --out <staged-viewer-dir> --in-place
//   node apply-wgpu-xr-colors.mjs --out <staged-viewer-dir> --in-place --revert
//
// Driver hook: runs AFTER the verified q72-wgpu-xr overlay stage (fails
// closed when overlay splices are absent). Default mode untouched: flag
// absent = stock overlay behavior, zero change to the scored path.
// Revert removes the splices + staged module (byte check afterwards).
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PIN_LIVE = resolve(HERE, '../webgpu-xr/q72-wgpu-xr-live.mjs');
const OWN = resolve(HERE, 'q72-wgpu-xr-colors.mjs');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const has = (name) => args.includes(name);
const REVERT = has('--revert');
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
}
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

// ---- 0. Pinned base identity (read-only; base files never written) ----
for (const p of [PIN_LIVE, OWN]) if (!existsSync(p)) fail(`module missing: ${p}`);
{
  const liveSrc = readFileSync(PIN_LIVE, 'utf8');
  for (const m of ['o.uv', 'textureSampleBaseClampToEdge', '0.5 - p.y * 0.5']) {
    if (!liveSrc.includes(m)) fail(`pinned live WGSL drift, marker missing ${m}`);
  }
}
console.log(`pinned live ok sha=${sha(PIN_LIVE).slice(0, 12)}`);

// ---- 1. Verified overlay hook present (driver hook after overlay) ----
const V = `${OUT}/q72-viewer.mjs`;
const O = `${OUT}/q72-wgpu-xr-overlay.mjs`;
if (!existsSync(O)) fail('staged overlay missing (run apply-wgpu-xr-overlay.mjs first)');
let v = readFileSync(V, 'utf8');
let o = readFileSync(O, 'utf8');
for (const k of [
  'recordLivePoseReceipt', 'livePairedDraws', 'capDigest',
  'rxBacklog', 'rxAgeLimit', 'rxMatch',
  'attachWgpuXrState(this,',
  'wgpuXrSubmitFresh(this, fresh, Hs, views)',
  'wgpuXrSubmitHeld(this, Hs, views)',
  'wgpuXrRetainFresh(this, fresh)',
]) anchor(v, k, 'full-chain+overlay(viewer)');
// Overlay anchors accept the already-spliced state (idempotent re-runs).
anchor(o, `import { WgpuXrLive, WGPU_LIVE_ALLOW_FORMATS } from './q72-wgpu-xr-live.mjs';`, 'verified-overlay(overlay)');
if (!o.includes(`viewer.wgpuXrLive = new WgpuXrLive({ device, binding, layer, colorFormat });`) &&
    !o.includes('new WgpuXrLiveCorrected({ device, binding, layer, colorFormat })')) {
  fail(`anchor missing (verified-overlay(overlay)): ${JSON.stringify('viewer.wgpuXrLive = new WgpuXrLive(...)/Corrected route')}`);
}
console.log('chain + verified overlay anchors present');

// ---- Snippets (exact, idempotent, revertible) ----
const VIEW_IMPORT_OLD = `from './q72-wgpu-xr-overlay.mjs';`;
const VIEW_IMPORT_NEW = `from './q72-wgpu-xr-overlay.mjs';\nimport { attachWgpuXrColorsState, wgpuXrColorsMetricsSummary } from './q72-wgpu-xr-colors.mjs'; // colors opt-in route (?wgpuXrColors=1); default absent = stock overlay behavior`;
const VIEW_ATTACH_OLD = `attachWgpuXrState(this, globalThis.location?.search, computeReprojectHomography, homographyCoversViewport);`;
const VIEW_ATTACH_NEW = `${VIEW_ATTACH_OLD}\n    attachWgpuXrColorsState(this, globalThis.location?.search); // distinct opt-in corrected route; flag absent = stock overlay behavior`;
const VIEW_METRICS_OLD = `...wgpuXrMetricsSummary(this), // default-inert: false/nulls when the flag is absent`;
const VIEW_METRICS_NEW = `${VIEW_METRICS_OLD}\n      ...wgpuXrColorsMetricsSummary(this), // colors route signature: flags + format feedback (default-inert)`;
const OVER_IMPORT_OLD = `import { WgpuXrLive, WGPU_LIVE_ALLOW_FORMATS } from './q72-wgpu-xr-live.mjs';`;
const OVER_IMPORT_NEW = `${OVER_IMPORT_OLD}\nimport { WgpuXrLiveCorrected } from './q72-wgpu-xr-colors.mjs'; // corrected program (stock-top + encoded709); base class untouched`;
const OVER_CONSTRUCT_OLD = `viewer.wgpuXrLive = new WgpuXrLive({ device, binding, layer, colorFormat });`;
const OVER_CONSTRUCT_NEW = `viewer.wgpuXrLive = (viewer.wgpuXrColors && viewer.wgpuXr)
      ? new WgpuXrLiveCorrected({ device, binding, layer, colorFormat }) // corrected route (?wgpuXr=1&wgpuXrColors=1; non-rgba8unorm fails closed, never silent fallback)
      : new WgpuXrLive({ device, binding, layer, colorFormat }); // default = base WGSL untouched`;

if (REVERT) {
  let changed = false;
  for (const [file, pairs] of [
    [V, [[VIEW_IMPORT_NEW, VIEW_IMPORT_OLD], [VIEW_ATTACH_NEW, VIEW_ATTACH_OLD], [VIEW_METRICS_NEW, VIEW_METRICS_OLD]]],
    [O, [[OVER_IMPORT_NEW, OVER_IMPORT_OLD], [OVER_CONSTRUCT_NEW, OVER_CONSTRUCT_OLD]]],
  ]) {
    let s = readFileSync(file, 'utf8');
    for (const [from, to] of pairs) {
      if (s.includes(from)) { s = s.split(from).join(to); changed = true; }
    }
    writeFileSync(file, s);
  }
  if (existsSync(`${OUT}/q72-wgpu-xr-colors.mjs`)) { rmSync(`${OUT}/q72-wgpu-xr-colors.mjs`); changed = true; }
  v = readFileSync(V, 'utf8'); o = readFileSync(O, 'utf8');
  for (const k of ['q72-wgpu-xr-colors.mjs', 'WgpuXrLiveCorrected', 'attachWgpuXrColorsState', 'wgpuXrColorsMetricsSummary']) {
    if (v.includes(k) || o.includes(k)) fail(`revert incomplete: ${k} remains`);
  }
  for (const k of ['attachWgpuXrState(this,', 'wgpuXrSubmitFresh(this, fresh, Hs, views)', `from './q72-wgpu-xr-live.mjs';`]) {
    if (!v.includes(k) && !o.includes(k)) fail(`revert damaged overlay/stock anchor: ${k}`);
  }
  for (const f of ['q72-viewer.mjs', 'q72-wgpu-xr-overlay.mjs']) {
    try { execFileSync('node', ['--check', `${OUT}/${f}`], { timeout: 30000 }); }
    catch (e) { fail(`node --check failed after revert: ${f}\n${e.message}`); }
  }
  console.log(`REVERTED OK: ${OUT}${changed ? '' : ' (already clean)'}`);
  process.exit(0);
}

// ---- 2. Stage the colors module (one exact import rewrite) ----
// Source layout imports the pinned live module via ../webgpu-xr/; the stage
// carries the pinned live module BESIDE this module (overlay stage copies
// it), so exactly one import line is rewritten. Both sides verified.
if (!existsSync(`${OUT}/q72-wgpu-xr-live.mjs`)) fail('staged pinned live missing (overlay stage must copy q72-wgpu-xr-live.mjs beside the colors module)');
const SRC_IMP = `from '../webgpu-xr/q72-wgpu-xr-live.mjs';`;
const STG_IMP = `from './q72-wgpu-xr-live.mjs'; // staged: pinned live copied beside this module by the verified overlay stage`;
{
  const srcOwn = readFileSync(OWN, 'utf8');
  if (!srcOwn.includes(SRC_IMP)) fail('colors import anchor drift');
  if ((srcOwn.match(/from '\.\.\//g) || []).length !== 1) fail('colors module must carry exactly one parent import (the pinned live)');
  copyFileSync(OWN, `${OUT}/q72-wgpu-xr-colors.mjs`);
  const staged = readFileSync(`${OUT}/q72-wgpu-xr-colors.mjs`, 'utf8').replace(SRC_IMP, STG_IMP);
  if (!staged.includes(STG_IMP)) fail('staged import rewrite failed');
  writeFileSync(`${OUT}/q72-wgpu-xr-colors.mjs`, staged);
}
console.log('staged colors module (one import rewrite to staged layout, anchor-verified)');

// ---- 3. Splices (idempotent; default-inert) ----
v = readFileSync(V, 'utf8');
if (!v.includes(VIEW_IMPORT_NEW)) {
  anchor(v, VIEW_IMPORT_OLD, 'viewer overlay import');
  v = v.replace(VIEW_IMPORT_OLD, VIEW_IMPORT_NEW);
}
if (!v.includes(VIEW_ATTACH_NEW)) {
  anchor(v, VIEW_ATTACH_OLD, 'viewer overlay attach');
  v = v.replace(VIEW_ATTACH_OLD, VIEW_ATTACH_NEW);
}
if (!v.includes(VIEW_METRICS_NEW)) {
  anchor(v, VIEW_METRICS_OLD, 'viewer overlay metrics');
  v = v.replace(VIEW_METRICS_OLD, VIEW_METRICS_NEW);
}
writeFileSync(V, v);

o = readFileSync(O, 'utf8');
if (!o.includes(OVER_IMPORT_NEW)) {
  anchor(o, OVER_IMPORT_OLD, 'overlay live import');
  o = o.replace(OVER_IMPORT_OLD, OVER_IMPORT_NEW);
}
if (!o.includes(OVER_CONSTRUCT_NEW)) {
  anchor(o, OVER_CONSTRUCT_OLD, 'overlay construction');
  o = o.replace(OVER_CONSTRUCT_OLD, OVER_CONSTRUCT_NEW);
}
writeFileSync(O, o);

// ---- 4. Preservation audit + node --check ----
const vv = readFileSync(V, 'utf8');
const oo = readFileSync(O, 'utf8');
const cc = readFileSync(`${OUT}/q72-wgpu-xr-colors.mjs`, 'utf8');
if (!cc.includes(`from './q72-wgpu-xr-live.mjs';`)) fail('staged colors import not rewritten to stage layout');
if (cc.includes(`from '../webgpu-xr/`)) fail('staged colors keeps a source-layout import');
if (!cc.includes('0.5 + p.y * 0.5') || !cc.includes('bt709c(sdec(')) {
  fail('staged colors correction markers missing');
}
for (const k of [
  'requiredFeatures', 'texImage2D', 'SRGB8_ALPHA8',
  'computeReprojectHomography', 'recordLivePoseReceipt', 'capDigest',
  'rxBacklog', 'rxAgeLimit', 'rxMatch',
  'attachWgpuXrState(this,', 'wgpuXrSubmitFresh(this, fresh, Hs, views)',
  'wgpuXrSubmitHeld(this, Hs, views)', 'wgpuXrRetainFresh(this, fresh)',
  'attachWgpuXrColorsState(this,', 'wgpuXrColorsMetricsSummary(this)',
]) if (!vv.includes(k)) fail(`preservation lost (viewer): ${k}`);
for (const k of [
  `new WgpuXrLive({ device, binding, layer, colorFormat })`, // default arm intact
  'new WgpuXrLiveCorrected({ device, binding, layer, colorFormat })',
  `from './q72-wgpu-xr-colors.mjs';`,
]) if (!oo.includes(k)) fail(`preservation lost (overlay): ${k.slice(0, 60)}`);
if ((vv.match(/createProgram\(\)/g) || []).length > 2) {
  console.log('note: createProgram count >2 (stock + probe variants pre-exist; colors adds none)');
}
for (const f of ['q72-viewer.mjs', 'q72-wgpu-xr-overlay.mjs', 'q72-wgpu-xr-colors.mjs', 'q72-wgpu-xr-live.mjs']) {
  try { execFileSync('node', ['--check', `${OUT}/${f}`], { timeout: 30000 }); console.log(`check ok - ${f}`); }
  catch (e) { fail(`node --check failed: ${f}\n${e.message}`); }
}

console.log(`\nSTAGED OK: ${OUT}`);
console.log('Coordinator recipe (headset host, serializes device):');
console.log('  1. sh run-receiver-pace.sh --cpu-preflight   (pinned preflight, harness dir)');
console.log('  2. Q72_RECEIVER_ALLOW_DEVICE=1 sh run-receiver-pace.sh wgpu-xr-control  (stages the STOCK scored chain)');
console.log(`  3. node <overlay>/apply-wgpu-xr-overlay.mjs --out <that staged viewer> --in-place  (verified overlay)`);
console.log(`  4. node ${HERE}/apply-wgpu-xr-colors.mjs --out <same staged viewer> --in-place`);
console.log('  5. Scored coverage first (default URL, no flags); then corrected run:');
console.log('     open index.html?...&wgpuXr=1&wgpuXrColors=1 (both flags required; scored flags untouched).');
console.log('  6. Collect metricsSummary() (+wgpuXrColors signature) and exportRing() after stop.');
console.log('  Revert: same command with --revert (splices removed, staged module deleted).');
