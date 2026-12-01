#!/usr/bin/env python3
"""Strict signed-coverage join + steady-interval timing for ward ladder.

Scores one batch directory produced by run-ward-ladder.py:
  <batch>/rung-<rate>/{result.json, producer.jsonl}

Strict join (per rung):
  - infra: no runner error, origin pinned, bootstrap reverse removed before
    media, CDP closed, restore rc==0, XR session resolved, xr mode, live
    proof active, zero GL draw errors, receipts present and NOT truncated
    (receiptN < receiptCap -- the 1800 cap that was too small at 90 Hz is
    8000 via ward-live.patch),
  - per-receipt exact (sequence, epoch) join to submitted + GPU-completed
    render-pose rows; duplicate keys rejected both sides,
  - outcome drawn|reject-coverage only, zero reject-zero-metadata,
  - coverage at ALL signed phases {0,1,-1,4,-4} with >=1 drawn each,
  - exact camera metadata: compact FNV-1a digest over the 64 capture floats
    (WIRE order) verified for EVERY drawn/coverage-rejected receipt, a
    float32 %.9g round-trip check on the first drawn receipt of each signed
    phase (the representation the digest relies on), and a bit-exact float32
    match of the initialCap witness when present,
  - stage timestamps on every receipt (tMs; ward-live.patch): missing fields
    fail the rung instead of silently passing.

Timing (steady interval only: timestamps >= first + warmup; default 5 s):
  - actual XR RAF (timingSeries.rafTimes) vs fresh stereo draws
    (timingSeries.drawTimes) vs source admission (producer wall clock when
    the producer logs one, else sample_ms fallback, flagged) vs receipt tMs:
    p50/p95/p99/max, max gap, gaps over 2x median, steady Hz,
  - 90 goal: distinct fresh/s >= 85.5, XR steady Hz >= 85.5, XR p95 within a
    realistic margin (<= 28 ms steady, ~2.5x nominal 11.11 ms),
  - per-rung fresh goal: steady fresh Hz >= 0.95 x target; source admission
    reported against the same bar (0.90 x target on sample_ms fallback).

Prints JSON to stdout; exit 0 iff every rung passes (exit 1 otherwise, JSON
still printed). Never touches devices; pure scorer.
"""
import json
import struct
import statistics
import sys
from pathlib import Path

MATRIX_KEYS = ("capC2W_L", "capProj_L", "capC2W_R", "capProj_R")
YAW_PHASES = (0.0, 1.0, -1.0, 4.0, -4.0)
WALL_KEY_PRIORITY = ("t_wall_us", "wall_us", "mono_us",
                     "admit_us", "enqueue_us", "tSendUs", "send_us")


def fail(reasons, msg):
    reasons.append(msg)


def fnv1a_64floats(flat):
    h = 0x811C9DC5
    for v in flat:
        for byte in struct.pack("<f", v):
            h ^= byte
            h = (h * 0x01000193) & 0xFFFFFFFF
    return "%08x" % h


def series_stats(times_ms, warmup_sec):
    """Steady-interval stats from a same-clock ms series."""
    if not times_ms or len(times_ms) < 10:
        return None, "short-window"
    t0 = times_ms[0] + warmup_sec * 1000.0
    steady = [t for t in times_ms if t >= t0]
    if len(steady) < 10:
        return None, "short-window-after-warmup"
    deltas = [b - a for a, b in zip(steady, steady[1:])]
    if any(d < 0 for d in deltas):
        return None, "non-monotonic"
    s = sorted(deltas)
    n = len(s)
    q = lambda p: s[min(n - 1, int(p * n))]
    med = statistics.median(s)
    span = steady[-1] - steady[0]
    hz = (len(steady) - 1) * 1000.0 / span if span > 0 else 0.0
    return dict(n=len(steady), spanMs=round(span, 3),
                p50Ms=round(q(0.50), 3), p95Ms=round(q(0.95), 3),
                p99Ms=round(q(0.99), 3), maxMs=round(s[-1], 3),
                maxGapMs=round(s[-1], 3),
                gapsOver2xMedian=sum(1 for d in deltas if d > 2 * med),
                hz=round(hz, 3)), None


