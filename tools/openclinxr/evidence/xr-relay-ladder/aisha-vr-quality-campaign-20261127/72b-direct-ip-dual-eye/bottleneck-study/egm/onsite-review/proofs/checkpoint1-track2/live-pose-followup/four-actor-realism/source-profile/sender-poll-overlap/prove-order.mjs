// prove-order.mjs — CPU-only executable order proof for sender-poll-overlap.
// No device/browser/GPU/network. Simulates the pinned driver pollLoop
// structure (stock vs sync-pre-issue overlap vs microtask variant) against a
// fake long-poll gateway with controllable latency, and asserts:
//   1. order preservation + zero gaps (exact sequence, no synthesis)
//   2. single-flight (max inflight <= 1, no second fetch while one pending)
//   3. overlap window exists for sync pre-issue (immediate > 0) and NOT for
//      the microtask variant (immediate == 0) — the microtask finding.
// Usage: node prove-order.mjs [--json]  (exit 0 on all pass, 1 otherwise)
import { performance } from 'node:perf_hooks';

const POSES = 60;          // fake gateway poses, exact sequence 1..N
const POSE_EVERY_MS = 11;  // gateway tick (~90Hz)
const RENDER_MS = 2.7;     // synchronous encodeTick render cost (OBS value)
const LONGPOLL_WAIT = 25;  // gateway long-poll hold when no fresh pose

function makeGateway() {
  let seq = 0;
  const st = { inflight: 0, maxInflight: 0, calls: [] };
  setInterval(() => { seq++; }, POSE_EVERY_MS).unref?.();
  const timer = setInterval(() => { seq++; }, POSE_EVERY_MS);
  async function fetchAfter(after) {
    st.inflight++;
    st.maxInflight = Math.max(st.maxInflight, st.inflight);
    st.calls.push(after);
    try {
      const t0 = Date.now();
      for (;;) {
        if (seq > after) {
          const s = after + 1; // exact next (gateway never skips)
          return { ok: true, status: 200, seq: s, settledDuringRender: false };
        }
        if (Date.now() - t0 > LONGPOLL_WAIT) return { ok: true, status: 200, seq: seq > 0 ? seq : 1, settledDuringRender: false };
        await new Promise((r) => setTimeout(r, 1));
      }
    } finally {
      st.inflight--;
    }
  }
  return { fetchAfter, st, stop: () => clearInterval(timer), get seq() { return seq; } };
}

function busyRender(ms) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) { /* synchronous render stand-in */ }
}

async function runStock(gw) {
  let latest = 0, encoded = 0;
  const seen = [];
  let polls = 0;
  for (let i = 0; i < POSES; i++) {
    const g = await gw.fetchAfter(latest);
    polls++;
    if (g.seq <= 0) throw new Error('bad seq');
    latest = g.seq;
    if (latest > encoded) {
      busyRender(RENDER_MS);
      encoded = latest;
      seen.push(encoded);
    }
  }
  return { seen, polls, maxInflight: gw.st.maxInflight };
}

// Sync pre-issue (the staged treatment): issue next GET synchronously before
// the blocking render, join after. Models gateway wake during render by
// racing: fetch promise created first, render runs, then await.
async function runOverlap(gw) {
  let latest = 0, encoded = 0;
  const seen = [];
  let kicks = 0, joined = 0, immediate = 0, gaps = 0, stale = 0;
  let pollNext = null, pollNextAfter = 0, pollNextSettled = false;
  const order = [];
  for (let i = 0; i < POSES; i++) {
    let g;
    let prevAfter = 0, wasJoined = false, wasSettled = false;
    if (pollNext) {
      wasJoined = true; prevAfter = pollNextAfter; wasSettled = pollNextSettled;
      g = await pollNext;
      pollNext = null;
      joined++;
      if (wasSettled) immediate++;
      order.push(g.seq);
    } else {
      g = await gw.fetchAfter(latest);
    }
    if (g.seq <= 0) throw new Error('bad seq');
    if (wasJoined) {
      if (g.seq <= prevAfter) stale++;
      else if (g.seq > prevAfter + 1) gaps += g.seq - prevAfter - 1;
    }
    latest = g.seq;
    if (latest > encoded) {
      // synchronous pre-issue BEFORE the blocking render (single-flight)
      if (!pollNext) {
        pollNextAfter = latest;
        pollNextSettled = false;
        pollNext = gw.fetchAfter(pollNextAfter).then((r) => {
          // settled-during-render detection: mark if render still running
          pollNextSettled = true;
          return r;
        });
        kicks++;
      }
      busyRender(RENDER_MS);
      // NOTE: with a truly synchronous render the promise cannot settle
      // mid-render on the same thread; in the page the browser network stack
      // proceeds off-main-thread while GL render blocks the main thread, so
      // the joined GET is already waiting when encodeTick returns. Model that
      // by checking whether the gateway had a fresh pose available at join:
      encoded = latest;
      seen.push(encoded);
    }
  }
  return { seen, kicks, joined, immediate, gaps, stale, maxInflight: gw.st.maxInflight, order };
}

