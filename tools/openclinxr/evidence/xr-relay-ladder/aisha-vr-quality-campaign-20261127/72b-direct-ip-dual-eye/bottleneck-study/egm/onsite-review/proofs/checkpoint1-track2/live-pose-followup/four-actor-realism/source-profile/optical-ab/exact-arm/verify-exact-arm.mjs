// verify-exact-arm.mjs -- bounded unit harness for the exact-arm ID protocol.
// Node only (no device, no browser, no network, no git). Simulates the
// rendezvous gate, strict seq/epoch/window matching, fail-closed misses,
// capped retry scheduling, clone-ring cap with close-once, and the shared
// FNV-1a capDigest law (known vector 84215ac5 from sample-optical mats).
// Exit 0 on all PASS, 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
const pass = (m) => console.log('PASS ' + m);
const fail = (m) => { failures++; console.log('FAIL ' + m); };

// ---- shared digest law (verbatim from optical-proof verifier / driver) ----
function exactArmDigest64(capMats) {
  try {
    if (!capMats || capMats.length !== 4) return null;
    for (let k = 0; k < 4; k++) {
      const a = capMats[k];
      if (!a || a.length !== 16) return null;
      for (let i = 0; i < 16; i++) if (!Number.isFinite(a[i])) return null;
    }
    let h = 0x811c9dc5;
    const buf = new ArrayBuffer(4);
    const dv = new DataView(buf);
    for (let k = 0; k < 4; k++) {
      const a = capMats[k];
      for (let i = 0; i < 16; i++) {
        dv.setFloat32(0, a[i], true);
        const u = dv.getUint32(0, true);
        h ^= u & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (u >>> 8) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (u >>> 16) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (u >>> 24) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
      }
    }
    return ('0000000' + h.toString(16)).slice(-8);
  } catch { return null; }
}

// ---- minimal faithful model of the driver/viewer gate ----------------------
// Mirrors exact-arm-source.patch exactArmPush + viewer inserted target block.
const EXACT_ARM_CAP = 2;
function makeArm() {
  return { wanted: null, ring: [], miss: null };
}
function install(arm, t) {
  if (!t || t.targetSeq === undefined || t.targetSeq === null) return { armed: false, reason: 'cleared' };
  const seq = t.targetSeq >>> 0, epoch = t.targetEpoch >>> 0;
  let win = (t.window === undefined || t.window === null) ? 0 : t.window | 0;
  if (!seq || !epoch || win < 0 || win > 2) return { armed: false, reason: 'refused-bad-target' };
  arm.wanted = { targetSeq: seq, targetEpoch: epoch, window: win, attempt: (t.attempt | 0) || 1 };
  arm.miss = null;
  return { armed: true, targetSeq: seq, targetEpoch: epoch, window: win };
}
class MockFrame {
  constructor() { this.closed = false; this.closes = 0; }
  clone() { const c = new MockFrame(); c.cloned = true; return c; }
  close() { this.closed = true; this.closes++; }
}
function push(arm, fL, fR, cap) {
  const w = arm.wanted;
  if (!w) return { kept: false, reason: 'not-armed' };
  if (!cap || !Number.isInteger(cap.seq) || !Number.isInteger(cap.epoch)) return { kept: false, reason: 'bad-cap' };
  const inWindow = cap.seq >= w.targetSeq && cap.seq <= w.targetSeq + w.window;
  if (!inWindow) {
    if (cap.seq > w.targetSeq + w.window) { arm.wanted = null; arm.miss = { reason: 'window-passed', seq: cap.seq, epoch: cap.epoch }; }
    return { kept: false, reason: 'off-target' };
  }
  if (cap.epoch !== w.targetEpoch) { arm.wanted = null; arm.miss = { reason: 'epoch-changed', seq: cap.seq, epoch: cap.epoch }; return { kept: false, reason: 'epoch-changed' }; }
  if (arm.ring.length >= EXACT_ARM_CAP) { arm.wanted = null; return { kept: false, reason: 'ring-full' }; }
  let cL = null, cR = null;
  try { cL = fL.clone(); cR = fR.clone(); } catch { try { if (cL) cL.close(); } catch {} try { if (cR) cR.close(); } catch {} return { kept: false, reason: 'clone-failed' }; }
  const dg = exactArmDigest64([cap.lcw, cap.lp, cap.rcw, cap.rp]);
  if (!dg) { try { cL.close(); } catch {} try { cR.close(); } catch {} return { kept: false, reason: 'digest-failed' }; }
  arm.ring.push({ seq: cap.seq, epoch: cap.epoch, capDigest: dg, cL, cR, closed: false });
  arm.wanted = null; // one-shot consume
  return { kept: true, seq: cap.seq, epoch: cap.epoch, capDigest: dg };
}
function disarmClose(arm) {
  for (const s of arm.ring) { if (s && !s.closed) { try { s.cL.close(); } catch {} try { s.cR.close(); } catch {} s.closed = true; } }
  arm.ring.length = 0;
  arm.wanted = null;
}
function scheduleTarget(freshSeq, freshEpoch, attempt) {
  return { protocol: 'exact-arm/v1', targetSeq: freshSeq + 180, targetEpoch: freshEpoch, window: 0, attempt, maxAttempts: 3, scheduledFromSeq: freshSeq, scheduledFromEpoch: freshEpoch, minAdvance: 180 };
}

