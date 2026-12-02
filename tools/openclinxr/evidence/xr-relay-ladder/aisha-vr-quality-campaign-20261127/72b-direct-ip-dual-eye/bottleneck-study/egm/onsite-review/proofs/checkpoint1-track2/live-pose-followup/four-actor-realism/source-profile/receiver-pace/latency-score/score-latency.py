#!/usr/bin/env python3
"""Latency scorer: SAME-Quest-page clock paired pose sample -> later-eye AU
complete receipt -> later-eye decode -> paired submit.

Reads ONE fixed 32s rung result.json (as written by ward-60612-cdp.mjs via
run-ward-ladder.py with Q72_WARD_TRACE_DECODE=1):
  decodeTrace.frames  : FixedRing width 8, rows flat float list.
                        [seq,sampleMs,recvMs,decodedMs,submitMs,auLen,key,eye]
  decodeTrace.submits : FixedSubmitRing width 6, rows flat float list.
                        [poseSeq,epoch,sampleMs,recvMs,decodeMs,submitMs]
  liveDetails.receipts: [{seq,epoch,outcome,...}] parity join on (epoch,seq).
  timingSeries.rafTimes: Quest page clock bounds for the warmup+teardown
                        steady window (5s each, same convention as the
                        sibling hitch-localize scorer).
  finalHook.metrics   : provenance / optical no-claim passthrough.

A pair counts ONLY if: exactly 2 rows, distinct eyes {0,1}, same seq,
exact same sampleMs, per-row chronology sample<=recv<=decoded<=submit
(submit!=0), both rows share one paired submitMs, finite numbers,
auLen>0, key/eye in range, no duplicate rows for the seq, submit-ring
entry present with matching epoch/sample/submit, receipt present with
matching epoch and outcome drawn, and paired submitMs inside the steady
window. Anything else is a drop with a counted reason.

Deliberate no-trace mode (decodeTrace/frames/submits absent) is reported
as unattestable, never fabricated.

Clocks: every timestamp differenced here (sampleMs, recvMs, decodedMs,
submitMs) is a Quest-page performance.now() value from the single viewer
page (see SAME_CLOCK_PROOF.txt). Gateway mono_us, sender ticks, and the
Q72T RTT ping series are NEVER differenced against Quest timestamps.

No display/optical latency is claimed. Optical p95 is passed through as
"not claimed".

Stdlib only. CPU only. No GPU/ADB/browser/board/git access.
"""
import json
import math
import sys
from pathlib import Path

TOOL = "score-latency.py v1"
WARMUP_SEC = 5.0
TEARDOWN_SEC = 5.0
BAR_DECODE_P95_MS = 32.0   # plan bar on sample -> later-eye decode p95
BAR_RECEIPT_P95_MS = 20.0  # plan bar on sample -> later-eye (complete) receipt p95
FRAME_WIDTH = 8
SUBMIT_WIDTH = 6


def pct(sorted_vals, p):
    n = len(sorted_vals)
    if n == 0:
        return None
    i = int(p * n)
    if i >= n:
        i = n - 1
    return sorted_vals[i]


def stats(vals):
    if not vals:
        return {"n": 0, "p50": None, "p95": None, "p99": None, "max": None}
    s = sorted(vals)
    return {
        "n": len(s),
        "p50": round(pct(s, 0.50), 3),
        "p95": round(pct(s, 0.95), 3),
        "p99": round(pct(s, 0.99), 3),
        "max": round(s[-1], 3),
    }


def is_finite(x):
    return isinstance(x, (int, float)) and math.isfinite(x)


def redact_origin(origin):
    # Keep only scheme+host for provenance; drop paths/queries/tokens.
    if not isinstance(origin, str):
        return None
    s = origin.strip()
    if s.startswith("http://127.0.0.1:60612"):
        return "http://127.0.0.1:60612"
    # Unknown origin: report presence only, never the raw string.
    return "present-redacted"


def parse_flags(url):
    # Return sorted query KEY names only (no values, no tokens, no raw URL).
    if not isinstance(url, str) or "?" not in url:
        return []
    q = url.split("?", 1)[1]
    keys = []
    for part in q.split("&"):
        k = part.split("=", 1)[0].strip()
        if k and k not in keys:
            keys.append(k)
    return sorted(keys)


