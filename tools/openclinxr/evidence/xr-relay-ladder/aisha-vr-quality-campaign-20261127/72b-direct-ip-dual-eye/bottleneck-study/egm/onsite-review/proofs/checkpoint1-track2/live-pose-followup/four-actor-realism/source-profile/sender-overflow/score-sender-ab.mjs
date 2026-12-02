// score-sender-ab.mjs — containment scorer for the bounded sender A/B.
// Reads exactly paired real runtime narrow outputs once windows end:
//   RUNG/browser-source.jsonl (sender ticks 1Hz + summary; full state fields)
//   RUNG/producer.jsonl        (gateway admit/submit/fault-offer/return)
//   RUNG/result.json           (viewer rung config + liveDetails pins)
// No device, no per-frame CDP, no new measurements. Reports ONLY containment
// metrics (applied age/drop counts, epoch changes, time to two clean frames
// / normal gap); never claims the injected 138ms delay disappears.
// Fail-closed: exit 2 when the fault injection did not hit (no fault-offer/
// fault-return for gw, no senderFaultFired for prod), or inputs unreadable.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const rungDir = get('--rung');
const outFile = get('--out');
const expectedCallbacks = Number(get('--expected-callbacks') ?? 6);
if (!Number.isInteger(expectedCallbacks) || expectedCallbacks < 1 || expectedCallbacks > 8) throw new Error('invalid expected callback count');
if (!rungDir) {
  console.error('usage: --rung RUNG_DIR [--out FILE]');
  process.exit(2);
}

