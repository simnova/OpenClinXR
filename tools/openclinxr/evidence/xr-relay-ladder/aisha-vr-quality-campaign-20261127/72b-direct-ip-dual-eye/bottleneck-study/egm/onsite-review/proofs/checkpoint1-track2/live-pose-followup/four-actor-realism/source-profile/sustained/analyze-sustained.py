#!/usr/bin/env python3
"""analyze-sustained.py — offline scorer for one sustained 120 s rung.

Reads <batch>/rung-090/{result.json,producer.jsonl} (or the rung dir
directly) produced by run-sustained.sh via run-ward-ladder.py and writes a
compact sustained summary. No devices; no secrets emitted.

Checks (fail-closed list in `reasons`):
  - fixed widths: rate 90, bitrate 12, dwell ~120 s, exact30 receiver flags
    present in the result URL/config, receiptCap == 16384 (opt-in cap patch)
    with receiptN < cap (no truncation),
  - actual time series present and untruncated: timingSeries rafTimes /
    drawTimes lists exist, lengths < 16000 (16k SUBMIT_CAP not hit), span
    covers the dwell,
  - decode trace disabled-or-bounded: result must either carry no
    decodeTrace key (normal) or a bounded one; truncation or missing
    timing while a trace is present fails,
  - four equal fresh-rate windows after 5 s warmup from drawn receipt tMs,
    worst fresh gap after warmup, five-phase coverage {0,1,-1,4,-4} with
    >=1 drawn each (yaw from producer submit rows), encoded pairs + byte
    sizes from producer encoded-offer rows,
  - run-record robustness: ~1 Hz CDP attempts and per-second ticks only
    (flags unbounded global logging after warmup).

Validity: physical-quest off-head diagnostic only. No promotion, worn,
thermal, or clinical conclusions from off-head data.

Usage:
  python3 analyze-sustained.py <batch-dir-or-rung090> [--warmup 5] [--out summary.json]
Prints JSON to stdout; exit 0 iff pass (exit 1 otherwise, JSON still printed).
"""
import json
import statistics
import sys
from pathlib import Path

YAW_PHASES = (0.0, 1.0, -1.0, 4.0, -4.0)
SUBMIT_CAP = 16000


def q(a, p):
    s = sorted(a)
    return s[min(len(s) - 1, int(p * (len(s) - 1)))] if s else None