def score_rung(rung_dir):
    rung = Path(rung_dir)
    res = json.loads((rung / "result.json").read_text())
    dt = res.get("decodeTrace")
    if not isinstance(dt, dict) or not isinstance(dt.get("frames"), dict) \
            or not isinstance(dt.get("submits"), dict):
        return {
            "tool": TOOL, "rung": rung.name, "attestable": False,
            "reason": "NO_TRACE_MODE",
            "note": "deliberate no-trace collect: decodeTrace frames/submits "
                    "absent (Q72_WARD_TRACE_DECODE!=1); latency unattestable, "
                    "not zero.",
        }
    fr = dt["frames"]
    sr = dt["submits"]
    shape_errors = []
    if fr.get("width") != FRAME_WIDTH:
        shape_errors.append("frames-width=%r" % (fr.get("width"),))
    if sr.get("width") != SUBMIT_WIDTH:
        shape_errors.append("submits-width=%r" % (sr.get("width"),))
    if shape_errors:
        return {
            "tool": TOOL, "rung": rung.name, "attestable": False,
            "reason": "SHAPE_MISMATCH", "detail": ";".join(shape_errors),
        }
    frows = fr.get("rows") or []
    srows = sr.get("rows") or []
    fn = fr.get("n", 0)
    sn = sr.get("n", 0)
    if len(frows) != fn * FRAME_WIDTH or len(srows) != sn * SUBMIT_WIDTH:
        return {
            "tool": TOOL, "rung": rung.name, "attestable": False,
            "reason": "SHAPE_MISMATCH",
            "detail": "row-length vs n mismatch",
        }

    live = res.get("liveDetails") or {}
    fh = res.get("finalHook") or {}
    metrics = dt.get("metrics") or {}
    ts = res.get("timingSeries") or {}
    raf = ts.get("rafTimes") or []

    # Provenance gate (actual cap / actual path, fixed 32s roots).
    prov_errors = []
    if res.get("dwellSec") != 32:
        prov_errors.append("dwellSec=%r" % (res.get("dwellSec"),))
    if "actual" not in str(res.get("delivery", "")):
        prov_errors.append("delivery-not-actual")
    if not str(res.get("origin", "")).startswith("http://127.0.0.1:60612"):
        prov_errors.append("origin-not-loopback-60612")
    init_cap = live.get("initialCap") or {}
    if not isinstance(init_cap.get("poseSeq"), (int, float)) or init_cap.get("poseSeq", 0) < 1:
        prov_errors.append("initialCap-missing")
    if not live.get("proof"):
        prov_errors.append("livePoseProof-missing")
    rc_cap = live.get("receiptCap")
    rc_n = live.get("receiptN")
    if not (isinstance(rc_cap, (int, float)) and isinstance(rc_n, (int, float)) and rc_n <= rc_cap):
        prov_errors.append("receipt-cap-overflow")
    if not raf or len(raf) < 10:
        prov_errors.append("rafTimes-missing")
    if prov_errors:
        return {
            "tool": TOOL, "rung": rung.name, "attestable": False,
            "reason": "PROVENANCE_FAIL", "detail": ";".join(prov_errors),
        }
    steady_lo = raf[0] + WARMUP_SEC * 1000.0
    steady_hi = raf[-1] - TEARDOWN_SEC * 1000.0

    # Index frames ring by seq.
    per = {}
    for i in range(fn):
        b = i * FRAME_WIDTH
        seq = frows[b]
        try:
            seq_i = int(seq)
        except Exception:
            continue
        per.setdefault(seq_i, []).append(tuple(frows[b:b + FRAME_WIDTH]))

    # Index submit ring by seq (first entry wins; duplicates counted).
    sub_map = {}
    sub_dup = 0
    for i in range(sn):
        b = i * SUBMIT_WIDTH
        try:
            sq = int(srows[b])
        except Exception:
            continue
        if sq in sub_map:
            sub_dup += 1
            continue
        sub_map[sq] = tuple(srows[b:b + SUBMIT_WIDTH])

    # Index receipts by (epoch, seq).
    receipts = live.get("receipts") or []
    rec_map = {}
    for r in receipts:
        try:
            rec_map[(int(r.get("epoch")), int(r.get("seq")))] = r
        except Exception:
            continue

    drops = {
        "rowCount": 0, "eyeDup": 0, "sampleMismatch": 0, "chronology": 0,
        "unsubmitted": 0, "capField": 0, "submitJoin": 0, "receiptJoin": 0,
        "steadyExclude": 0, "submitRingDup": sub_dup,
    }
    lat_recv, lat_dec, lat_sub = [], [], []
    wall_recv_dec, wall_dec_sub, eye_gap = [], [], []
    counted_seqs = []

    for seq, rows in per.items():
        if len(rows) != 2:
            drops["rowCount"] += 1
            continue
        (q0, s0, r0, d0, m0, a0, k0, e0) = rows[0]
        (q1, s1, r1, d1, m1, a1, k1, e1) = rows[1]
        vals = [s0, r0, d0, m0, a0, k0, e0, s1, r1, d1, m1, a1, k1, e1]
        if not all(is_finite(v) for v in vals):
            drops["capField"] += 1
            continue
        if not ({int(e0), int(e1)} == {0, 1}):
            drops["eyeDup"] += 1
            continue
        if s0 != s1:
            drops["sampleMismatch"] += 1
            continue
        if m0 == 0 or m1 == 0 or m0 != m1:
            # Unsubmitted or split submit: a drop, not a latency.
            drops["unsubmitted"] += 1
            continue
        if not (s0 <= r0 <= d0 <= m0 and s1 <= r1 <= d1 <= m1):
            drops["chronology"] += 1
            continue
        if not (a0 > 0 and a1 > 0 and k0 in (0, 1) and k1 in (0, 1) and seq >= 1):
            drops["capField"] += 1
            continue
        sm = m0
        if not (steady_lo <= sm <= steady_hi):
            drops["steadyExclude"] += 1
            continue
        se = sub_map.get(seq)
        if se is None:
            drops["submitJoin"] += 1
            continue
        (_sq, epoch_s, ss, rs, ds, ms) = se
        if not (is_finite(epoch_s) and is_finite(ss) and is_finite(ms)):
            drops["submitJoin"] += 1
            continue
        if ss != s0 or ms != sm:
            drops["submitJoin"] += 1
            continue
        rec = rec_map.get((int(epoch_s), seq))
        if rec is None or rec.get("outcome") != "drawn" or int(rec.get("epoch")) != int(epoch_s):
            drops["receiptJoin"] += 1
            continue
        lr = max(r0, r1)
        ld = max(d0, d1)
        lat_recv.append(lr - s0)
        lat_dec.append(ld - s0)
        lat_sub.append(sm - s0)
        wall_recv_dec.append(ld - lr)
        wall_dec_sub.append(sm - ld)
        eye_gap.append(abs(r0 - r1))
        counted_seqs.append(seq)

    attempted = len(per)
    n = len(counted_seqs)
    drop_total = attempted - n

    r_stat = stats(lat_recv)
    d_stat = stats(lat_dec)
    s_stat = stats(lat_sub)

    bar_decode = (d_stat["p95"] is not None and d_stat["p95"] <= BAR_DECODE_P95_MS)
    bar_receipt = (r_stat["p95"] is not None and r_stat["p95"] <= BAR_RECEIPT_P95_MS)

    ready = res.get("ready") or {}
    out = {
        "tool": TOOL,
        "rung": rung.name,
        "batch": res.get("batch"),
        "arm": res.get("id"),
        "attestable": True,
        "provenance": {
            "origin": redact_origin(res.get("origin")),
            "delivery": str(res.get("delivery", ""))[:80],
            "dwellSec": res.get("dwellSec"),
            "initialCapSeq": init_cap.get("poseSeq"),
            "initialCapEpoch": init_cap.get("epoch"),
            "receiptCap": rc_cap,
            "receiptN": rc_n,
            "livePoseProof": True,
            "urlFlags": parse_flags(ready.get("url")),
        },
        "steadyWindow": {
            "warmupSec": WARMUP_SEC, "teardownSec": TEARDOWN_SEC,
            "loMs": round(steady_lo, 3), "hiMs": round(steady_hi, 3),
            "basis": "timingSeries.rafTimes Quest page clock",
        },
        "shape": {"framesWidth": FRAME_WIDTH, "framesN": fn,
                  "submitsWidth": SUBMIT_WIDTH, "submitsN": sn,
                  "widthVerified": True},
        "attemptedPairs": attempted,
        "n": n,
        "drops": drop_total,
        "dropReasons": drops,
        "receiptMs": r_stat,   # sample -> later-eye complete receipt
        "decodeMs": d_stat,    # sample -> later-eye decode
        "submitMs": s_stat,    # sample -> paired submit
        "walls": {
            "recvToDecodeMs": stats(wall_recv_dec),
            "decodeToSubmitMs": stats(wall_dec_sub),
            "eyeRecvGapMs": stats(eye_gap),
        },
        "bars": {
            "decodeP95MsBar": BAR_DECODE_P95_MS,
            "decodeP95Pass": bar_decode,
            "receiptP95MsBar": BAR_RECEIPT_P95_MS,
            "receiptP95Pass": bar_receipt,
        },
        "sameClock": "quest-page-performance-now-only",
        "optical": {"claimed": False,
                    "note": "no display/optical latency claimed; "
                            "capture-to-receiver only"},
        "rttPing": {"note": "Q72T nonce ping (metrics.rttP95Ms) is a separate "
                            "transport probe; not differenced against the "
                            "sample path",
                    "rttP95Ms": (metrics.get("rttP95Ms"))},
    }
    return out


