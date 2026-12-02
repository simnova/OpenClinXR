#!/usr/bin/env node
// apply-wgpu-xr-overlay.mjs — exact-chain stager + in-place WebGPU-XR splice.
// CPU-only, no ADB/browser/GPU/board/git.
//
// Stages the EXACT latest stock chain (lane base + viewer.patch +
// projection-integrated.patch + live-viewer.patch + ward-live.patch +
// receiver-queue.patch + receiver-match.patch + receiver-age.patch) + this
// dir's WebGPU-XR modules into <outDir>, then applies the minimal default-
// inert ?wgpuXr=1 splice INSIDE stock drawTrackedPair (fail closed on missing
// anchors). Supports --in-place to patch an existing staged-viewer that
// already carries the stock+receiver-queue+match+age chain (no lane copy).
//
// Usage:
//   node apply-wgpu-xr-overlay.mjs [--lane-viewer DIR] [--out DIR] [--in-place]
//
// Patched (default-inert) files in <outDir>:
//   q72-viewer.mjs : overlay import + constructor attach + startXR branch +
//     stop teardown + metricsSummary spread + 4 drawTrackedPair splices:
//     (a) fresh curProj Z-row conversion, (b) fresh GL upload/draw replaced
//     by single GPU sink (throws on refuse -> stock catch closes once),
//     (c) fresh success close -> retain/transfer, (d) held glReady extended
//     for actual GPU readiness + held proj conversion + held GPU sink.
//   index.html     : gesture-time webgpu session only when flagged.
// Copied verbatim: q72-wire.mjs, q72-reproject.mjs, q72-wgpu-live-probe.mjs,
// (+ q72-webgpu.mjs when present), q72-wgpu-xr-math/live/probe/overlay, tests.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PIN_VIEWER = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/viewer';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const has = (name) => args.includes(name);
const LANE_VIEWER = resolve(opt('--lane-viewer', PIN_VIEWER));
const OUT = resolve(opt('--out', HERE + '/staged-viewer'));
const IN_PLACE = has('--in-place');

const LANE_FILES = ['index.html', 'q72-viewer.mjs', 'q72-wire.mjs', 'q72-reproject.mjs', 'q72-wgpu-live-probe.mjs'];
const LANE_OPTIONAL = ['q72-webgpu.mjs'];
const OWN_FILES = ['q72-wgpu-xr-math.mjs', 'q72-wgpu-xr-live.mjs', 'q72-wgpu-xr-probe.mjs', 'q72-wgpu-xr-overlay.mjs', 'test-wgpu-xr-cpu.mjs'];

function fail(msg) { console.error(`APPLIER FAIL: ${msg}`); process.exit(1); }
function anchor(src, text, label) {
  if (!src.includes(text)) fail(`anchor missing (${label}): ${JSON.stringify(text.slice(0, 110))}`);
  return src;
}

// Full latest stock chain: base lane + 7 patches in application order.
// Order verified CPU-only: viewer, projection-integrated, live-viewer,
// ward-live (capDigest), receiver-queue (backlog/age), receiver-match,
// receiver-age (rxAge30/40). patch(1) fails closed on drift.
function stockChainPatches() {
  const fu = '/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup';
  const ckpt = '/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2';
  return [
    `${ckpt}/viewer.patch`,
    `${ckpt}/projection-followup/projection-integrated.patch`,
    `${fu}/live-viewer.patch`,
    `${fu}/ward-live/integrated/ward-live.patch`,
    `${fu}/ward-encoded/receiver-queue.patch`,
    `${fu}/quest-pairing/receiver/receiver-match.patch`,
    `${fu}/quest-pairing/receiver-age.patch`,
  ];
}

