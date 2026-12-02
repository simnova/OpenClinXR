// apply-encoder-latency-mode.mjs — opt-in WebCodecs HEVC latencyMode treatment.
// Scope: four-actor-realism/source-profile/encoder-latency-mode only. Patches
// PRIVATE driver/mjs copies only (per-job TMPDIR or staged MAC lane copies).
// Sealed trees and stock live files are read-only inputs; never patched.
//
// One factor only: WebCodecs VideoEncoder `latencyMode` for the dual HEVC
// senders (exact enum realtime|quality). Both the config probe
// (encoderConfig0 + isConfigSupported loop) and session creation + resets
// (encoderConfig used by initial configure and resetBoth) use
// state.latencyMode. Everything else is byte-identical in count:
// hardwareAcceleration prefer-hardware, codec order, hevc format, bitrate,
// framerate, Q72F wire, key/dependency law, receiver live path, stock
// encoder depth2, AA/shadow/raster pins.
//
// Modes (file-pinned per arm, wrapper must pair like-for-like):
//   realtime: control — state.latencyMode='realtime' (stock-effective value,
//             now explicit + status/probe recorded).
//   quality:  treatment — state.latencyMode='quality' (explicit hardware
//             browser quality-mode candidate; maps to require_low_delay=false
//             downstream, no B-frame/reorder claim from options alone).
//
// Pairing guard (fail-closed, no silent fallback): the patched driver pins
// the mode AND validates the wrapper-supplied opts.latencyMode when present.
// A wrapper/driver mismatch (or any invalid enum reaching the guard) throws
// before running=true, so a cross-paired arm fails instead of silently
// running the wrong mode. An unsupported mode in the browser probe throws
// hevc-latency-<mode>-unsupported with no fallback to the other mode.
// Configure-time throws propagate the same way (fatal failReason, no retry
// in the other mode). No throughput/regression claim is made from options
// alone; if support/throughput/regression is unavailable the arm fails
// closed via the named errors above.
//
// Status (explicit): status() carries c.latencyMode={selected, probe} where
// probe={selected, supported:true, codec} is recorded after a successful
// isConfigSupported sweep. The mjs wrapper passes latencyMode through
// pageOpts (paired literal) and forwards finalStatus.latencyMode into the
// run summary. The /ready gateway receipt body is intentionally UNTOUCHED
// (no new body fields; the gateway contract stays byte-identical).
//
// The probe/config/reset flow keeps one task and no page hot-path log.
//
// Usage:
//   node apply-encoder-latency-mode.mjs --check --in DRIVER.js
//   node apply-encoder-latency-mode.mjs --check --mjs-in ward-encoded.mjs
//   node apply-encoder-latency-mode.mjs --mode realtime|quality --in DRIVER.js --out DRIVER.out.js
//   node apply-encoder-latency-mode.mjs --mjs-mode realtime|quality --mjs-in ward-encoded.mjs --mjs-out ward-encoded.mjs
import fs from 'node:fs';

function countOccurrences(haystack, needle) {
  let n = 0, i = 0;
  for (;;) {
    const j = haystack.indexOf(needle, i);
    if (j === -1) return n;
    n++;
    i = j + needle.length;
  }
}

const FLAG = 'ENCODER-LATENCY-MODE-V1';

// ---- driver anchors (each must occur exactly once in the pinned stock driver) ----
const A_START = '    state.longPoll = opts.longPoll === true;';
const A_CFG = "      hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime', hevc: {format: 'hevc'},";
const A_CFG0 = "      hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime' };";
const A_PROBE = "    if (!chosen) throw new Error('codec-unsupported');\n    state.codec = chosen;";
const A_STATUS = '    c.postInFlight = state.postInFlight;';

// Preserved counts (driver): one-factor rule — these must occur the same
// number of times before and after the patch.
const PRESERVED = [
  "hardwareAcceleration: 'prefer-hardware'",
  'MAX_QUEUE',
  "hevc: {format: 'hevc'}",
  'CODEC_ORDER',
  'encodeDepth',
  'keyFrame',
  'needKey',
  'Q72F',
  'actualSamples',
  'pairPath',
];