def score_batch(batch_dir, out_dir):
    batch = Path(batch_dir)
    rungs = sorted([p for p in batch.iterdir() if p.is_dir()])
    rows = []
    for rd in rungs:
        if not (rd / "result.json").is_file():
            continue
        try:
            rows.append(score_rung(rd))
        except Exception as e:
            rows.append({"tool": TOOL, "rung": rd.name,
                         "attestable": False, "reason": "SCORER_THROW",
                         "detail": str(e)[:200]})
    # Relative evidence index by paired-submit p95 (lower is better).
    att = [r for r in rows if r.get("attestable") and r.get("submitMs", {}).get("p95") is not None]
    att.sort(key=lambda r: r["submitMs"]["p95"])
    best = att[0]["submitMs"]["p95"] if att else None
    for rank, r in enumerate(att, 1):
        r["rankBySubmitP95"] = rank
        r["evidenceIndex"] = round(best / r["submitMs"]["p95"], 4) if best else None
    for r in rows:
        if "rankBySubmitP95" not in r:
            r["rankBySubmitP95"] = None
            r["evidenceIndex"] = None
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    for r in rows:
        p = out_dir / ("%s-latency.json" % r["rung"])
        p.write_text(json.dumps(r, indent=1, sort_keys=True) + "\n")
        paths.append(str(p))
    return rows, paths