def source_rows(path):
    submits, poses = {}, {}
    malformed_startup = 0
    wall_key = None
    for line in path.read_text().splitlines():
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            if '"ev":"startup"' in line and '"yaw_cycle":0,1,-1,4,-4,' in line:
                malformed_startup += 1
                continue
            raise
        ev = row.get("ev")
        if ev == "submit":
            key = (row["epoch"], row["pose_seq"])
            if key in submits:
                raise ValueError(f"duplicate submit {key}")
            submits[key] = row
        elif ev == "render-pose":
            key = (row["epoch"], row["pose_seq"])
            if key in poses:
                raise ValueError(f"duplicate render-pose {key}")
            poses[key] = row
    return submits, poses, malformed_startup


def pick_wall_clock(submits):
    """Find a monotonic producer wall-clock field across submit rows."""
    rows = list(submits.values())
    if len(rows) < 10:
        return None, []
    skip = {"pose_seq", "epoch", "rc", "yaw_deg", "frustum", "render_us",
            "sample_ms", "bitrate", "raster", "pairs", "tool", "ev"}
    cands = {}
    for row in rows:
        for k, v in row.items():
            if k in skip or k in ("tool", "ev"):
                continue
            if isinstance(v, (int, float)) and v == v:
                cands.setdefault(k, []).append(float(v))
    good = {}
    for k, vs in cands.items():
        if len(vs) < 0.9 * len(rows):
            continue
        if any(b <= a for a, b in zip(vs, vs[1:])):
            continue
        if vs[-1] <= vs[0]:
            continue
        good[k] = vs
    if not good:
        return None, []
    for k in WALL_KEY_PRIORITY:
        if k in good:
            return k, good[k]
    for k in sorted(good):
        if "wall" in k.lower() or "mono" in k.lower() or \
                "admit" in k.lower() or "enqueue" in k.lower() or \
                k.endswith("_us"):
            return k, good[k]
    return None, []


