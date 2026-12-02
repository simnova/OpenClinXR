#!/usr/bin/env python3
"""Hitch-localization scorer for ward ladder rungs (stdlib only).

Reads one rung dir: result.json, producer.jsonl, browser-source.jsonl.
Finds fresh-draw gaps > --gap-ms on the Quest drawTimes series and, for
each gap, joins on exact (epoch, poseSeq):
  - nearby drawn receipts (Quest clock),
  - XR RAF callbacks overlapping the gap (Quest clock, same page collect),
  - gateway admit/submit/render-pose rows + submit-clock gaps (gateway clock),
  - sender aggregate ticks bracketing the gap by latestPoseSeq (sender clock).

Clocks are NEVER equated. Durations are reported per-clock with units.
Classification is rule-based (see CLASSIFY_RULES in proof output).

Usage:
  python3 hitch-localize.py RUNG_DIR [--warmup-sec 5] [--teardown-sec 5]
      [--gap-ms 35] [--out proof.json]

Exit 0 always on successful scoring (gaps are findings, not failures).
Exit 2 on bad input. Never touches devices; pure scorer.
"""

import bisect
import json
import statistics
import sys
from pathlib import Path

TOOL = "hitch-localize.py v1"
CLASSIFY_RULES = (
    "1:not-stable(steady-window-edge)->COLLECTION_UNCERTAIN;"
    "2:xr-gap-overlaps(raf-interval>gapMs-overlapping-gap)->XR_CALLBACK_GAP;"
    "3:gateway-missing-rows-or-consecutive-submit-gap>gapMs->INGRESS_GAP;"
    "4:else->UNEXPLAINED_HOLD"
)

# Tick fields copied to proof (counters only; no URLs/tokens/paths).
TICK_KEEP = (
    "tMs", "epoch", "offerSeq", "latestPoseSeq", "encodedSeq", "lastAdmittedL",
    "lastAdmittedR", "rendered", "encodeCalls", "callbacksL", "callbacksR",
    "polls", "pollEmpty", "pollErrors", "idleTicks", "droppedPreAdmission",
    "droppedMismatch", "backpressureSkips", "pendingOverflows", "offeredPairs",
    "admittedPairs", "postOk", "post409", "postErrors", "recoveries",
    "queueL", "queueR", "postInFlight", "lastError",
)


def intervals(ts):
    return [b - a for a, b in zip(ts, ts[1:])]


def stats(ts, lo=None, hi=None):
    """Interval stats on one same-clock series, optionally windowed."""
    if ts is None or len(ts) < 10:
        return None
    w = [t for t in ts if (lo is None or t >= lo) and (hi is None or t <= hi)]
    if len(w) < 10:
        return None
    d = intervals(w)
    if any(x < 0 for x in d):
        return {"n": len(w), "nonMonotonic": True}
    s = sorted(d)
    n = len(s)
    med = statistics.median(s)
    span = w[-1] - w[0]
    return {
        "n": len(w),
        "spanMs": round(span, 3),
        "p50Ms": round(s[min(n - 1, int(0.50 * n))], 3),
        "p95Ms": round(s[min(n - 1, int(0.95 * n))], 3),
        "p99Ms": round(s[min(n - 1, int(0.99 * n))], 3),
        "maxMs": round(s[-1], 3),
        "hz": round((len(w) - 1) * 1000.0 / span, 3) if span > 0 else 0.0,
        "medianMs": round(med, 3),
    }


def load_producer(path):
    """Index gateway rows by exact (epoch, seq). No regex; JSON only."""
    submits, poses, offers, nets, admits = {}, {}, {}, {}, {}
    malformed, skipped = 0, 0
    seen = set()
    for line in path.read_text().splitlines():
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            malformed += 1
            continue
        if not isinstance(row, dict):
            skipped += 1
            continue
        ev = row.get("ev")
        if ev in ("submit", "render-pose", "encoded-offer", "network-result"):
            ep, sq = row.get("epoch"), row.get("pose_seq")
            if not isinstance(ep, int) or not isinstance(sq, int):
                skipped += 1
                continue
            key = (ev, ep, sq)
            if key in seen:
                raise ValueError("duplicate gateway row %r" % (key,))
            seen.add(key)
            {"submit": submits, "render-pose": poses,
             "encoded-offer": offers, "network-result": nets}[ev][(ep, sq)] = row
        elif ev == "admit":
            ep, sq = row.get("epoch"), row.get("seq")
            if not isinstance(ep, int) or not isinstance(sq, int):
                skipped += 1
                continue
            key = ("admit", ep, sq)
            if key in seen:
                raise ValueError("duplicate gateway row %r" % (key,))
            seen.add(key)
            admits[(ep, sq)] = row
    return {
        "submit": submits, "render-pose": poses, "encoded-offer": offers,
        "network-result": nets, "admit": admits,
        "malformedLines": malformed, "skippedRows": skipped,
    }


