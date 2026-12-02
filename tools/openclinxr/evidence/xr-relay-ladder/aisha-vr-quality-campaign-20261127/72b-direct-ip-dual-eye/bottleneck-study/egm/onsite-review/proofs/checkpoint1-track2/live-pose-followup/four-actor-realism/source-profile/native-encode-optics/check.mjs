// q72o check.mjs — CPU-ONLY verifier for the optics EXAK stage.
// No GPU, no VT, no Electron, no network, no Quest/ADB.
//  1. node --check on this dir's JS.
//  2. Source-contract greps over stage/q72o_hevc.m / q72o_optics_node.m /
//     stage/q72g_crop_709.metal / q72o_optics_ward.cjs:
//     composed 3584x1824 + eyes 1792x1792 at y=16, 12-bit guard stamp,
//     async completion, bounded retention (cap 1), EXAK single-export gate
//     with high-water caps, Annex-B parameter-sets-first conversion, no
//     raw metadata tokens in artifacts, intact-eye prohibitions (no
//     IOSurfaceLock, no hash, no polling, no guessed timestamps, no
//     waitUntilCompleted outside the private crop queue, straight
//     3584x1792 refused, non-EXAK pairs never write).
//  3. CLT compile via build.sh (adapter + proof + metal + node, no run).
//  4. CPU-safe CLI probes: --help (0); missing-GO_GPU default reject (3);
//     arg rejects (2); --allow-cpu-proof (0, measured:false, synthetic:true).
//  5. Node geometry/arm gates (CPU-only, no GPU session).
//  6. Comparer self-test + host ffmpeg hevc decode presence.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const STAGE = path.join(HERE, 'stage');
const AD_M = path.join(STAGE, 'q72o_hevc.m');
const AD_H = path.join(STAGE, 'q72o_hevc.h');
const ANXB_H = path.join(STAGE, 'q72o_annexb.h');
const ANXB_C = path.join(STAGE, 'q72o_annexb.c');
const GUARD_M = path.join(STAGE, 'q72g_guard.m');
const GUARD_H = path.join(STAGE, 'q72g_guard.h');
const METAL = path.join(STAGE, 'q72g_crop_709.metal');
const NODE_M = path.join(HERE, 'q72o_optics_node.m');
const PROOF_M = path.join(HERE, 'q72o_proof.m');
const WARD = path.join(HERE, 'q72o_optics_ward.cjs');
const CMP = path.join(HERE, 'q72o_compare.py');
const BIN = path.join(HERE, 'q72o_proof');
const report = { lane: '72b-q72o-optics', atUTC: new Date().toISOString(), checks: [], pass: false };
const check = (name, ok, detail = '') => { report.checks.push({ name, ok, detail: String(detail).slice(0, 300) }); return ok; };
let allOk = true;
const must = (name, ok, detail = '') => { allOk = check(name, ok, detail) && allOk; };

for (const f of ['check.mjs', 'q72o_optics_ward.cjs']) {
  try { execFileSync(process.execPath, ['--check', path.join(HERE, f)], { stdio: 'pipe' }); must(`syntax:${f}`, true); }
  catch (e) { must(`syntax:${f}`, false, String(e.message).slice(0, 200)); }
}

let am = '', ah = '', ac = '', ahd = '', gm = '', gh = '', mt = '', nm = '', pm = '', wj = '', cp = '';
try {
  am = fs.readFileSync(AD_M, 'utf8'); ah = fs.readFileSync(AD_H, 'utf8');
  ac = fs.readFileSync(ANXB_C, 'utf8'); ahd = fs.readFileSync(ANXB_H, 'utf8');
  gm = fs.readFileSync(GUARD_M, 'utf8'); gh = fs.readFileSync(GUARD_H, 'utf8');
  mt = fs.readFileSync(METAL, 'utf8'); nm = fs.readFileSync(NODE_M, 'utf8');
  pm = fs.readFileSync(PROOF_M, 'utf8'); wj = fs.readFileSync(WARD, 'utf8');
  cp = fs.readFileSync(CMP, 'utf8');
  must('scope-files-present', true, `${am.length}/${ah.length}/${ac.length}/${gm.length}/${mt.length}/${nm.length}/${pm.length}/${wj.length}/${cp.length} bytes`);
} catch (e) { must('scope-files-present', false, String(e.message).slice(0, 200)); }

