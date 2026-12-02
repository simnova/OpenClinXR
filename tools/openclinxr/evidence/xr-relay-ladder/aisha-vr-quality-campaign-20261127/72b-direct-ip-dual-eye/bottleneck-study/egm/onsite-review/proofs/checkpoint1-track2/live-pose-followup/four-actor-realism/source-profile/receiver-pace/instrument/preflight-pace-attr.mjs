#!/usr/bin/env node
// CPU-only preflight for the XR receiver-pacing attribution probe.
// No hardware / GPU / browser / ADB. Verifies: exact-anchor application atop
// the stock viewer.patch chain, syntax, flag gating, default-inert behavior,
// scorer verdicts, and static safety guards (no skipped draws, no GPU queries).
// Usage: node preflight-pace-attr.mjs [viewer-src-dir] [stock-patch]
// Exits 0 on PASS, 1 on FAIL with the reason on stderr.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const fail = (m) => { console.error(`PREFLIGHT_FAIL ${m}`); process.exit(1); };
const pass = (m) => console.log(`PREFLIGHT_PASS ${m}`);

const VIEWER_SRC = process.argv[2]
  ?? '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/viewer';
const STOCK_PATCH = process.argv[3]
  ?? '/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/viewer.patch';

const work = mkdtempSync(join('/private/var/folders/sy/ycs0d4hj4552t2dn87x96x780000gn/T/opencode/', 'pace-preflight-'));
for (const f of ['q72-viewer.mjs', 'q72-wire.mjs', 'q72-reproject.mjs', 'q72-wgpu-live-probe.mjs', 'q72-webgpu.mjs', 'index.html']) {
  try { copyFileSync(join(VIEWER_SRC, f), join(work, f)); } catch { /* optional companions */ }
}
try {
  execFileSync('patch', ['-s', '-p1', '-i', STOCK_PATCH], { cwd: work });
} catch { fail('stock viewer.patch did not apply cleanly'); }
pass('stock patch applies');
try {
  execFileSync('node', [join(HERE, 'apply-pace-attr.mjs'), work], { stdio: 'pipe' });
} catch (e) { fail(`applier failed: ${String(e.message).split('\n')[0]}`); }
pass('applier applied all anchors');
try {
  execFileSync('node', ['--check', join(work, 'q72-viewer.mjs')]);
} catch { fail('node --check failed on patched viewer'); }
pass('patched viewer syntax ok');

// Idempotency: second run must change nothing.
const before = readFileSync(join(work, 'q72-viewer.mjs'), 'utf8');
execFileSync('node', [join(HERE, 'apply-pace-attr.mjs'), work], { stdio: 'pipe' });
if (readFileSync(join(work, 'q72-viewer.mjs'), 'utf8') !== before) fail('applier not idempotent');
pass('applier idempotent');

// Static safety guards on the patched source.
if (before.includes('beginQuery') || before.includes('endQuery')) fail('GPU timer query found (must stay CPU-only)');
if (!before.includes("&& this.mode === 'xr'")) fail('xr-only gate missing');
if (!before.includes('NEVER skipped')) fail('no-skip-draws guarantee missing');
pass('static guards ok (xr-only, no GPU queries, no skipped draws)');

// Dynamic checks: stub location BEFORE import (constructor reads it).
globalThis.location = { search: '?paceAttr=1' };
const M = await import(join(work, 'q72-viewer.mjs'));
const assert = (c, m) => { if (!c) fail(m); };
assert(M.hasPaceAttrFlag('?paceAttr=1') === true, 'flag true case');
assert(M.hasPaceAttrFlag('?paceAttr=1&outputBt709=1') === true, 'flag composes with stock flags');
assert(M.hasPaceAttrFlag('') === false, 'flag absent case');
assert(M.hasPaceAttrFlag('?paceGpu=1') === false, 'paceGpu alone must not arm');
assert(M.paceQ([1, 2, 3, 4], 0.5) === 3, 'paceQ p50');
assert(M.paceQ([1, 2, 3, 4], 0.95) === 4, 'paceQ p95');
assert(M.paceQ([], 0.95) === 0, 'paceQ empty');
assert(M.paceMean([2, 4]) === 3, 'paceMean');
pass('flag + math helpers ok');

// Default inert: no query -> paceAttr false, end-of-run summary inert.
globalThis.location = { search: '' };
const v0 = new M.Q72Viewer({ url: 'https://x/', certHashHex: '0'.repeat(64), mode: 'xr' });
assert(v0.paceAttr === false, 'default must be inert');
assert(v0.paceFreshN === 0 && v0.paceXrDt.length === 0, 'default rings empty');
assert(v0.metricsSummary().pace.optIn === false, 'default summary inert');
// noxr mode must not arm even with the query.
globalThis.location = { search: '?paceAttr=1' };
const v1 = new M.Q72Viewer({ url: 'https://x/', certHashHex: '0'.repeat(64), mode: 'noxr' });
assert(v1.paceAttr === false, 'noxr must not arm');
pass('default inert + xr-only gate ok');

// Scorer verdicts on synthetic rings.
const v2 = new M.Q72Viewer({ url: 'https://x/', certHashHex: '0'.repeat(64), mode: 'xr' });
assert(v2.paceAttr === true, 'xr+query arms');
assert(v2.paceSummary().verdict === 'INSUFFICIENT_N', 'empty rings verdict');
v2.paceNextAfterFresh = Array(40).fill(11.15); v2.paceNextAfterHeld = Array(40).fill(11.1);
v2.paceFreshWall = Array(40).fill(1.0);
assert(v2.paceSummary().verdict === 'RECEIVER_IDLE', 'idle verdict');
v2.paceNextAfterFresh = Array(40).fill(12.5);
assert(v2.paceSummary().verdict === 'SCHEDULING_LIKELY', 'scheduling verdict');
v2.paceFreshWall = Array(40).fill(3.0);
assert(v2.paceSummary().verdict === 'UPLOAD_BOUND', 'upload verdict');
pass('scorer verdicts ok (IDLE/SCHEDULING/UPLOAD/INSUFFICIENT_N)');
console.log('PREFLIGHT_DONE all checks passed');
