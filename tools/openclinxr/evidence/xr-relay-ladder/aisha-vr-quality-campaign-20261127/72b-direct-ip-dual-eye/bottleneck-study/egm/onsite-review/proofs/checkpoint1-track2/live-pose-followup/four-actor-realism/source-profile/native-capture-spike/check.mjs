// q72s check.mjs — CPU-ONLY verifier for the Stage-1 async stamp isolate.
// No GPU, no VT, no Electron, no network, no Quest/ADB.
//  1. node --check on this dir's JS.
//  2. Source-contract greps over q72s_async.m / q72s_node.m / q72s_crop_709.metal:
//     fixed 3584x1792 atlas + 1792x1792 eyes, 12-bit stamp, async completion
//     (addCompletedHandler), bounded retention (CFRetain/Release + cap),
//     and the user-plan prohibitions: no IOSurfaceLock, no hash, no polling,
//     no guessed timestamps, no waitUntilCompleted on the runtime path.
//  3. CLT compile via build.sh (adapter + proof + metal + node, no run).
//  4. CPU-safe CLI probes: --help (0); missing-GO_GPU default reject (3);
//     arg rejects (2); --allow-cpu-proof for the fixed geometry (0,
//     measured:false, synthetic:true, exact gate fields). No encode path
//     executes: probes exit before any Metal device create.
// Exit 0 = static pass. Any hardware claim needs coordinator GO.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ASYNC_M = path.join(HERE, 'q72s_async.m');
const ASYNC_H = path.join(HERE, 'q72s_async.h');
const NODE_M = path.join(HERE, 'q72s_node.m');
const METAL = path.join(HERE, 'q72s_crop_709.metal');
const PROOF_M = path.join(HERE, 'q72s_proof.m');
const BIN = path.join(HERE, 'q72s_proof');
const report = { lane: '72b-q72s-stage1', atUTC: new Date().toISOString(), checks: [], pass: false };
const check = (name, ok, detail = '') => { report.checks.push({ name, ok, detail: String(detail).slice(0, 300) }); return ok; };
let allOk = true;
const must = (name, ok, detail = '') => { allOk = check(name, ok, detail) && allOk; };

for (const f of ['check.mjs']) {
  try { execFileSync(process.execPath, ['--check', path.join(HERE, f)], { stdio: 'pipe' }); must(`syntax:${f}`, true); }
  catch (e) { must(`syntax:${f}`, false, String(e.message).slice(0, 200)); }
}

let am = '', ah = '', nm = '', mt = '', pm = '';
try {
  am = fs.readFileSync(ASYNC_M, 'utf8'); ah = fs.readFileSync(ASYNC_H, 'utf8');
  nm = fs.readFileSync(NODE_M, 'utf8'); mt = fs.readFileSync(METAL, 'utf8');
  pm = fs.readFileSync(PROOF_M, 'utf8');
  must('scope-files-present', true, `${am.length}/${ah.length}/${nm.length}/${mt.length}/${pm.length} bytes`);
} catch (e) { must('scope-files-present', false, String(e.message).slice(0, 200)); }

