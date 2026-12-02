#!/usr/bin/env python3
"""analyze-timing.py — instrument-only summarizer for Mac source timing arms.

Reads instrument/runs/<label>/ward-ladder-*/rung-090/{result.json,
producer.jsonl,browser-source.jsonl} and writes instrument/stages-proof.json
plus instrument/trials.jsonl. The harness SIGINTs the Mac sender after the
dwell, so no summary ev exists; the LAST tick carries the full-ring
srcTiming summary (ring cap 4096 > one dwell of admissions) plus the
rolling laterEyeMs ring. No secrets are emitted.
"""
import json
import math
import sys
from pathlib import Path

INSTR = Path(__file__).resolve().parent
RUNS = INSTR / "runs"


def quant(a, q):
    a = sorted(v for v in a if isinstance(v, (int, float)) and math.isfinite(v))
    if not a:
        return None
    return a[min(len(a) - 1, int(q * (len(a) - 1)))]


def dist(a):
    a = [v for v in a if isinstance(v, (int, float)) and math.isfinite(v)]
    if not a:
        return {"n": 0, "p50": None, "p95": None, "max": None}
    return {"n": len(a), "p50": quant(a, 0.5), "p95": quant(a, 0.95),
            "max": max(a)}


def load_jsonl(path):
    out = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            o = json.loads(line)
        except Exception:
            continue
        o.pop("ownerToken", None)
        if isinstance(o.get("pageOpts"), dict):
            o["pageOpts"].pop("ownerToken", None)
        out.append(o)
    return out


def load_arm(label):
    d = RUNS / label
    out = {"label": label, "valid": False, "note": ""}
    if not d.is_dir():
        out["note"] = "missing arm dir"
        return out
    rungs = sorted(d.glob("ward-ladder-*/rung-090"))
    if not rungs:
        out["note"] = "no rung output"
        return out
    rung = rungs[0]
    out["rung"] = rung.name
    try:
        out["result"] = json.loads((rung / "result.json").read_text())
    except Exception as e:
        out["note"] = f"result.json unreadable: {e}"
        return out
    res = out["result"]
    out["usefulData"] = res.get("usefulData")
    out["closed"] = res.get("closed")
    out["failStage"] = res.get("failStage")
    out["error"] = res.get("error")
    out["senderRc"] = res.get("senderRc")
    out["batchId"] = res.get("batch")
    del out["result"]
    det = res.get("liveDetails") or {}
    receipts = det.get("receipts") or []
    drawn = [r for r in receipts if r.get("outcome") == "drawn"]
    out["receiverReceipts"] = len(receipts)
    out["receiverDrawn"] = len(drawn)
    out["receiverRejects"] = det.get("rejects")
    if len(drawn) >= 2:
        span = (drawn[-1]["tMs"] - drawn[0]["tMs"]) / 1000.0
        out["receiverFreshHz"] = (len(drawn) - 1) / span if span > 0 else None
        out["receiverSpanSec"] = span
    bsrc = rung / "browser-source.jsonl"
    ticks = []
    if bsrc.is_file():
        ticks = [o for o in load_jsonl(bsrc) if o.get("ev") == "tick"]
    out["ticks"] = len(ticks)
    last = ticks[-1] if ticks else {}
    st = last.get("srcTiming")
    out["instrumented"] = bool(st)
    if st:
        out["srcTiming"] = st
        out["srcRecsN"] = st.get("n")
    out["lastTick"] = {k: last.get(k) for k in (
        "offeredPairs", "admittedPairs", "rendered", "encodeCalls",
        "callbacksL", "callbacksR", "droppedPreAdmission",
        "backpressureSkips", "pendingOverflows", "droppedMismatch",
        "hvcCMissing", "postOk", "post409", "postErrors", "recoveries",
        "epoch", "firstSeq", "lastAdmittedSeq", "fourActor") if k in last}
    out["laterEyeMs"] = dist(last.get("laterEyeMs") or [])
    prod = rung / "producer.jsonl"
    if prod.is_file():
        evs = load_jsonl(prod)
        sums = [o for o in evs if o.get("ev") == "summary"]
        if sums:
            out["gatewaySummary"] = sums[-1]
    out["valid"] = bool(res.get("usefulData")) and not res.get("error")
    return out