if (!IN_PLACE) {
  mkdirSync(OUT, { recursive: true });
  for (const f of LANE_FILES) {
    const s = `${LANE_VIEWER}/${f}`;
    if (!existsSync(s)) fail(`lane file missing: ${s}`);
    copyFileSync(s, `${OUT}/${f}`);
  }
  for (const f of LANE_OPTIONAL) {
    if (existsSync(`${LANE_VIEWER}/${f}`)) copyFileSync(`${LANE_VIEWER}/${f}`, `${OUT}/${f}`);
  }
  for (const p of stockChainPatches()) {
    if (!existsSync(p)) fail(`stock patch missing: ${p}`);
    try {
      execFileSync('patch', ['--batch', '-s', '-p1', '-i', p], { cwd: OUT, timeout: 15000 });
      console.log(`patch ok - ${p.split('/').slice(-2).join('/')}`);
    } catch (e) {
      fail(`stock patch failed: ${p}\n${e.message}`);
    }
  }
} else {
  if (!existsSync(`${OUT}/q72-viewer.mjs`)) fail(`--in-place: ${OUT}/q72-viewer.mjs missing`);
  // Verify the existing stage already carries the full chain (fail closed).
  const v0 = readFileSync(`${OUT}/q72-viewer.mjs`, 'utf8');
  for (const k of ['recordLivePoseReceipt', 'livePairedDraws', 'capDigest', 'rxBacklog', 'rxAgeLimit', 'rxMatch']) {
    if (!v0.includes(k)) fail(`--in-place stage missing full chain anchor: ${k}`);
  }
  console.log('in-place: full stock+receiver chain anchors present');
}
for (const f of OWN_FILES) {
  const s = `${HERE}/${f}`;
  if (!existsSync(s)) fail(`own module missing: ${s}`);
  copyFileSync(s, `${OUT}/${f}`);
}

// ---- Splice: q72-viewer.mjs (default-inert, fail closed on drift) ----
let v = readFileSync(`${OUT}/q72-viewer.mjs`, 'utf8');
v = anchor(v, `import { WgpuLiveProbe } from './q72-wgpu-live-probe.mjs';`, 'viewer import');
if (!v.includes('q72-wgpu-xr-overlay.mjs')) {
  v = v.replace(
    `import { WgpuLiveProbe } from './q72-wgpu-live-probe.mjs';`,
    `import { WgpuLiveProbe } from './q72-wgpu-live-probe.mjs';\nimport { attachWgpuXrState, startWgpuXr, stopWgpuXr, wgpuXrMetricsSummary, wgpuXrCurProj, wgpuXrSubmitFresh, wgpuXrSubmitHeld, wgpuXrRetainFresh } from './q72-wgpu-xr-overlay.mjs';`,
  );
}
v = anchor(v, 'this.xrSessionPromise = opts.xrSessionPromise ?? null;', 'constructor');
if (!v.includes('attachWgpuXrState(this,')) {
  v = v.replace(
    'this.xrSessionPromise = opts.xrSessionPromise ?? null; // pre-requested (activation-safe)',
    `this.xrSessionPromise = opts.xrSessionPromise ?? null; // pre-requested (activation-safe)\n    // Opt-in WebGPU XR receiver (exact ?wgpuXr=1; default absent = zero behavior change).\n    attachWgpuXrState(this, globalThis.location?.search, computeReprojectHomography, homographyCoversViewport);`,
  );
}
v = anchor(v, 'async startXR(gen) {', 'startXR');
if (!v.includes('startWgpuXr(this, gen)')) {
  v = v.replace(
    'async startXR(gen) {',
    'async startXR(gen) {\n    if (this.wgpuXr) return startWgpuXr(this, gen); // opt-in WebGPU arm (fail closed, never silent WebGL fallback)',
  );
}
v = anchor(v, 'this.gen++;\n    this.running = false;', 'stop');
if (!v.includes('stopWgpuXr(this)')) {
  v = v.replace(
    'this.gen++;\n    this.running = false;',
    'this.gen++;\n    this.running = false;\n    stopWgpuXr(this); // opt-in arm teardown: destroy device + close hold (no-op when inactive)',
  );
}
v = anchor(v, 'ringRows: this.ring.n,', 'metricsSummary');
if (!v.includes('wgpuXrMetricsSummary(this)')) {
  v = v.replace(
    'ringRows: this.ring.n,',
    '...wgpuXrMetricsSummary(this), // default-inert: false/nulls when the flag is absent\n      ringRows: this.ring.n,',
  );
}

// Splice 1: fresh current-projection Z-row conversion only (transform untouched).
if (!v.includes('wgpuXrCurProj(views[eye].projectionMatrix)')) {
  v = anchor(v, '          const curProj = views[eye].projectionMatrix;', 'fresh curProj');
  v = v.replace(
    '          const curProj = views[eye].projectionMatrix;',
    '          const curProj = this.wgpuXr ? wgpuXrCurProj(views[eye].projectionMatrix) : views[eye].projectionMatrix; // wgpuXr: Z-row convert only, transform.matrix untouched',
  );
}

