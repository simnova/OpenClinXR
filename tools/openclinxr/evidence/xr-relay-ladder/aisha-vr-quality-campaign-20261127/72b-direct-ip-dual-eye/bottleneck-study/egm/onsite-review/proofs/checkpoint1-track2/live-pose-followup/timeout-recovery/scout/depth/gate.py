"""Gate for the exact30 sender-depth A/B (score.py rows in, PROMOTE/HOLD or ADOPT/PLATEAU out).

Reads one JSON row per arm as emitted by quest-pairing/score.py, pairs
depth2 (A) vs depth3 (B) arms, and applies the pre-registered rule.

Screen PROMOTE (class SELECT) iff ALL of:
  ENV (else HOLD class ENV_INVALID -- rerun, not hardware proof):
    validity == physical-quest, tabClosed true, proximityRestoreRc == 0,
    archive readable under --qp with browser-source.jsonl.gz + result.json.gz,
    archived tick encodeDepth matches arm (A absent-or-2, B 3; mixed => invalid),
    eye geometry 1792x1792, yawCycle covers 0,1,-1,4,-4,
    all five phases drawn (phaseDrawn 0.0/1.0/-1.0/4.0/-4.0 each > 0),
    coverageRejects == 0 on both arms,
    exact30 receiver frozen on both (queueDepth 3, ageLimit 30, matcher present),
    frozen source config (raster 1, frustum 2, yawCycle string, 12 Mbps,
    pairTimeout 60, canvas2d capture, dwell 32s).
  GAIN (else HOLD class NO_GAIN -- plateau, not env failure):
    dFresh(B-A) > +0.5 pair/s AND B fresh >= 85.5 (absolute rung90 gate),
    dAdmit(B-A) > 0 (source recovers),
    steady-state sender drops B <= A when archived tick deltas allow it,
      else cumulative dropRate_B <= dropRate_A (guard/backpressure per admitted),
    encoded later-eye p95 regression <= +3ms (B <= A+3, from archived ticks),
    Quest ready age regression <= +3ms (ageAtDrawP95 B <= A+3),
    ageAtDrawP95_B <= 30ms, writeP95_B <= 5ms (timing sane).

ABBA ADOPT (class SELECT) iff both orders PROMOTE with mean dFresh > +0.5
and mean dAdmit >= 0; else PLATEAU with class NO_GAIN, or ENV_INVALID if
either order is env-invalid. Confirm runs the reverse order of the screen
(first-order + reverse, deterministic from screen-decision.json).

Decision strings PROMOTE/HOLD/ADOPT/PLATEAU are preserved for automation;
the added "class" field (SELECT / NO_GAIN / ENV_INVALID) is the explicit
verdict so extra variance is never treated as hardware proof.

Usage:
  python3 gate.py --screen depth-ab-screen.jsonl --out screen-decision.json
  python3 gate.py --abba depth-ab-confirm.jsonl --out confirm-decision.json
  python3 gate.py --screen ... --out ... --qp /path/to/quest-pairing
"""
import argparse
import gzip
import json
import math
import sys
from pathlib import Path

FRESH_MIN = 0.5
FRESH_ABSOLUTE_MIN = 85.5
AGE_P95_MAX_MS = 30.0
WRITE_P95_MAX_MS = 5.0
REGRESS_MAX_MS = 3.0

GATE_QP_DEFAULT = Path(__file__).resolve().parent / ".." / ".." / ".." / "quest-pairing"

PHASE_KEYS = ("0.0", "1.0", "-1.0", "4.0", "-4.0")


def perc(values, fraction):
    return sorted(values)[max(0, math.ceil(len(values) * fraction) - 1)] if values else None


def arm_metrics(row):
    t = row["metrics"]["timing"]
    last = (row.get("senderTrace") or {}).get("lastBrowserTick") or {}
    recv = row.get("receiver") or {}
    drops = (last.get("droppedPreAdmission") or 0) + (last.get("backpressureSkips") or 0)
    admitted = last.get("admittedPairs") or 0
    return {
        "id": row.get("id"),
        "treatment": row.get("treatment"),
        "fresh": t["freshWithinXrWindow"]["hz"],
        "admit": t["sourceAdmit"]["hz"],
        "xr": t["xrRaf"]["hz"],
        "admitted": admitted,
        "drops": drops,
        "dropRate": (drops / admitted) if admitted else None,
        "ageP95": recv.get("ageAtDrawP95Ms"),
        "ageDrops": recv.get("ageDrops"),
        "readyPairs": recv.get("readyPairs"),
        "decodes": recv.get("decodes"),
        "queueDepth": recv.get("queueDepth"),
        "ageLimitMs": recv.get("ageLimitMs"),
        "writeP95": (row.get("senderTrace") or {}).get("successfulWriteP95Ms"),
        "coverageRejects": (row.get("metrics") or {}).get("counts", {}).get("coverageRejects"),
        "matcher": row.get("matcher"),
    }