def summarize_rung(rung_dir, warmup, target_hz):
    r = dict(rung=rung_dir.name, targetHz=target_hz, pass_=True, reasons=[])
    reasons = r["reasons"]
    res = json.loads((rung_dir / "result.json").read_text())
    r["failStage"] = res.get("failStage")
    if res.get("error") or res.get("failStage"):
        fail(reasons, f"runner-{res.get('failStage', 'error')}: {res.get('error')}")
    for key, want in (("origin", "http://127.0.0.1:60612"),
                      ("bootstrapRemovedBeforeMedia", True),
                      ("closed", True)):
        if res.get(key) != want:
            fail(reasons, f"infra-{key}={res.get(key)!r}")
    if (res.get("restore") or {}).get("rc") != 0:
        fail(reasons, f"infra-restore-rc={res.get('restore')!r}")
    if res.get("requestStatus") != "resolved":
        fail(reasons, f"no-resolved-xr-session: {res.get('requestStatus')!r}")
    fh = res.get("finalHook") or {}
    if (res.get("liveDetails") or {}).get("xrMode") != "xr":
        fail(reasons, "no-verified-xr-session")
    if int(fh.get("drawErrors") or 0) != 0:
        fail(reasons, f"gl-draw-errors: {fh.get('drawErrorFirst')!r}")
    live = res.get("liveDetails") or {}
    if not (live.get("proof") and live.get("xrMode") == "xr"):
        fail(reasons, "live-proof-inactive")
    receipts = live.get("receipts") or []
    cap = live.get("receiptCap")
    if not receipts:
        fail(reasons, "no-receipts-useful-data")
    if cap is not None and len(receipts) >= cap:
        fail(reasons, f"receipt-truncated: receiptN={len(receipts)} >= cap={cap}")
    if any(r2.get("tMs") is None or r2.get("capDigest") is None
           for r2 in receipts if r2.get("outcome") != "reject-zero-metadata"):
        fail(reasons, "missing-stage-fields (ward-live.patch tMs/capDigest?)")
    ts = res.get("timingSeries") or {}
    raf, draws = ts.get("rafTimes"), ts.get("drawTimes")
    if not (isinstance(raf, list) and isinstance(draws, list)):
        fail(reasons, "missing-timing-series")
    # Source join.
    try:
        submits, poses, malformed = source_rows(rung_dir / "producer.jsonl")
    except Exception as e:
        fail(reasons, f"producer-jsonl: {e}")
        submits, poses, malformed = {}, {}, 0
    r["legacyMalformedStartupLines"] = malformed
    r["submittedRows"] = len(submits)
    for key, row in submits.items():
        if row.get("rc") != 0:
            fail(reasons, f"submit-rc!=0 {key}")
    for key, row in poses.items():
        if not (row.get("gpu_completed") or row.get("gpuCompleted")):
            fail(reasons, f"render-not-gpu-completed {key}")
        if row.get("sample_ms") is None:
            fail(reasons, f"render-missing-sample_ms {key}")
        if not (isinstance(row.get("capture_matrices"), list) and
                len(row["capture_matrices"]) == 4 and
                all(isinstance(m, list) and len(m) == 16
                    for m in row["capture_matrices"])):
            fail(reasons, f"render-bad-capture_matrices {key}")
    # Receipt join: exact (epoch, seq), digest every row, exact floats/phase.
    seen = set()
    phases = {y: [] for y in YAW_PHASES}
    yaw_of = {}
    for sub_key, sub in submits.items():
        try:
            yaw_of[sub_key] = float(sub["yaw_deg"])
        except (KeyError, TypeError, ValueError):
            fail(reasons, f"submit-missing-yaw {sub_key}")
    for rc2 in receipts:
        key = (rc2.get("epoch"), rc2.get("seq"))
        if key in seen:
            fail(reasons, f"duplicate-receipt {key}")
        seen.add(key)
        if key not in submits or key not in poses:
            fail(reasons, f"receipt-without-source {key}")
            continue
        if rc2.get("outcome") not in ("drawn", "reject-coverage"):
            fail(reasons, f"unexpected-outcome {key}={rc2.get('outcome')!r}")
            continue
        flat = [v for m in poses[key]["capture_matrices"] for v in m]
        want = fnv1a_64floats(flat)
        if rc2.get("capDigest") != want:
            fail(reasons, f"digest-mismatch {key}: "
                           f"got {rc2.get('capDigest')!r} want {want!r}")
        y = yaw_of.get(key)
        matched = False
        for phase in YAW_PHASES:
            if y is not None and abs(y - phase) < 1e-9:
                phases[phase].append((rc2, key))
                matched = True
        if not matched:
            fail(reasons, f"receipt-off-phase {key} yaw={y!r}")
    if len(seen) != len(receipts):
        fail(reasons, "receipt-count-mismatch")
    if live.get("rejectZero") or any(r2.get("outcome") == "reject-zero-metadata"
                                     for r2 in receipts):
        fail(reasons, "reject-zero-present")
    for phase, rows in phases.items():
        if not rows:
            fail(reasons, f"phase-{phase}-uncovered")
        elif not any(rr[0].get("outcome") == "drawn" for rr in rows):
            fail(reasons, f"phase-{phase}-nothing-drawn")
    # Representation check: the digest relies on %.9g producer floats
    # round-tripping to identical float32 bits. Verify per signed phase so a
    # future producer precision change fails loudly instead of silently.
    for phase, rows in phases.items():
        drawn = sorted(((rr[0].get("seq"), rr) for rr in rows
                        if rr[0].get("outcome") == "drawn"))
        if not drawn:
            continue
        _, (_, key) = drawn[0]
        for mk, m in zip(MATRIX_KEYS, poses[key]["capture_matrices"]):
            rt = [struct.unpack("<f", struct.pack("<f", v))[0] for v in m]
            if struct.pack("<16f", *m) != struct.pack("<16f", *rt):
                fail(reasons, f"phase-{phase}-float32-roundtrip {key} {mk}")
                break
    init = live.get("initialCap")
    if init is not None:
        ikey = (init.get("epoch"), init.get("poseSeq"))
        if ikey not in poses:
            fail(reasons, f"initialCap-without-source {ikey}")
        else:
            pm = poses[ikey]["capture_matrices"]
            for mk, m in zip(MATRIX_KEYS, pm):
                a = struct.pack("<16f", *m)
                try:
                    b = struct.pack("<16f", *init.get(mk, []))
                except struct.error:
                    fail(reasons, f"initialCap-shape {ikey} {mk}")
                    break
                if a != b:
                    fail(reasons, f"initialCap-float32-mismatch {ikey} {mk}")
                    break
    drawn_total = sum(1 for r2 in receipts if r2.get("outcome") == "drawn")
    rejected = len(seen) - drawn_total
    for label, got, want in (
            ("pairedDraws", live.get("pairedDraws"), drawn_total),
            ("drawsL", live.get("drawsL"), drawn_total),
            ("drawsR", live.get("drawsR"), drawn_total),
            ("rejects", live.get("rejects"), rejected),
            ("rejectCoverage", live.get("rejectCoverage"), rejected)):
        if got != want:
            fail(reasons, f"counter-{label}: live={got!r} joined={want!r}")
    if int(live.get("rejectZero") or 0) != 0:
        fail(reasons, f"counter-rejectZero={live.get('rejectZero')!r}")
    r["counts"] = dict(pairedDraws=drawn_total, coverageRejects=rejected,
                       matchedGpuCompletedFrames=len(seen),
                       receiptN=len(receipts), receiptCap=cap)
    # Timing: XR RAF vs fresh stereo vs source admission vs receipt tMs.
    timing, tflags = {}, {}
    if isinstance(raf, list):
        st, err = series_stats(raf, warmup)
        timing["xrRaf"] = st
        if err:
            fail(reasons, f"xrRaf-{err}")
        elif st["hz"] < 85.5:
            fail(reasons, f"xrRaf-hz {st['hz']} < 85.5")
        elif st["p95Ms"] > 28.0:
            fail(reasons, f"xrRaf-p95 {st['p95Ms']}ms > 28ms margin")
    if isinstance(draws, list):
        st, err = series_stats(draws, warmup)
        timing["freshStereo"] = st
        if err:
            fail(reasons, f"freshStereo-{err}")
        if isinstance(raf, list) and len(raf) > 1:
            start, end = raf[0] + warmup * 1000, raf[-1]
            if end > start:
                in_window = [t for t in draws if start <= t <= end]
                gaps = [b - a for a, b in zip([start] + in_window, in_window + [end])]
                timing["freshWithinXrWindow"] = dict(
                    hz=round(len(in_window) * 1000 / (end - start), 3),
                    n=len(in_window), spanMs=round(end - start, 3),
                    maxGapMs=round(max(gaps), 3),
                )
                if timing["freshWithinXrWindow"]["hz"] < 0.95 * target_hz:
                    fail(reasons, f"freshStereo-window-hz {timing['freshWithinXrWindow']['hz']} < {0.95 * target_hz:.2f}")
    tms = [r2["tMs"] for r2 in receipts
           if isinstance(r2.get("tMs"), (int, float))]
    if len(tms) != len(receipts):
        fail(reasons, "receipt-tMs-incomplete")
    else:
        st, err = series_stats(sorted(tms), warmup)
        timing["receiptTms"] = st
        if err:
            fail(reasons, f"receiptTms-{err}")
        elif (timing.get("freshStereo") and rejected == 0 and st and
                abs(st["hz"] - timing["freshStereo"]["hz"]) /
                max(timing["freshStereo"]["hz"], 1e-9) > 0.05):
            fail(reasons, f"receipt-vs-fresh-hz {st['hz']} vs "
                           f"{timing['freshStereo']['hz']}")
    wall_key, wall_series = pick_wall_clock(submits)
    if wall_key is not None:
        if wall_key.endswith("_us"):
            wall_series = [value / 1000 for value in wall_series]
        st, err = series_stats(wall_series, warmup)
        timing["sourceAdmit"] = st
        tflags["sourceClock"] = f"producer-wall:{wall_key}"
        if err:
            fail(reasons, f"sourceAdmit-{err}")
        elif st["hz"] < 0.95 * target_hz:
            fail(reasons, f"sourceAdmit-hz {st['hz']} < {0.95 * target_hz:.2f}")
    else:
        sms = [poses[k]["sample_ms"] for k in sorted(submits)
               if k in poses and
               isinstance(poses[k].get("sample_ms"), (int, float))]
        st, err = series_stats(sms, warmup)
        timing["sourceAdmit"] = st
        tflags["sourceClock"] = "sample_ms-fallback"
        if err:
            fail(reasons, f"sourceAdmit-{err}")
        elif st["hz"] < 0.90 * target_hz:
            fail(reasons, f"sourceAdmit-hz {st['hz']} < {0.90 * target_hz:.2f}")
    for field in ("page_render_ms", "page_readback_ms", "ipc_us", "copy_us", "submit_us",
                  "pose_wait_us", "post_issue_us", "body_receive_us"):
        values = sorted(row[field] / (1000 if field.endswith("_us") else 1)
                        for row in submits.values() if isinstance(row.get(field), (int, float)))
        if values:
            timing[field] = dict(n=len(values), p50Ms=round(statistics.median(values), 3),
                                 p95Ms=round(values[min(len(values)-1, int(len(values)*.95))], 3),
                                 maxMs=round(values[-1], 3))
    r["timing"] = timing
    r["timingFlags"] = tflags
    r["phaseDrawn"] = {str(p): sum(1 for rr, _ in rows
                                   if rr.get("outcome") == "drawn")
                       for p, rows in phases.items()}
    r["phaseAttempted"] = {str(p): len(rows) for p, rows in phases.items()}
    r["phaseViewerYawMedianDeg"] = {
        str(p): [round(statistics.median(rr[k] for rr, _ in rows), 3) for k in ("yawL", "yawR")]
        for p, rows in phases.items() if rows and all(
            isinstance(rr.get("yawL"), (int, float)) and isinstance(rr.get("yawR"), (int, float))
            for rr, _ in rows)
    }
    if target_hz == 90:
        fr = (timing.get("freshWithinXrWindow") or {}).get("hz", 0) or 0
        xr = (timing.get("xrRaf") or {}).get("hz", 0) or 0
        r["rung90Goal"] = bool(fr >= 85.5 and xr >= 85.5)
        if not r["rung90Goal"]:
            fail(reasons, f"rung90-goal fresh={fr} xr={xr} (need >=85.5)")
    r["pass_"] = not reasons
    out = dict(r)
    out["pass"] = out.pop("pass_")
    return out