def load_ticks(path):
    ticks = []
    malformed = 0
    for line in path.read_text().splitlines():
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            malformed += 1
            continue
        if isinstance(row, dict) and row.get("ev") == "tick":
            ticks.append({k: row.get(k) for k in TICK_KEEP})
    ticks.sort(key=lambda t: (t.get("tMs") is None, t.get("tMs")))
    return ticks, malformed


def slim_receipt(r):
    if r is None:
        return None
    return {"seq": r.get("seq"), "epoch": r.get("epoch"),
            "xrFrame": r.get("xrFrame"), "tMs": r.get("tMs"),
            "outcome": r.get("outcome")}


def span_submit_gaps(submits, pk, nk):
    """Consecutive gateway submit-clock gaps across the drawn span.

    Same-epoch: every submit in [pk, nk]. Epoch change: tail of pk epoch
    from pk upward + head of nk epoch up to nk. Returns (maxGapMs,
    missingSubmitSeqs, flankerKeys). Poses outside observed submit bounds
    are not enumerated (see unattestable notes).
    """
    seqs = sorted(submits)
    if pk[0] == nk[0]:
        span = [(e, s) for (e, s) in seqs
                if e == pk[0] and pk[1] <= s <= nk[1]]
        missing = [s for s in range(pk[1] + 1, nk[1])
                   if (pk[0], s) not in submits]
    else:
        tail = [(e, s) for (e, s) in seqs
                if e == pk[0] and s >= pk[1]]
        head = [(e, s) for (e, s) in seqs
                if e == nk[0] and s <= nk[1]]
        span = tail + head
        missing = []
    gaps = []
    for a, b in zip(span, span[1:]):
        ma = submits[a].get("mono_us")
        mb = submits[b].get("mono_us")
        if isinstance(ma, (int, float)) and isinstance(mb, (int, float)) \
                and mb >= ma:
            gaps.append(((mb - ma) / 1000.0, [list(a), list(b)]))
    if gaps:
        best = max(gaps, key=lambda g: g[0])
        return round(best[0], 3), missing, best[1]
    return None, missing, None

def bracket_ticks(ticks, prev_seq, next_seq):
    """Bracket by latest valid headset pose sampled by the sender tick."""
    before = [t for t in ticks if isinstance(t.get("latestPoseSeq"), int)
              and 0 < t["latestPoseSeq"] <= prev_seq]
    after = [t for t in ticks if isinstance(t.get("latestPoseSeq"), int)
             and t["latestPoseSeq"] >= next_seq]
    return (before[-1] if before else None, after[0] if after else None)


