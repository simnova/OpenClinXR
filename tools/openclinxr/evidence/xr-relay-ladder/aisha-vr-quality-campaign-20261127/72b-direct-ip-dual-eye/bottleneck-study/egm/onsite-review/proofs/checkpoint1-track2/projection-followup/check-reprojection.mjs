// Isolated math check for reprojection-math.patch (no viewer-source edits,
// no hardware, no live verification). Reads real observed Quest eye matrices
// from the physical-draw proof result.json (attempts last state,
// projectionReceipts[0]), applies the patch to a UNIQUE temp copy of
// viewer/q72-reproject.mjs, and compares before/after homography corners.
//
// Hypotheses:
//  H1 exact pitched pose (cap == cur, ~14.4deg): buggy code computes A*B
//     (pose squared) so native eye corners leave [0,1] even with the
//     6.67%/1.82% capture overscan; patched A^T*B is identity so all
//     corners map inside [0,1] (strict guard passes).
//  H2 small signed local yaw (+/-1deg, +/-4deg, camera-local Y on display
//     pose only): patched mapping stays strict at +/-1deg; +/-4deg is
//     measured, and if it fails the existing overscan the smallest extra
//     margin is quantified under one explicit factor (uniform k on both
//     axes, base 6.67%/1.82% ratio fixed).
// Guard under test is unchanged: homographyCoversViewport (all 4 corners,
// valid W, u/v in [0,1]). No metrics are added to shipped code.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const VIEWER_DIR = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/viewer';
const RESULT_JSON = '/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/q72-sameorigin-1796154937/result.json';
// Capture overscan mirror of live-host/capture-frustum.mjs (read-only reference):
// out[0] = P[0]/SX (wider frustum), out[5] = P[5]/SY (taller frustum),
// P[8]/P[9] toe-in offsets verbatim.
const SX = 1792 / 1680; // +6.67% horizontal
const SY = 1792 / 1760; // +1.82% vertical
const captureProj = (nativeProj, k = 1) => {
  const out = Array.from(nativeProj);
  out[0] = out[0] / (SX * k);
  out[5] = out[5] / (SY * k);
  return new Float32Array(out);
};
// Camera-local yaw: R' = R * Ry(t) on the rotation columns, translation kept.
const yawLocal = (c2w, deg) => {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const m = new Float32Array(c2w);
  // Ry(t) column-major cols: [c,0,-s],[0,1,0],[s,0,c]; out_col = R * Ry_col.
  const R = (i, j) => c2w[j * 4 + i];
  const Ry = [[c, 0, -s], [0, 1, 0], [s, 0, c]]; // Ry[row][col]
  for (let col = 0; col < 3; col++)
    for (let row = 0; row < 3; row++)
      m[col * 4 + row] = R(row, 0) * Ry[0][col] + R(row, 1) * Ry[1][col] + R(row, 2) * Ry[2][col];
  return m;
};
const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
const cornersOf = (mod, capC2W, capProj, curC2W, curProj) => {
  const H = mod.computeReprojectHomography(new Float32Array(capC2W), new Float32Array(capProj), new Float32Array(curC2W), new Float32Array(curProj));
  if (!H) return { H: null, uvs: [], strict: false };
  const uvs = CORNERS.map(([nx, ny]) => mod.applyHomography(H, nx, ny));
  const strict = uvs.every((p) => p.valid && p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1);
  return { H, uvs, strict };
};
const fmt = (v) => (Number.isFinite(v) ? v.toFixed(6) : String(v));
const bounds = (uvs) => ({
  umin: Math.min(...uvs.map((p) => p.u)), umax: Math.max(...uvs.map((p) => p.u)),
  vmin: Math.min(...uvs.map((p) => p.v)), vmax: Math.max(...uvs.map((p) => p.v)),
});