def selftest():
    """Targeted synthetic shape/failure proof. Small output only."""
    import tempfile
    checks = []

    def mkres(frames_rows, fn, submits_rows, sn, receipts, raf):
        return {
            "batch": "synth", "id": "synth", "dwellSec": 32,
            "delivery": "actual HTTP loopback via owned bootstrap ADB reverse",
            "origin": "http://127.0.0.1:60612",
            "ready": {"url": "http://127.0.0.1:60612/index.html?paceAttr=1"},
            "decodeTrace": {
                "frames": {"width": 8, "n": fn, "rows": frames_rows},
                "submits": {"width": 6, "n": sn, "rows": submits_rows},
                "metrics": {"rttP95Ms": 14.0},
            },
            "liveDetails": {
                "proof": True, "receiptCap": 8000, "receiptN": len(receipts),
                "initialCap": {"poseSeq": 5, "epoch": 1}, "receipts": receipts,
            },
            "timingSeries": {"rafTimes": raf},
        }

    raf = [float(t) for t in range(0, 32000, 11)]
    # Good pair: seq 7 both eyes, submit 9050.0 inside steady window
    # (raf 0..31999 -> steady 5000..26999).
    fr = [7, 9000.0, 9010.0, 9020.0, 9050.0, 1000, 0, 1,
          7, 9000.0, 9011.0, 9021.0, 9050.0, 1001, 0, 0]
    sr = [7, 1, 9000.0, 9010.0, 9050.0, 9050.0]
    rc = [{"seq": 7, "epoch": 1, "outcome": "drawn"}]
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "rung-090"
        p.mkdir()
        (p / "result.json").write_text(json.dumps(mkres(fr, 2, sr, 1, rc, raf)))
        r = score_rung(p)
        checks.append(("good-pair-n1", r.get("n") == 1 and r.get("attestable") is True))
        checks.append(("good-recv10", r["receiptMs"]["p50"] == 11.0))
        # Sample mismatch.
        fr2 = list(fr)
        fr2[9] = 9001.0
        (p / "result.json").write_text(json.dumps(mkres(fr2, 2, sr, 1, rc, raf)))
        r2 = score_rung(p)
        checks.append(("sample-mismatch-drop", r2.get("n") == 0
                       and r2["dropReasons"]["sampleMismatch"] == 1))
        # Chronology violation.
        fr3 = list(fr)
        fr3[2] = 8999.0
        (p / "result.json").write_text(json.dumps(mkres(fr3, 2, sr, 1, rc, raf)))
        r3 = score_rung(p)
        checks.append(("chronology-drop", r3.get("n") == 0
                       and r3["dropReasons"]["chronology"] == 1))
        # Duplicate eye.
        fr4 = list(fr)
        fr4[15] = 1
        (p / "result.json").write_text(json.dumps(mkres(fr4, 2, sr, 1, rc, raf)))
        r4 = score_rung(p)
        checks.append(("dup-eye-drop", r4.get("n") == 0
                       and r4["dropReasons"]["eyeDup"] == 1))
        # Missing submit join.
        (p / "result.json").write_text(json.dumps(mkres(fr, 2, [], 0, rc, raf)))
        r5 = score_rung(p)
        checks.append(("submit-join-drop", r5.get("n") == 0
                       and r5["dropReasons"]["submitJoin"] == 1))
        # Width mismatch.
        bad = mkres(fr, 2, sr, 1, rc, raf)
        bad["decodeTrace"]["frames"]["width"] = 7
        (p / "result.json").write_text(json.dumps(bad))
        r6 = score_rung(p)
        checks.append(("width-fail", r6.get("attestable") is False
                       and r6.get("reason") == "SHAPE_MISMATCH"))
        # No-trace mode.
        bad2 = mkres(fr, 2, sr, 1, rc, raf)
        del bad2["decodeTrace"]
        (p / "result.json").write_text(json.dumps(bad2))
        r7 = score_rung(p)
        checks.append(("no-trace-unattestable", r7.get("attestable") is False
                       and r7.get("reason") == "NO_TRACE_MODE"))
    for name, ok in checks:
        print(("PASS " if ok else "FAIL ") + name)
    return 0 if all(ok for _, ok in checks) else 1