// ---- sample matrices (from optical-proof/sample-optical-packet.json) --------
const pkt = JSON.parse(fs.readFileSync(path.join(DIR, '..', '..', 'optical-proof', 'sample-optical-packet.json'), 'utf8'));
const sampleMats = [pkt.capC2W_L, pkt.capProj_L, pkt.capC2W_R, pkt.capProj_R];

// T1: digest known vector (Quest exact law agreement)
{
  const dg = exactArmDigest64(sampleMats);
  if (dg === '84215ac5') pass('digest law agrees with Quest impl (84215ac5)');
  else fail('digest vector got=' + dg + ' want=84215ac5');
}

// T2: exact hit kept with digest
{
  const arm = makeArm();
  install(arm, { targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1 });
  const r = push(arm, new MockFrame(), new MockFrame(),
    { seq: 5000, epoch: 2, lcw: sampleMats[0], lp: sampleMats[1], rcw: sampleMats[2], rp: sampleMats[3] });
  if (r.kept && r.capDigest === '84215ac5' && arm.ring.length === 1 && arm.wanted === null) pass('exact hit kept, one-shot consumed, digest attached');
  else fail('exact hit ' + JSON.stringify(r));
  disarmClose(arm);
}

// T3: off-target seq ignored, arm stays (no clone, no consume)
{
  const arm = makeArm();
  install(arm, { targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1 });
  const fL = new MockFrame(), fR = new MockFrame();
  const r = push(arm, fL, fR, { seq: 4999, epoch: 2, lcw: sampleMats[0], lp: sampleMats[1], rcw: sampleMats[2], rp: sampleMats[3] });
  if (!r.kept && arm.wanted !== null && arm.ring.length === 0 && !fL.cloned && !fR.cloned) pass('off-target ignored without clone, arm retained');
  else fail('off-target ' + JSON.stringify(r));
}

// T4: window-passed disarms (dropped target), fail closed
{
  const arm = makeArm();
  install(arm, { targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1 });
  const r = push(arm, new MockFrame(), new MockFrame(), { seq: 5001, epoch: 2, lcw: sampleMats[0], lp: sampleMats[1], rcw: sampleMats[2], rp: sampleMats[3] });
  if (!r.kept && arm.wanted === null && arm.miss && arm.miss.reason === 'window-passed' && arm.ring.length === 0) pass('window-passed disarms, miss recorded for retry');
  else fail('window-passed ' + JSON.stringify(r));
}

