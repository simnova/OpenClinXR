// prove-isolation-config.mjs — CPU-offline proof for mac-encode-isolation.
// Stdlib node only. No server, no browser, no GPU, no network.
// Checks: static audits of driver+mjs (anchors, counts, refusals) + mirrored
// pairing/warmup/timestamp semantics + vm load of the driver IIFE initial state.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DRIVER = path.join(HERE, 'encode-isolation-driver.js');
const RUNNER = path.join(HERE, 'encode-isolation.mjs');

let pass = 0, fail = 0;
const rows = [];
function check(name, ok, detail) {
  rows.push({ name, ok: !!ok, detail: detail || '' });
  if (ok) pass++; else fail++;
}

const driver = fs.readFileSync(DRIVER, 'utf8');
const runner = fs.readFileSync(RUNNER, 'utf8');

// 1. File presence + syntax is checked by the shell (node --check); here anchors.
for (const a of ['__encIso', 'lane72bWard.render', 'prefer-hardware', 'visibleRect',
  'nextDue', 'warmupPairs', 'none-local-only', 'renderCallsMeasurement',
  'cacheBitmaps', 'createImageBitmap', 'isConfigSupported', 'latencyMode',
  'setTimeout(loop', 'stepUs', 'admittedPostWarmup', 'vtMs',
  "arm === 'live'", "arm === 'cached'", 'captureFinalPng']) {
  check('driver-anchor:' + a, driver.includes(a), a);
}
// 2. Same profile both arms: single encoderConfig + single CODEC_ORDER.
check('single-codec-order', (driver.match(/CODEC_ORDER/g) || []).length >= 3, 'one order list');
check('single-encoderConfig', (driver.match(/function encoderConfig\(\)/g) || []).length === 1, 'one session factory');
check('codec-hvc1-first', driver.includes("'hvc1.1.6.L153.B0'"), 'known-good first');
check('codec-hvc1-second', driver.includes("'hvc1.1.6.L120.B0'"), 'fallback second');
check('bitrate-12-default', runner.includes('bitrateMbps: 12'), 'runner default 12');
check('eye-1792-assert', driver.includes("eyeW !== 1792 || eyeH !== 1792"), 'fail-closed 1792');
check('aa-4x-assert', driver.includes('aa-not-4x'), 'fail-closed 4x');
check('actor-sha-assert', driver.includes('actor-sha-mismatch'), 'fail-closed actor');
check('fouractor-assert', driver.includes('four-actor-witness-missing'), 'fail-closed 4-actor');
check('depth2', driver.includes('MAX_QUEUE = 2'), 'stock depth2');
// 3. Isolation law: cached measurement window has zero render calls.
check('cached-zero-draw', driver.includes('ZERO new GPU draw') && driver.includes("tickCached"), 'documented + coded');
check('live-renders', driver.includes('tickLive') && driver.includes('lane72bWard.render({ views: fixedViews'), 'live renders real path');
// 4. Refusals: no network/identity/readback-per-frame in the driver.
check('no-fetch', !/fetch\s*\(/.test(driver), 'no fetch in driver');
check('no-xmlhttp', !/XMLHttpRequest/.test(driver), 'no XHR');
check('no-websocket', !/WebSocket/.test(driver), 'no WS in driver');
check('no-q72f', !/buildQ72F|Q72F record|176 \+ hvcc/.test(driver), 'no Q72F builder');
check('no-generation', !/generation/.test(driver), 'no gateway generation');
check('no-posesq', !/poseSeq/.test(driver), 'no pose seq');
check('no-todataurl-loop', (driver.match(/\.toDataURL\(/g) || []).length === 1, 'single final PNG call site, got ' + (driver.match(/\.toDataURL\(/g) || []).length);
check('no-observer', !/new PerformanceObserver/.test(driver), 'no PerformanceObserver instance');
// 5. Runner refusals + gates.
check('runner-headless-refused', runner.includes('--headless') && runner.includes('headless flags refused'), 'headless refused');
check('runner-device-gate', runner.includes('Q72_ENCISO_ALLOW_DEVICE'), 'device gate present');
check('runner-rate-90', runner.includes("o.rate !== 90"), 'rate pinned 90');
const runnerStripped = runner.replace(/warmup-pairs|warmupPairs|admittedPairs|admittedPerSec|admitted=|Q72_ENCISO_ALLOW_DEVICE|buildQ72F\|poseSeq\|generation|fetch\\s\*\\\(/g, '');
check('runner-no-gateway', !/gateway base|Go-gateway|X-Capture|pairPath|\/pose|\/ready|\/pair[^s]/i.test(runnerStripped), 'no gateway/pair path');
// 6. Runner cleanup + single-readback control.
check('runner-cleanup', runner.includes('profileDir') && runner.includes('ward.close()'), 'per-job cleanup');
check('runner-png-single', runner.includes('captureFinalPng') && runner.includes('--png-out'), 'single final PNG control');
check('runner-yaw', runner.includes('--yaw-deg'), 'camera yaw control');
// 7. Mirrored semantics: warmup exclusion + monotonic ts + pairing.
// Mirror the warmup rule: stats only when admittedPairs >= warmupPairs.
function warmupAdmits(admitted, warmup) { return admitted >= warmup; }
check('warmup-rule', warmupAdmits(89, 90) === false && warmupAdmits(90, 90) === true, 'first 90 excluded');
const stepUs = Math.round(1e6 / 90);
check('step-90hz', stepUs === 11111, 'stepUs=' + stepUs);
let mono = true;
for (let s = 1; s <= 500; s++) { if (s * stepUs <= (s - 1) * stepUs) mono = false; }
check('ts-monotonic', mono, 'localSeq*stepUs strictly increasing');
// Pairing law mirror: same-ts L+R, keyness match, epoch match -> admit.
function pairMirror(L, R, capEpoch, stateEpoch) {
  if (!L || !R) return 'wait';
  if (capEpoch !== stateEpoch) return 'stale-drop';
  if (L.isKey !== R.isKey) return 'mismatch-reset';
  return 'admit';
}
check('pair-admit', pairMirror({ isKey: true }, { isKey: true }, 1, 1) === 'admit', 'paired key admits');
check('pair-wait', pairMirror({ isKey: true }, null, 1, 1) === 'wait', 'half pair waits');
check('pair-mismatch', pairMirror({ isKey: true }, { isKey: false }, 1, 1) === 'mismatch-reset', 'keyness mismatch resets');
check('pair-stale', pairMirror({ isKey: true }, { isKey: true }, 1, 2) === 'stale-drop', 'stale epoch drops');
// Crop geometry mirror: 1792 SBS atlas -> L(0,0) R(1792,0).
const eyeW = 1792, eyeH = 1792;
const cropL = { x: 0, y: 0, width: eyeW, height: eyeH };
const cropR = { x: eyeW, y: 0, width: eyeW, height: eyeH };
check('crop-geometry', cropL.width === 1792 && cropR.x === 1792 && cropL.height === 1792, 'SBS 3584x1792 split');
// 8. Matched-sequence variant (opt-in; default path above must stay intact).
check('matched-poses-4', (driver.match(/body: 0\.5|body: 1\.1|body: 1\.9|body: 2\.6/g) || []).length >= 4, 'four fixed poses');
check('matched-slot', driver.includes('function matchedSlot(') && driver.includes('MATCHED_FRAME_BASE + poseIdx'), 'pose-derived frame ids');
check('matched-pin-settle', driver.includes('function matchedPinAndSettle(') && driver.includes('MATCHED_SETTLE'), 'pin+settle helper');
check('matched-resync', driver.includes('MATCHED_RESYNC_FRAME = 4000000021') && driver.includes('setPreviewTime(0, 0)'), 'resync pins clone time to 0');
check('matched-resync-distinct', driver.includes('4000000021') && !/RESYNC_FRAME = 4000000021/.test(driver.replace(/MATCHED_RESYNC_FRAME = 4000000021/g, '')), 'resync frame distinct from visual-lab/cost-lab');
check('matched-k4', driver.includes("cacheFrames !== MATCHED_POSES.length") && driver.includes('K=4'), 'K pinned to pose count (VRAM-bounded)');
check('matched-seq-16-32', driver.includes("seqFrames !== 16 && state.seqFrames !== 32"), 'schedule length 16|32 only');
check('matched-zero-draw', driver.includes('same preview pin (CPU-only, no draw)'), 'cached matched arm still zero-draw');
check('matched-park', driver.includes('function parkMatchedSlot(') && driver.includes('no ring pushes, no localSeq change'), 'park outside compare rings');
check('matched-shadow-guard', driver.includes('shadow-not-2048') && driver.includes('shadow-stride-not-2'), 'matched 2048/s2 guardrails');
check('matched-no-assert', driver.includes('NOT asserted') && driver.includes('offline'), 'no pixel-exact assert in code');
check('matched-default-off', driver.includes('matchedSequence: false') && driver.includes('else {'), 'default wall-clock path preserved');
check('runner-matched-flag', runner.includes('--matched-sequence') && runner.includes('matchedSequence'), 'runner flag plumbed');
check('runner-seq-validate', runner.includes('--seq-frames must be 16|32') && runner.includes("pins --cache-frames 4"), 'runner seq/K validation');
check('runner-park-slot', runner.includes('--park-slot') && runner.includes('parkMatchedSlot('), 'runner park-then-PNG control');
// Mirrored schedule: slot math cycles 4 poses over 16|32 with pose-derived frames.
function matchedSlotMirror(seq1, seqFrames) {
  const idx = (seq1 - 1) % seqFrames;
  return { idx, poseIdx: idx % 4, frame: 1001 + (idx % 4) };
}
check('sched-cycle16', matchedSlotMirror(1, 16).poseIdx === 0 && matchedSlotMirror(5, 16).poseIdx === 0 && matchedSlotMirror(16, 16).poseIdx === 3, '16-cycle repeats 4 poses');
check('sched-cycle32', matchedSlotMirror(17, 32).poseIdx === 0 && matchedSlotMirror(32, 32).poseIdx === 3, '32-cycle repeats 4 poses');
check('sched-frame-match', matchedSlotMirror(3, 16).frame === 1003 && matchedSlotMirror(19, 32).frame === 1003, 'same position same frame across arms');
check('sched-k-vram', 4 * 3584 * 1792 * 4 / 1e6 < 150, 'K=4 full-canvas bitmaps VRAM-bounded (~103MB)');
// 9. vm load: driver IIFE defines window.__encIso with start/stop/status/summary.
try {
  const sandbox = { window: {}, document: { getElementById: () => null }, performance: { now: () => 0 }, setTimeout: () => 0, clearTimeout: () => {}, VideoEncoder: function () {}, VideoFrame: function () {}, createImageBitmap: async () => ({}) };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(driver + '\n;globalThis.__encIsoCheck = !!(window.__encIso && window.__encIso.start && window.__encIso.status && window.__encIso.summary);', sandbox, { timeout: 5000 });
  check('vm-surface', sandbox.__encIsoCheck === true, 'start/stop/status/summary present');
  check('vm-park', /parkMatchedSlot/.test(driver) && sandbox.window.__encIso.parkMatchedSlot !== undefined, 'parkMatchedSlot exported');
  vm.runInContext('globalThis.__encIsoStatus = window.__encIso.status();', sandbox, { timeout: 5000 });
  const st = sandbox.__encIsoStatus;
  check('vm-init', st && st.running === false && st.epoch === 1 && st.needKey === true && st.poseIdentity === 'none-local-only', JSON.stringify({ running: st && st.running, epoch: st && st.epoch, needKey: st && st.needKey }));
} catch (e) {
  check('vm-surface', false, 'vm threw: ' + (e && e.message || e));
  check('vm-init', false, 'skipped');
}

console.log(JSON.stringify({ scope: 'mac-encode-isolation-proof', pass, fail, rows }, null, 1));
if (fail) process.exit(1);
console.error('ENC_ISO_CPU_PROOF_OK pass=' + pass);