def main(argv):
    if len(argv) == 2 and argv[1] == "--selftest":
        return selftest()
    if len(argv) == 4 and argv[1] == "--batch" :
        rows, paths = score_batch(argv[2], argv[3])
        print(json.dumps({"arms": len(rows),
                          "attestable": sum(1 for r in rows if r.get("attestable")),
                          "files": paths}, indent=1))
        return 0
    if len(argv) == 3 and argv[1] == "--rung":
        print(json.dumps(score_rung(argv[2]), indent=1, sort_keys=True))
        return 0
    if len(argv) >= 4 and argv[1] == "--arms":
        out_dir = Path(argv[2])
        out_dir.mkdir(parents=True, exist_ok=True)
        rows = []
        for rd in argv[3:]:
            try:
                r = score_rung(rd)
            except Exception as e:
                r = {"tool": TOOL, "rung": Path(rd).name,
                     "attestable": False, "reason": "SCORER_THROW",
                     "detail": str(e)[:200]}
            # The six fixed roots all end in rung-090; disambiguate by the
            # harness arm dir (.../runs/<arm>/runs/ward-ladder-*/rung-090).
            try:
                arm_dir = Path(rd).parents[2].name
            except Exception:
                arm_dir = Path(rd).name
            r["armDir"] = arm_dir
            rows.append(r)
        att = [r for r in rows if r.get("attestable") and r.get("submitMs", {}).get("p95") is not None]
        att.sort(key=lambda r: r["submitMs"]["p95"])
        best = att[0]["submitMs"]["p95"] if att else None
        for rank, r in enumerate(att, 1):
            r["rankBySubmitP95"] = rank
            r["evidenceIndex"] = round(best / r["submitMs"]["p95"], 4) if best else None
        for r in rows:
            if "rankBySubmitP95" not in r:
                r["rankBySubmitP95"] = None
                r["evidenceIndex"] = None
        paths = []
        for r in rows:
            p = out_dir / ("%s-latency.json" % r.get("armDir", r["rung"]))
            p.write_text(json.dumps(r, indent=1, sort_keys=True) + "\n")
            paths.append(str(p))
        print(json.dumps({"arms": len(rows),
                          "attestable": sum(1 for r in rows if r.get("attestable")),
                          "files": paths}, indent=1))
        return 0
    print("usage: score-latency.py (--rung RUNG | --batch BATCH OUTDIR | --arms OUTDIR RUNG... | --selftest)",
          file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