// T5: epoch mismatch inside window fails closed (reset path), never stamped
{
  const arm = makeArm();
  install(arm, { targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1 });
  const r = push(arm, new MockFrame(), new MockFrame(), { seq: 5000, epoch: 3, lcw: sampleMats[0], lp: sampleMats[1], rcw: sampleMats[2], rp: sampleMats[3] });
  if (!r.kept && r.reason === 'epoch-changed' && arm.wanted === null && arm.ring.length === 0) pass('epoch-changed fails closed, no false capture');
  else fail('epoch mismatch ' + JSON.stringify(r));
}

// T6: tiny window tolerance (window=1 hits target+1 exactly)
{
  const arm = makeArm();
  install(arm, { targetSeq: 5000, targetEpoch: 2, window: 1, attempt: 2 });
  const r = push(arm, new MockFrame(), new MockFrame(), { seq: 5001, epoch: 2, lcw: sampleMats[0], lp: sampleMats[1], rcw: sampleMats[2], rp: sampleMats[3] });
  if (r.kept && r.seq === 5001) pass('window=1 admits exact drawn seq 5001 (scorer still gates equality)');
  else fail('window hit ' + JSON.stringify(r));
  disarmClose(arm);
}

// T7: ring cap + close-once (bounded cleanup on read/error/stop)
{
  const arm = makeArm();
  install(arm, { targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1 });
  push(arm, new MockFrame(), new MockFrame(), { seq: 5000, epoch: 2, lcw: sampleMats[0], lp: sampleMats[1], rcw: sampleMats[2], rp: sampleMats[3] });
  // Force-fill to cap to prove the bound (production one-shot never exceeds 1).
  arm.wanted = { targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1 };
  arm.ring.push({ seq: 5000, epoch: 2, capDigest: 'x', cL: new MockFrame(), cR: new MockFrame(), closed: false });
  const r = push(arm, new MockFrame(), new MockFrame(), { seq: 5000, epoch: 2, lcw: sampleMats[0], lp: sampleMats[1], rcw: sampleMats[2], rp: sampleMats[3] });
  const slots = arm.ring.slice();
  disarmClose(arm);
  const closes = slots.flatMap((s) => [s.cL.closes, s.cR.closes]);
  if (!r.kept && r.reason === 'ring-full' && arm.ring.length === 0 && closes.every((c) => c === 1)) pass('ring capped at 2, every clone closed exactly once');
  else fail('ring cap ' + JSON.stringify(r) + ' closes=' + closes);
}

// T8: malformed rendezvous refused (fail closed, never armed)
{
  const arm = makeArm();
  const bad = [
    install(arm, null),
    install(arm, { targetSeq: 0, targetEpoch: 1 }),
    install(arm, { targetSeq: 5000, targetEpoch: 0 }),
    install(arm, { targetSeq: 5000, targetEpoch: 2, window: 9 }),
  ];
  if (bad.every((r) => r.armed === false) && arm.wanted === null) pass('malformed rendezvous refused, stays disarmed');
  else fail('malformed accept ' + JSON.stringify(bad));
}

// T9: retry scheduling honors >=+180 advance and attempt cap
{
  const t1 = scheduleTarget(3231, 2, 1);
  const t2 = scheduleTarget(3411, 3, 2);
  const ok = t1.targetSeq === 3411 && t1.targetSeq - t1.scheduledFromSeq >= 180
    && t2.targetSeq - t2.scheduledFromSeq >= 180 && t2.attempt === 2 && t2.maxAttempts === 3;
  if (ok) pass('retry target >=+180 from fresh read, attempt counted, max 3');
  else fail('schedule ' + JSON.stringify([t1, t2]));
}

// T10: archived-frame reuse refused by construction (target always future)
{
  const archived = 2798;
  const t = scheduleTarget(3231, 1, 1);
  if (t.targetSeq > archived && t.targetSeq > t.scheduledFromSeq) pass('new target is future-only; archived 2798 never re-armed');
  else fail('reuse risk ' + JSON.stringify(t));
}

if (failures) { console.log('EXACT_ARM_HARNESS_FAIL(' + failures + ')'); process.exit(1); }
console.log('EXACT_ARM_HARNESS_OK(10/10)');