if (am && ah && wj) {
  must('one-adapter-not-runtime-copy', am.includes('q72e_dualvt') && !/#include\s+"q72b_bridge|#include\s+"q72s_async|q72b_submit_atlas|q72s_submit/.test(am + ah), 'sealed sibling encoder only, no q72b runtime copy');
  must('gate-reuse', am.includes('q72g_submit') && am.includes('q72g_composed_geometry_ok'), 'guard gate reused for 3584x1824');
  must('crop-origins', am.includes('{0, Q72G_EYE_Y0}') && am.includes('{Q72G_EYE_W, Q72G_EYE_Y0}'), 'crop origins L(0,16) R(1792,16)');
  must('crop-kernel', am.includes('atlas_to_nv12_72g'), 'guard kernel entry');
  must('nv12-not-cpu', am.includes('420YpCbCr8BiPlanarVideoRange') && !/IOSurfaceLock\s*\(|CVPixelBufferLock\s*\(/.test(am + nm), 'crop into NV12, no CPU lock');
  must('confined-wait', am.includes('CONFINED') && am.includes('waitUntilCompleted') && !/waitUntilCompleted\]/.test(nm), 'single wait confined to private crop queue, never renderer submit');
  must('pair-keyed', am.includes('pair_id') && am.includes('either eye'), 'VT callback map keyed by pair, order-independent');
  must('independent-vt', am.includes('q72e_submit_nv12_pair') && ah.includes('independent per-eye'), 'independent per-eye VT streams');
  must('depth-sealed-1', ah.includes('Q72O_HEVC_DEPTH 1') && /q72o_hevc_depth_ok/.test(ah), 'sealed depth 1 (EXAK one-shot, not 90)');
  must('bitrate-floor', ah.includes('25') && am.includes('Q72O_HEVC_BITRATE_MBPS'), 'sealed 25 Mbps floor');
  must('exak-single-arm', am.includes('exakSeq') && am.includes('q72o_hevc_arm_exak') && nm.includes('armExak'), 'exactly one armed EXAK seq');
  must('exak-key-both', am.includes('q72e_request_keyframe') && nm.includes('requestKey') && wj.includes('requestKey()'), 'explicit rekey before EXAK submit');
  must('exak-caps', ah.includes('Q72O_HVCC_MAX') && ah.includes('Q72O_AU_MAX') && ah.includes('Q72O_EYE_FILE_MAX') && /q72o_hevc_exak_caps_ok/.test(ah), 'high-water caps pinned (64KiB/8MiB/16MiB)');
  must('annexb-param-sets-first', ac.includes('q72o_hvcc_au_to_annexb') && ac.includes('0x00, 0x00, 0x00, 0x01'), 'hvcc NALs then AU NALs, start-coded');
  must('annexb-refusals', ac.includes('lengthSizeMinusOne') && ac.includes('sawVcl'), 'malformed/empty/VCL-free boxes refuse');
  must('non-exak-no-write', am.includes('non-EXAK') || (am.includes('armed') && am.includes('no files')), 'non-EXAK pairs write nothing');
  must('no-raw-tokens', !/surfaceId/.test(ah + nm) || (nm.includes('NO surface id') && !/surfaceId.{0,20}property/.test(nm)), 'no raw surface tokens cross the bridge');
  must('renderer-first', wj.includes('drawAndStampGuardAsync') && wj.includes('SAME task composites 1:1'), 'renderer markup first proof path kept');
  must('source-readback-prefirst', wj.includes('readbackExakEyesAsync') && wj.includes('BEFORE any new render'), 'same seq/pose readback before any new render');
  must('readback-crop-geometry', wj.includes('sx, 16, 1792, 1792'), 'exact composite crops x0,y16');
  must('warm-before-exak', wj.includes('WARM_SEQS') && wj.includes('requestKey') && wj.includes('armExak'), 'warm draws, then rekey, then arm, then EXAK');
  must('exak-gate', wj.includes('keyL !== 1') && wj.includes('exakWrL !== 1'), 'EXAK requires keyL==keyR==1 + both files');
  must('parity-honest', pm.includes('REMAINS UNMEASURED') && wj.includes('REMAINS UNMEASURED') || pm.includes('exactEyePixelParityMeasured'), 'CPU geometry honesty: parity unmeasured');
  must('stale-control', wj.includes('DOM-only') && wj.includes('retainedPreviousStamp'), 'stale control kept');
  must('node-tsfn', nm.includes('napi_create_threadsafe_function') && nm.includes('q72o_hevc_submit'), 'Electron handle reuses optics engine');
  must('node-exak-exports', nm.includes('armExak') && nm.includes('requestKey') && nm.includes('exakWrL'), 'node exposes arm/rekey + write flags');
  try {
    execFileSync('/bin/sh', [path.join(HERE, 'build.sh'), 'all'], { stdio: 'pipe', timeout: 180000 });
    must('compile-adapter', fs.existsSync(path.join(HERE, '.q72o_hevc.o')), 'optics engine object');
    must('compile-proof', fs.existsSync(BIN), 'optics proof CLI linked');
    must('compile-node', fs.existsSync(path.join(HERE, 'q72o_optics.node')), 'optics N-API module linked');
    const airOk = fs.existsSync(path.join(HERE, '.q72o_crop_709.air'));
    const metalPending = fs.existsSync(path.join(HERE, '.q72o_metal_pending'));
    must('compile-metal', airOk || metalPending, airOk ? 'guard kernel AIR' : 'PENDING: Metal Toolchain absent, coordinator AIR check (no silent skip)');
  } catch (e) {
    must('compile-all', false, String((e && e.stderr) || e.message || e).slice(0, 400));
  }
}

if (gm && gh && mt) {
  must('composed-3584x1824', gh.includes('Q72G_COMPOSED_W 3584') && gh.includes('Q72G_COMPOSED_H 1824'), 'fixed composed guard');
  must('eye-y16', gh.includes('Q72G_EYE_Y0 16') && gh.includes('Q72G_EYE_W 1792'), 'eyes at y=16');
  must('metal-origins', mt.includes('srcOrigin') && mt.includes('(0,16)') && mt.includes('(1792,16)'), 'guard per-eye crop origins');
  must('metal-fn', mt.includes('atlas_to_nv12_72g'), 'guard kernel entry');
  must('no-cpu-lock-guard', !/IOSurfaceLock\s*\(|CVPixelBufferLock\s*\(/.test(gm), 'no CPU pixel locks in gate copy');
  must('no-wait-guard', !/waitUntilCompleted\]/.test(gm), 'no GPU wait on guard path');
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
  must('cli-caps-pinned', !!jc && jc.exakCaps && jc.exakCaps.pinned === true, 'EXAK caps pinned');
  must('cli-annexb-unit', !!jc && jc.annexbUnit && jc.annexbUnit.paramSetsFirst === true && jc.annexbUnit.bytesOut === 46, 'Annex-B unit: 46 B, param sets first');
  must('cli-parity-honest', !!jc && jc.claims && jc.claims.exactEyePixelParityMeasured === false && /unmeasured/i.test(JSON.stringify(jc.opticalGate || {})), 'parity unmeasured stated');
}

try {
  const g = spawnSync(process.execPath, ['-e',
    `const m=require(${JSON.stringify(path.join(HERE, 'q72o_optics.node'))});` +
    `if(m.geometry(3584,1824)!==1||m.geometry(3584,1792)!==0)throw new Error('gate');` +
    `const fs=require('fs');const d=${JSON.stringify(path.join(HERE, '.arm-probe'))};` +
    `fs.mkdirSync(d,{recursive:true});` +
    `let t=0;try{m.armExak(0,d);t++;}catch(e){}try{m.armExak(1125,'/no-such-dir-q72o');t++;}catch(e){}` +
    `if(m.armExak(1125,d)!==0)throw new Error('arm');m.requestKey();fs.rmdirSync(d);` +
    `console.log('node-gates-ok')`],
    { encoding: 'utf8', timeout: 30000 });
  must('node-gates', g.status === 0 && /node-gates-ok/.test(g.stdout), (g.stdout || g.stderr || '').slice(0, 200));
} catch (e) { must('node-gates', false, String(e.message).slice(0, 200)); }

try {
  const p = spawnSync('python3', [CMP, '--self-test'], { encoding: 'utf8', timeout: 240000, cwd: HERE });
  must('comparer-selftest', p.status === 0 && /"selfTest": "ok"/.test(p.stdout), (p.stdout || p.stderr || '').slice(-300));
} catch (e) { must('comparer-selftest', false, String(e.message).slice(0, 200)); }

try {
  const f = spawnSync('ffmpeg', ['-hide_banner', '-decoders'], { encoding: 'utf8', timeout: 30000 });
  const hasHevc = / hevc\s/.test(f.stdout || '');
  const hasVT = /videotoolbox/.test((f.stdout || '') + (f.stderr || ''));
  must('host-ffmpeg-hevc', f.status === 0 && hasHevc, hasHevc ? 'host hevc decoder present' : 'no hevc decoder');
  must('host-ffmpeg-note', true, hasVT ? 'videotoolbox listed (decode path is CPU hevc)' : 'no videotoolbox tag; CPU hevc decode still required post-HW');
} catch (e) { must('host-ffmpeg-hevc', false, String(e.message).slice(0, 200)); }

report.pass = allOk;
process.stdout.write(report.checks.map(c => `${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' ' + c.detail : ''}`).join('\n') + '\n');
process.stdout.write(JSON.stringify({ pass: report.pass }) + '\n');
if (!report.pass) process.exitCode = 1;