def load_archive_stats(qp, row):
    """Read gz archived browser ticks + rung result for depth/latency/steady drops.

    score.py sets row['archive'] relative to quest-pairing (runs/<id>) with
    deterministic gzip (mtime=0). Current score rows exclude encodeDepth and
    encoded later-eye p95, so the gate reads them here. Returns dict with
    'ok' bool; on failure 'error' explains (caller maps to ENV_INVALID).
    """
    info = {"ok": False}
    try:
        arch = row.get("archive")
        if not arch:
            return {"ok": False, "error": "archive field missing in score row"}
        adir = (Path(qp) / arch) if not str(arch).startswith("/") else Path(arch)
        bgz = adir / "browser-source.jsonl.gz"
        rgz = adir / "result.json.gz"
        if not bgz.is_file():
            return {"ok": False, "error": "browser archive missing: %s" % bgz}
        ticks = [json.loads(l) for l in gzip.open(bgz, "rt").read().splitlines() if l.strip()]
        ticks = [t for t in ticks if t.get("ev") == "tick"]
        if len(ticks) < 3:
            return {"ok": False, "error": "too few archived ticks: %d" % len(ticks)}
        ticks.sort(key=lambda t: t.get("tMs", 0))
        depths = set(2 if t.get("encodeDepth") is None else t.get("encodeDepth") for t in ticks)
        final = ticks[-1]
        depth_actual = 2 if final.get("encodeDepth") is None else final.get("encodeDepth")
        later_all = [x for t in ticks for x in (t.get("laterEyeMs") or [])]
        t0, t1 = ticks[0].get("tMs", 0), ticks[-1].get("tMs", 0)
        tmid = (t0 + t1) / 2
        steady = [t for t in ticks if t.get("tMs", 0) >= tmid]
        steady_info = None
        if len(steady) >= 2 and (t1 - steady[0].get("tMs", 0)) > 0:
            s0 = steady[0]
            steady_info = {
                "drops": (final.get("droppedPreAdmission") or 0) - (s0.get("droppedPreAdmission") or 0),
                "bp": (final.get("backpressureSkips") or 0) - (s0.get("backpressureSkips") or 0),
                "spanMs": t1 - s0.get("tMs", 0),
            }
        info.update({
            "ok": True,
            "depthActual": depth_actual,
            "depthValues": sorted(depths),
            "depthMixed": len(depths) != 1,
            "laterP95": perc(later_all, 0.95),
            "laterN": len(later_all),
            "steady": steady_info,
            "cumulativeDrops": final.get("droppedPreAdmission") or 0,
            "cumulativeBp": final.get("backpressureSkips") or 0,
            "eyeW": final.get("eyeW"),
            "eyeH": final.get("eyeH"),
            "yawCycle": final.get("yawCycle"),
            "ticks": len(ticks),
        })
        if rgz.is_file():
            try:
                res = json.loads(gzip.open(rgz, "rt").read())
                ld = res.get("liveDetails") or {}
                info.update({
                    "xrMode": ld.get("xrMode"),
                    "pairedDraws": ld.get("pairedDraws"),
                    "closed": res.get("closed"),
                    "restoreRc": (res.get("restore") or {}).get("rc"),
                })
            except Exception as e:
                info["resultError"] = str(e)
        return info
    except Exception as e:
        return {"ok": False, "error": "archive read failed: %s" % e}


def frozen_ok(m):
    problems = []
    if m["queueDepth"] != 3:
        problems.append("queueDepth=%r (need 3)" % (m["queueDepth"],))
    if m["ageLimitMs"] != 30:
        problems.append("ageLimitMs=%r (need 30)" % (m["ageLimitMs"],))
    if m["matcher"] is None:
        problems.append("matcher missing (rxMatch not evidenced)")
    return problems


