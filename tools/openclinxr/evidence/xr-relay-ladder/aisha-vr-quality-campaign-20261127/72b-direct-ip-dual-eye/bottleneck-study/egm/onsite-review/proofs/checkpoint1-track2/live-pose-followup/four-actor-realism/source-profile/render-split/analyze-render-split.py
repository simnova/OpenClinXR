#!/usr/bin/env python3
"""analyze-render-split.py — render-split summarizer (no device needed to test).

Reads instrument runs' browser-source.jsonl (which carry renderSplit +
splitRecs via the composed overlay transport) and writes
render-split/stages-split.json + render-split/trials-split.jsonl.

With no device data present it exits 2 with a clear note (used by
run-render-split.sh --check-only against a synthetic fixture in temp instead).

Same-clock note: all split stages use performance.now in the ward page; warm
vs shadow-update groups come from the same clock via the JS
shadowMap.needsUpdate entry flag. No cross-clock, no GPU readback fields.
"""
import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
INSTR = HERE.parent / "instrument" if (HERE.parent / "instrument").is_dir() else HERE / "instrument"
RUNS = INSTR / "runs"

STAGES = ("totalMs", "mixerSetMs", "mixerUpdMs", "matPreMs", "matInMs",
          "eyeLMs", "eyeRMs", "resolveMs", "resetMs", "prepResidualMs",
          "eyeLTris", "eyeRTris", "resolveTris")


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


def scrub_line(line):
    if "ownerToken" in line or "BOTHY_BOARD_PAT" in line:
        try:
            o = json.loads(line)
            o.pop("ownerToken", None)
            if isinstance(o.get("pageOpts"), dict):
                o["pageOpts"].pop("ownerToken", None)
            return json.dumps(o)
        except Exception:
            return '{"ev":"redacted"}'
    return line


def load_arm(label, runs_dir=None):
    d = (runs_dir or RUNS) / label
    out = {"label": label, "dir": str(d), "valid": False, "note": ""}
    if not d.is_dir():
        out["note"] = "missing arm dir"
        return out
    batches = sorted(d.glob("ward-ladder-*/rung-090"))
    if not batches:
        batches = sorted(d.glob("ward-ladder-*"))
    if not batches:
        out["note"] = "no batch output"
        return out
    rung = batches[0]
    if rung.name.startswith("rung-"):
        pass
    else:
        subs = sorted(rung.glob("rung-*"))
        if subs:
            rung = subs[0]
    out["rung"] = str(rung)
    bsrc = rung / "browser-source.jsonl"
    if not bsrc.is_file():
        out["note"] = "browser-source.jsonl missing"
        return out
    split_recs, split_summary = [], None
    for line in bsrc.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            o = json.loads(scrub_line(line))
        except Exception:
            continue
        if o.get("ev") in ("summary", "tick"):
            st = o.get("renderSplit") or (o.get("srcTiming") or {})
            if o.get("renderSplit"):
                split_summary = o["renderSplit"]
            if o.get("splitRecs"):
                split_recs = o["splitRecs"]
    out["splitN"] = len(split_recs)
    out["splitSummary"] = split_summary
    stages = {k: dist([r.get(k) for r in split_recs]) for k in STAGES}
    out["stages"] = stages
    sh = [r for r in split_recs if r.get("shadowUpdate") is True]
    wa = [r for r in split_recs if r.get("shadowUpdate") is not True]
    out["shadowN"], out["warmN"] = len(sh), len(wa)
    out["shadowTotal"] = dist([r.get("totalMs") for r in sh])
    out["warmTotal"] = dist([r.get("totalMs") for r in wa])
    out["shadowEyeSum"] = dist([(r.get("eyeLMs") or 0) + (r.get("eyeRMs") or 0) for r in sh])
    out["warmEyeSum"] = dist([(r.get("eyeLMs") or 0) + (r.get("eyeRMs") or 0) for r in wa])
    rj = rung / "result.json"
    if rj.is_file():
        try:
            res = json.loads(rj.read_text())
            out["usefulData"] = res.get("usefulData")
            out["failStage"] = res.get("failStage")
            out["error"] = res.get("error")
        except Exception as e:
            out["note"] = f"result.json unreadable: {e}"
            return out
    else:
        out["note"] = "result.json missing"
        return out
    out["valid"] = bool(out.get("usefulData")) and not out.get("error") and len(split_recs) > 0
    if not split_recs:
        out["note"] = (out["note"] + " " if out["note"] else "") + "no splitRecs (split overlay absent on this arm)"
    return out


def sub(a4, a1, field, stat="p95"):
    try:
        return a4["stages"][field][stat] - a1["stages"][field][stat]
    except Exception:
        return None


def main():
    argv = [a for a in sys.argv[1:] if not a.startswith("--")]
    runs_dir = None
    for a in sys.argv[1:]:
        if a.startswith("--runs="):
            runs_dir = Path(a.split("=", 1)[1])
    labels = argv or ["actors1-timed-split", "actors4-timed-split"]
    arms = [load_arm(l, runs_dir) for l in labels]
    by_label = {a["label"]: a for a in arms}
    comp = {}
    a1 = by_label.get("actors1-timed-split") or by_label.get("actors1-timed")
    a4 = by_label.get("actors4-timed-split") or by_label.get("actors4-timed")
    if a1 and a4 and a1.get("valid") and a4.get("valid"):
        comp = {f"{f}_d_p95": sub(a4, a1, f) for f in STAGES}
    proof = {
        "scope": "four-actor-realism/source-profile/render-split",
        "validity": "physical-quest-off-head where usefulData true; "
                    "otherwise software/stage proof with blocker cited",
        "clock": "single performance.now clock in ward page; shadow vs warm "
                 "from JS shadowMap.needsUpdate entry flag; no cross-clock, "
                 "no GPU readbacks",
        "settings": {"rasterPerEye": "1792x1792", "msaa": 4,
                      "shadows": "live 2048 stride2",
                      "sampling": "sparse every 8th frame, bounded ring cap 512"},
        "arms": arms,
        "oneVsFour": comp,
    }
    out_json = HERE / "stages-split.json"
    out_trials = HERE / "trials-split.jsonl"
    if "--write" in sys.argv:
        out_json.write_text(json.dumps(proof, indent=2) + "\n")
        with out_trials.open("w") as f:
            for a in arms:
                f.write(json.dumps({
                    "label": a["label"], "valid": a.get("valid"),
                    "failStage": a.get("failStage"), "error": a.get("error"),
                    "splitN": a.get("splitN"),
                    "shadowN": a.get("shadowN"), "warmN": a.get("warmN"),
                    "total_p95": ((a.get("stages") or {}).get("totalMs") or {}).get("p95"),
                    "eyeSum_p95": _eye_sum_p95(a),
                    "resolve_p95": ((a.get("stages") or {}).get("resolveMs") or {}).get("p95"),
                    "note": a.get("note"),
                }) + "\n")
    print(json.dumps({"proof": "stages-split.json" if "--write" in sys.argv else "(dry)",
                       "arms": len(arms),
                       "valid": [a["label"] for a in arms if a.get("valid")],
                       "notes": {a["label"]: a.get("note") for a in arms}}))
    if not any(a.get("valid") for a in arms):
        return 2
    return 0


def _eye_sum_p95(a):
    try:
        l = a["stages"]["eyeLMs"]["p95"] or 0
        r = a["stages"]["eyeRMs"]["p95"] or 0
        return l + r
    except Exception:
        return None


if __name__ == "__main__":
    sys.exit(main())
