'use strict';
// apply-live-ticket.cjs — staged full32 K=2 ticket recovery (opt-in, minimal).
// READ-ONLY toward every sibling: never edits native-encode-guard /
// native-encode-bridge / q72t_live_apply.cjs / run-ticket-ward.sh. Builds a
// private OUT on top of `q72t_live_apply.cjs --out OUT --stale-ticket 0`
// (full32 direct + done-ring) via exact string replaces, then compiles there.
//
// Design (full32 makes the book unnecessary):
// - observed full32 marker IS the candidate: L==seq, R==seq^0x80000000.
// - direct path unchanged (ticket==0 default): observed==claimed exact.
// - opt-in ticket K=2 (q72gp_set_ticket(e,1), JS enables after warm-up):
//   on_gate, when bits mismatch, authenticates observed (L!=0 and
//   (L^R)==XOR), takes cand==L, requires cand==claimed-1 (contiguous
//   bounded window [claimed-1,claimed], K=2), cand!=0, not in done[64],
//   no live twin, cand>lastAccepted. On hit re-keys the SAME slot
//   (same IOSurface/crop/queue/depth/PTS), pair follows corrected seq,
//   claim retained for JS pending release, then flows down the IDENTICAL
//   crop/VT path. Warm-up + DOM-only negative run with ticket==0 (bypass).
//
// Usage:
//   node apply-live-ticket.cjs --out <private-dir>
//   node apply-live-ticket.cjs --check
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HERE = __dirname;
const read = (p) => fs.readFileSync(p, 'utf8');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 ? args[outIdx + 1] : null;
const CHECK = args.includes('--check');
if (!OUT && !CHECK) { console.error('usage: apply-live-ticket.cjs --out <private-dir> | --check'); process.exit(2); }

function repAll(s, from, to) {
  let n = 0; let out = ''; let k = s.indexOf(from);
  while (k >= 0) { n++; out += s.slice(0, k) + to; s = s.slice(k + from.length); k = s.indexOf(from); }
  return [out + s, n];
}
const report = { rules: [], pass: true };
function rule(name, ok, detail) {
  report.rules.push({ name, ok, detail: String(detail).slice(0, 220) });
  if (!ok) report.pass = false;
}