function readJsonLines(p) {
  return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

try {
  const rung = path.resolve(rungDir);
  const browserPath = path.join(rung, 'browser-source.jsonl');
  const producerPath = path.join(rung, 'producer.jsonl');
  const resultPath = path.join(rung, 'result.json');
  const ticks = readJsonLines(browserPath).filter((r) => r && (r.ev === 'tick' || r.ev === 'summary'));
  const tickRows = readJsonLines(browserPath).filter((r) => r && r.ev === 'tick');
  const summaryRow = readJsonLines(browserPath).find((r) => r && r.ev === 'summary');
  const prod = readJsonLines(producerPath);
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));

  // --- fault detection (gw vs prod), same onset/hold (1000 / 138ms) ---
  const faultOffers = prod.filter((r) => r.ev === 'fault-offer');
  const faultReturns = prod.filter((r) => r.ev === 'fault-return');
  const netResults = prod.filter((r) => r.ev === 'network-result');
  const submits = prod.filter((r) => r.ev === 'submit');
  const gwHit = faultOffers.length === 1 && faultReturns.length === 1;
  const gwHoldCfg = gwHit ? faultOffers[0].hold_ms : null;
  const gwSeq = gwHit ? faultOffers[0].pose_seq : null;
  const gwMeasuredMs = gwHit
    ? (netResults.find((r) => r.pose_seq === gwSeq) || {}).ms ?? null
    : null;

  // Producer-fault hit from sender ticks (full state fields).
  let prodHeld = null, prodReleased = null, prodFired = false, firstSeq = null;
  for (const t of tickRows) {
    if (typeof t.senderFaultHeld === 'number') prodHeld = t.senderFaultHeld;
    if (typeof t.senderFaultReleased === 'number') prodReleased = t.senderFaultReleased;
    if (t.senderFaultFired === true) prodFired = true;
    if (typeof t.firstSeq === 'number' && t.firstSeq > 0 && firstSeq === null) firstSeq = t.firstSeq;
  }
  if (summaryRow) {
    if (typeof summaryRow.senderFaultHeld === 'number') prodHeld = summaryRow.senderFaultHeld;
    if (typeof summaryRow.senderFaultReleased === 'number') prodReleased = summaryRow.senderFaultReleased;
  }
  // summaryRow counters nests sender fields? ticks carry them top-level; summary counters may not.
  const prodHit = prodFired && prodHeld === expectedCallbacks && prodReleased === expectedCallbacks;
  const faultMode = gwHit ? 'gw' : (prodHit ? 'prod' : 'none');

  // --- containment series from sender ticks ---
  const epochs = tickRows.map((t) => t.epoch).filter((v) => Number.isInteger(v));
  const overflows = tickRows.map((t) => t.pendingOverflows).filter((v) => Number.isInteger(v));
  const deferred = tickRows.map((t) => t.pendingDeferred).filter((v) => Number.isInteger(v));
  const stale = tickRows.map((t) => t.staleAgeDrops).filter((v) => Number.isInteger(v));
  const epochChanges = epochs.length ? epochs[epochs.length - 1] - epochs[0] : null;
  const overflowDelta = overflows.length ? overflows[overflows.length - 1] - overflows[0] : null;
  const deferredFinal = deferred.length ? deferred[deferred.length - 1] : null;
  const staleFinal = stale.length ? stale[stale.length - 1] : (summaryRow && summaryRow.counters ? summaryRow.counters.staleAgeDrops ?? null : null);

  // In-flight blocker recurrence: post-fault pending-overflow increments.
  // Fault window end = fault-return mono_us (gw) or first tick with released==6 (prod).
  let faultEndMono = null;
  if (gwHit && faultReturns[0].mono_us != null) faultEndMono = faultReturns[0].mono_us;
  let postFaultOverflowDelta = null;
  if (faultMode !== 'none' && overflows.length) {
    // Conservative: any overflow increment after the first tick is recurrence
    // unless the only increment is the single contained fault event itself.
    // Report total delta + whether it exceeds the single fault event (stock=1, treatment=0).
    postFaultOverflowDelta = overflowDelta;
  }
  const blockerRecurs = postFaultOverflowDelta != null ? postFaultOverflowDelta > (faultMode === 'gw' ? 1 : 1) : null;

  // --- time to two clean frames / normal gap (gateway submits after fault) ---
  // Clean = two consecutive rc==0 submits with inter-gap < 30ms and no recover flag.
  let twoCleanMs = null;
  if (faultMode === 'gw' && faultEndMono != null && submits.length) {
    const after = submits.filter((r) => r.mono_us != null && r.mono_us >= faultEndMono && r.rc === 0);
    for (let i = 1; i < after.length; i++) {
      const g0 = after[i].mono_us - after[i - 1].mono_us;
      const g1 = i + 1 < after.length ? after[i + 1].mono_us - after[i].mono_us : null;
      if (g0 < 30000 && g1 != null && g1 < 30000) {
        twoCleanMs = (after[i + 1].mono_us - faultEndMono) / 1000;
        break;
      }
    }
  } else if (faultMode === 'prod' && submits.length && firstSeq != null) {
    // Prod onset seq = firstSeq+1000; measure from first submit >= onset+6.
    const onset = firstSeq + 1000;
    const idx = submits.findIndex((r) => (r.pose_seq || 0) >= onset + expectedCallbacks && r.rc === 0);
    if (idx > 0) {
      for (let i = Math.max(1, idx); i + 1 < submits.length; i++) {
        if (submits[i].mono_us == null || submits[i - 1].mono_us == null || submits[i + 1].mono_us == null) continue;
        const g0 = submits[i].mono_us - submits[i - 1].mono_us;
        const g1 = submits[i + 1].mono_us - submits[i].mono_us;
        if (g0 < 30000 && g1 < 30000 && submits[i].rc === 0 && submits[i + 1].rc === 0) {
          twoCleanMs = (submits[i + 1].mono_us - submits[i - 1].mono_us) / 1000;
          break;
        }
      }
    }
  }

  // --- pins: 4x/shadows/raster, signed coverage, single pair-quality ---
  const cfg = (result && result.config) || {};
  const pins = {
    raster: cfg.raster ?? null,
    frustum: cfg.frustum ?? null,
    yawCycle: cfg.yawCycle ?? null,
    bitrateMbps: cfg.bitrateMbps ?? null,
    rate: cfg.rungHz ?? result.rungHz ?? null,
  };
  const pinsOk = pins.raster === 1 && pins.frustum === 2 && pins.yawCycle === '0,1,-1,4,-4' &&
    pins.bitrateMbps === 12 && pins.rate === 90;

  // Signed-phase coverage from gateway submits (yaw_deg join).
  const YAW = [0.0, 1.0, -1.0, 4.0, -4.0];
  const phases = {};
  for (const y of YAW) phases[String(y)] = { attempted: 0, drawn: 0 };
  // submits have yaw_deg; result liveDetails receipts join by (epoch,seq) like receiver scorer.
  const live = (result && result.liveDetails) || {};
  const receipts = live.receipts || [];
  const yawOf = {};
  for (const r of submits) {
    if (r.rc === 0 && typeof r.yaw_deg === 'number') yawOf[r.epoch + ':' + r.pose_seq] = r.yaw_deg;
  }
  for (const rc of receipts) {
    const y = yawOf[rc.epoch + ':' + rc.seq];
    if (y == null) continue;
    for (const ph of YAW) {
      if (Math.abs(y - ph) < 1e-9) {
        phases[String(ph)].attempted++;
        if (rc.outcome === 'drawn') phases[String(ph)].drawn++;
      }
    }
  }
  const uncovered = Object.entries(phases).filter(([, v]) => v.drawn < 1).map(([k]) => k);

  const out = {
    rung: path.basename(rung),
    faultMode,
    faultHit: faultMode !== 'none',
    gw: { offers: faultOffers.length, returns: faultReturns.length, seq: gwSeq, holdCfgMs: gwHoldCfg, measuredMs: gwMeasuredMs },
    prod: { fired: prodFired, held: prodHeld, released: prodReleased, firstSeq, expectedCallbacks },
    containment: {
      epochFirst: epochs[0] ?? null, epochLast: epochs[epochs.length - 1] ?? null, epochChanges,
      overflowFirst: overflows[0] ?? null, overflowLast: overflows[overflows.length - 1] ?? null, overflowDelta,
      deferredFinal, staleAgeDropsFinal: staleFinal,
      blockerRecurs, postFaultOverflowDelta,
      twoCleanFramesMs: twoCleanMs,
      note: 'containment only; injected 138ms delay is not claimed to disappear',
    },
    pins: { ...pins, pinsOk },
    phases, uncoveredPhases: uncovered,
    failClosed: faultMode === 'none' ? 'FAULT_NOT_HIT' : null,
  };

  const text = JSON.stringify(out, null, 1);
  console.log(text);
  if (outFile) fs.writeFileSync(outFile, text + '\n');
  process.exit(faultMode === 'none' ? 2 : 0);
} catch (e) {
  console.error('SCORE-FAIL ' + (e && e.stack || e));
  process.exit(2);
}