const res = JSON.parse(fs.readFileSync(RESULT_JSON, 'utf8'));
const attempts = res.attempts;
const receipt = attempts[attempts.length - 1].state.projectionReceipts[0];
console.log(`evidence: ${path.basename(RESULT_JSON)} attempts=${attempts.length} lastReceipt poseSeq=${receipt.poseSeq} cause=${receipt.cause}`);
const eyes = receipt.eyes.map((e) => ({ tag: e.xrEye, curC2W: e.curC2W, curProj: e.curProj }));

// Pitch of the observed display pose (forward = -col2, pitch = asin(fy)).
{
  const m = eyes[0].curC2W, fx = -m[8], fy = -m[9], fz = -m[10];
  const l = Math.hypot(fx, fy, fz);
  console.log(`observed display pitch: ${(Math.asin(fy / l) * 180 / Math.PI).toFixed(2)}deg (left eye forward=[${fmt(fx / l)},${fmt(fy / l)},${fmt(fz / l)}])`);
}

const origSrc = fs.readFileSync(path.join(VIEWER_DIR, 'q72-reproject.mjs'), 'utf8');
const OLD_BLOCK = `  const Rt = [[a0[0], a1[0], a2[0]], [a0[1], a1[1], a2[1]], [a0[2], a1[2], a2[2]]];
  const B = [[b0[0], b1[0], b2[0]], [b0[1], b1[1], b2[1]], [b0[2], b1[2], b2[2]]];
  const R = new Float32Array(16);
  R[15] = 1;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    R[c * 4 + r] = Rt[r][0] * B[0][c] + Rt[r][1] * B[1][c] + Rt[r][2] * B[2][c];
  }
  return R;`;
const NEW_BLOCK = `  // Rrel = transpose(A) * B: element (r,c) is the exact dot of capture
  // column r with current column c. (Previous code built Rt rows from
  // [a0[k], a1[k], a2[k]], i.e. rows of A, computing A*B instead of A^T*B,
  // which squares the pitched pose instead of cancelling it at exact pose.)
  const R = new Float32Array(16);
  R[15] = 1;
  const colsA = [a0, a1, a2], colsB = [b0, b1, b2];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    R[c * 4 + r] = colsA[r][0] * colsB[c][0] + colsA[r][1] * colsB[c][1] + colsA[r][2] * colsB[c][2];
  }
  return R;`;
if (origSrc.count === undefined && origSrc.split(OLD_BLOCK).length !== 2) throw Error('check: OLD_BLOCK not found exactly once in viewer source (aborting, source untouched)');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reproj-check-'));
fs.writeFileSync(path.join(tmp, 'q72-reproject.mjs'), origSrc.replace(OLD_BLOCK, NEW_BLOCK));
console.log(`isolated patch temp: ${tmp}`);

const [orig, fixed] = await Promise.all([
  import(pathToFileURL(path.join(VIEWER_DIR, 'q72-reproject.mjs')).href),
  import(pathToFileURL(path.join(tmp, 'q72-reproject.mjs')).href),
]);