if (am && ah) {
  must('atlas-3584x1792', ah.includes('Q72S_ATLAS_W 3584') && ah.includes('Q72S_ATLAS_H 1792'), 'fixed atlas');
  must('eye-1792', ah.includes('Q72S_EYE_W 1792') && ah.includes('Q72S_EYE_H 1792'), 'fixed logical eyes');
  must('bits-12', ah.includes('Q72S_BITS 12'), '12-bit stamp');
  must('cap-4', ah.includes('Q72S_MAX_INFLIGHT 4'), 'bounded in-flight 4');
  must('async-completion', am.includes('addCompletedHandler') && am.includes('Metal-owned completion thread'), 'async GPU read, no runtime wait');
  must('retain-release', am.includes('CFRetain(surf)') && am.includes('CFRelease(rel)'), 'bounded surface ownership');
  must('geometry-predicate', ah.includes('q72s_geometry_ok') && am.includes('q72s_geometry_ok'), 'CPU geometry gate');
  must('right-xor-doc', am.includes('seqv ^ xorv') && nm.includes('0x800'), 'right = seq ^ 0x800');
  must('no-cpu-lock', !/IOSurfaceLock\s*\(|CVPixelBufferLock/.test(am + nm), 'no CPU pixel locks');
  must('no-wait', !/waitUntilCompleted\]/.test(am + nm), 'no GPU wait on runtime path');
  must('no-hash', !/SHA256|CC_SHA|pixelMarker|MarkerHash/.test(am + nm + mt), 'no per-frame hashes');
  must('no-poll', !/poll\(|completionDelivered|setCompletionListener|usleep/.test(am), 'no polling in adapter');
  must('no-guessed-ts', !/gettimeofday|CFAbsoluteTimeGetCurrent|Date\(\)/.test(am + nm), 'interval clock only, no wall PTS');
  must('monotonic-raw', am.includes('CLOCK_MONOTONIC_RAW'), 'submit/complete interval clock');
  must('no-network', !/socket\(|NSURLSession|CFNetwork/.test(am + nm + pm), 'no network');
  must('lazy-device', am.includes('created lazily on first submit') && am.includes('deviceTried'), 'CPU proof never touches GPU');
  must('terminal-once', am.includes('terminal, exactly once'), 'exactly-once terminal callbacks');
  must('node-tsfn', nm.includes('napi_create_threadsafe_function') && nm.includes('q72s_submit'), 'Electron handle reuses async engine');
  must('metal-offsets', mt.includes('srcOrigin') && mt.includes('(1792,0)'), 'per-eye atlas source offsets');
  must('metal-709', mt.includes('0.2126f') && mt.includes('224.0f / 255.0f') && mt.includes('[16,235]'), 'video-range BT.709 math reused');
  must('metal-marker-policy', mt.includes('Marker policy') && mt.includes('diagnostic kernel'), 'marker branch stays diagnostic');
  must('proof-gate', pm.includes('q72s-72b') && pm.includes('GO_GPU') && pm.includes('measured'), 'GO_GPU gate before any device');
  const gateIdx = pm.indexOf('GO_GPU');
  must('gate-before-device-note', gateIdx >= 0 && pm.includes('BEFORE any Metal device'), 'gate documented before hardware');
}

try {
  execFileSync('/bin/sh', [path.join(HERE, 'build.sh'), 'all'], { stdio: 'pipe', timeout: 180000 });
  must('compile-adapter', fs.existsSync(path.join(HERE, '.q72s_async.o')), 'async engine object');
  must('compile-proof', fs.existsSync(BIN), 'proof CLI linked');
  const airOk = fs.existsSync(path.join(HERE, '.q72s_crop_709.air'));
  const metalPending = fs.existsSync(path.join(HERE, '.q72s_metal_pending'));
  must('compile-metal', airOk || metalPending, airOk ? 'crop kernel AIR' : 'PENDING: Metal Toolchain absent, coordinator AIR check (no silent skip)');
  must('compile-node', fs.existsSync(path.join(HERE, 'q72s_stamp.node')), 'N-API module linked');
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
  must('cli-cpu-fields', !!jc && jc.measured === false && jc.synthetic === true && jc.geometry && jc.geometry.atlas[0] === 3584, 'geometry gate fields');
  must('cli-cpu-accept', !!jc && jc.valid === true && jc.geometry.accept_3584x1792 === 1, 'accept 3584x1792');
}

report.pass = allOk;
process.stdout.write(report.checks.map(c => `${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' ' + c.detail : ''}`).join('\n') + '\n');
process.stdout.write(JSON.stringify({ pass: report.pass }) + '\n');
if (!report.pass) process.exitCode = 1;
