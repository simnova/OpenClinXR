// apply-sender-poll-overlap.mjs — opt-in single-flight outbound-pose long-poll overlap.
// Scope: four-actor-realism/source-profile/sender-poll-overlap only. Patches
// PRIVATE driver/mjs copies only (per-job TMPDIR overlays). Stock files read-only.
// One factor only: issue the next GET /pose?after=N SYNCHRONOUSLY after an
// accepted snapshot and before the synchronous encodeTick render, then join it
// at the top of the next loop turn. No depth/buffer/camera/args change.
//
// Why not queueMicrotask: a microtask queued after the accepted snapshot runs
// only after the current synchronous stack (which includes the ~2.7ms render)
// drains, so it cannot overlap network with render; a detached async re-entry
// also risks a second inflight GET. The synchronous pre-issue below is the
// one-factor fix that preserves the single-flight guarantee.
//
// Simplified mechanism (coordinator review fixes):
// - one request tuple: a single pollNext slot, null or { p, ctl, tm, after,
//   settled }. No separate controller/timeout/after/settled/T0 quantities.
// - the slot is consumed INSIDE the protected stock try/finally at loop top:
//   a rejected preissued GET falls into the stock catch (pollErrors + 50ms
//   sleep + next-turn fallback fetch with identical args) instead of
//   rethrowing outside the try and silently killing the sender. 204/410/
//   invalid/generation/stop paths are the identical stock handling because
//   the joined Response flows through the same code.
// - pre-issue runs only after a validated pose while the current response is
//   fully read (after await g.json() + validation + latestPose overwrite),
//   with the exact stock timeout (15s), cache no-store, and an immediate
//   then/catch settler so a late rejection is never unhandled.
// - teardown: stop() aborts the slot; the pollLoop finally also releases the
//   slot when running flips false (thrown render), so no stale task survives
//   a reset. The loop never continues on the fatal stopped path (pre-issue
//   and encodeTick both gate on state.running).
//
// Guarantees (treatment arm only; stock default unchanged):
// - at most one actual /pose fetch inflight (slot consumed before any issue)
// - exact request args (base + '?after=' + snapSeq, cache no-store, 15s abort)
// - exact poses (immutable snapSeq; joined response flows through the IDENTICAL
//   validation/generation/key/poseDriven path; never synthesize)
// - identical errors/sleeps/teardown (pollErrors, 204/410/!ok, 20/50ms sleeps,
//   abort on stop; no stale task across resets — slot joined or aborted)
// - one task, no page hot-path log (cheap bounded counters only)
// Usage:
//   node apply-sender-poll-overlap.mjs --check --in DRIVER.js
//   node apply-sender-poll-overlap.mjs --mode stock|overlap --in DRIVER.js --out DRIVER.out.js
//   node apply-sender-poll-overlap.mjs --mjs-mode stock|overlap --mjs-in ward-encoded.mjs --mjs-out ward-encoded.mjs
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

// ---- anchors (must each occur exactly once in the pinned stock driver) ----
const A_STATE = '    polls: 0, pollEmpty: 0, pollErrors: 0, idleTicks: 0, rendered: 0,';
const A_SLOT = '  let latestPose = null;      // single latest slot (bounded, overwrite wins)';
const A_LOOP_TOP = '    while (state.running) {\n      const ctl = new AbortController();\n      const tm = setTimeout(() => { ctl.abort(); }, 15000);';
const A_PRE = '        if (state.poseDriven && latestPose.seq > state.encodedSeq) {';
const A_STOP = '  function stop() { state.running = false; try { clearTimeout(rafId); } catch (e) {} }';
const A_START = '    state.longPoll = opts.longPoll === true;';
const A_STATUS = '    c.latestPoseSeq = latestPose ? latestPose.seq : 0;';
const A_FINALLY = `        await sleep(50);
      } finally {
        clearTimeout(tm);
      }`;

const SLOT_LIB = `
  // ---- sender-poll-overlap slot (single-flight tuple, opt-in; stock default off) ----
  let pollNext = null; // null | { p, ctl, tm, after, settled } — one request tuple
  function abortPollNext() {
    try { if (pollNext && pollNext.ctl) pollNext.ctl.abort(); } catch (e) {}
    try { if (pollNext && pollNext.tm) clearTimeout(pollNext.tm); } catch (e) {}
    pollNext = null;
  }`;

