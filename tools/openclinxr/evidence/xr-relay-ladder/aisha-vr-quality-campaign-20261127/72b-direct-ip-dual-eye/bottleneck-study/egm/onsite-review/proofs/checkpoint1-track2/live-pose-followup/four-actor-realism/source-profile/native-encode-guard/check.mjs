// q72g check.mjs — CPU-ONLY verifier for the guard-band stage.
// No GPU, no VT, no Electron, no network, no Quest/ADB.
//  1. node --check on this dir's JS.
//  2. Source-contract greps over q72g_guard.m / q72g_node.m / q72g_crop_709.metal:
//     composed 3584x1824 + eyes 1792x1792 at y=16, 12-bit guard stamp,
//     async completion (addCompletedHandler), bounded retention (cap 1),
//     intact-eye prohibitions: no IOSurfaceLock, no hash, no polling,
//     no guessed timestamps, no waitUntilCompleted, straight 3584x1792 refused.
//  3. CLT compile via build.sh (adapter + proof + metal + node, no run).
//  4. CPU-safe CLI probes: --help (0); missing-GO_GPU default reject (3);
//     arg rejects (2); --allow-cpu-proof for the border geometry (0,
//     measured:false, synthetic:true). No encode path executes.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const GUARD_M = path.join(HERE, 'q72g_guard.m');
const GUARD_H = path.join(HERE, 'q72g_guard.h');
const NODE_M = path.join(HERE, 'q72g_node.m');
const METAL = path.join(HERE, 'q72g_crop_709.metal');
const PROOF_M = path.join(HERE, 'q72g_proof.m');
const WARD = path.join(HERE, 'q72g_ward.cjs');
const HEVC_H = path.join(HERE, 'q72g_hevc.h');
const HEVC_M = path.join(HERE, 'q72g_hevc.m');
const HEVC_NODE = path.join(HERE, 'q72g_hevc_node.m');
const HEVC_PROOF = path.join(HERE, 'q72g_hevc_proof.m');
const HEVC_WARD = path.join(HERE, 'q72g_hevc_ward.cjs');
const BIN = path.join(HERE, 'q72g_proof');
const HEVC_BIN = path.join(HERE, 'q72g_hevc_proof');
const report = { lane: '72b-q72g-guard', atUTC: new Date().toISOString(), checks: [], pass: false };
const check = (name, ok, detail = '') => { report.checks.push({ name, ok, detail: String(detail).slice(0, 300) }); return ok; };
let allOk = true;
const must = (name, ok, detail = '') => { allOk = check(name, ok, detail) && allOk; };

for (const f of ['check.mjs', 'q72g_ward.cjs', 'q72g_hevc_ward.cjs']) {
  try { execFileSync(process.execPath, ['--check', path.join(HERE, f)], { stdio: 'pipe' }); must(`syntax:${f}`, true); }
  catch (e) { must(`syntax:${f}`, false, String(e.message).slice(0, 200)); }
}

let gm = '', gh = '', nm = '', mt = '', pm = '', wj = '';
let hm = '', hh = '', hnm = '', hpm = '', hwj = '';
try {
  gm = fs.readFileSync(GUARD_M, 'utf8'); gh = fs.readFileSync(GUARD_H, 'utf8');
  nm = fs.readFileSync(NODE_M, 'utf8'); mt = fs.readFileSync(METAL, 'utf8');
  pm = fs.readFileSync(PROOF_M, 'utf8'); wj = fs.readFileSync(WARD, 'utf8');
  must('scope-files-present', true, `${gm.length}/${gh.length}/${nm.length}/${mt.length}/${pm.length}/${wj.length} bytes`);
} catch (e) { must('scope-files-present', false, String(e.message).slice(0, 200)); }
try {
  hm = fs.readFileSync(HEVC_M, 'utf8'); hh = fs.readFileSync(HEVC_H, 'utf8');
  hnm = fs.readFileSync(HEVC_NODE, 'utf8'); hpm = fs.readFileSync(HEVC_PROOF, 'utf8');
  hwj = fs.readFileSync(HEVC_WARD, 'utf8');
  must('hevc-scope-files-present', true, `${hm.length}/${hh.length}/${hnm.length}/${hpm.length}/${hwj.length} bytes`);
} catch (e) { must('hevc-scope-files-present', false, String(e.message).slice(0, 200)); }