function applyDriver(src, mode) {
  if (mode !== 'realtime' && mode !== 'quality') throw new Error(`mode must be realtime|quality (got ${mode})`);
  const need = (anchor, count = 1) => {
    const n = src.split(anchor).length - 1;
    if (n !== count) throw new Error(`driver anchor drift (x${n} want x${count}): ${JSON.stringify(anchor.slice(0, 72))}`);
  };
  need(A_START); need(A_CFG); need(A_CFG0); need(A_PROBE); need(A_STATUS);
  if (src.includes(FLAG)) throw new Error('stock input already contains latency-mode flag (refusing to double-patch)');
  if (src.includes('pollNext')) throw new Error('stock input contaminated with pollNext (sender-poll-overlap is a sibling; refusing)');
  if (src.includes('SENDER-POLL-OVERLAP-V1')) throw new Error('stock input contaminated with sender-poll-overlap (sibling-owned; refusing)');
  const before = {};
  for (const p of PRESERVED) before[p] = countOccurrences(src, p);

  const startNew = `    state.longPoll = opts.longPoll === true;
    state.latencyMode = '${mode}'; state.latencyProbe = null;
    if (opts.latencyMode !== undefined && opts.latencyMode !== state.latencyMode) throw new Error('latencyMode mismatch: wrapper=' + opts.latencyMode + ' driver=' + state.latencyMode + ' (fail-closed)');
    // ${FLAG} selected=${mode} (exact enum; probe+session use state.latencyMode, wrapper must pair, no fallback)`;
  const cfgNew = `      hardwareAcceleration: 'prefer-hardware', latencyMode: state.latencyMode, hevc: {format: 'hevc'}, // ${FLAG}`;
  const cfg0New = `      hardwareAcceleration: 'prefer-hardware', latencyMode: state.latencyMode }; // ${FLAG}`;
  const probeNew = `    if (!chosen) throw new Error('hevc-latency-' + state.latencyMode + '-unsupported'); // ${FLAG} fail-closed (no fallback to the other mode)
    state.codec = chosen;
    state.latencyProbe = { selected: state.latencyMode, supported: true, codec: chosen };`;
  const statusNew = `    c.postInFlight = state.postInFlight;
    try { c.latencyMode = { selected: state.latencyMode, probe: state.latencyProbe || null }; } catch (e) { c.latencyMode = { selected: 'unknown', probe: null }; } // ${FLAG} explicit status`;

  src = src.replace(A_START, startNew);
  src = src.replace(A_CFG, cfgNew);
  src = src.replace(A_CFG0, cfg0New);
  src = src.replace(A_PROBE, probeNew);
  src = src.replace(A_STATUS, statusNew);

  const flags = countOccurrences(src, FLAG);
  if (flags !== 5) throw new Error(`driver flag count drift: ${flags}x (want 5)`);
  const pin = `state.latencyMode = '${mode}'`;
  if (countOccurrences(src, pin) !== 1) throw new Error(`driver pin drift for ${mode}`);
  const other = mode === 'realtime' ? "'quality'" : "'realtime'";
  if (countOccurrences(src, other) !== 0) throw new Error(`driver cross-literal leak in ${mode} arm (found ${other})`);
  if (countOccurrences(src, 'latencyMode: state.latencyMode') !== 2) throw new Error('driver config wiring drift (want probe+session both on state.latencyMode)');
  if (countOccurrences(src, "latencyMode: 'realtime'") !== 0 || countOccurrences(src, "latencyMode: 'quality'") !== 0) {
    throw new Error('driver hardcoded latencyMode literal remains (both sites must use state.latencyMode)');
  }
  for (const p of PRESERVED) {
    const c = countOccurrences(src, p);
    if (c !== before[p]) throw new Error(`driver preserved-setting drift ${JSON.stringify(p)}: was ${before[p]}, now ${c}`);
  }
  if (countOccurrences(src, 'pollNext') !== 0) throw new Error('driver pollNext leak (must not reuse poll overlap)');
  return src;
}

