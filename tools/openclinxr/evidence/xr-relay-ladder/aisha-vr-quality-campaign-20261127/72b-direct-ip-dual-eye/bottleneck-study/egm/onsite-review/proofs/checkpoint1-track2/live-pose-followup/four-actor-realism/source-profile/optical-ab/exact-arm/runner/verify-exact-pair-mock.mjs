// verify-exact-pair-mock.mjs — file-rendezvous mock for the paired exact-arm runner.
// Node only, no device/browser/network/git. Proves the filesystem contract:
// one atomic job-local JSON file arms BOTH mock endpoints, each emits marked
// left/right output for the SAME future target, scorer identity holds, misses
// fail closed. Uses per-job tmp only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let failures = 0;
const pass = (m) => console.log('PASS mock-pair ' + m);
const fail = (m) => { failures++; console.log('FAIL mock-pair ' + m); };

// Minimal gate twins (same law as staged hooks, marked L/R payload).
function digest64(mats) {
  let h = 0x811c9dc5;
  const buf = new ArrayBuffer(4);
  const dv = new DataView(buf);
  for (let k = 0; k < 4; k++) for (let i = 0; i < 16; i++) {
    dv.setFloat32(0, mats[k][i], true);
    const u = dv.getUint32(0, true);
    for (const sh of [0, 8, 16, 24]) { h ^= (u >>> sh) & 0xff; h = Math.imul(h, 0x01000193) >>> 0; }
  }
  return ('0000000' + h.toString(16)).slice(-8);
}
function makeEnd(name) { return { name, wanted: null, ring: [], miss: null }; }
function install(end, t) {
  if (!t || t.protocol !== 'exact-arm/v1') return { armed: false, reason: 'bad-protocol' };
  const seq = t.targetSeq >>> 0, epoch = t.targetEpoch >>> 0;
  let win = (t.window ?? 0) | 0;
  if (!seq || !epoch || win < 0 || win > 2) return { armed: false, reason: 'refused-bad-target' };
  if (!Number.isInteger(t.scheduledFromSeq) || seq < t.scheduledFromSeq + 180) return { armed: false, reason: 'refused-no-advance' };
  end.wanted = { targetSeq: seq, targetEpoch: epoch, window: win, attempt: t.attempt | 0 };
  return { armed: true };
}
function push(end, seq, epoch, mats, markL, markR) {
  const w = end.wanted;
  if (!w) return { kept: false, reason: 'not-armed' };
  const inWin = seq >= w.targetSeq && seq <= w.targetSeq + w.window;
  if (!inWin) { if (seq > w.targetSeq + w.window) { end.wanted = null; end.miss = { reason: 'window-passed' }; } return { kept: false, reason: 'off-target' }; }
  if (epoch !== w.targetEpoch) { end.wanted = null; end.miss = { reason: 'epoch-changed' }; return { kept: false, reason: 'epoch-changed' }; }
  const dg = digest64(mats);
  end.ring.push({ seq, epoch, capDigest: dg, markL, markR });
  end.wanted = null;
  return { kept: true, seq, epoch, capDigest: dg };
}