def env_checks(row, m, stats, expect_depth):
    """Environment validity. Returns list of ENV-INVALID problem strings."""
    problems = []
    if row.get("validity") != "physical-quest":
        problems.append("ENV-INVALID %s: validity=%r (need physical-quest)" % (m["treatment"], row.get("validity")))
    if row.get("tabClosed") is not True:
        problems.append("ENV-INVALID %s: tabClosed=%r (need true: cleanup)" % (m["treatment"], row.get("tabClosed")))
    if (row.get("proximityRestoreRc") or 0) != 0:
        problems.append("ENV-INVALID %s: proximityRestoreRc=%r (need 0: cleanup)" % (m["treatment"], row.get("proximityRestoreRc")))
    cfg = row.get("config") or {}
    for key, want in (("raster", 1), ("frustum", 2), ("bitrateMbps", 12),
                      ("pairTimeoutMs", 60), ("captureRequested", "canvas2d"),
                      ("dwellSec", 32.0)):
        got = cfg.get(key)
        if key == "dwellSec":
            if got is None or abs(float(got) - 32.0) > 0.01:
                problems.append("ENV-INVALID %s: config.dwellSec=%r (need 32)" % (m["treatment"], got))
        elif got != want:
            problems.append("ENV-INVALID %s: config.%s=%r (need %r)" % (m["treatment"], key, got, want))
    if str(cfg.get("yawCycle")) != "0,1,-1,4,-4":
        problems.append("ENV-INVALID %s: config.yawCycle=%r (need 0,1,-1,4,-4)" % (m["treatment"], cfg.get("yawCycle")))
    phases = ((row.get("metrics") or {}).get("phaseDrawn") or {})
    for k in PHASE_KEYS:
        if not isinstance(phases.get(k), (int, float)) or phases.get(k) <= 0:
            problems.append("ENV-INVALID %s: phaseDrawn[%s]=%r (need >0 all five phases)" % (m["treatment"], k, phases.get(k)))
    if m["coverageRejects"] != 0:
        problems.append("ENV-INVALID %s: coverageRejects=%r (need 0)" % (m["treatment"], m["coverageRejects"]))
    for p in frozen_ok(m):
        problems.append("ENV-INVALID %s (not frozen): %s" % (m["treatment"], p))
    if not stats.get("ok"):
        problems.append("ENV-INVALID %s: %s" % (m["treatment"], stats.get("error", "archive unreadable")))
        return problems
    if stats.get("depthMixed"):
        problems.append("ENV-INVALID %s: mixed archived encodeDepth values=%r" % (m["treatment"], stats.get("depthValues")))
    if stats.get("depthActual") != expect_depth:
        problems.append("ENV-INVALID %s: archived encodeDepth=%r (need %r)" % (m["treatment"], stats.get("depthActual"), expect_depth))
    if stats.get("eyeW") != 1792 or stats.get("eyeH") != 1792:
        problems.append("ENV-INVALID %s: eye=%rx%r (need 1792x1792)" % (m["treatment"], stats.get("eyeW"), stats.get("eyeH")))
    if list(stats.get("yawCycle") or []) != [0, 1, -1, 4, -4]:
        problems.append("ENV-INVALID %s: tick yawCycle=%r (need [0,1,-1,4,-4])" % (m["treatment"], stats.get("yawCycle")))
    if stats.get("xrMode") is not None and stats.get("xrMode") != "xr":
        problems.append("ENV-INVALID %s: xrMode=%r (need xr)" % (m["treatment"], stats.get("xrMode")))
    if stats.get("pairedDraws") is not None and not stats.get("pairedDraws"):
        problems.append("ENV-INVALID %s: pairedDraws=%r (need >0 physical Quest)" % (m["treatment"], stats.get("pairedDraws")))
    if stats.get("closed") is not None and stats.get("closed") is not True:
        problems.append("ENV-INVALID %s: archived closed=%r (need true)" % (m["treatment"], stats.get("closed")))
    if stats.get("restoreRc") is not None and stats.get("restoreRc") != 0:
        problems.append("ENV-INVALID %s: archived restoreRc=%r (need 0)" % (m["treatment"], stats.get("restoreRc")))
    return problems