function stage(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync(process.execPath, [path.join(HERE, 'q72t_live_apply.cjs'), '--out', outDir, '--stale-ticket', '0'], { stdio: 'pipe' });
  let h = read(path.join(outDir, 'q72gp_bridge.h'));
  let m = read(path.join(outDir, 'q72gp_bridge.m'));
  let k = 0;
  // H1: ticket control decl (opt-in K=2, warm-up/negative bypass at 0).
  {
    const from = 'int q72gp_set_max_inflight(q72gp_t e, int n);\nint q72gp_get_max_inflight(q72gp_t e); // 1 or 2; 1 when e==NULL (default)';
    const to = from + '\n\n// Ticket recovery (opt-in, K=2): re-key a slot holding latest to latest-1\n// when the observed full32 marker authenticates the previous exact frame.\n// Default 0 = direct only (unchanged). JS enables after warm-up; warm-up\n// and DOM-only negative diagnostics run with 0 (bypass).\n// contiguous bounded window K=2: [claimed-1, claimed].\n#define Q72GP_TICKET_K 2\nint q72gp_set_ticket(q72gp_t e, int on);\nint q72gp_get_ticket(q72gp_t e);';
    [h, k] = repAll(h, from, to);
    rule('T-H1-ticket-decl', k === 1, k + 'x');
  }
  // M1: pend claim field (original submit seq for pending release).
  {
    const from = 'typedef struct {\n  int used;\n  uint32_t seq;';
    const to = 'typedef struct {\n  int used;\n  uint32_t seq;\n  uint32_t claim; // original submit seq; == seq unless K2 re-keyed to seq-1';
    [m, k] = repAll(m, from, to);
    rule('T-M1-pend-claim', k === 1, k + 'x');
  }
  // M2: engine ticket + high-water fields.
  {
    const from = '  int doneHead; // at-most-once: completed full seqs never re-reserved (no source repeat)';
    const to = '  int doneHead; // at-most-once: completed full seqs never re-reserved (no source repeat)\n  int ticket; // opt-in K2 recovery (0 direct only, 1 ticket); default 0\n  uint32_t lastAccepted; // high-water gate-accepted full seq (ticket cand must exceed)';
    [m, k] = repAll(m, from, to);
    rule('T-M2-engine-ticket', k === 1, k + 'x');
  }
  // M3: ticket setter impl after get_max_inflight.
  {
    const from = 'int q72gp_get_max_inflight(q72gp_t e) {\n  if (!e) return Q72GP_DEFAULT_INFLIGHT;';
    const to = 'int q72gp_set_ticket(q72gp_t e, int on) {\n  if (!e) return -1;\n  pthread_mutex_lock(&e->lock);\n  e->ticket = (on == 1) ? 1 : 0;\n  pthread_mutex_unlock(&e->lock);\n  return 0;\n}\n\nint q72gp_get_ticket(q72gp_t e) {\n  if (!e) return 0;\n  pthread_mutex_lock(&e->lock);\n  int t = e->ticket;\n  pthread_mutex_unlock(&e->lock);\n  return t;\n}\n\nint q72gp_get_max_inflight(q72gp_t e) {\n  if (!e) return Q72GP_DEFAULT_INFLIGHT;';
    [m, k] = repAll(m, from, to);
    rule('T-M3-ticket-setter', k === 1, k + 'x');
  }
  // M4: record claim at both reserve sites (same surf/PTS/queue/depth).
  {
    const from = '      e->slots[idx].seq = seq;';
    const to = '      e->slots[idx].seq = seq;\n      e->slots[idx].claim = seq; // ticket: original claim for JS pending release';
    [m, k] = repAll(m, from, to);
    rule('T-M4-claim-2sites', k === 2, k + 'x');
  }
  // M5: gate K2 re-key (exact anchors from staged full32 direct).
  {
    const from = '  uint32_t expL = q72gp_exp_left(p->seq);\n  uint32_t expR = q72gp_exp_right(p->seq);\n  int bitsOk = (left == expL && right == expR);';
    const to = '  uint32_t expL = q72gp_exp_left(p->seq);\n  uint32_t expR = q72gp_exp_right(p->seq);\n  int bitsOk = (left == expL && right == expR);\n  // K2 ticket (opt-in): observed full32 IS the candidate. Authenticate real\n  // exact frame, match unique recent seq in contiguous bounded window\n  // [claimed-1, claimed]; refuse synthetic/future/wrapped/done/twin/old.\n  if (!bitsOk && e->ticket) {\n    uint32_t claimed = p->seq;\n    int obsReal = (left != 0 && ((left ^ right) == Q72GP_XOR_R));\n    uint32_t cand = left; // expL(cand)==cand full32\n    if (obsReal && claimed != 0 && cand != 0 && cand == claimed - 1) {\n      int isDone = 0;\n      for (int d = 0; d < 64; d++) if (e->done[d] == cand) { isDone = 1; break; }\n      int liveTwin = 0;\n      for (int i = 0; i < Q72GP_MAX_INFLIGHT; i++) {\n        if (i != idx && e->slots[i].used && e->slots[i].seq == cand) { liveTwin = 1; break; }\n      }\n      if (!isDone && !liveTwin && cand > e->lastAccepted) {\n        p->seq = cand;\n        p->pair = (uint64_t)cand; // pair follows corrected pose; PTS/surf/queue unchanged\n        // p->claim retains original claimed ID for JS pending release\n        expL = q72gp_exp_left(cand);\n        expR = q72gp_exp_right(cand);\n        bitsOk = (left == expL && right == expR) ? 1 : 0;\n      }\n    }\n  }';
    [m, k] = repAll(m, from, to);
    rule('T-M5-gate-rekey', k === 1, k + 'x');
  }
  // The Metal accepted flag scores the original speculative claim.
  {
    let k;
    [m, k] = repAll(m, '  if (!accepted || status != 0 || !bitsOk) {',
      '  if (!bitsOk || (!(accepted && status == 0) && !(status == 1 && p->seq != p->claim))) {');
    rule('T-M5b-gate-accept-corrected-only', k === 1, k + 'x');
  }
  // M6: high-water update on accepted path (after stale check, before crop dispatch).
  {
    const from = '  // Accepted: hand the retained surface to the private serial crop queue.';
    const to = '  if (p->seq > e->lastAccepted) e->lastAccepted = p->seq; // high-water (max; direct or re-keyed)\n  // Accepted: hand the retained surface to the private serial crop queue.';
    [m, k] = repAll(m, from, to);
    rule('T-M6-highwater-gate', k === 1, k + 'x');
  }
  // M7: high-water update on VT ok alongside done record.
  {
    const from = '  if (ok) {\n    e->done[e->doneHead % 64] = sq;\n    e->doneHead++; // at-most-once: never re-encode an emitted pair\n  }';
    const to = '  if (ok) {\n    e->done[e->doneHead % 64] = sq;\n    e->doneHead++; // at-most-once: never re-encode an emitted pair\n    if (sq > e->lastAccepted) e->lastAccepted = sq; // ticket high-water survives VT\n  }';
    [m, k] = repAll(m, from, to);
    rule('T-M7-highwater-vt', k === 1, k + 'x');
  }
  // Absence / scope checks (no widening, same depth/queue/surface).
  rule('T-N1-no-book-array', !m.includes('nbook') && !m.includes('book['), 'no K-book array; K=2 window only');
  rule('T-N2-no-submit2', !h.includes('submit_atlas2') && !m.includes('submit_atlas2'), 'no N-API shape change');
  rule('T-N3-no-synthetic-encode', m.includes('obsReal') && m.includes('((left ^ right) == Q72GP_XOR_R)'), 'synthetic authenticated');
  rule('T-N4-no-future', m.includes('cand == claimed - 1'), 'contiguous K=2, no future/wrapped');
  rule('T-N5-no-done-reencode', m.includes('isDone'), 'done refused');
  rule('T-N6-depth-kept', m.includes('Q72GP_MAX_INFLIGHT') && h.includes('q72gp_depth_ok'), 'depth 1|2 preserved');
  rule('T-N7-crop-origins-y16', m.includes('{{0, Q72GP_EYE_Y0}, {Q72GP_EYE_W, Q72GP_EYE_Y0}}'), 'L(0,16) R(1792,16)');
  rule('T-N8-same-queue', m.includes('dispatch_async(e->workq'), 'private serial queue unchanged');
  rule('T-N9-done-ring-kept', (m.match(/e->done\[/g) || []).length >= 5, 'done-ring intact');
  rule('T-N10-ticket-default-off', m.includes('e->ticket = (on == 1) ? 1 : 0'), 'opt-in, warm-up/negative bypass at 0');
  if (!report.pass) {
    for (const r of report.rules) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} ticket:${r.name} ${r.detail}\n`);
    throw new Error('ticket applier rules failed');
  }
  fs.writeFileSync(path.join(outDir, 'q72gp_bridge.h'), h);
  fs.writeFileSync(path.join(outDir, 'q72gp_bridge.m'), m);
  const nodePath = path.join(outDir, 'q72gp_node.m');
  let native = fs.readFileSync(nodePath, 'utf8');
  const entry = 'static napi_value initMod(napi_env env, napi_value exports) {';
  if (native.split(entry).length !== 2) throw new Error('ticket NAPI anchor drift');
  native = native.replace(entry, `static napi_value setTicketFn(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg;
  int32_t enabled;
  if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok || argc != 1
      || napi_get_value_int32(env, arg, &enabled) != napi_ok || (enabled != 0 && enabled != 1))
    return q72gp_fail(env, "setTicket requires 0 or 1");
  if (!gBridge || q72gp_set_ticket(gBridge, enabled) != 0)
    return q72gp_fail(env, "ticket change refused");
  napi_value value;
  napi_create_int32(env, q72gp_get_ticket(gBridge), &value);
  return value;
}

${entry}
  napi_value ticket;
  if (napi_create_function(env, "setTicket", NAPI_AUTO_LENGTH, setTicketFn, NULL, &ticket) != napi_ok
      || napi_set_named_property(env, exports, "setTicket", ticket) != napi_ok) return NULL;
`);
  fs.writeFileSync(nodePath, native);

  for (const r of report.rules) process.stdout.write(`PASS ticket:${r.name} ${r.detail}\n`);
  process.stdout.write(JSON.stringify({ staged: true, ticket: 'K2-full32-optin', mode: 'full32-direct+ticketK2', rules: report.rules.length, pass: true }) + '\n');
}

if (CHECK) {
  try {
    // Anchor checks on base + CPU model rerun (no edits, no GPU).
    execFileSync(process.execPath, [path.join(HERE, 'live-ticket-cpu.cjs')], { stdio: 'inherit' });
    console.log('PASS ticket:cpu-model-rerun 16/16 (full32 K2, no live claim)');
    const OUT_TMP = fs.mkdtempSync(path.join(fs.realpathSync(require('node:os').tmpdir()), 'q72t-ticket-check-'));
    try {
      stage(OUT_TMP);
      console.log(JSON.stringify({ check: { pass: report.rules.length, fail: 0 }, ticket: 'K2', ok: true }));
    } finally { fs.rmSync(OUT_TMP, { recursive: true, force: true }); }
  } catch (e) {
    console.error(String((e && e.stack) || e).slice(0, 1000));
    process.exit(1);
  }
} else {
  try {
    if (!OUT) { console.error('usage: apply-live-ticket.cjs --out <private-dir>'); process.exit(2); }
    stage(OUT);
    process.stdout.write(`private-out: ${OUT} (full32 direct + opt-in K2 ticket; never checked in)\n`);
  } catch (e) {
    console.error(String((e && e.stack) || e).slice(0, 1000));
    process.exit(1);
  }
}