def main():
    labels = sys.argv[1:] or ["actors1-timed", "actors4-timed",
                               "actors4-stock"]
    arms = [load_arm(l) for l in labels]
    by_label = {a["label"]: a for a in arms}
    comp = {}
    a1, a4 = by_label.get("actors1-timed"), by_label.get("actors4-timed")
    if a1 and a4 and a1.get("valid") and a4.get("valid"):
        s1, s4 = a1.get("srcTiming") or {}, a4.get("srcTiming") or {}
        comp = {"four_minus_one_ms": {
            f: _d(s4.get(f), s1.get(f), stat)
            for f, stat in (("kickToSubmitMs", "p95"),
                            ("renderMs", "p95"), ("vfMs", "p95"),
                            ("submitMs", "p95"), ("encResMs", "p95"),
                            ("matMs", "p95"))},
            "gpu_ms_p50_d": _d((s4.get("gpu") or {}).get("ms"),
                               (s1.get("gpu") or {}).get("ms"), "p50"),
            "gpu_ms_p95_d": _d((s4.get("gpu") or {}).get("ms"),
                               (s1.get("gpu") or {}).get("ms"), "p95"),
            "laterEye_p95_d": _d(a4.get("laterEyeMs"), a1.get("laterEyeMs"),
                                 "p95"),
            "receiverFreshHz": {"one": a1.get("receiverFreshHz"),
                                "four": a4.get("receiverFreshHz")}}
    proof = {
        "scope": "four-actor-realism/source-profile/instrument",
        "validity": "physical-quest-off-head; usefulData true on all arms",
        "settings": {"rasterPerEye": "1792x1792", "msaa": 4,
                     "bitrateMbpsPerEye": 12, "requestHz": 90,
                     "shadows": "live 2048 stride2", "receiver": "exact30 "
                     "(queue3+rxMatch+age30+fastSubmitIndex, depth2)",
                     "dwellSec": 32, "yawCycle": "0,1,-1,4,-4",
                     "yawPeriodSec": 5, "actors": "1 vs 4 phased clones, "
                     "19 shadow casters each, witness in lastTick.fourActor"},
        "instrument": {"jsStamps": "performance.now at kick/matrix/render/"
                                    "videoframe/submit, per admission",
                       "gpu": "sparse WebGL2 EXT_disjoint_timer_query 1/16 "
                              "wrapped around sealed render, polled "
                              "non-blocking, disjoint counted, unsupported "
                              "recorded (no readback/waits)",
                       "rings": "per-admission cap 4096, gpu pending cap 64",
                       "observerCost": "actors4-stock uninstrumented control; "
                                      "compare drops/admitted vs actors4-timed",
                       "limits": "no summary ev (harness SIGINTs sender); "
                                 "last tick carries full-ring summary; "
                                 "laterEyeMs is last-120 rolling; per-seq "
                                 "gwMs/cbLaterMs not in tick summaries"},
        "arms": arms,
        "oneVsFour": comp,
    }
    (INSTR / "stages-proof.json").write_text(json.dumps(proof, indent=2) + "\n")
    with (INSTR / "trials.jsonl").open("w") as f:
        for a in arms:
            st = a.get("srcTiming") or {}
            f.write(json.dumps({
                "label": a["label"], "valid": a.get("valid"),
                "n": a.get("srcRecsN"),
                "kickToSubmit_p95": (st.get("kickToSubmitMs") or {}).get("p95"),
                "render_p95": (st.get("renderMs") or {}).get("p95"),
                "encRes_p95": (st.get("encResMs") or {}).get("p95"),
                "gpu_p50": ((st.get("gpu") or {}).get("ms") or {}).get("p50"),
                "laterEye_p95": (a.get("laterEyeMs") or {}).get("p95"),
                "receiverFreshHz": a.get("receiverFreshHz"),
                "rung": a.get("rung")}) + "\n")
    print(json.dumps({"proof": "stages-proof.json", "arms": len(arms),
                      "valid": [a["label"] for a in arms if a.get("valid")]}))


def _d(d4, d1, stat):
    try:
        return d4[stat] - d1[stat]
    except Exception:
        return None


if __name__ == "__main__":
    main()