def timing_ok(m):
    problems = []
    if m["ageP95"] is None or m["ageP95"] > AGE_P95_MAX_MS:
        problems.append("TIMING %s: ageP95=%r (need <=%.0f)" % (m["treatment"], m["ageP95"], AGE_P95_MAX_MS))
    if m["writeP95"] is None or m["writeP95"] > WRITE_P95_MAX_MS:
        problems.append("TIMING %s: writeP95=%r (need <=%.0f)" % (m["treatment"], m["writeP95"], WRITE_P95_MAX_MS))
    return problems


def pair_delta(a, b):
    return {
        "dFresh": b["fresh"] - a["fresh"],
        "dAdmit": b["admit"] - a["admit"],
        "dXr": b["xr"] - a["xr"],
        "dropRateA": a["dropRate"],
        "dropRateB": b["dropRate"],
    }


def screen_decision(a, b, stats_a, stats_b):
    d = pair_delta(a, b)
    reasons = []
    ok = True
    for p in timing_ok(b):
        ok = False
        reasons.append("NO-GAIN %s" % p)
    if not b["fresh"] >= FRESH_ABSOLUTE_MIN:
        ok = False
        reasons.append("NO-GAIN %s: fresh=%.3f (need >=%.1f absolute gate)" % (b["treatment"], b["fresh"], FRESH_ABSOLUTE_MIN))
    if not d["dFresh"] > FRESH_MIN:
        ok = False
        reasons.append("NO-GAIN dFresh=%.3f (need >+%.1f)" % (d["dFresh"], FRESH_MIN))
    if not d["dAdmit"] > 0:
        ok = False
        reasons.append("NO-GAIN dAdmit=%.3f (need source recovery >0)" % d["dAdmit"])
    # Warm steady drops preferred over cumulative startup when tick deltas exist.
    sa, sb = stats_a.get("steady"), stats_b.get("steady")
    if sa is not None and sb is not None:
        if not sb["drops"] <= sa["drops"]:
            ok = False
            reasons.append("NO-GAIN steadyDrops B=%d vs A=%d over ~%.1fs (need B<=A; warm steady, not startup)" % (
                sb["drops"], sa["drops"], sb["spanMs"] / 1000.0))
        if not sb["bp"] <= sa["bp"]:
            ok = False
            reasons.append("NO-GAIN steadyBackpressure B=%d vs A=%d (need B<=A)" % (sb["bp"], sa["bp"]))
    elif a["dropRate"] is None or b["dropRate"] is None or not b["dropRate"] <= a["dropRate"]:
        ok = False
        reasons.append("NO-GAIN dropRate B=%.5f vs A=%.5f (need B<=A)" % (b["dropRate"] or -1, a["dropRate"] or -1))
    la, lb = stats_a.get("laterP95"), stats_b.get("laterP95")
    if la is None or lb is None:
        ok = False
        reasons.append("NO-GAIN encoded later-eye p95 unavailable A=%r B=%r (need both)" % (la, lb))
    elif not lb <= la + REGRESS_MAX_MS:
        ok = False
        reasons.append("NO-GAIN encoded later-eye p95 B=%.2f vs A=%.2f (need B<=A+%.0f)" % (lb, la, REGRESS_MAX_MS))
    aa, ab = a["ageP95"], b["ageP95"]
    if aa is None or ab is None or not ab <= aa + REGRESS_MAX_MS:
        ok = False
        reasons.append("NO-GAIN Quest ready age B=%r vs A=%r (need B<=A+%.0f)" % (ab, aa, REGRESS_MAX_MS))
    decision = "PROMOTE" if ok else "HOLD"
    cls = "SELECT" if ok else "NO_GAIN"
    if ok:
        reasons.append("SELECT: screen passes; confirm reverse-order pair, then ABBA gate")
    else:
        reasons.append("NO-GAIN: screen fails; stop as plateau, do not confirm")
    return {"decision": decision, "class": cls, "delta": d, "reasons": reasons,
            "armA": a, "armB": b,
            "steadyA": sa, "steadyB": sb, "laterP95A": la, "laterP95B": lb}