// ---- control-plane (.mjs) anchors ----
const M_PAGEOPTS_OLD = '    longPoll: process.env.Q72_WARD_LIVE_POLL === "long",';
const M_SUMMARY_OLD = '      polls: finalStatus.polls, pollEmpty: finalStatus.pollEmpty,';

function applyMjs(src, mode) {
  if (mode !== 'realtime' && mode !== 'quality') throw new Error(`mjs-mode must be realtime|quality (got ${mode})`);
  const need = (anchor, count = 1) => {
    const n = src.split(anchor).length - 1;
    if (n !== count) throw new Error(`mjs anchor drift (x${n} want x${count}): ${JSON.stringify(anchor.slice(0, 72))}`);
  };
  need(M_PAGEOPTS_OLD); need(M_SUMMARY_OLD);
  if (src.includes(FLAG)) throw new Error('mjs already patched (refusing to double-patch)');
  if (src.includes('SENDER-POLL-OVERLAP-V1') || src.includes('pollOverlap')) {
    throw new Error('mjs contaminated with poll-overlap (sibling-owned; refusing)');
  }
  const pageNew = `    longPoll: process.env.Q72_WARD_LIVE_POLL === "long",
    latencyMode: '${mode}', // ${FLAG} wrapper opt-in (exact enum, must pair with driver ${mode})`;
  const sumNew = `      polls: finalStatus.polls, pollEmpty: finalStatus.pollEmpty,
      latencyMode: finalStatus.latencyMode || null, // ${FLAG}`;
  src = src.replace(M_PAGEOPTS_OLD, pageNew);
  src = src.replace(M_SUMMARY_OLD, sumNew);
  const flags = countOccurrences(src, FLAG);
  if (flags !== 2) throw new Error(`mjs flag count drift: ${flags}x (want 2)`);
  if (countOccurrences(src, `latencyMode: '${mode}'`) !== 1) throw new Error(`mjs pin drift for ${mode}`);
  const other = mode === 'realtime' ? "'quality'" : "'realtime'";
  if (countOccurrences(src, other) !== 0) throw new Error(`mjs cross-literal leak in ${mode} arm`);
  return src;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (args.includes('--check')) {
    const f = get('--in') || get('--mjs-in');
    if (!f) throw new Error('usage: --check --in DRIVER.js | --check --mjs-in ward-encoded.mjs');
    const t = fs.readFileSync(f, 'utf8');
    const isMjs = (get('--mjs-in') !== null);
    const anchors = isMjs ? [M_PAGEOPTS_OLD, M_SUMMARY_OLD] : [A_START, A_CFG, A_CFG0, A_PROBE, A_STATUS];
    const counts = {};
    for (const a of anchors) counts[a.slice(0, 40)] = t.split(a).length - 1;
    console.log(JSON.stringify({ scope: 'encoder-latency-mode-check', in: f, counts }));
    const bad = Object.values(counts).some((x) => x !== 1);
    process.exit(bad ? 1 : 0);
  }
  const mode = get('--mode');
  const mjsMode = get('--mjs-mode');
  if (mode) {
    const fin = get('--in'), fout = get('--out');
    if (!mode || !fin || !fout) throw new Error('usage: --mode realtime|quality --in FILE --out FILE');
    if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
    const src = fs.readFileSync(fin, 'utf8');
    fs.writeFileSync(fout, applyDriver(src, mode));
    console.log(JSON.stringify({ scope: 'encoder-latency-mode-apply', mode, in: fin, out: fout }));
  } else if (mjsMode) {
    const fin = get('--mjs-in'), fout = get('--mjs-out');
    if (!mjsMode || !fin || !fout) throw new Error('usage: --mjs-mode realtime|quality --mjs-in FILE --mjs-out FILE');
    if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
    const src = fs.readFileSync(fin, 'utf8');
    fs.writeFileSync(fout, applyMjs(src, mjsMode));
    console.log(JSON.stringify({ scope: 'encoder-latency-mode-mjs-apply', mode: mjsMode, in: fin, out: fout }));
  } else {
    throw new Error('usage: --check ... | --mode realtime|quality --in F --out F | --mjs-mode realtime|quality --mjs-in F --mjs-out F');
  }
} catch (e) {
  console.error(`apply-encoder-latency-mode: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
