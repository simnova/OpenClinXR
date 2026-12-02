'use strict';
// q72gp_apply.cjs — smallest source transformation for the guard paced arm.
// Base: q72b depth2 bridge (sibling, read-only PIN) compiled unchanged except
// guard geometry / marker probe / crop coordinates borrowed from the q72g
// producer. This file holds ONLY replacement rules; no full source is checked
// into disk. Generated private sources live in --out (system temp, never the
// repo) and are compiled from there.
// Usage: node q72gp_apply.cjs --out <private-dir> | --check
const fs = require('node:fs');
const path = require('node:path');

const HERE = __dirname;
const BRIDGE = '/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/native-encode-bridge';

const args = new Set(process.argv.slice(2));
const outIdx = process.argv.indexOf('--out');
const OUT = outIdx >= 0 ? process.argv[outIdx + 1] : null;
const CHECK = args.has('--check');
if (!OUT && !CHECK) throw new Error('usage: q72gp_apply.cjs --out <private-dir> | --check');

const report = { rules: [], pass: true };
function repAll(s, from, to) {
  let n = 0, i = 0;
  while (true) {
    const k = s.indexOf(from, i);
    if (k < 0) break;
    n++;
    i = k + to.length;
    s = s.slice(0, k) + to + s.slice(k + from.length);
  }
  return [s, n];
}
function rule(name, ok, detail) {
  report.rules.push({ name, ok, detail: String(detail).slice(0, 200) });
  if (!ok) report.pass = false;
}

let h = fs.readFileSync(path.join(BRIDGE, 'q72b_bridge.h'), 'utf8');
let m = fs.readFileSync(path.join(BRIDGE, 'q72b_bridge.m'), 'utf8');
let n = fs.readFileSync(path.join(BRIDGE, 'q72b_node.m'), 'utf8');

// 1. Global renames (bridge symbols -> paced-guard arm; gate q72s -> q72g).
//    q72e_ (sealed sibling encoder) is never touched.
function globals(s) {
  let t = 0, k = 0;
  [s, k] = repAll(s, 'q72b_', 'q72gp_'); t += k;
  [s, k] = repAll(s, 'Q72B_', 'Q72GP_'); t += k;
  [s, k] = repAll(s, 'q72s_', 'q72g_'); t += k;
  [s, k] = repAll(s, 'Q72S_', 'Q72G_'); t += k;
  return [s, t];
}
let gH, gM, gN, c;
[gH, c] = globals(h); rule('rename-h', c > 20, c + ' renames');
[gM, c] = globals(m); rule('rename-m', c > 60, c + ' renames');
[gN, c] = globals(n); rule('rename-n', c > 10, c + ' renames');

// 2. Header: composed height 1792 -> 1824, add eye Y origin 16.
{
  let k = 0;
  [gH, k] = repAll(gH, '#define Q72GP_ATLAS_H 1792', '#define Q72GP_ATLAS_H 1824');
  rule('atlas-h-1824', k === 1, k + 'x');
  [gH, k] = repAll(gH, '#define Q72GP_EYE_H 1792', '#define Q72GP_EYE_H 1792\n#define Q72GP_EYE_Y0 16');
  rule('eye-y0-16', k === 1, k + 'x');
  [gH, k] = repAll(gH, 'native-encode-bridge only', 'native-encode-guard paced arm (private build derived from bridge depth2)');
  rule('scope-note', k === 1, k + 'x');
  [gH, k] = repAll(gH, '(q72g_async stamp auth on the exact 3584x1792 compositor atlas)',
    '(q72g guard-gate auth on the exact 3584x1824 composed guard surface)');
  rule('gate-note', k === 1, k + 'x');
}

// 3. Bridge body: gate header, metal paths (absolute PINs, temp __FILE__ is private),
//    guard crop origins, load-bearing comment corrections.
{
  let k = 0;
  [gM, k] = repAll(gM, '#include "q72g_async.h"', '#include "q72g_guard.h"');
  rule('gate-header', k === 1, k + 'x');
  [gM, k] = repAll(gM, 'NSString *mp = [self stringByAppendingPathComponent:@"q72g_crop_709.metal"];',
    `NSString *mp = @"${HERE}/q72g_crop_709.metal";`);
  rule('crop-metal-pin', k === 1, k + 'x');
  [gM, k] = repAll(gM, 'NSString *encMetal = [self stringByAppendingPathComponent:@"metal_bgra_nv12_72b.metal"];',
    `NSString *encMetal = @"${BRIDGE}/metal_bgra_nv12_72b.metal";`);
  rule('enc-metal-pin', k === 1, k + 'x');
  [gM, k] = repAll(gM, 'const uint32_t origins[2][2] = {{0, 0}, {Q72GP_EYE_W, 0}};',
    'const uint32_t origins[2][2] = {{0, Q72GP_EYE_Y0}, {Q72GP_EYE_W, Q72GP_EYE_Y0}};');
  rule('crop-origins-y16', k === 1, k + 'x');
  [gM, k] = repAll(gM, '// (atlas_to_nv12_72s straight crop, DIAGNOSTIC markers included) -> sealed',
    '// (atlas_to_nv12_72g guard crop, markers excluded by geometry y16) -> sealed');
  rule('crop-note', k === 1, k + 'x');
  [gM, k] = repAll(gM, '@"atlas_to_nv12_72s"', '@"atlas_to_nv12_72g"');
  rule('crop-fn-name', k === 1, k + 'x');
  [gM, k] = repAll(gM, 'Metal crop pipeline (staged q72g_crop_709.metal)',
    'Metal crop pipeline (guard q72g_crop_709.metal)');
  rule('crop-note2', k === 1, k + 'x');
  [gM, k] = repAll(gM, '  NSString *self = [[NSString stringWithUTF8String:__FILE__] stringByDeletingLastPathComponent];\n', '');
  rule('drop-unused-self', k === 2, k + 'x');
}

