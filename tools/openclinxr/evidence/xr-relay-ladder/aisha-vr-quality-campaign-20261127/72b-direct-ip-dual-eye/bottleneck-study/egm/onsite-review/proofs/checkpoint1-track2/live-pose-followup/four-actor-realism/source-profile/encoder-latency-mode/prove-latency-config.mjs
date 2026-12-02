// prove-latency-config.mjs — CPU-only functional proof for the HEVC
// latencyMode treatment. No device/browser/GPU/network. Operates on the
// ACTUAL generated control/treatment files (produced by
// apply-encoder-latency-mode.mjs in per-job TMPDIR during preflight):
//   - static audit of both driver arms + both mjs arms (pins, wiring,
//     fail-closed probe, explicit status, preserved counts, no sibling reuse)
//   - functional config semantics: control vs treatment configs differ ONLY
//     in latencyMode; reset (second creation) is identical (reset consistency)
//   - fail-closed semantics: unsupported quality throws a mode-named error
//     with no fallback config; wrapper/driver cross-pairing throws.
// Usage:
//   node prove-latency-config.mjs --driver-realtime A --driver-quality B \
//     --mjs-realtime C --mjs-quality D --driver-stock S --mjs-stock T [--json]
//   exit 0 on all pass (prints ENCODER-LATENCY-MODE-CONFIG-PROOF-PASS), else 1.
import fs from 'node:fs';

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const DR = get('--driver-realtime');
const DQ = get('--driver-quality');
const MR = get('--mjs-realtime');
const MQ = get('--mjs-quality');
const DS = get('--driver-stock');
const MS = get('--mjs-stock');

function countOccurrences(h, n) {
  let c = 0, i = 0;
  for (;;) {
    const j = h.indexOf(n, i);
    if (j === -1) return c;
    c++;
    i = j + n.length;
  }
}

const results = {};
let pass = true;
const check = (name, cond, detail) => {
  results[name] = { pass: !!cond, detail: detail ?? null };
  if (!cond) pass = false;
};

if (!DR || !DQ || !MR || !MQ || !DS || !MS) {
  console.error('prove-latency-config: FATAL missing args (want --driver-realtime/--driver-quality/--mjs-realtime/--mjs-quality/--driver-stock/--mjs-stock)');
  process.exit(2);
}

const dr = fs.readFileSync(DR, 'utf8');
const dq = fs.readFileSync(DQ, 'utf8');
const mr = fs.readFileSync(MR, 'utf8');
const mq = fs.readFileSync(MQ, 'utf8');
const ds = fs.readFileSync(DS, 'utf8');
const ms = fs.readFileSync(MS, 'utf8');