// Splice 2: fresh validated upload+draw loop -> single GPU sink (throws on refuse).
if (!v.includes('wgpuXrSubmitFresh(this, fresh, Hs, views)')) {
  v = anchor(v, '        // Both homographies valid -> upload both textures, then draw both.', 'fresh sink');
  v = v.replace(
    `        // Both homographies valid -> upload both textures, then draw both.
        for (let eye = 0; eye < 2; eye++) {
          const cap = eye === 0 ? fresh.L : fresh.R;
          this.uploadEyeTexture(eye, cap);
        }
        for (let eye = 0; eye < 2; eye++) {
          this.drawEye(eye, views[eye], Hs[eye]);
        }`,
    `        // Both homographies valid -> upload both textures, then draw both.
        // wgpuXr splice: same validated Hs forwarded to the single GPU sink; throws on refuse so stock catch closes exactly once (no success claim).
        if (this.wgpuXr) {
          const wgpuR = wgpuXrSubmitFresh(this, fresh, Hs, views);
          if (!wgpuR || wgpuR.kind !== 'fresh') throw new Error(\`wgpuXr fresh submit refused: \${(wgpuR && wgpuR.reason) || 'unknown'}\`);
        } else {
          for (let eye = 0; eye < 2; eye++) {
            const cap = eye === 0 ? fresh.L : fresh.R;
            this.uploadEyeTexture(eye, cap);
          }
          for (let eye = 0; eye < 2; eye++) {
            this.drawEye(eye, views[eye], Hs[eye]);
          }
        }`,
  );
}

// Splice 3: fresh success close -> ownership transfer/retain (failures use stock catch cleanup).
if (!v.includes('wgpuXrRetainFresh(this, fresh)')) {
  v = anchor(v, '        try { fresh.L.close(); } catch { /* noop */ }\n        try { fresh.R.close(); } catch { /* noop */ }\n        this.latestPair = null;\n      } else if (this.fixtureProjection', 'fresh retain');
  v = v.replace(
    `        try { fresh.L.close(); } catch { /* noop */ }
        try { fresh.R.close(); } catch { /* noop */ }
        this.latestPair = null;
      } else if (this.fixtureProjection`,
    `        if (this.wgpuXr) {
          // Ownership transfer (NOT close): hold keeps both frames live for held re-imports; failures use stock cleanup via catch below.
          wgpuXrRetainFresh(this, fresh);
        } else {
          try { fresh.L.close(); } catch { /* noop */ }
          try { fresh.R.close(); } catch { /* noop */ }
        }
        this.latestPair = null;
      } else if (this.fixtureProjection`,
  );
}

// Splice 4: held glReady extended only for actual GPU readiness + proj conversion + GPU sink.
if (!v.includes('this.wgpuXrLive && this.wgpuXrLive.ready')) {
  v = anchor(v, '      } else if (this.cachedPair && this.glReady) {', 'held glReady');
  v = v.replace(
    '      } else if (this.cachedPair && this.glReady) {',
    '      } else if (this.cachedPair && (this.glReady || (this.wgpuXr && this.wgpuXrLive && this.wgpuXrLive.ready))) {',
  );
}
if (!v.includes('this.wgpuXr ? wgpuXrCurProj(view.projectionMatrix)')) {
  v = anchor(v, '          view.transform.matrix, view.projectionMatrix,', 'held proj');
  v = v.replace(
    '          view.transform.matrix, view.projectionMatrix,',
    '          view.transform.matrix, this.wgpuXr ? wgpuXrCurProj(view.projectionMatrix) : view.projectionMatrix, // wgpuXr: Z-row convert only',
  );
}
if (!v.includes('wgpuXrSubmitHeld(this, Hs, views)')) {
  v = anchor(v, '        if (!Hs.every(homographyCoversViewport)) { this.outOfRange++; return; }\n        for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], Hs[eye]);', 'held sink');
  v = v.replace(
    '        if (!Hs.every(homographyCoversViewport)) { this.outOfRange++; return; }\n        for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], Hs[eye]);',
    `        if (!Hs.every(homographyCoversViewport)) { this.outOfRange++; return; }
        if (this.wgpuXr) {
          const wgpuH = wgpuXrSubmitHeld(this, Hs, views);
          if (!wgpuH || wgpuH.kind !== 'held') { this.noteDrawError(new Error(\`wgpuXr held submit refused: \${(wgpuH && wgpuH.reason) || 'unknown'}\`)); return; }
        } else {
          for (let eye = 0; eye < 2; eye++) this.drawEye(eye, views[eye], Hs[eye]);
        }`,
  );
}
writeFileSync(`${OUT}/q72-viewer.mjs`, v);