// 4. Wrap guard (L3): logical poseSeq is full u32 across the 120 s run (>4095),
//    marker carries low12 only. Refuse a second live slot sharing low12 so the
//    gate/VT lookups stay one-to-one; never substitute wrapped marker identity.
{
  const dupLoop4 = '    for (int i = 0; i < Q72GP_MAX_INFLIGHT; i++) {\n' +
    '      if (e->slots[i].used && e->slots[i].seq == seq) {\n' +
    '        pthread_mutex_unlock(&e->lock);\n' +
    '        return 1;\n' +
    '      }\n' +
    '    }';
  const wrapGuard4 = '\n    for (int i = 0; i < Q72GP_MAX_INFLIGHT; i++) {\n' +
    '      if (e->slots[i].used && (e->slots[i].seq & Q72GP_MASK12) == (seq & Q72GP_MASK12)) {\n' +
    '        pthread_mutex_unlock(&e->lock);\n' +
    '        return 1; // wrap guard: low12 already live, offer next (never alias marker identity)\n' +
    '      }\n' +
    '    }';
  const dupLoop6 = '      for (int i = 0; i < Q72GP_MAX_INFLIGHT; i++) {\n' +
    '        if (e->slots[i].used && e->slots[i].seq == seq) {\n' +
    '          pthread_mutex_unlock(&e->lock);\n' +
    '          return 1;\n' +
    '        }\n' +
    '      }';
  const wrapGuard6 = '\n      for (int i = 0; i < Q72GP_MAX_INFLIGHT; i++) {\n' +
    '        if (e->slots[i].used && (e->slots[i].seq & Q72GP_MASK12) == (seq & Q72GP_MASK12)) {\n' +
    '          pthread_mutex_unlock(&e->lock);\n' +
    '          return 1; // wrap guard: low12 already live, offer next (never alias marker identity)\n' +
    '        }\n' +
    '      }';
  let k4 = 0, k6 = 0;
  [gM, k4] = repAll(gM, dupLoop4, dupLoop4 + wrapGuard4);
  [gM, k6] = repAll(gM, dupLoop6, dupLoop6 + wrapGuard6);
  rule('wrap-guard-3sites', k4 === 1 && k6 === 2, k4 + '+' + k6);
}

// 5. Node wrapper: work name only (geometry/depth flow through renamed header).
{
  let k = 0;
  [gN, k] = repAll(gN, '"q72b-bridge"', '"q72gp-bridge"');
  rule('node-name-present', k === 1, k + 'x');
}

// 6. Absence checks: no straight-atlas gate, no zero origins, no sibling rename leak.
rule('no-q72s-remains', !/q72s_|Q72S_/.test(gM + gH + gN), 'gate fully q72g');
rule('no-q72b-remains', !/q72b_|Q72B_/.test(gM + gH + gN), 'symbols fully q72gp');
rule('no-straight-crop-fn', !/atlas_to_nv12_72s/.test(gM), 'guard kernel only');
rule('no-zero-origin', !/\{\{0, 0\}/.test(gM), 'origins y16');
rule('sealed-encoder-kept', /q72e_submit_nv12_pair/.test(gM) && /q72e_dualvt\.h/.test(gM), 'q72e untouched');

if (CHECK) {
  for (const r of report.rules) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} apply:${r.name} ${r.detail}\n`);
  process.stdout.write(JSON.stringify({ pass: report.pass }) + '\n');
  if (!report.pass) process.exitCode = 1;
} else {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'q72gp_bridge.h'), gH);
  fs.writeFileSync(path.join(OUT, 'q72gp_bridge.m'), gM);
  fs.writeFileSync(path.join(OUT, 'q72gp_node.m'), gN);
  const okAll = report.pass;
  for (const r of report.rules) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} apply:${r.name} ${r.detail}\n`);
  if (!okAll) { process.stderr.write('applier rules failed\n'); process.exit(1); }
  process.stdout.write(`private-out: ${OUT} (q72gp_bridge.h/.m, q72gp_node.m; never checked in)\n`);
}