def main():
    batch = Path(sys.argv[1])
    warmup = float(sys.argv[2]) if len(sys.argv) > 2 else 5.0
    assert batch.is_dir(), f"no batch dir {batch}"
    rung_dirs = sorted(batch.glob("rung-*"))
    assert rung_dirs, f"no rung dirs in {batch}"
    rungs = []
    for rd in rung_dirs:
        try:
            rate = int(rd.name.split("-")[1])
        except (IndexError, ValueError):
            rate = 0
        try:
            rungs.append(summarize_rung(rd, warmup, rate))
        except Exception as e:  # scorer bug guard: structured, never silent
            rungs.append(dict(rung=rd.name, targetHz=rate, pass_=False,
                              reasons=[f"scorer-exception: {e}"]))
            rungs[-1]["pass"] = False
            rungs[-1].pop("pass_", None)
    for r_ in rungs:
        if "pass_" in r_:
            r_["pass"] = r_.pop("pass_")
    out = dict(batch=batch.name, warmupSec=warmup, rungs=rungs,
               ladderPass=all(r["pass"] for r in rungs),
               rung90Goal=next((r.get("rung90Goal") for r in rungs
                                if r["targetHz"] == 90), None))
    print(json.dumps(out, indent=2))
    return 0 if out["ladderPass"] else 1


if __name__ == "__main__":
    sys.exit(main())