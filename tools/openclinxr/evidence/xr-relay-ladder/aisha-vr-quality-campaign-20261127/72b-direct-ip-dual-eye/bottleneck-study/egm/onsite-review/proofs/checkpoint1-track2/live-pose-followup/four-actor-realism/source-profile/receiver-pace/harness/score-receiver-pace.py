#!/usr/bin/env python3
"""Compact scorer for receiver pacing / texture-reuse arms.

Reads ONE existing CDP payload (result.json as written by
run-ward-ladder.py via ward-60612-cdp.mjs) plus the rung's producer.jsonl.
No device, no per-frame CDP, no new measurements.

Sources (single final CDP readback each):
  - decodeTrace.metrics : metricsSummary() at end of run. Patched viewers
    carry pace {...} / texReuse* here. STOCK export has NEITHER key: reported
    as STOCK_NO_PACE / STOCK_NO_TEXREUSE, never fabricated.
  - finalHook (diagSnapshot): outOfRange, drawErrors, xrRafHz.
  - liveDetails : receipts [{epoch, seq, outcome, ...}], receiptCap.
  - producer.jsonl : submit rows (epoch, pose_seq -> yaw_deg) for signed-phase
    coverage at {0,1,-1,4,-4}. Each phase needs >=1 drawn (join-ward-ladder
    rule); reject-coverage rows are expected at yawed phases and do NOT fail
    the arm by themselves. Missing phase or reject-zero fails.

Output: one JSON object to stdout with fixed keys so arms are comparable.
Exit 0 always on a readable rung (arm comparison is the coordinator's call);
exit 2 on unreadable input.
"""
import json
import sys
from pathlib import Path

YAW_PHASES = (0.0, 1.0, -1.0, 4.0, -4.0)


def load_producer_yaw(producer_path):
    yaw_of = {}
    if not producer_path.is_file():
        return yaw_of
    for line in producer_path.read_text().splitlines():
        try:
            row = json.loads(line)
        except Exception:
            continue
        if row.get("ev") == "submit" and row.get("rc", 0) == 0:
            try:
                yaw_of[(row["epoch"], row["pose_seq"])] = float(row["yaw_deg"])
            except (KeyError, TypeError, ValueError):
                pass
    return yaw_of


def score_rung(rung_dir):
    rung = Path(rung_dir)
    res = json.loads((rung / "result.json").read_text())
    live = res.get("liveDetails") or {}
    fh = res.get("finalHook") or {}
    dt = res.get("decodeTrace") or {}
    metrics = dt.get("metrics") or res.get("receiverMetrics") or {}

    receipts = live.get("receipts") or []
    drawn = sum(1 for r in receipts if r.get("outcome") == "drawn")
    rej_cov = sum(1 for r in receipts if r.get("outcome") == "reject-coverage")
    rej_zero = sum(1 for r in receipts if r.get("outcome") == "reject-zero-metadata")

    pace = metrics.get("pace")
    if pace is None:
        pace_out = {"present": False, "note": "STOCK_NO_PACE"}
    else:
        pace_out = {"present": True, **pace}

    tex_present = "texReuse" in metrics
    tex_out = {
        "present": tex_present,
        "texReuse": metrics.get("texReuse"),
        "texReuseAllocs": metrics.get("texReuseAllocs"),
        "texReuseSubImgs": metrics.get("texReuseSubImgs"),
        "texReuseFallbacks": metrics.get("texReuseFallbacks"),
        "note": None if tex_present else "STOCK_NO_TEXREUSE",
    }

    # Signed-phase coverage via producer yaw join (lightweight; strict digest
    # join stays in join-ward-ladder.py).
    yaw_of = load_producer_yaw(rung / "producer.jsonl")
    phases = {y: {"attempted": 0, "drawn": 0} for y in YAW_PHASES}
    off_phase = 0
    for r in receipts:
        key = (r.get("epoch"), r.get("seq"))
        y = yaw_of.get(key)
        if y is None:
            continue
        matched = False
        for ph in YAW_PHASES:
            if abs(y - ph) < 1e-9:
                phases[ph]["attempted"] += 1
                if r.get("outcome") == "drawn":
                    phases[ph]["drawn"] += 1
                matched = True
        if not matched:
            off_phase += 1
    uncovered = sorted([p for p, v in phases.items() if v["drawn"] < 1])
    out = {
        "rung": rung.name,
        "pairedDraws": live.get("pairedDraws"),
        "drawsL": live.get("drawsL"),
        "drawsR": live.get("drawsR"),
        "receiptN": live.get("receiptN"),
        "receiptCap": live.get("receiptCap"),
        "rejects": live.get("rejects"),
        "rejectCoverage": live.get("rejectCoverage", rej_cov),
        "rejectZero": live.get("rejectZero", rej_zero),
        "outOfRangeFinalHook": fh.get("outOfRange"),
        "outOfRangeMetrics": metrics.get("outOfRange"),
        "drawErrors": fh.get("drawErrors", metrics.get("drawErrors")),
        "appDrawHz": metrics.get("appDrawHz"),
        "xrRafHz": metrics.get("xrRafHz", fh.get("xrRafHz")),
        "freshUploads": metrics.get("freshUploads"),
        "submitted": metrics.get("submitted"),
        "pace": pace_out,
        "tex": tex_out,
        "phases": {str(k): v for k, v in phases.items()},
        "uncoveredPhases": uncovered,
        "offPhaseReceipts": off_phase,
        "failClosed": bool(rej_zero or (live.get("rejectZero") or 0)),
    }
    return out


def main(argv):
    if len(argv) != 3 or argv[1] not in ("--rung", "--batch"):
        print("usage: score-receiver-pace.py (--rung RUNG_DIR | --batch BATCH_DIR)",
              file=sys.stderr)
        return 2
    mode, target = argv[1], Path(argv[2])
    if mode == "--rung":
        try:
            print(json.dumps(score_rung(target), indent=1))
        except Exception as e:
            print(json.dumps({"error": str(e), "rung": str(target)}))
            return 2
        return 0
    rungs = sorted(target.glob("rung-*"))
    if not rungs:
        print(json.dumps({"error": "no rung dirs", "batch": str(target)}))
        return 2
    rows = []
    for rd in rungs:
        try:
            rows.append(score_rung(rd))
        except Exception as e:
            rows.append({"rung": rd.name, "error": str(e)})
    print(json.dumps({"batch": target.name, "rungs": rows}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