const cases = [{ name: 'exact-pose', yaw: 0 }, { name: 'yaw+1deg', yaw: 1 }, { name: 'yaw-1deg', yaw: -1 }, { name: 'yaw+4deg', yaw: 4 }, { name: 'yaw-4deg', yaw: -4 }];
for (const cs of cases) {
  for (const eye of eyes) {
    const capC2W = new Float32Array(eye.curC2W); // physical capture == display pose
    const capProj = captureProj(eye.curProj); // header capture frustum (overscanned)
    const curC2W = cs.yaw === 0 ? new Float32Array(eye.curC2W) : yawLocal(eye.curC2W, cs.yaw);
    const before = cornersOf(orig, capC2W, capProj, curC2W, eye.curProj);
    const after = cornersOf(fixed, capC2W, capProj, curC2W, eye.curProj);
    const bb = bounds(before.uvs), ba = bounds(after.uvs);
    const c0b = before.uvs[0], c0a = after.uvs[0];
    const excursion = (uvs) => Math.max(0, ...uvs.flatMap((p) => [-p.u, p.u - 1, -p.v, p.v - 1]));
    console.log(`${cs.name} ${eye.tag}: before first-corner(u=${fmt(c0b.u)},v=${fmt(c0b.v)},valid=${c0b.valid}) strict=${before.strict} | after first-corner(u=${fmt(c0a.u)},v=${fmt(c0a.v)},valid=${c0a.valid}) strict=${after.strict} worst-excursion=${excursion(after.uvs).toFixed(4)}`);
    if (cs.name === 'exact-pose') console.log(`  ${eye.tag} bounds before u[${fmt(bb.umin)},${fmt(bb.umax)}] v[${fmt(bb.vmin)},${fmt(bb.vmax)}] / after u[${fmt(ba.umin)},${fmt(ba.umax)}] v[${fmt(ba.vmin)},${fmt(ba.vmax)}]`);
  }
  const sb = eyes.every((e) => cornersOf(orig, e.curC2W, captureProj(e.curProj), cs.yaw === 0 ? e.curC2W : yawLocal(e.curC2W, cs.yaw), e.curProj).strict);
  const sa = eyes.every((e) => cornersOf(fixed, e.curC2W, captureProj(e.curProj), cs.yaw === 0 ? e.curC2W : yawLocal(e.curC2W, cs.yaw), e.curProj).strict);
  console.log(`  => ${cs.name} strict-both-eyes: before=${sb} after=${sa}`);
}

// If +/-4deg cannot pass the existing +6.7%/+1.8% overscan, quantify the
// smallest uniform extra factor k (fixed axis ratio SX/SY) giving strict pass.
{
  const need = [4, -4].filter((y) => !eyes.every((e) => cornersOf(fixed, e.curC2W, captureProj(e.curProj), yawLocal(e.curC2W, y), e.curProj).strict));
  if (need.length === 0) console.log('yaw±4deg: strict pass under existing +6.7%/+1.8% overscan, no extra margin needed');
  else {
    let lo = 1, hi = 2;
    const passAt = (k) => [4, -4].every((y) => eyes.every((e) => cornersOf(fixed, e.curC2W, captureProj(e.curProj, k), yawLocal(e.curC2W, y), e.curProj).strict));
    while (!passAt(hi) && hi < 8) hi *= 2;
    for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (passAt(mid)) hi = mid; else lo = mid; }
    console.log(`yaw±4deg: FAILS existing overscan; smallest uniform extra factor k=${hi.toFixed(3)} (fixed SX/SY ratio) => effective pair (+${((SX * hi - 1) * 100).toFixed(2)}%, +${((SY * hi - 1) * 100).toFixed(2)}%)`);
  }
}

// Original viewer unit tests run against the PATCHED copy (isolated temp:
// whole viewer dir copied, only q72-reproject.mjs replaced). Verdict printed;
// any failure is inspected vs actual geometry (not auto-waived).
{
  for (const f of fs.readdirSync(VIEWER_DIR).filter((f) => f.endsWith('.mjs'))) fs.copyFileSync(path.join(VIEWER_DIR, f), path.join(tmp, f));
  fs.writeFileSync(path.join(tmp, 'q72-reproject.mjs'), origSrc.replace(OLD_BLOCK, NEW_BLOCK)); // patched copy wins
  try {
    const out = execFileSync('node', ['unit-test.mjs'], { cwd: tmp, encoding: 'utf8', timeout: 60000 });
    const lines = out.trim().split('\n');
    console.log(`unit-tests-with-patch: PASS (${lines.length - 1} tests, last='${lines[lines.length - 1]}')`);
  } catch (e) {
    console.log(`unit-tests-with-patch: FAIL\n${(e.stdout || '')}\n${(e.stderr || e.message)}`);
    console.log('NOTE: identity/roll/asymmetric/border expectations are geometry-invariant under A*B->A^T*B at cap==identity; inspect any diff above vs that expectation.');
    process.exitCode = 1;
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