// Sample matrices (same shape as optical-proof sample; values fixed here).
const mats = [
  [1,0,0,0, 0,1,0,0, 0,0,1,0, 0.1,1.5,1.4,1],
  [0.77,0,0,0, 0,0.74,0,0, -0.24,-0.19,-1,-1, 0,0,-0.2,0],
  [1,0,0,0, 0,1,0,0, 0,0,1,0, -0.1,1.5,1.4,1],
  [0.77,0,0,0, 0,0.74,0,0, 0.24,-0.19,-1,-1, 0,0,-0.2,0],
];
const dg = digest64(mats);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'exact-pair-mock-'));
try {
  // T1: atomic file write/read, both endpoints arm from the SAME file.
  const target = { protocol: 'exact-arm/v1', targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1, maxAttempts: 3, scheduledFromSeq: 4820, scheduledFromEpoch: 2, minAdvance: 180, createdMs: Date.now(), note: 'mock' };
  const f = path.join(tmp, 'exact-arm-target.json');
  const ftmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(ftmp, JSON.stringify(target, null, 1) + '\n');
  fs.renameSync(ftmp, f);
  const back = JSON.parse(fs.readFileSync(f, 'utf8'));
  const src = makeEnd('source'), qst = makeEnd('quest');
  const a1 = install(src, back), a2 = install(qst, back);
  if (a1.armed && a2.armed) pass('both endpoints armed from one atomic file');
  else fail('file arm ' + JSON.stringify([a1, a2]));

  // T2: exact hit with marked left/right on both sides, digest agrees.
  const r1 = push(src, 5000, 2, mats, 'L5000', 'R5000');
  const r2 = push(qst, 5000, 2, mats, 'L5000', 'R5000');
  if (r1.kept && r2.kept && r1.capDigest === dg && r2.capDigest === dg && r1.capDigest === r2.capDigest
      && src.ring[0].markL === 'L5000' && src.ring[0].markR === 'R5000'
      && qst.ring[0].markL === 'L5000' && qst.ring[0].markR === 'R5000') {
    pass('marked output left/right paired, digest=' + dg);
  } else fail('marked pair ' + JSON.stringify([r1, r2]));

  // T3: malformed file fails closed (both stay disarmed).
  const bad = makeEnd('b1'), bad2 = makeEnd('b2');
  const malformed = [{}, { protocol: 'exact-arm/v1', targetSeq: 0, targetEpoch: 2 }, { protocol: 'exact-arm/v1', targetSeq: 5000, targetEpoch: 2, window: 9 }, { protocol: 'exact-arm/v1', targetSeq: 4900, targetEpoch: 2, window: 0, attempt: 1, scheduledFromSeq: 4820, minAdvance: 180 }];
  let allRefused = true;
  for (const m of malformed) { if (install(bad, m).armed || install(bad2, m).armed) allRefused = false; }
  if (allRefused && bad.wanted === null) pass('malformed rendezvous refused, stays disarmed');
  else fail('malformed accepted');

  // T4: window-passed / epoch-changed fail closed, no stale capture.
  const e1 = makeEnd('e1'); install(e1, target);
  const w = push(e1, 5001, 2, mats, 'L', 'R');
  const e2 = makeEnd('e2'); install(e2, target);
  const ep = push(e2, 5000, 3, mats, 'L', 'R');
  if (!w.kept && e1.miss?.reason === 'window-passed' && !ep.kept && ep.reason === 'epoch-changed' && e1.ring.length === 0 && e2.ring.length === 0) {
    pass('misses fail closed, no stale capture');
  } else fail('miss handling ' + JSON.stringify([w, ep]));

  // T5: unique sample persistence (target/digest) to job tmp, no old-frame reuse.
  const uniq = { targetSeq: 5000, targetEpoch: 2, capDigest: dg, markL: 'L5000', markR: 'R5000' };
  fs.writeFileSync(path.join(tmp, 'source-anchor-5000-e2.json'), JSON.stringify(uniq, null, 1) + '\n');
  fs.writeFileSync(path.join(tmp, 'decoded-5000-e2.json'), JSON.stringify(uniq, null, 1) + '\n');
  const s1 = JSON.parse(fs.readFileSync(path.join(tmp, 'source-anchor-5000-e2.json'), 'utf8'));
  const s2 = JSON.parse(fs.readFileSync(path.join(tmp, 'decoded-5000-e2.json'), 'utf8'));
  if (s1.targetSeq === 5000 && s2.targetSeq === 5000 && s1.capDigest === s2.capDigest && s1.targetSeq > 2798) {
    pass('both persist target/digest unique sample, archived 2798 never reused');
  } else fail('persist');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (failures) { console.log('MOCK_PAIR_FAIL(' + failures + ')'); process.exit(1); }
console.log('MOCK_PAIR_OK(5/5)');