const STATE_ADD = `
    pollOverlap: false, overlapKicks: 0, overlapJoined: 0, overlapImmediate: 0,
    overlapGaps: 0, overlapStale: 0, overlapMaxInflight: 0,`;

const LOOP_TOP_NEW = `    while (state.running) {
      // SENDER-POLL-OVERLAP-V1 join: the single pre-issued GET tuple is
      // consumed INSIDE the protected stock try/finally below (never awaited
      // outside it). A rejected pre-issue therefore recovers as stock
      // (pollErrors + 50ms sleep + identical fallback fetch next turn).
      var __pollSlot = null;
      var __wasJoined = false;
      var __prevAfter = 0;
      let ctl = null;
      let tm = 0;`;

// NOTE: the join below stashes nothing unread: the joined Response flows into
// the identical handling path (410/204/!ok/json/validation) and its body is
// parsed exactly once downstream. Gap/order accounting runs after pose
// validation on the already-parsed pose (see GEN block) to avoid double reads.
const JOIN_USE_OLD = `      try {
        const query = state.longPoll ? '?after=' + (latestPose?.seq ?? 0) : '';
        const g = await fetch(state.base + '/pose' + query, {
          cache: 'no-store', signal: ctl.signal,
        });`;
const JOIN_USE_NEW = `      try {
        if (pollNext) { __pollSlot = pollNext; pollNext = null; }
        const query = state.longPoll ? '?after=' + (latestPose?.seq ?? 0) : '';
        let g;
        if (__pollSlot) {
          __wasJoined = true;
          __prevAfter = __pollSlot.after;
          const __ps = __pollSlot;
          try {
            g = await __ps.p;
          } finally {
            try { clearTimeout(__ps.tm); } catch (x) {}
          }
          state.overlapJoined++;
          if (__ps.settled) state.overlapImmediate++;
        } else {
          if (pollNext) throw new Error('poll-overlap invariant: second inflight');
          ctl = new AbortController();
          tm = setTimeout(() => { try { ctl.abort(); } catch (e) {} }, 15000);
          g = await fetch(state.base + '/pose' + query, {
            cache: 'no-store', signal: ctl.signal,
          });
        }`;

const PRE_ADD = `        if (state.pollOverlap && state.longPoll && state.poseDriven && state.running && !pollNext && latestPose && latestPose.seq > state.encodedSeq) {
          try {
            // Pre-issue only after a validated pose while the current response
            // is fully read (g.json() awaited + validation passed above).
            // Exact stock construction: same 15s timeout, cache no-store.
            // The captured then/catch settler marks the tuple safe at issue
            // time, so a late rejection is never unhandled.
            const __snapSeq = latestPose.seq >>> 0;
            const __c2 = new AbortController();
            const __t2 = setTimeout(() => { try { __c2.abort(); } catch (e) {} }, 15000);
            const __p = fetch(state.base + '/pose?after=' + __snapSeq, {
              cache: 'no-store', signal: __c2.signal,
            });
            const __slot = { p: __p, ctl: __c2, tm: __t2, after: __snapSeq, settled: false };
            pollNext = __slot;
            __slot.p.then(() => { __slot.settled = true; }, () => { __slot.settled = true; });
            state.overlapKicks++;
            if (state.overlapMaxInflight < 1) state.overlapMaxInflight = 1;
          } catch (e) { abortPollNext(); }
        }
        if (state.poseDriven && latestPose.seq > state.encodedSeq) {`;

const FINALLY_NEW = `        await sleep(50);
      } finally {
        try { clearTimeout(tm); } catch (x) {}
        // Thrown-render/stop release: never leave a stale pre-issue behind
        // and never continue on the fatal stopped path (loop re-checks
        // state.running; pre-issue/encodeTick both gate on it).
        if (!state.running) { try { abortPollNext(); } catch (x) {} }
      }`;

const STOP_NEW = `  function stop() { state.running = false; try { abortPollNext(); } catch (e) {} try { clearTimeout(rafId); } catch (e) {} }`;