def main():
    args = sys.argv[1:]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    rung = Path(args[0])
    warmup = teardown = 5.0
    gap_ms = 35.0
    out = None
    i = 1
    while i < len(args):
        if args[i] == "--warmup-sec":
            warmup = float(args[i + 1]); i += 2
        elif args[i] == "--teardown-sec":
            teardown = float(args[i + 1]); i += 2
        elif args[i] == "--gap-ms":
            gap_ms = float(args[i + 1]); i += 2
        elif args[i] == "--out":
            out = Path(args[i + 1]); i += 2
        else:
            print("unknown arg %r" % args[i], file=sys.stderr)
            return 2

    res = json.loads((rung / "result.json").read_text())
    ts = res.get("timingSeries") or {}
    raf = ts.get("rafTimes")
    draws = ts.get("drawTimes")
    if not (isinstance(raf, list) and len(raf) > 10
            and isinstance(draws, list) and len(draws) > 10):
        print("missing timingSeries rafTimes/drawTimes", file=sys.stderr)
        return 2
    live = res.get("liveDetails") or {}
    receipts = [r for r in (live.get("receipts") or [])
                if isinstance(r, dict)]
    drawn = [r for r in receipts
             if r.get("outcome") == "drawn"
             and isinstance(r.get("tMs"), (int, float))
             and isinstance(r.get("seq"), int)
             and isinstance(r.get("epoch"), int)]
    drawn.sort(key=lambda r: r["tMs"])
    if len(drawn) < 10:
        print("too few drawn receipts", file=sys.stderr)
        return 2

    gw = load_producer(rung / "producer.jsonl")
    ticks, tick_malformed = load_ticks(rung / "browser-source.jsonl")
    submits = gw["submit"]

    # Quest steady window from XR RAF bounds (same page clock as draws).
    steady_lo = raf[0] + warmup * 1000.0
    steady_hi = raf[-1] - teardown * 1000.0

    proof = {
        "tool": TOOL,
        "classifyRules": CLASSIFY_RULES,
        "rung": rung.name,
        "params": {"warmupSec": warmup, "teardownSec": teardown,
                   "gapMs": gap_ms},
        "clocks": {
            "questRaf": "result.json timingSeries.rafTimes, ms, Quest page "
                        "(window.__q72, single-page CDP collect)",
            "questFresh": "result.json timingSeries.drawTimes, ms, Quest "
                          "page (same collect as rafTimes)",
            "questReceipt": "liveDetails.receipts[].tMs, ms, Quest page "
                            "(__q72livePose; same page as timingSeries)",
            "gatewaySubmit": "producer.jsonl submit.mono_us, us, gateway "
                             "host (NOT equated to Quest clock)",
            "poseSampleEcho": "producer.jsonl render-pose.sample_ms echoes the Quest pose sample;"
                              " not used for gateway host clock alignment",
            "senderTick": "browser-source.jsonl tick.tMs, ms, sender page "
                          "(NOT equated to any other clock)",
        },
        "windows": {
            "questRaw": {"t0": raf[0], "t1": raf[-1]},
            "questSteady": {"t0": steady_lo, "t1": steady_hi},
        },
        "series": {
            "xrRaf": {"raw": stats(raf),
                      "steady": stats(raf, steady_lo, steady_hi)},
            "freshDraw": {"raw": stats(draws),
                          "steady": stats(draws, steady_lo, steady_hi)},
            "receiptTms": {
                "raw": stats(sorted(r["tMs"] for r in drawn)),
                "steady": stats(sorted(r["tMs"] for r in drawn),
                                steady_lo, steady_hi)},
        },
        "gatewayRows": {k: len(v) for k, v in gw.items()
                        if isinstance(v, dict)},
        "gatewayMalformed": gw["malformedLines"],
        "gatewaySkipped": gw["skippedRows"],
        "senderTicks": len(ticks),
        "senderMalformed": tick_malformed,
    }

    # Fresh gaps on the Quest draw series.
    gaps = []
    for idx in range(len(draws) - 1):
        dur = draws[idx + 1] - draws[idx]
        if dur <= gap_ms:
            continue
        start, end = draws[idx], draws[idx + 1]
        stable = start >= steady_lo and end <= steady_hi

        # The draw timestamp is sampled at entry; successful receipts are
        # emitted after the GL draws. Match their unique enclosing interval.
        rt = [r["tMs"] for r in drawn]
        def completion_receipt(draw_index):
            start_ms = draws[draw_index]
            next_ms = draws[draw_index + 1] if draw_index + 1 < len(draws) else start_ms + 50
            lo = bisect.bisect_left(rt, start_ms)
            hi = bisect.bisect_left(rt, next_ms)
            return drawn[lo] if hi - lo == 1 else None

        prev_r = completion_receipt(idx)
        nxt_r = completion_receipt(idx + 1)

        # XR callbacks overlapping the gap (Quest RAF clock).
        rin = [t for t in raf if start <= t <= end]
        ov = [b - a for a, b in zip(raf, raf[1:])
              if a < end and b > start]
        xr_max_overlap = round(max(ov), 3) if ov else 0.0
        xr_miss = any(x > gap_ms for x in ov)

        # Held XR frames: frames between flanking drawn receipts.
        held = None
        if prev_r is not None and nxt_r is not None:
            held = (nxt_r.get("xrFrame", 0) or 0) - \
                (prev_r.get("xrFrame", 0) or 0) - 1

        # Gateway join on exact (epoch, seq) flanking the gap.
        gw_info = {"prevKey": None, "nextKey": None,
                   "missingSubmitSeqs": [], "missingSubmitCount": 0,
                   "maxConsecutiveSubmitGapMs": None,
                   "maxConsecutiveSubmitGapKeys": None,
                   "submitGapClock": "gatewaySubmit",
                   "laterMs": {}, "netMs": {}, "admitPresent": {}}
        unatt = []
        if prev_r is not None and nxt_r is not None:
            pk = (prev_r["epoch"], prev_r["seq"])
            nk = (nxt_r["epoch"], nxt_r["seq"])
            gw_info["prevKey"] = list(pk)
            gw_info["nextKey"] = list(nk)
            maxg, missing, maxkeys = span_submit_gaps(submits, pk, nk)
            if maxg is not None:
                gw_info["maxConsecutiveSubmitGapMs"] = maxg
                gw_info["maxConsecutiveSubmitGapKeys"] = maxkeys
            else:
                unatt.append("no consecutive gateway submits span the "
                             "gap; gateway gap duration unattestable")
            gw_info["missingSubmitCount"] = len(missing)
            gw_info["missingSubmitSeqs"] = missing[:50]
            if pk[0] != nk[0]:
                unatt.append("epoch change across gap; poses beyond "
                             "observed gateway submit bounds are "
                             "unattestable")
            for key in (pk, nk):
                off = gw["encoded-offer"].get(key, {})
                net = gw["network-result"].get(key, {})
                if isinstance(off.get("later_ms"), (int, float)):
                    gw_info["laterMs"][str(list(key))] = off["later_ms"]
                if isinstance(net.get("ms"), (int, float)):
                    gw_info["netMs"][str(list(key))] = round(net["ms"], 3)
                gw_info["admitPresent"][str(list(key))] = key in gw["admit"]
        else:
            unatt.append("gap at receipt-coverage edge; flanking receipts "
                         "unavailable (collection-uncertain)")

        # Sender aggregate bracket by latestPoseSeq (sender clock; seq-matched).
        sender = {"lo": None, "hi": None, "deltas": None,
                  "note": "matched by latestPoseSeq; intervals are aggregate ticks"}
        if prev_r is not None and nxt_r is not None:
            lo_t, hi_t = bracket_ticks(ticks, prev_r["seq"], nxt_r["seq"])
            sender["lo"] = lo_t
            sender["hi"] = hi_t
            if lo_t is not None and hi_t is not None and lo_t is not hi_t:
                d = {}
                for f in ("rendered", "encodeCalls", "polls", "pollEmpty",
                          "droppedPreAdmission", "droppedMismatch",
                          "backpressureSkips", "pendingOverflows",
                          "offeredPairs", "admittedPairs", "postOk",
                          "postErrors", "queueL", "queueR"):
                    a, b = lo_t.get(f), hi_t.get(f)
                    if isinstance(a, (int, float)) and \
                            isinstance(b, (int, float)):
                        d[f] = b - a
                d["epochChange"] = (lo_t.get("epoch"), hi_t.get("epoch"))
                d["lastErrorHi"] = hi_t.get("lastError")
                sender["deltas"] = d
            elif lo_t is hi_t and lo_t is not None:
                unatt.append("single sender tick covers gap span; "
                             "in-gap sender dynamics unattestable at 1 Hz")
            if hi_t is None:
                unatt.append("gap extends past sender tick coverage; "
                             "sender state after gap unattestable")

        # Reproducible classification.
        if not stable:
            cls = "COLLECTION_UNCERTAIN"
            unatt.append("gap touches warmup/teardown edge; stop/collect "
                         "effects cannot be separated from source/XR cause")
        elif xr_miss:
            cls = "XR_CALLBACK_GAP"
            unatt.append("Quest CPU attribution unattested: no CPU time "
                         "series in evidence")
        elif (gw_info["missingSubmitCount"] > 0 or
                (gw_info["maxConsecutiveSubmitGapMs"] is not None
                 and gw_info["maxConsecutiveSubmitGapMs"] > gap_ms)):
            cls = "INGRESS_GAP"
        else:
            cls = "UNEXPLAINED_HOLD"
            unatt.append("XR continuous and gateway rows present; hold "
                         "cause unattestable from this evidence")

        gaps.append({
            "questClock": "questFresh",
            "startMs": round(start, 3),
            "endMs": round(end, 3),
            "durationMs": round(dur, 3),
            "stableWindow": stable,
            "prevReceipt": slim_receipt(prev_r),
            "nextReceipt": slim_receipt(nxt_r),
            "heldXrFrames": held,
            "xrCallbacksInGap": len(rin),
            "xrMaxOverlapMs": xr_max_overlap,
            "xrGapOverlaps": xr_miss,
            "xrClock": "questRaf",
            "gateway": gw_info,
            "sender": sender,
            "classification": cls,
            "unattestable": unatt,
        })

    gaps.sort(key=lambda g: g["durationMs"], reverse=True)
    proof["freshGapsOverThrMs"] = gaps
    proof["freshGapCount"] = len(gaps)
    stable_gaps = [g for g in gaps if g["stableWindow"]]
    proof["largestStableGap"] = stable_gaps[0] if stable_gaps else None
    proof["unattestableGlobal"] = [
        "cross-clock ordering (Quest vs gateway vs sender) is unattested; "
        "only exact (epoch, poseSeq) joins are used",
        "Quest CPU attribution is unattested: evidence contains no CPU "
        "time series on any host",
        "receipt tMs/drawTimes/rafTimes treated as one Quest page clock "
        "per single-page CDP collect (ward-60612-cdp.mjs); if the page "
        "used mixed clocks, same-clock comparisons weaken accordingly",
        "sender state is sampled once per second; the bracket cannot resolve "
        "events within its interval",
    ]

    text = json.dumps(proof, indent=2)
    if out:
        out.write_text(text + "\n")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