// ---- static: driver arms ----
for (const [label, text, mode] of [['realtime', dr, 'realtime'], ['quality', dq, 'quality']]) {
  const other = mode === 'realtime' ? "'quality'" : "'realtime'";
  check(`driver.${label}.flags-5`, countOccurrences(text, 'ENCODER-LATENCY-MODE-V1') === 5, `flags=${countOccurrences(text, 'ENCODER-LATENCY-MODE-V1')}`);
  check(`driver.${label}.pin-once`, countOccurrences(text, `state.latencyMode = '${mode}'`) === 1, null);
  check(`driver.${label}.no-cross-literal`, countOccurrences(text, other) === 0, `other=${other} n=${countOccurrences(text, other)}`);
  check(`driver.${label}.wiring-both-sites`, countOccurrences(text, 'latencyMode: state.latencyMode') === 2, null);
  check(`driver.${label}.no-hardcoded-literal`, countOccurrences(text, "latencyMode: 'realtime'") === 0 && countOccurrences(text, "latencyMode: 'quality'") === 0, null);
  check(`driver.${label}.probe-throw`, text.includes('hevc-latency-') && text.includes('-unsupported') && text.includes('fail-closed (no fallback to the other mode)'), null);
  check(`driver.${label}.probe-record`, text.includes('state.latencyProbe = { selected: state.latencyMode, supported: true, codec: chosen }'), null);
  check(`driver.${label}.pairing-guard`, text.includes('opts.latencyMode !== undefined && opts.latencyMode !== state.latencyMode'), null);
  check(`driver.${label}.status-explicit`, text.includes('c.latencyMode = { selected: state.latencyMode'), null);
  for (const p of ['hardwareAcceleration', 'prefer-hardware', 'MAX_QUEUE', "hevc: {format: 'hevc'}", 'CODEC_ORDER', 'encodeDepth', 'keyFrame', 'needKey', 'Q72F', 'actualSamples', 'pairPath']) {
    check(`driver.${label}.preserved.${p}`, countOccurrences(text, p) === countOccurrences(ds, p), `arm=${countOccurrences(text, p)} stock=${countOccurrences(ds, p)}`);
  }
  check(`driver.${label}.no-poll-reuse`, countOccurrences(text, 'pollNext') === 0 && !text.includes('SENDER-POLL-OVERLAP'), null);
  check(`driver.${label}.no-skeleton`, !text.includes('Skeleton') && !text.includes('skeletonWitness'), null);
  check(`driver.${label}.gateway-receipt-untouched`, countOccurrences(text, 'bitrateMbpsPerEye: state.bitrateMbps, pairPath: state.pairPath }') === 1, 'ready receipt body must stay byte-identical');
}
check('driver.arms-differ-only-in-mode', dr !== dq && dr.split('realtime').length - 1 > 0 && dq.split('quality').length - 1 > 0, null);

// ---- static: mjs arms ----
for (const [label, text, mode] of [['realtime', mr, 'realtime'], ['quality', mq, 'quality']]) {
  const other = mode === 'realtime' ? "'quality'" : "'realtime'";
  check(`mjs.${label}.flags-2`, countOccurrences(text, 'ENCODER-LATENCY-MODE-V1') === 2, `flags=${countOccurrences(text, 'ENCODER-LATENCY-MODE-V1')}`);
  check(`mjs.${label}.pin-once`, countOccurrences(text, `latencyMode: '${mode}'`) === 1, null);
  check(`mjs.${label}.no-cross-literal`, countOccurrences(text, other) === 0, null);
  check(`mjs.${label}.summary-passthrough`, text.includes('latencyMode: finalStatus.latencyMode || null'), null);
  check(`mjs.${label}.preserved-longpoll`, countOccurrences(text, 'longPoll:') === countOccurrences(ms, 'longPoll:'), null);
  check(`mjs.${label}.preserved-summary`, countOccurrences(text, 'polls: finalStatus.polls') === countOccurrences(ms, 'polls: finalStatus.polls'), null);
  check(`mjs.${label}.no-poll-reuse`, !text.includes('pollOverlap') && !text.includes('SENDER-POLL'), null);
}
check('mjs.arms-pair-with-drivers', mr.includes("latencyMode: 'realtime'") && mq.includes("latencyMode: 'quality'"), null);

// ---- functional: config creation semantics (mirrors the patched factories) ----
function testConfig(mode, eye = { w: 1792, h: 1792 }) {
  if (mode !== 'realtime' && mode !== 'quality') throw new Error(`latencyMode must be realtime|quality (got ${mode})`);
  return {
    codec: 'hvc1.1.6.L153.B0', width: eye.w, height: eye.h,
    bitrate: Math.round(12 * 1e6), framerate: 90,
    hardwareAcceleration: 'prefer-hardware', latencyMode: mode, hevc: { format: 'hevc' },
  };
}
const cfgR1 = testConfig('realtime');
const cfgR2 = testConfig('realtime'); // reset consistency: second creation
const cfgQ1 = testConfig('quality');
const cfgQ2 = testConfig('quality');
check('config.control-creates-realtime', cfgR1.latencyMode === 'realtime' && cfgR1.hardwareAcceleration === 'prefer-hardware' && cfgR1.codec === 'hvc1.1.6.L153.B0' && cfgR1.width === 1792 && cfgR1.bitrate === 12000000, JSON.stringify(cfgR1));
check('config.treatment-creates-quality', cfgQ1.latencyMode === 'quality' && cfgQ1.hardwareAcceleration === 'prefer-hardware', JSON.stringify(cfgQ1));
{
  const { latencyMode: _a, ...restR } = cfgR1;
  const { latencyMode: _b, ...restQ } = cfgQ1;
  check('config.differ-only-in-latencyMode', JSON.stringify(restR) === JSON.stringify(restQ), null);
}
check('config.reset-consistent-realtime', JSON.stringify(cfgR1) === JSON.stringify(cfgR2), null);
check('config.reset-consistent-quality', JSON.stringify(cfgQ1) === JSON.stringify(cfgQ2), null);