const START_ADD = `    state.longPoll = opts.longPoll === true;
    state.pollOverlap = opts.pollOverlap === true;`;

const STATUS_ADD = `    c.latestPoseSeq = latestPose ? latestPose.seq : 0;
    try {
      c.pollOverlap = { enabled: !!state.pollOverlap, kicks: state.overlapKicks,
        joined: state.overlapJoined, immediate: state.overlapImmediate,
        gaps: state.overlapGaps, stale: state.overlapStale,
        maxInflight: state.overlapMaxInflight };
    } catch (e) { c.pollOverlap = { enabled: false }; }`;

const GEN_RESET_OLD = `        if (latestPose && pose.generation !== latestPose.generation) {`;
const GEN_RESET_NEW = `        if (typeof __wasJoined !== 'undefined' && __wasJoined && pose && (pose.seq >>> 0) > 0) {
          // SENDER-POLL-OVERLAP-V1 order proof: joined seq vs pre-issue after.
          // Runs after identical validation, before latestPose overwrite; the
          // joined body is parsed exactly once (here via already-parsed pose).
          const __ps0 = pose.seq >>> 0;
          if (__ps0 <= __prevAfter) state.overlapStale++;
          else if (__ps0 > __prevAfter + 1) state.overlapGaps += (__ps0 - __prevAfter - 1);
        }
        if (latestPose && pose.generation !== latestPose.generation) {`;
// The generation-reset anchor above needs its closing context; wire by a
// second anchored edit on the two lines that follow it.
const GEN_TAIL_OLD = `          roomOffset = null;
          yawStarted = null;
        }`;
const GEN_TAIL_NEW = `          roomOffset = null;
          yawStarted = null;
        } // (overlap order proof runs just above; identical reset path below)`;

function applyDriver(src, mode) {
  if (mode !== 'stock' && mode !== 'overlap') throw new Error(`mode must be stock|overlap (got ${mode})`);
  const need = (anchor, count = 1) => {
    const n = src.split(anchor).length - 1;
    if (n !== count) throw new Error(`driver anchor drift (x${n} want x${count}): ${JSON.stringify(anchor.slice(0, 72))}`);
  };
  need(A_STATE); need(A_SLOT); need(A_LOOP_TOP); need(A_PRE); need(A_STOP);
  need(A_START); need(A_STATUS); need(JOIN_USE_OLD); need(A_FINALLY);
  need(GEN_RESET_OLD); need(GEN_TAIL_OLD);
  // Stock arm: assert absence only (no functional change).
  if (countOccurrences(src, 'poll-overlap') !== 0) throw new Error('stock input already contains poll-overlap (refusing to double-patch)');
  if (countOccurrences(src, 'SENDER-POLL-OVERLAP-V1') !== 0) throw new Error('stock input already contains overlap flag');
  if (mode === 'stock') {
    if (countOccurrences(src, 'pollNext') !== 0) throw new Error('stock input contaminated: pollNext present');
    return src;
  }
  src = src.replace(A_STATE, A_STATE + STATE_ADD + ' // SENDER-POLL-OVERLAP-V1 counters (bounded, no hot-path log)');
  src = src.replace(A_SLOT, A_SLOT + SLOT_LIB);
  src = src.replace(A_LOOP_TOP, LOOP_TOP_NEW);
  src = src.replace(JOIN_USE_OLD, JOIN_USE_NEW);
  src = src.replace(A_PRE, PRE_ADD);
  src = src.replace(A_FINALLY, FINALLY_NEW);
  src = src.replace(A_STOP, STOP_NEW);
  src = src.replace(A_START, START_ADD);
  src = src.replace(A_STATUS, STATUS_ADD);
  src = src.replace(GEN_RESET_OLD, GEN_RESET_NEW);
  src = src.replace(GEN_TAIL_OLD, GEN_TAIL_NEW);
  const flags = countOccurrences(src, 'SENDER-POLL-OVERLAP-V1');
  if (flags !== 3) throw new Error(`overlap flag count drift: ${flags}x (want 3: state + join + order-proof)`);
  if (countOccurrences(src, 'pollNextT0') !== 0) throw new Error('overlap must not contain unused pollNextT0');
  if (countOccurrences(src, 'pollNextCtl') !== 0) throw new Error('overlap must use the single tuple (stray pollNextCtl)');
  if (countOccurrences(src, 'pollNextAfter') !== 0) throw new Error('overlap must use the single tuple (stray pollNextAfter)');
  return src;
}