if (hm && hh && hwj) {
  must('hevc-one-adapter-not-runtime-copy', hm.includes('q72e_dualvt') && !/#include\s+"q72b_bridge|#include\s+"q72s_async|q72b_submit_atlas|q72s_submit/.test(hm + hh), 'sealed sibling encoder only, no q72b runtime copy');
  must('hevc-gate-reuse', hm.includes('q72g_submit') && hm.includes('q72g_composed_geometry_ok'), 'guard gate reused for 3584x1824');
  must('hevc-crop-origins', hm.includes('{0, Q72G_EYE_Y0}') && hm.includes('{Q72G_EYE_W, Q72G_EYE_Y0}'), 'crop origins L(0,16) R(1792,16)');
  must('hevc-crop-kernel', hm.includes('atlas_to_nv12_72g'), 'guard kernel entry');
  must('hevc-nv12-not-cpu', hm.includes('420YpCbCr8BiPlanarVideoRange') && !/IOSurfaceLock\s*\(|CVPixelBufferLock\s*\(/.test(hm + hnm), 'crop into NV12, no CPU lock');
  must('hevc-confined-wait', hm.includes('CONFINED') && hm.includes('waitUntilCompleted') && !/waitUntilCompleted\]/.test(hnm), 'single wait confined to private crop queue, never renderer submit');
  must('hevc-pair-keyed', hm.includes('pair != pair_id') || (hm.includes('pair_id') && hm.includes('either eye')), 'VT callback map keyed by pair, order-independent');
  must('hevc-independent-vt', hm.includes('q72e_submit_nv12_pair') && hh.includes('independent per-eye'), 'independent per-eye VT streams');
  must('hevc-depth-sealed-1', hh.includes('Q72G_HEVC_DEPTH 1') && /q72g_hevc_depth_ok/.test(hh), 'sealed depth 1 (6 runs, not 90)');
  must('hevc-bitrate-floor', hh.includes('25') && hm.includes('Q72G_HEVC_BITRATE_MBPS'), 'sealed 25 Mbps floor');
  must('hevc-renderer-first', hwj.includes('drawAndStampGuardAsync') && hwj.includes('SAME task composites 1:1 at y=16'), 'renderer markup first proof path kept');
  must('hevc-same-frame-gate', hwj.includes('pair_id==seq') && hwj.includes('bytesL>0') && hwj.includes('monotonic'), 'exact optical gate for cropped pixels predeclared');
  must('hevc-not-guard-alone', hwj.includes('never redoes the guard-only proof alone') || hwj.includes('NOT enough here'), 'accepted row requires fresh coded pair');
  must('hevc-parity-honest', hpm.includes('REMAINS UNMEASURED') && hwj.includes('remained unmeasured'), 'CPU geometry honesty: parity unmeasured');
  must('hevc-stale-control', hwj.includes('DOM-only') && hwj.includes('retainedPreviousStamp'), 'stale control kept');
  must('hevc-no-90', hh.includes('not 90') && hwj.includes('NOT 90'), 'claim scope 6 exact stim runs');
  must('hevc-node-tsfn', hnm.includes('napi_create_threadsafe_function') && hnm.includes('q72g_hevc_submit'), 'Electron handle reuses hevc engine');
  try {
    execFileSync('/bin/sh', [path.join(HERE, 'build.sh'), 'hevc'], { stdio: 'pipe', timeout: 180000 });
    must('hevc-compile-adapter', fs.existsSync(path.join(HERE, '.q72g_hevc.o')), 'hevc engine object');
    must('hevc-compile-proof', fs.existsSync(HEVC_BIN), 'hevc proof CLI linked');
    must('hevc-compile-node', fs.existsSync(path.join(HERE, 'q72g_hevc.node')), 'hevc N-API module linked');
  } catch (e) {
    must('hevc-compile-all', false, String((e && e.stderr) || e.message || e).slice(0, 400));
  }
}

if (gm && gh) {
  must('composed-3584x1824', gh.includes('Q72G_COMPOSED_W 3584') && gh.includes('Q72G_COMPOSED_H 1824'), 'fixed composed guard');
  must('ward-3584x1792', gh.includes('Q72G_WARD_W 3584') && gh.includes('Q72G_WARD_H 1792'), 'Ward natural untouched');
  must('eye-y16', gh.includes('Q72G_EYE_Y0 16') && gh.includes('Q72G_EYE_W 1792'), 'eyes at y=16');
  must('stamp-guard-y', gh.includes('Q72G_STAMP_Y_TOP 4') && gh.includes('Q72G_STAMP_Y_BOT 1812'), 'stamps in guard rows');
  must('bits-12', gh.includes('Q72G_BITS 12'), '12-bit stamp');
  must('cap-1', gh.includes('Q72G_MAX_INFLIGHT 1'), 'bounded single slot');
  must('x-parity-q72s', pm.includes('eye * 1792 + 12 + bit * 8') && wj.includes('eye * EYE_W + 12 + bit * 8'), 'X layout matches q72s');
  must('refuse-straight', wj.includes('guard.geometry(WARD_W, WARD_H) !== 0'), 'straight 3584x1792 refused at gate');
  must('async-completion', gm.includes('addCompletedHandler') && gm.includes('Metal-owned completion thread'), 'async GPU read, no runtime wait');
  must('retain-release', gm.includes('CFRetain(surf)') && gm.includes('CFRelease(rel)'), 'bounded surface ownership');
  must('no-cpu-lock', !/IOSurfaceLock\s*\(|CVPixelBufferLock\s*\(/.test(gm + nm), 'no CPU pixel locks');
  must('no-wait', !/waitUntilCompleted\]/.test(gm + nm), 'no GPU wait on guard path');
  must('no-hash', !/SHA256|CC_SHA|pixelMarker|MarkerHash|createHash/.test(gm + nm + mt + wj), 'no per-frame hashes');
  must('no-poll', !/poll\(|usleep/.test(gm), 'no polling in adapter');
  must('no-guessed-ts', !/gettimeofday|CFAbsoluteTimeGetCurrent/.test(gm + nm), 'interval clock only, no wall PTS');
  must('monotonic-raw', gm.includes('CLOCK_MONOTONIC_RAW'), 'submit/complete interval clock');
  must('no-network', !/socket\(|NSURLSession|CFNetwork/.test(gm + nm + pm), 'no network');
  must('lazy-device', gm.includes('lazily on first submit') && gm.includes('deviceTried'), 'CPU proof never touches GPU');
  must('same-canvas-marker', wj.includes('SAME composited canvas in the SAME render task') && wj.includes('fillRect') && !/createElement\('canvas'[^]*q72-overlay/.test(wj), 'marker on same composed canvas');
  must('no-overlay-mode', wj.includes('compose2D-style overlay is FORBIDDEN'), 'no overlay path');
  must('smoothing-off', wj.includes('imageSmoothingEnabled = false') && wj.includes('0, EYE_Y0, WARD_W, WARD_H'), 'exact 1:1 blit at y=16');
  must('stale-control', wj.includes('DOM-only') && wj.includes('retainedPreviousStamp'), 'stale control predeclared');
  must('optical-control', wj.includes('fixed same-source') && pm.includes('pair_id==seq'), 'optical control predeclared');
  must('metal-origins', mt.includes('srcOrigin') && mt.includes('(0,16)') && mt.includes('(1792,16)'), 'guard per-eye crop origins');
  must('metal-fn', mt.includes('atlas_to_nv12_72g'), 'guard kernel entry');
  must('metal-709', mt.includes('0.2126f') && mt.includes('224.0f / 255.0f') && mt.includes('[16,235]'), 'video-range BT.709 math reused');
  must('not-for-view', wj.includes('No diagnostic-stamp frame is eligible for actual view'), 'diagnostic pixels never for view');
  must('node-tsfn', nm.includes('napi_create_threadsafe_function') && nm.includes('q72g_submit'), 'Electron handle reuses guard engine');
  must('proof-gate', pm.includes('q72g-72b') && pm.includes('GO_GPU'), 'GO_GPU gate before any device');
}

try {
  execFileSync('/bin/sh', [path.join(HERE, 'build.sh'), 'all'], { stdio: 'pipe', timeout: 180000 });
  must('compile-adapter', fs.existsSync(path.join(HERE, '.q72g_guard.o')), 'guard engine object');
  must('compile-proof', fs.existsSync(BIN), 'proof CLI linked');
  const airOk = fs.existsSync(path.join(HERE, '.q72g_crop_709.air'));
  const metalPending = fs.existsSync(path.join(HERE, '.q72g_metal_pending'));
  must('compile-metal', airOk || metalPending, airOk ? 'guard kernel AIR' : 'PENDING: Metal Toolchain absent, coordinator AIR check (no silent skip)');
  must('compile-node', fs.existsSync(path.join(HERE, 'q72g_guard.node')), 'N-API module linked');
} catch (e) {
  const msg = String((e && e.stderr) || e.message || e).slice(0, 400);
  must('compile-all', false, msg);
}

if (fs.existsSync(BIN)) {
  const run = (args, cwd) => {
    const r = spawnSync(BIN, args, { encoding: 'utf8', timeout: 15000, cwd });
    return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').slice(0, 300) };
  };
  must('cli-help', run(['--help'], HERE).code === 0, '--help exit 0, no GPU');
  const g = run([], path.join(HERE));
  let j = null; try { j = JSON.parse(g.out); } catch {}
  must('cli-gate-exit3', g.code === 3, `exit ${g.code}`);
  must('cli-gate-fields', !!j && j.measured === false && j.synthetic === true && j.claims && j.claims.liveNativeEncoder === false, 'measured:false, no live claim');
  const bad = run(['--bogus'], HERE);
  must('cli-reject-arg', bad.code === 2, `exit ${bad.code}`);
  const c = run(['--allow-cpu-proof'], HERE);
  let jc = null; try { jc = JSON.parse(c.out); } catch {}
  must('cli-cpu-exit0', c.code === 0, `exit ${c.code}`);
  must('cli-cpu-fields', !!jc && jc.measured === false && jc.synthetic === true && jc.geometry && jc.geometry.composed[0] === 3584, 'border geometry fields');
  must('cli-cpu-accept', !!jc && jc.valid === true && jc.geometry.accept_3584x1824 === 1, 'accept 3584x1824');
}

if (fs.existsSync(HEVC_BIN)) {
  const run = (args, cwd) => {
    const r = spawnSync(HEVC_BIN, args, { encoding: 'utf8', timeout: 15000, cwd });
    return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').slice(0, 300) };
  };
  must('hevc-cli-help', run(['--help'], HERE).code === 0, '--help exit 0, no GPU');
  const g = run([], path.join(HERE));
  let j = null; try { j = JSON.parse(g.out); } catch {}
  must('hevc-cli-gate-exit3', g.code === 3, `exit ${g.code}`);
  must('hevc-cli-gate-fields', !!j && j.measured === false && j.synthetic === true && j.claims && j.claims.liveNativeEncoder === false, 'measured:false, no live claim');
  const bad = run(['--bogus'], HERE);
  must('hevc-cli-reject-arg', bad.code === 2, `exit ${bad.code}`);
  const c = run(['--allow-cpu-proof'], HERE);
  let jc = null; try { jc = JSON.parse(c.out); } catch {}
  must('hevc-cli-cpu-exit0', c.code === 0, `exit ${c.code}`);
  must('hevc-cli-cpu-fields', !!jc && jc.measured === false && jc.synthetic === true && jc.geometry && jc.geometry.composed[0] === 3584, 'border geometry fields');
  must('hevc-cli-cpu-accept', !!jc && jc.valid === true && jc.geometry.accept_3584x1824 === 1, 'accept 3584x1824');
  must('hevc-cli-parity-honest', !!jc && jc.claims && jc.claims.exactEyePixelParityMeasured === false && /unmeasured/i.test(JSON.stringify(jc.opticalGate || {})), 'parity unmeasured stated');
}

report.pass = allOk;
process.stdout.write(report.checks.map(c => `${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' ' + c.detail : ''}`).join('\n') + '\n');
process.stdout.write(JSON.stringify({ pass: report.pass }) + '\n');
if (!report.pass) process.exitCode = 1;
