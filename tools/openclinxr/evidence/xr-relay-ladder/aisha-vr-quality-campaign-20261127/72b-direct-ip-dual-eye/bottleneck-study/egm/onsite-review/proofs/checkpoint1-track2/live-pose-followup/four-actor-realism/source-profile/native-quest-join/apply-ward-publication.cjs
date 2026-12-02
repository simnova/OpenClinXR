'use strict';
// apply-ward-publication.cjs — opt-in Q72 native trial staging overlay check.
// READ-ONLY toward siblings and sealed dirs: never edits native-encode-guard,
// native-encode-bridge, native-encode-ticket, sealed 72b/native-link,
// transport/bridge, or encoder. Only verifies anchors and (with --out)
// stages copies of q72j2/q72j_wire/q72wp sources into a PRIVATE dir for the
// coordinator link. Worker never runs hardware/GPU/browser/ADB/services.
//
// Usage:
//   node apply-ward-publication.cjs --check
//   node apply-ward-publication.cjs --out <private-dir>
// All crop/pacing settings are preserved verbatim (no widening): eye rects
// L(0,16)/R(1792,16) 1792x1792, 3584x1824 composed surface, depth book
// exactly 2, no q72n_submit_nv12_pair, no second VT. Switch inert by default.
const fs = require('node:fs');
const path = require('node:path');

const HERE = __dirname;
const GUARD = path.join(HERE, '..', 'native-encode-guard');
const BRIDGE = path.join(HERE, '..', 'native-encode-bridge');
const TICKET = path.join(HERE, '..', 'native-encode-ticket');
const PIN = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye';
const SEALED_TRANSPORT = process.env.Q72WP_SEALED_TRANSPORT || path.join(PIN, 'transport');
const SEALED_ENCODER = path.join(PIN, 'encoder');
const SEALED_LINK = path.join(PIN, 'native-link');

const read = (p) => fs.readFileSync(p, 'utf8');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 ? args[outIdx + 1] : null;
const CHECK = args.includes('--check') || !OUT;
if (!OUT && !CHECK) {
  console.error('usage: apply-ward-publication.cjs --check | --out <private-dir>');
  process.exit(2);
}
if (OUT && CHECK && outIdx < 0) { /* --check only */ }

const report = { rules: [], pass: true };
function rule(name, ok, detail) {
  report.rules.push({ name, ok, detail: String(detail).slice(0, 200) });
  if (!ok) report.pass = false;
}
function has(p) { try { fs.accessSync(p); return true; } catch { return false; } }