def window_hz(times, lo, hi):
    w = [t for t in times if lo <= t <= hi]
    if len(w) < 2:
        return 0.0, len(w)
    return (len(w) - 1) * 1000.0 / (w[-1] - w[0]), len(w)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    warmup = 5.0
    out = None
    for i, a in enumerate(sys.argv[1:]):
        if a == "--warmup" and i + 2 <= len(sys.argv[1:]):
            warmup = float(sys.argv[1:][i + 1])
        if a == "--out" and i + 2 <= len(sys.argv[1:]):
            out = Path(sys.argv[1:][i + 1])
    if not args:
        print(json.dumps({"pass": False, "reasons": ["no input dir"]}))
        return 1
    inp = Path(args[0])
    rung = inp if inp.name.startswith("rung-") else next(iter(sorted(inp.glob("rung-*"))), None)
    if rung is None or not (rung / "result.json").is_file():
        print(json.dumps({"pass": False, "reasons": [f"no rung result under {inp}"]}))
        return 1
    reasons = []
    res = json.loads((rung / "result.json").read_text())
    live = res.get("liveDetails") or {}
    receipts = live.get("receipts") or []
    cap = live.get("receiptCap")
    cfg = res.get("config") or {}
    dwell = float(res.get("dwellSec") or cfg.get("dwellSec") or 120.0)

    # Fixed-width guards (exact source-profile widths; dwell ~120).
    if res.get("rungHz") != 90:
        reasons.append(f"rungHz={res.get('rungHz')!r} want 90")
    if cfg.get("bitrateMbps") != 12:
        reasons.append(f"bitrate={cfg.get('bitrateMbps')!r} want 12")
    if abs(dwell - 120.0) > 1.0:
        reasons.append(f"dwell={dwell!r} want 120")
    url = (res.get("ready") or {}).get("url", "") if isinstance(res.get("ready"), dict) else ""
    for flag in ("rxQueue3=1", "rxAge30=1", "rxMatch=1", "fastSubmitIndex=1"):
        if flag not in url:
            reasons.append(f"receiver exact30 flag missing: {flag}")
    if cap != 16384:
        reasons.append(f"receiptCap={cap!r} want 16384 (sustained opt-in patch)")
    if cap is not None and len(receipts) >= cap:
        reasons.append(f"receipt-truncated: receiptN={len(receipts)} >= cap={cap}")

    # Actual caps + FPS time series.
    ts = res.get("timingSeries") or {}
    raf, draws = ts.get("rafTimes"), ts.get("drawTimes")
    timing = {}
    if not (isinstance(raf, list) and isinstance(draws, list)):
        reasons.append("missing-timing-series")
    else:
        for name, series in (("xrRaf", raf), ("freshDraws", draws)):
            if len(series) >= SUBMIT_CAP:
                reasons.append(f"{name}-truncated at 16k cap (len={len(series)})")
            if len(series) >= 2:
                span = series[-1] - series[0]
                timing[name] = dict(n=len(series), spanMs=round(span, 1),
                                    hz=round((len(series) - 1) * 1000.0 / span, 3) if span > 0 else 0.0)
                if span < (dwell - 10) * 1000:
                    reasons.append(f"{name}-short-span {round(span/1000,1)}s < dwell-10")
            else:
                reasons.append(f"{name}-too-short")
    # Decode trace disabled-or-bounded.
    dt = res.get("decodeTrace")
    dt_mode = "absent" if dt is None else "present"
    if dt is not None:
        try:
            n = len(dt.get("frames", []) or []) + len(dt.get("submits", []) or [])
        except Exception:
            n = -1
        timing["decodeTraceRows"] = n
        if len(receipts) >= (cap or 16384) or not (isinstance(raf, list) and isinstance(draws, list)):
            reasons.append("decode-trace present with lost coverage (truncated/missing series)")

    # Fresh-rate windows after warmup (drawn receipts, tMs clock).
    drawn_t = sorted(r["tMs"] for r in receipts
                     if r.get("outcome") == "drawn" and isinstance(r.get("tMs"), (int, float)))
    fresh = {}
    worst_gap = None
    if len(drawn_t) >= 10:
        t0 = drawn_t[0] + warmup * 1000.0
        steady = [t for t in drawn_t if t >= t0]
        if len(steady) >= 10:
            gaps = [b - a for a, b in zip(steady, steady[1:])]
            worst_gap = max(gaps) if gaps else None
            span = steady[-1] - steady[0]
            fresh["overallHz"] = round((len(steady) - 1) * 1000.0 / span, 3) if span > 0 else 0.0
            fresh["n"] = len(steady)
            fresh["worstGapMs"] = round(worst_gap, 3) if worst_gap is not None else None
            qlen = span / 4.0
            wins = []
            for k in range(4):
                lo, hi = steady[0] + k * qlen, steady[0] + (k + 1) * qlen
                hz, n = window_hz(steady, lo, hi)
                wins.append(dict(window=k, hz=round(hz, 3), n=n,
                                 loMs=round(lo, 1), hiMs=round(hi, 1)))
            fresh["windows4"] = wins
        else:
            reasons.append("short-window-after-warmup")
    else:
        reasons.append("too-few-drawn-receipts")

    # Five-phase coverage via producer submit yaw_deg join.
    phase_drawn = {str(p): 0 for p in YAW_PHASES}
    phase_attempted = {str(p): 0 for p in YAW_PHASES}
    encoded = {}
    try:
        yaw_of = {}
        n_submit = n_pose = 0
        bytes_l, bytes_r = [], []
        for line in (rung / "producer.jsonl").read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except Exception:
                continue
            ev = row.get("ev")
            if ev == "submit":
                n_submit += 1
                try:
                    yaw_of[(row["epoch"], row["pose_seq"])] = float(row["yaw_deg"])
                except (KeyError, TypeError, ValueError):
                    pass
            elif ev == "render-pose":
                n_pose += 1
            elif ev == "encoded-offer":
                if isinstance(row.get("bytesL"), (int, float)):
                    bytes_l.append(row["bytesL"])
                if isinstance(row.get("bytesR"), (int, float)):
                    bytes_r.append(row["bytesR"])
        for rc in receipts:
            key = (rc.get("epoch"), rc.get("seq"))
            y = yaw_of.get(key)
            for phase in YAW_PHASES:
                if y is not None and abs(y - phase) < 1e-9:
                    phase_attempted[str(phase)] += 1
                    if rc.get("outcome") == "drawn":
                        phase_drawn[str(phase)] += 1
        for phase in YAW_PHASES:
            if phase_drawn[str(phase)] < 1:
                reasons.append(f"phase-{phase}-nothing-drawn")
        encoded = dict(submits=n_submit, renderPoses=n_pose,
                       encodedPairs=max(len(bytes_l), len(bytes_r)),
                       bytesL=dict(n=len(bytes_l), p50=q(bytes_l, 0.5),
                                   total=int(sum(bytes_l))) if bytes_l else {},
                       bytesR=dict(n=len(bytes_r), p50=q(bytes_r, 0.5),
                                   total=int(sum(bytes_r))) if bytes_r else {})
    except FileNotFoundError:
        reasons.append("producer.jsonl missing")
    except Exception as e:
        reasons.append(f"producer-join: {e}")

    # Run-record robustness: ~1 Hz polls/ticks only (no unbounded logging).
    attempts = res.get("attempts") or []
    if attempts and len(attempts) > dwell + 90:
        reasons.append(f"attempts-unbounded: {len(attempts)} polls for {dwell}s dwell")
    if res.get("decodeTrace") is None and ("decodeTrace" in res):
        pass
    summary = dict(
        scope="four-actor-realism/source-profile/sustained",
        validity="physical-quest-off-head diagnostic only; no promotion/worn/thermal conclusions",
        rung=rung.name, batch=rung.parent.name, dwellSec=dwell,
        receiptN=len(receipts), receiptCap=cap,
        drawnN=len(drawn_t), decodeTraceMode=dt_mode,
        timing=timing, freshSteady5sWarmup=fresh,
        phaseDrawn=phase_drawn, phaseAttempted=phase_attempted,
        encoded=encoded, attemptsN=len(attempts),
        reasons=reasons,
    )
    summary["pass"] = not reasons
    text = json.dumps(summary, indent=2)
    if out is not None:
        out.write_text(text + "\n")
    print(text)
    return 0 if summary["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