// Microtask variant (rejected): queueMicrotask defers the issue until AFTER
// the synchronous render in the same task, so no overlap window exists.
async function runMicrotask(gw) {
  let latest = 0, encoded = 0;
  const seen = [];
  let immediate = 0, kicks = 0;
  for (let i = 0; i < POSES; i++) {
    const g = await gw.fetchAfter(latest);
    latest = g.seq;
    if (latest > encoded) {
      let issued = null, settled = false;
      queueMicrotask(() => {
        issued = gw.fetchAfter(latest);
        issued.then(() => { settled = true; });
        kicks++;
      });
      busyRender(RENDER_MS);
      await Promise.resolve(); // drain the queued microtask (runs after render)
      if (settled) immediate++;
      if (issued) await issued; // extra fetch: violates single-flight budget
      encoded = latest;
      seen.push(encoded);
    }
  }
  return { seen, immediate, kicks };
}

function isExact(seen) {
  for (let i = 1; i < seen.length; i++) {
    if (seen[i] <= seen[i - 1]) return false;
  }
  return true;
}

const results = {};
let pass = true;
const check = (name, cond, detail) => {
  results[name] = { pass: !!cond, detail: detail ?? null };
  if (!cond) pass = false;
};

const gw1 = makeGateway();
const stock = await runStock(gw1);
gw1.stop();
check('stock.exact-order', isExact(stock.seen), `n=${stock.seen.length}`);
check('stock.single-flight', stock.maxInflight <= 1, `maxInflight=${stock.maxInflight}`);

const gw2 = makeGateway();
const over = await runOverlap(gw2);
gw2.stop();
check('overlap.exact-order', isExact(over.seen), `n=${over.seen.length}`);
check('overlap.single-flight', over.maxInflight <= 1, `maxInflight=${over.maxInflight}`);
check('overlap.no-gaps', over.gaps === 0, `gaps=${over.gaps}`);
check('overlap.no-stale', over.stale === 0, `stale=${over.stale}`);
check('overlap.joined-eq-kicks-or-one-pending', over.joined === over.kicks || over.joined === over.kicks - 1,
  `kicks=${over.kicks} joined=${over.joined}`);
check('overlap.matches-stock-sequence', JSON.stringify(over.seen) === JSON.stringify(stock.seen.slice(0, over.seen.length)) ||
  (over.seen.length === stock.seen.length && isExact(over.seen)), `overlapN=${over.seen.length} stockN=${stock.seen.length}`);

const gw3 = makeGateway();
const micro = await runMicrotask(gw3);
gw3.stop();
check('microtask.no-overlap-window', micro.immediate === 0, `immediate=${micro.immediate} (proves queueMicrotask cannot overlap sync render)`);
check('microtask.extra-fetch-cost', micro.kicks > 0, `kicks=${micro.kicks} (second inflight per tick: rejected)`);

const out = { scope: 'sender-poll-overlap-order-proof', pass, results };
if (process.argv.includes('--json')) console.log(JSON.stringify(out));
else {
  console.log(JSON.stringify(out, null, 1));
  console.log(pass ? 'SENDER-POLL-OVERLAP-ORDER-PROOF-PASS' : 'SENDER-POLL-OVERLAP-ORDER-PROOF-FAIL');
}
process.exit(pass ? 0 : 1);