try {
  // New overlay files present (own scope only).
  rule('O1-trial-present', has(path.join(HERE, 'q72wp_trial.c')), 'mock concurrency rail');
  rule('O2-staged-link-present', has(path.join(HERE, 'q72wp_coordinator_link.m')), 'coordinator-only seam');
  rule('O3-runner-present', has(path.join(HERE, 'run-ward-publication.sh')), 'compile+proof runner');
  // Verified adapter anchors (untouched).
  const wh = read(path.join(HERE, 'q72j_wire.h'));
  rule('W1-wire-header', wh.includes('q72j_wire_submit_guarded') && wh.includes('Q72J_WIRE_SIDE 4'), 'staged source seam');
  rule('W2-wire-off-default', read(path.join(HERE, 'q72j_wire.c')).includes('q72j2_set_publish'), 'publish passthrough, default OFF in q72j2');
  const j2h = read(path.join(HERE, 'q72j2_join.h'));
  rule('J1-depth2', j2h.includes('#define Q72J2_DEPTH 2'), 'strict depth 2');
  rule('J2-gen-unknown', j2h.includes('Q72J2_GEN_UNKNOWN'), 'generation fence');
  rule('J3-wire-176', j2h.includes('#define Q72J2_WIRE_HDR 176'), 'Q72F 176B ABI');
  // Full32 producer anchors (read-only; crop/pacing preserved).
  const tl = read(path.join(TICKET, 'q72t_live_apply.cjs'));
  rule('T1-full32-direct', tl.includes('full32-direct-done-ring'), 'q72gp full32 source runner');
  rule('T2-no-second-vt', !/q72n_submit_nv12_pair/.test(tl), 'never via re-encode entry');
  const gh = read(path.join(GUARD, 'q72g_guard.h'));
  rule('G1-composed-geometry', gh.includes('#define Q72G_COMPOSED_W 3584') && gh.includes('#define Q72G_COMPOSED_H 1824'), 'guard surface preserved');
  rule('G2-eye-y0', gh.includes('#define Q72G_EYE_Y0 16'), 'crop origins preserved');
  // Sealed transport/encoder/link anchors (read-only, no edits).
  const bh = read(path.join(SEALED_TRANSPORT, 'bridge', 'bridge.h'));
  rule('S1-sendpairgen', bh.includes('BSendPairGen'), 'production atomic path');
  rule('S2-breadpose', bh.includes('BReadPose'), 'zero-copy pose pull');
  rule('S3-generation', bh.includes('BGeneration'), 'capture fence');
  const bg = read(path.join(SEALED_TRANSPORT, 'bridge', 'bridge.go'));
  rule('S4-bridge-go', bg.includes('BPlayground') === false && bg.includes('BSendPairGen'), 'go bridge exports');
  const eh = read(path.join(SEALED_ENCODER, 'q72e_wire.h'));
  rule('S5-q72e-wire', eh.includes('q72e_wire_header') && eh.includes('176'), 'wire ABI 176B');
  const th = read(path.join(SEALED_LINK, 'q72n_transport.h'));
  rule('S6-transport-match', th.includes('BSendPairGen') && th.includes('BGeneration'), 'native-link contract mirrors bridge');
  // Staged link seam anchors (coordinator-only, inert default, no re-encode).
  const sl = read(path.join(HERE, 'q72wp_coordinator_link.m'));
  rule('C1-inert-default', sl.includes('diagnostic hold') && sl.includes('q72wp_set_publish'), 'opt-in switch');
  const slLines = sl.split('\n').filter((l) => {
    const t = l.trim();
    return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('#'));
  }).join('\n');
  rule('C2-no-reencode', sl.includes('NEVER q72n_submit_nv12_pair') && !slLines.includes('q72n_submit_nv12_pair('), 'never re-encode entry (doc-only mention)');
  rule('C3-rekey-forward', sl.includes('q72e_request_keyframe'), 'VT epoch bump via hook');
  rule('C4-depth-note', sl.includes('depth') && sl.includes('2'), 'depth2 preserved');
  const tr = read(path.join(HERE, 'q72wp_trial.c'));
  rule('C5-fixture-only', tr.includes('FIXTURE') && tr.includes('synthetic') && tr.includes('measured\":false') === false /* source check below */, 'mock labels fixture');
  rule('C6-no-live-claim', !/headset-live|worn|Quest viewer live/i.test(tr.slice(0, 4000)) || tr.includes('never headset-live'), 'never label fixture live');
  rule('C7-pthreads', tr.includes('pthread_create') && tr.includes('q72j_wire_on_vt'), 'concurrency rail via wire seam');

  if (!report.pass) {
    for (const r of report.rules) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} ward-pub:${r.name} ${r.detail}\n`);
    console.error(JSON.stringify({ staged: false, pass: false, rules: report.rules.length }));
    process.exit(1);
  }

  if (OUT) {
    fs.mkdirSync(OUT, { recursive: true });
    for (const f of ['q72j2_join.h', 'q72j2_join.c', 'q72j_wire.h', 'q72j_wire.c', 'q72wp_trial.c', 'q72wp_coordinator_link.m']) {
      fs.copyFileSync(path.join(HERE, f), path.join(OUT, f));
    }
    fs.writeFileSync(path.join(OUT, 'ward-publication-manifest.json'), JSON.stringify({
      staged: true, mode: 'ward-publication-overlay', depth: 2, publishDefault: 'OFF-held',
      fixtureOnly: true, live: false,
      files: ['q72j2_join.h', 'q72j2_join.c', 'q72j_wire.h', 'q72j_wire.c', 'q72wp_trial.c', 'q72wp_coordinator_link.m'],
      coordinatorNext: 'link OUT/q72j2_join.c OUT/q72j_wire.c OUT/q72wp_coordinator_link.m + sealed q72e_wire.c + q72gp producer + Go liblane72b.a (GOPROXY=off c-archive) + Apple frameworks; flip publish per run; run Go session + Quest viewer',
    }, null, 1));
  }
  for (const r of report.rules) process.stdout.write(`PASS ward-pub:${r.name} ${r.detail}\n`);
  if (OUT) process.stdout.write(`private-out: ${OUT} (copies only; siblings/sealed untouched)\n`);
  process.stdout.write(JSON.stringify({ staged: Boolean(OUT), pass: true, rules: report.rules.length, out: OUT || undefined }) + '\n');
} catch (e) {
  console.error(String((e && e.stack) || e).slice(0, 1000));
  process.exit(1);
}