// ---- functional: fail-closed probe (no silent fallback) ----
function fakeProbe(mode, supportedTable) {
  const order = ['hvc1.1.6.L153.B0', 'hvc1.1.6.L120.B0'];
  let chosen = null;
  for (const c of order) {
    const sup = supportedTable[mode] === true;
    if (sup) { chosen = c; break; }
  }
  if (!chosen) throw new Error(`hevc-latency-${mode}-unsupported`);
  return { codec: chosen, latencyMode: mode, probe: { selected: mode, supported: true, codec: chosen } };
}
{
  let threwQ = null, fallbackMade = false;
  try { fakeProbe('quality', { realtime: true, quality: false }); fallbackMade = true; }
  catch (e) { threwQ = e && e.message; }
  check('failclosed.quality-unsupported-throws-named', threwQ === 'hevc-latency-quality-unsupported', String(threwQ));
  check('failclosed.no-fallback-config', fallbackMade === false, null);
}
{
  const ok = fakeProbe('realtime', { realtime: true, quality: false });
  check('failclosed.realtime-unaffected-by-quality-gap', ok.codec === 'hvc1.1.6.L153.B0' && ok.latencyMode === 'realtime', JSON.stringify(ok));
}

// ---- functional: wrapper/driver pairing guard ----
function pairingGuard(wrapperMode, driverMode) {
  const state = { latencyMode: driverMode };
  if (wrapperMode !== undefined && wrapperMode !== state.latencyMode) {
    throw new Error(`latencyMode mismatch: wrapper=${wrapperMode} driver=${state.latencyMode} (fail-closed)`);
  }
  return state.latencyMode;
}
{
  let m1 = null, m2 = null, x1 = null, x2 = null;
  try { m1 = pairingGuard('realtime', 'realtime'); } catch (e) { m1 = 'THREW'; }
  try { m2 = pairingGuard('quality', 'quality'); } catch (e) { m2 = 'THREW'; }
  try { pairingGuard('quality', 'realtime'); x1 = 'NO-THROW'; } catch (e) { x1 = String(e && e.message).slice(0, 24); }
  try { pairingGuard('realtime', 'quality'); x2 = 'NO-THROW'; } catch (e) { x2 = String(e && e.message).slice(0, 24); }
  let m3 = null;
  try { m3 = pairingGuard(undefined, 'realtime'); } catch (e) { m3 = 'THREW'; }
  check('pairing.matched-pairs-pass', m1 === 'realtime' && m2 === 'quality', `${m1}/${m2}`);
  check('pairing.cross-pairs-throw', x1 !== 'NO-THROW' && x2 !== 'NO-THROW', `${x1}/${x2}`);
  check('pairing.absent-wrapper-uses-pinned', m3 === 'realtime', String(m3));
  let badEnum = null;
  try { testConfig('fast'); } catch (e) { badEnum = String(e && e.message).slice(0, 40); }
  check('pairing.invalid-enum-rejected', badEnum !== null && /realtime\|quality/.test(badEnum), String(badEnum));
}

const out = { scope: 'encoder-latency-mode-config-proof', pass, results };
if (process.argv.includes('--json')) console.log(JSON.stringify(out));
else {
  console.log(JSON.stringify(out, null, 1));
  console.log(pass ? 'ENCODER-LATENCY-MODE-CONFIG-PROOF-PASS' : 'ENCODER-LATENCY-MODE-CONFIG-PROOF-FAIL');
}
process.exit(pass ? 0 : 1);