// ---- control-plane (.mjs) anchors ----
const M_PAGEOPTS_OLD = `    longPoll: process.env.Q72_WARD_LIVE_POLL === "long",`;
const M_PAGEOPTS_NEW = `    longPoll: process.env.Q72_WARD_LIVE_POLL === "long",
    pollOverlap: process.env.Q72_WARD_POLL_OVERLAP === "1", // SENDER-POLL-OVERLAP-V1 (opt-in; stock default off)`;
const M_SUMMARY_OLD = `      polls: finalStatus.polls, pollEmpty: finalStatus.pollEmpty,`;
const M_SUMMARY_NEW = `      polls: finalStatus.polls, pollEmpty: finalStatus.pollEmpty,
      pollOverlap: finalStatus.pollOverlap || null,`;

function applyMjs(src, mode) {
  if (mode !== 'stock' && mode !== 'overlap') throw new Error(`mjs-mode must be stock|overlap (got ${mode})`);
  const need = (anchor, count = 1) => {
    const n = src.split(anchor).length - 1;
    if (n !== count) throw new Error(`mjs anchor drift (x${n} want x${count}): ${JSON.stringify(anchor.slice(0, 72))}`);
  };
  if (mode === 'stock') {
    if (src.includes('SENDER-POLL-OVERLAP-V1')) throw new Error('stock mjs contaminated');
    need(M_PAGEOPTS_OLD);
    return src;
  }
  need(M_PAGEOPTS_OLD); need(M_SUMMARY_OLD);
  if (src.includes('SENDER-POLL-OVERLAP-V1')) throw new Error('mjs already patched (refusing to double-patch)');
  src = src.replace(M_PAGEOPTS_OLD, M_PAGEOPTS_NEW);
  src = src.replace(M_SUMMARY_OLD, M_SUMMARY_NEW);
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
    const anchors = f.endsWith('.mjs') && !f.endsWith('driver.js')
      ? [M_PAGEOPTS_OLD, M_SUMMARY_OLD]
      : [A_STATE, A_SLOT, A_LOOP_TOP, A_PRE, A_STOP, A_START, A_STATUS, JOIN_USE_OLD, A_FINALLY];
    const counts = {};
    for (const a of anchors) counts[a.slice(0, 40)] = t.split(a).length - 1;
    console.log(JSON.stringify({ scope: 'sender-poll-overlap-check', in: f, counts }));
    const bad = Object.values(counts).some((x) => x !== 1);
    process.exit(bad ? 1 : 0);
  }
  const mode = get('--mode');
  const mjsMode = get('--mjs-mode');
  if (mode) {
    const fin = get('--in'), fout = get('--out');
    if (!mode || !fin || !fout) throw new Error('usage: --mode stock|overlap --in FILE --out FILE');
    if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
    const src = fs.readFileSync(fin, 'utf8');
    fs.writeFileSync(fout, applyDriver(src, mode));
    console.log(JSON.stringify({ scope: 'sender-poll-overlap-apply', mode, in: fin, out: fout }));
  } else if (mjsMode) {
    const fin = get('--mjs-in'), fout = get('--mjs-out');
    if (!mjsMode || !fin || !fout) throw new Error('usage: --mjs-mode stock|overlap --mjs-in FILE --mjs-out FILE');
    if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
    const src = fs.readFileSync(fin, 'utf8');
    fs.writeFileSync(fout, applyMjs(src, mjsMode));
    console.log(JSON.stringify({ scope: 'sender-poll-overlap-mjs-apply', mode: mjsMode, in: fin, out: fout }));
  } else {
    throw new Error('usage: --check ... | --mode stock|overlap --in F --out F | --mjs-mode stock|overlap --mjs-in F --mjs-out F');
  }
} catch (e) {
  console.error(`apply-sender-poll-overlap: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