def screen_decision_with_rows(row_a, row_b, a, b, stats_a, stats_b):
    d = pair_delta(a, b)
    env = env_checks(row_a, a, stats_a, 2) + env_checks(row_b, b, stats_b, 3)
    if env:
        return {"decision": "HOLD", "class": "ENV_INVALID", "delta": d,
                "reasons": env + ["screen env-invalid: rerun, not hardware proof; do not confirm"],
                "armA": a, "armB": b}
    return screen_decision(a, b, stats_a, stats_b)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--screen", help="jsonl with exactly 2 score rows (A then B in run order)")
    ap.add_argument("--abba", help="jsonl with 4 score rows (screen pair + reverse pair)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--qp", default=str(GATE_QP_DEFAULT))
    args = ap.parse_args()
    qp = str(Path(args.qp).resolve()) if not Path(args.qp).is_absolute() else args.qp
    # Resolve default relative QP from this file's location.
    if args.qp == str(GATE_QP_DEFAULT):
        qp = str(Path(GATE_QP_DEFAULT).resolve())
    src = args.screen or args.abba
    rows = [json.loads(l) for l in open(src).read().splitlines() if l.strip()]

    def pick(rows, want):
        # want 'A' = depth2 arm, 'B' = depth3 arm; treatment names embed depth-N.
        for r in rows:
            t = str(r.get("treatment") or "")
            if ("depth-2" in t or "depth2" in t) and want == "A":
                return r
            if ("depth-3" in t or "depth3" in t) and want == "B":
                return r
        raise SystemExit("cannot identify %s arm from treatments: %s" % (want, [r.get("treatment") for r in rows]))

    def stats_for(row):
        return load_archive_stats(qp, row)

    if args.screen:
        if len(rows) != 2:
            raise SystemExit("screen needs exactly 2 rows, got %d" % len(rows))
        ra, rb = pick(rows, "A"), pick(rows, "B")
        a, b = arm_metrics(ra), arm_metrics(rb)
        sa, sb = stats_for(ra), stats_for(rb)
        order = "AB" if rows.index(ra) < rows.index(rb) else "BA"
        out = screen_decision_with_rows(ra, rb, a, b, sa, sb)
        out["screenOrder"] = order
    else:
        if len(rows) != 4:
            raise SystemExit("abba needs exactly 4 rows, got %d" % len(rows))
        first_pair, second_pair = rows[:2], rows[2:]
        ra1, rb1 = pick(first_pair, "A"), pick(first_pair, "B")
        ra2, rb2 = pick(second_pair, "A"), pick(second_pair, "B")
        a1, b1 = arm_metrics(ra1), arm_metrics(rb1)
        a2, b2 = arm_metrics(ra2), arm_metrics(rb2)
        r1 = screen_decision_with_rows(ra1, rb1, a1, b1, stats_for(ra1), stats_for(rb1))
        r2 = screen_decision_with_rows(ra2, rb2, a2, b2, stats_for(ra2), stats_for(rb2))
        mean_fresh = (r1["delta"]["dFresh"] + r2["delta"]["dFresh"]) / 2
        mean_admit = (r1["delta"]["dAdmit"] + r2["delta"]["dAdmit"]) / 2
        reasons = ["order1 " + r1["decision"] + "/" + r1["class"] + ": " + "; ".join(r1["reasons"]),
                   "order2 " + r2["decision"] + "/" + r2["class"] + ": " + "; ".join(r2["reasons"]),
                   "mean dFresh=%.3f mean dAdmit=%.3f" % (mean_fresh, mean_admit)]
        if mean_fresh > FRESH_MIN and mean_admit >= 0 and r1["decision"] == "PROMOTE" and r2["decision"] == "PROMOTE":
            decision = "ADOPT"
            cls = "SELECT"
            reasons.append("SELECT: both orders promote: adopt encodeDepth=3 as exact30 default")
        else:
            decision = "PLATEAU"
            if r1["class"] == "ENV_INVALID" or r2["class"] == "ENV_INVALID":
                cls = "ENV_INVALID"
                reasons.append("ENV-INVALID: at least one order env-invalid: rerun, not hardware proof; stop, do not adopt")
            else:
                cls = "NO_GAIN"
                reasons.append("NO-GAIN: the throughput change did not clear +0.5 fresh pairs/s in both orders")
        out = {"decision": decision, "class": cls, "meanDFresh": mean_fresh, "meanDAdmit": mean_admit,
               "order1": r1, "order2": r2, "reasons": reasons}
    with open(args.out, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print(json.dumps({"decision": out["decision"], "class": out.get("class"), "reasons": out["reasons"]}, indent=1))


if __name__ == "__main__":
    main()
