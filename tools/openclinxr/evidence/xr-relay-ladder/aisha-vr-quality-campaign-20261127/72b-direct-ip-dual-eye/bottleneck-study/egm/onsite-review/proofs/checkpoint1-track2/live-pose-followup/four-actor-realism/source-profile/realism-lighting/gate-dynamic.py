#!/usr/bin/env python3
"""gate-dynamic.py — fixture + ROI rule evaluation for the dynamic shadow proof.

Reads dynamic-shadow-shot records and compare-dynamic reports, fail-closes on
fixture/receipt/geometry drift, then evaluates the motion ROI rule:

  signal  F_AB   = max floor-ROI fracDiffer(base.motion vs s1.motion)
  floors  F_AA   = max floor-ROI fracDiffer(base.motion vs base.motion-repeat)
          F_INIT = max floor-ROI fracDiffer(base.initial vs s1.initial)
  witness B_AB   = max body-ROI fracDiffer(base.motion vs s1.motion) [report-only]

Verdict MOTION_VALUE_DEMONSTRATED iff F_AB >= ABS_FLOOR and
F_AB >= RATIO * max(F_AA, F_INIT). Constants are provisional and printed with
the verdict so the coordinator can re-tune against headed data; INSUFFICIENT is
a measurement outcome, not a harness failure. Exit 0 with a verdict document;
exit 2 on any fixture/receipt/geometry violation.

Usage:
  python3 gate-dynamic.py --out-dir OUT --size 2048 [--ratio 10] [--abs-floor 0.0001]
"""
import argparse
import json
import sys
from pathlib import Path

FLOOR_ROIS = ("floor-strip", "floor-west-L", "floor-east-L", "floor-west-R", "floor-east-R")
BODY_ROIS = ("body-center-L", "body-center-R")


def load(p):
    return json.loads(Path(p).read_text())


def fail(msg):
    print(f"gate-dynamic: FIXTURE {msg}", file=sys.stderr)
    sys.exit(2)


def check_record(doc, label, size, stride):
    if doc.get("scope") != "ward-dynamic-shadow-shot":
        fail(f"{label}: scope {doc.get('scope')}")
    m = doc.get("meta") or {}
    if m.get("canvas") != [3584, 1792]:
        fail(f"{label}: canvas {m.get('canvas')}")
    if m.get("actualSamples") != 4 or m.get("requestedSamples") != 4:
        fail(f"{label}: 4x bind {m.get('actualSamples')}/{m.get('requestedSamples')}")
    if m.get("detailProfile") != "high":
        fail(f"{label}: detail {m.get('detailProfile')}")
    if not m.get("fourActor") or (m["fourActor"].get("count") or 0) != 4:
        fail(f"{label}: fourActor witness lost")
    sh = m.get("shadow") or {}
    if sh.get("shadowMap") != [size, size] or sh.get("stride") != stride or sh.get("frozen") is not False:
        fail(f"{label}: shadow receipt {sh} (want {size}/{stride}/live)")
    if sh.get("setter") != "configureShadows-v1":
        fail(f"{label}: shadow setter {sh.get('setter')}")
    lg = doc.get("ledger") or {}
    used = (lg.get("sealedFramesUsed") or {})
    if (used.get("warmLast", 1) % 2) != 0 or (used.get("motion", 0) % 2) != 1:
        fail(f"{label}: parity ledger {used} (want warmLast even, motion odd)")
    return doc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--size", type=int, default=2048)
    ap.add_argument("--ratio", type=float, default=10.0)
    ap.add_argument("--abs-floor", type=float, default=1e-4)
    ns = ap.parse_args()
    out = Path(ns.out_dir)
    size = ns.size

    rec = {}
    for key in ("base.m", "s1.m", "base.m-repeat"):
        rec[key] = load(out / "shots" / f"{key}.json")
    check_record(rec["base.m"], "base.m", size, 2)
    check_record(rec["base.m-repeat"], "base.m-repeat", size, 2)
    check_record(rec["s1.m"], "s1.m", size, 1)

    # Geometry match by construction: identical times/yaw/frames/views across each pair.
    def params(d):
        return d["params"]
    for a, b, name in ((rec["base.m"], rec["s1.m"], "motion A/B"),
                       (rec["base.m"], rec["base.m-repeat"], "motion A/A")):
        pa, pb = params(a), params(b)
        for k in ("bodyTime0", "speechTime0", "bodyTime1", "speechTime1", "yawDeg",
                  "warmDraws", "frame0", "frame1", "explicitViews", "viewsSha256"):
            if pa.get(k) != pb.get(k):
                fail(f"{name}: param {k} differs ({pa.get(k)} vs {pb.get(k)}) — not a matched pair")

    rep_ab = load(out / "compare-motion-ab.json")
    rep_aa = load(out / "compare-motion-aa.json")
    rep_init = load(out / "compare-initial-ab.json")

    def floor_max(rep):
        return max(rep["roi"][k]["fracDiffer"] for k in FLOOR_ROIS)

    def body_max(rep):
        return max(rep["roi"][k]["fracDiffer"] for k in BODY_ROIS)

    f_ab, f_aa, f_init = floor_max(rep_ab), floor_max(rep_aa), floor_max(rep_init)
    b_ab = body_max(rep_ab)
    floor_detail = {k: rep_ab["roi"][k]["fracDiffer"] for k in FLOOR_ROIS}
    verdict = "MOTION_VALUE_DEMONSTRATED" if (
        f_ab >= ns.abs_floor and f_ab >= ns.ratio * max(f_aa, f_init)
    ) else "INSUFFICIENT_SIGNAL"
    doc = {
        "scope": "ward-dynamic-shadow-gate",
        "rule": f"F_AB >= absFloor({ns.abs_floor}) and F_AB >= ratio({ns.ratio}) * max(F_AA, F_INIT)",
        "F_AB": f_ab, "F_AA": f_aa, "F_INIT": f_init, "B_AB_reportOnly": b_ab,
        "floorDetail_AB": floor_detail,
        "verdict": verdict,
        "note": "B_AB is a report-only geometry witness (clothing may carry a lagging hand shadow); INSUFFICIENT is a measurement outcome, not a harness failure",
    }
    (out / "gate.json").write_text(json.dumps(doc, indent=1) + "\n")
    print(json.dumps(doc))
    return 0


if __name__ == "__main__":
    sys.exit(main())