// ---- Patch 2: index.html (gesture-time webgpu session only when flagged) ----
let h = readFileSync(`${OUT}/index.html`, 'utf8');
h = anchor(h, `import { Q72Viewer, requestImmersiveSessionNow } from './q72-viewer.mjs';`, 'index import');
if (!h.includes('requestImmersiveWgpuSessionNow')) {
  h = h.replace(
    `import { Q72Viewer, requestImmersiveSessionNow } from './q72-viewer.mjs';`,
    `import { Q72Viewer, requestImmersiveSessionNow } from './q72-viewer.mjs';\nimport { requestImmersiveWgpuSessionNow } from './q72-wgpu-xr-overlay.mjs';`,
  );
}
const gestureOld = `try { sessionPromise = requestImmersiveSessionNow(); }`;
if (!h.includes(`get('wgpuXr') === '1' ? requestImmersiveWgpuSessionNow()`)) {
  h = anchor(h, gestureOld, 'gesture');
  h = h.replace(
    gestureOld,
    `try { sessionPromise = new URLSearchParams(location.search).get('wgpuXr') === '1' ? requestImmersiveWgpuSessionNow() : requestImmersiveSessionNow(); }`,
  );
}
writeFileSync(`${OUT}/index.html`, h);

// ---- Preservation audit: full chain + splice must survive ----
const mustKeep = [
  `requiredFeatures: ['layers']`,
  'XRWebGLBinding',
  'texImage2D',
  'computeReprojectHomography',
  'markSubmit',
  'exportRing',
  'recordLivePoseReceipt',
  'livePairedDraws',
  'capDigest',
  'rxBacklog',
  'rxAgeLimit',
  'rxMatch',
  'stopWgpuXr(this)',
  'startWgpuXr(this, gen)',
  'wgpuXrSubmitFresh(this, fresh, Hs, views)',
  'wgpuXrSubmitHeld(this, Hs, views)',
  'wgpuXrRetainFresh(this, fresh)',
  'wgpuXrCurProj(',
];
for (const k of mustKeep) {
  if (!readFileSync(`${OUT}/q72-viewer.mjs`, 'utf8').includes(k)) fail(`preservation lost: ${k}`);
}
if (!readFileSync(`${OUT}/index.html`, 'utf8').includes('requestImmersiveWgpuSessionNow()')) {
  fail('index gesture branch missing');
}
// No duplicated presenter may remain in the overlay (parity flaw).
{
  const ov = readFileSync(`${OUT}/q72-wgpu-xr-overlay.mjs`, 'utf8');
  if (ov.includes('function drawWgpuXrTrackedPair')) fail('duplicated presenter still present (drawWgpuXrTrackedPair must be removed)');
}

// ---- node --check every staged JS module ----
const checkFiles = [...LANE_FILES.filter((f) => f.endsWith('.mjs')), ...LANE_OPTIONAL.filter((f) => existsSync(`${OUT}/${f}`)), ...OWN_FILES];
for (const f of checkFiles) {
  try {
    execFileSync('node', ['--check', `${OUT}/${f}`], { timeout: 30000 });
    console.log(`check ok - ${f}`);
  } catch (e) {
    fail(`node --check failed: ${f}\n${e.message}`);
  }
}
// Full CPU suite against the STAGED copies.
try {
  const out = execFileSync('node', [`${OUT}/test-wgpu-xr-cpu.mjs`], { timeout: 60000, encoding: 'utf8' });
  console.log(out.trimEnd());
} catch (e) {
  fail(`staged CPU suite failed:\n${e.stdout ?? ''}\n${e.message}`);
}

console.log(`\nSTAGED OK: ${OUT}`);
console.log('Recipe (coordinator, private runner):');
console.log(`  1. Serve: cd ${OUT} && python3 -m http.server 60612  # loopback only`);
console.log('  2. Default (stock WebGL, unchanged): open index.html (no query) -> Start.');
console.log('  3. Opt-in arm (physical Quest Browser157, one gesture tap):');
console.log('     open index.html?wgpuXr=1 -> Start (requests webgpu feature, fail closed).');
console.log('  4. Collect: metricsSummary().wgpuXrLive + exportRing() after stop.');
