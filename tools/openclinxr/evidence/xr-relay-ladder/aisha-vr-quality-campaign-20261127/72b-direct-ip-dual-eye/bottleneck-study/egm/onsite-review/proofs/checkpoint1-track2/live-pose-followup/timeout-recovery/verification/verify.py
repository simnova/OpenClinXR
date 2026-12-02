#!/usr/bin/env python3
"""Offline timeout-recovery receipt verifier (one-shot stereo timeout replay).

Usage: verify.py <rung-dir> [<rung-dir> ...]
  Each rung dir holds producer.jsonl, browser-source.jsonl, result.json.

For each arm prints one JSON object per line to stdout; exit 0 iff every
arm PASSES, else 1 (lines still printed, failures named).

Gateway-clock checks (producer mono_us) and Quest-clock checks (receipt
tMs / decode sample_ms) are kept on separate clocks; no cross-clock delta
is ever computed. Only derived numbers are emitted (no URLs, tokens, or
raw log text).
"""
import json
import sys
from pathlib import Path

PHASES = (0.0, 1.0, -1.0, 4.0, -4.0)
REASONS_OK = {"both-eyes-drawn-same-fresh-epoch-poseSeq"}


def load_jsonl(path):
    return [json.loads(l) for l in path.read_text().splitlines() if l.strip()]


def fail(arm, name, detail=""):
    return {"arm": arm, "verdict": "FAIL", "failure": name, "detail": detail}


def check_decode_ring_both_eyes(frames_rows, width, seq):
    """Both eye rows for seq share one sample_ms and both submitted."""
    eyes = {}
    for i in range(0, len(frames_rows), width):
        r = frames_rows[i:i + width]
        if r[0] == seq:
            eyes[r[7]] = r
    if set(eyes) != {0, 1}:
        return None, f"eyes-present={sorted(eyes)}"
    r0, r1 = eyes[0], eyes[1]
    if r0[1] != r1[1]:
        return None, f"sample-mismatch {r0[1]} vs {r1[1]}"
    if not r0[4] or not r1[4]:
        return None, "unsubmitted-eye"
    return {"sample_ms": r0[1], "submitted_ms": r0[4]}, ""


def verify_rung(rung):
    arm = rung.name if rung.name.startswith("rung") else rung.name
    arm = str(rung.parent.parent.name) + "/" + str(rung.parent.name) \
        if rung.name.startswith("rung") else str(rung)
    prod_p, bro_p, res_p = rung / "producer.jsonl", rung / "browser-source.jsonl", rung / "result.json"
    for p, tag in ((prod_p, "missing-producer.jsonl"), (bro_p, "missing-browser-source.jsonl"),
                   (res_p, "missing-result.json-no-quest-witness")):
        if not p.is_file():
            return fail(arm, tag, str(p))
    try:
        prod, bro = load_jsonl(prod_p), load_jsonl(bro_p)
        doc = json.loads(res_p.read_text())
    except (ValueError, OSError) as e:
        return fail(arm, "unparseable-input", str(e)[:200])

    prod_by_ev = {}
    for r in prod:
        prod_by_ev.setdefault(r.get("ev"), []).append(r)
    ticks = [b for b in bro if b.get("ev") == "tick"]
    if not ticks:
        return fail(arm, "no-browser-ticks", "")
    writes = prod_by_ev.get("network-result", [])
    last_success = max((r["pose_seq"] for r in writes if r.get("ok")), default=0)
    teardown_poses = {
        r["pose_seq"] for r in writes
        if not r.get("ok") and "no live viewer" in r.get("detail", "")
        and r["pose_seq"] > last_success
    }
    teardown_suffixes = {f"gateway-409 seq={seq}" for seq in teardown_poses}
    media_ticks = [t for t in ticks if not any(
        (t.get("lastError") or "").endswith(suffix) for suffix in teardown_suffixes
    )]
    if not media_ticks:
        return fail(arm, "no-browser-ticks-before-teardown", "")
    last = media_ticks[-1]
    warm_keys = sorted({k for t in ticks for k in t if k.startswith("warm")})
    ld = doc.get("liveDetails") or {}
    receipts = ld.get("receipts")
    if not isinstance(receipts, list) or not receipts:
        return fail(arm, "no-quest-receipts", "")

    # --- code identity: stock diagnostic vs warm witnesses
    is_warm = bool(warm_keys) or int(last.get("warmRekeys") or 0) > 0
    warm_rekeys = int(last.get("warmRekeys") or 0)
    warm_fallbacks = int(last.get("warmFallbacks") or 0)

    # --- fault contract: one-shot or explicit clean control
    offers = prod_by_ev.get("fault-offer", [])
    returns = prod_by_ev.get("fault-return", [])
    if not offers and not returns:
        control = True
    elif len(offers) == 1 and len(returns) == 1 and \
            offers[0].get("pose_seq") == returns[0].get("pose_seq"):
        control = False
    else:
        return fail(arm, "fault-not-one-shot",
                    f"offers={len(offers)} returns={len(returns)}")
    net = {(r.get("pose_seq"), r.get("epoch")): r
           for r in prod_by_ev.get("network-result", [])}
    stale_409 = [r for r in prod_by_ev.get("network-result", [])
                 if not r.get("ok") and r.get("detail", "").startswith("wt72b: stale")]

    if control:
        if stale_409:
            return fail(arm, "control-not-clean-stale-409", json.dumps(stale_409[0])[:200])
        if int(last.get("post409") or 0) != 0 or int(last.get("recoveries") or 0) != 0:
            return fail(arm, "control-not-clean-browser-409",
                        f"post409={last.get('post409')} recoveries={last.get('recoveries')}")
        if is_warm:
            return fail(arm, "control-unexpected-warm-code", ",".join(warm_keys))
        out = {"arm": arm, "verdict": "PASS", "class": "clean-control",
               "clocks": "gateway=mono_us producer; quest=receipt-tMs/decode-sample_ms (separate, never mixed)",
               "code_identity": {"stock": True, "warm_keys": []},
               "fault": None,
               "browser_final": {"epoch": last.get("epoch"), "post409": last.get("post409"),
                                 "recoveries": last.get("recoveries"),
                                 "pendingOverflows": last.get("pendingOverflows")}}
    else:
        fo, fr = offers[0], returns[0]
        fseq, fepoch = fo["pose_seq"], fo["epoch"]
        fret = fr["mono_us"]
        if fr.get("epoch") != fepoch or fr.get("pose_seq") != fseq:
            return fail(arm, "fault-offer-return-mismatch", "")
        if len(stale_409) != 1 or stale_409[0].get("pose_seq") != fseq:
            return fail(arm, "fault-no-single-stale-409",
                        f"stale409={len(stale_409)}")
        if int(last.get("post409") or 0) < 1 or int(last.get("recoveries") or 0) < 1:
            return fail(arm, "fault-no-browser-409-recovery",
                        f"post409={last.get('post409')} recoveries={last.get('recoveries')}")
        # strictly-later gateway pose-serve witness after fault return
        later_serve = [r for r in prod_by_ev.get("pose-serve", []) if r["mono_us"] > fret]
        if not later_serve:
            return fail(arm, "no-pose-serve-after-fault-return", "")
        first_serve = min(later_serve, key=lambda r: r["mono_us"])
        if not first_serve.get("recover"):
            return fail(arm, "post-fault-pose-serve-not-recover", json.dumps(first_serve)[:200])
        # first complete two-eye successful key, matching fresh epoch+pose,
        # strictly after fault return; early/no-match surrogates rejected
        cands = [r for r in prod_by_ev.get("encoded-offer", [])
                 if r["mono_us"] > fret and r.get("keyL") and r.get("keyR")]
        recovery, skipped_surrogates = None, 0
        for c in sorted(cands, key=lambda r: r["mono_us"]):
            nr = net.get((c["pose_seq"], c["epoch"]))
            if c["pose_seq"] <= fseq or c.get("epoch") == fepoch or not (nr and nr.get("ok")):
                skipped_surrogates += 1
                continue
            recovery = (c, nr)
            break
        if recovery is None:
            return fail(arm, "no-matching-recovery-key",
                        f"key-candidates-after-return={len(cands)}")
        co, oknr = recovery
        rseq, repoch = co["pose_seq"], co["epoch"]
        if not any(r["pose_seq"] == rseq and r["mono_us"] <= co["mono_us"] for r in later_serve):
            return fail(arm, "recovery-pose-not-served-after-return", "")
        to_offer_ms = (co["mono_us"] - fret) / 1000.0
        # success instant on gateway clock = offer mono + service ms
        to_success_ms = to_offer_ms + float(oknr.get("ms", 0) or 0)
        # Quest witnesses: exact matched drawn receipt + both-eye decode ring
        rec = next((x for x in receipts
                    if x.get("seq") == rseq and x.get("epoch") == repoch), None)
        if rec is None or rec.get("outcome") != "drawn" or rec.get("reason") not in REASONS_OK:
            return fail(arm, "recovery-not-drawn-matched",
                        json.dumps(rec)[:200] if rec else f"no-receipt seq={rseq} epoch={repoch}")
        trace = doc.get("decodeTrace") or {}
        frames = (trace.get("frames") or {})
        ring, why = check_decode_ring_both_eyes(frames.get("rows", []), frames.get("width", 8), rseq)
        if ring is None:
            return fail(arm, "recovery-no-two-eye-decode-ring", why)
        recovery_poses = [r for r in prod_by_ev.get("render-pose", [])
                          if (r["pose_seq"], r["epoch"]) == (rseq, repoch)]
        if len(recovery_poses) != 1 or recovery_poses[0]["sample_ms"] != ring["sample_ms"]:
            return fail(arm, "recovery-capture-sample-mismatch", "")
        # timeout-bracketing Quest fresh gap (Quest clock only)
        drawn = sorted([x for x in receipts if x.get("outcome") == "drawn"], key=lambda x: x["tMs"])
        pre = [x for x in drawn if x["seq"] < fseq]
        post = [x for x in drawn if x["seq"] > fseq]
        if not pre or not post:
            return fail(arm, "quest-gap-unbracketed", "")
        gap_ms = post[0]["tMs"] - pre[-1]["tMs"]
        # code-identity class: stock vs warm-success vs warm-fallback
        if not is_warm:
            cls = "stock-recovery"
            if warm_rekeys or warm_fallbacks:
                return fail(arm, "stock-with-warm-counters", "")
            if last.get("epoch") != fepoch + 1:
                return fail(arm, "stock-epoch-not-one-bump",
                            f"fault_epoch={fepoch} final={last.get('epoch')} "
                            f"pendingOverflows={last.get('pendingOverflows')} "
                            f"recoveries={last.get('recoveries')}")
        else:
            if warm_rekeys < 1:
                return fail(arm, "warm-without-warmrekey", "")
            if warm_fallbacks >= 1 or int(last.get("epoch") or 0) > fepoch + 1:
                cls = "warm-fallback"  # retained failed warm screen: labeled fallback, not treatment
            else:
                cls = "warm-success"
        out = {"arm": arm, "verdict": "PASS", "class": cls,
               "clocks": "gateway=mono_us producer; quest=receipt-tMs/decode-sample_ms (separate, never mixed)",
               "code_identity": {"stock": not is_warm, "warm_keys": warm_keys,
                                 "warmRekeys": warm_rekeys, "warmFallbacks": warm_fallbacks,
                                 "browser_epoch_final": last.get("epoch")},
               "fault": {"seq": fseq, "epoch": fepoch,
                         "hold_ms": fo.get("hold_ms"), "return_ms": fr.get("ms"),
                         "teardown_409s_ignored": len(ticks) - len(media_ticks)},
               "recovery": {"seq": rseq, "epoch": repoch,
                            "gateway_return_to_offer_ms": round(to_offer_ms, 3),
                            "gateway_return_to_success_ms": round(to_success_ms, 3),
                            "key_encode_later_ms": co.get("later_ms"),
                            "skipped_poses": rseq - fseq,
                            "surrogates_rejected": skipped_surrogates,
                            "pose_serve_after_return_ms": round((first_serve["mono_us"] - fret) / 1000.0, 3),
                            "quest_draw_tMs": rec["tMs"],
                            "quest_bracket_gap_ms": round(gap_ms, 3),
                            "decode_sample_ms": ring["sample_ms"],
                            "decode_submitted_ms": ring["submitted_ms"]},
               "browser_final": {"epoch": last.get("epoch"), "post409": last.get("post409"),
                                 "recoveries": last.get("recoveries"),
                                 "pendingOverflows": last.get("pendingOverflows")}}

    # --- shared Quest bar: five yaw phases drawn, zero coverage rejects
    yaw_of = {}
    for r in prod_by_ev.get("submit", []):
        yaw_of[(r.get("epoch"), r.get("pose_seq"))] = r.get("yaw_deg")
    drawn_cov = {}
    for x in receipts:
        if x.get("outcome") != "drawn":
            continue
        y = yaw_of.get((x.get("epoch"), x.get("seq")))
        if y is None:
            return fail(arm, "receipt-without-submit-yaw",
                        f"seq={x.get('seq')} epoch={x.get('epoch')}")
        hit = [p for p in PHASES if abs(y - p) < 1e-9]
        if not hit:
            return fail(arm, "receipt-off-phase", f"yaw={y!r}")
        drawn_cov[hit[0]] = drawn_cov.get(hit[0], 0) + 1
    missing = [p for p in PHASES if p not in drawn_cov]
    if missing:
        return fail(arm, "phase-coverage-incomplete", f"missing={missing}")
    for k in ("rejects", "rejectCoverage", "rejectZero"):
        if int(ld.get(k) or 0) != 0:
            return fail(arm, "nonzero-rejects", f"{k}={ld.get(k)}")
    out["quest_coverage"] = {"phases_drawn": {str(k): drawn_cov[k] for k in PHASES},
                             "rejects": 0, "receiptN": len(receipts)}
    return out


def main(argv):
    if len(argv) < 2:
        print("usage: verify.py <rung-dir> [...]", file=sys.stderr)
        return 2
    results = [verify_rung(Path(a)) for a in argv[1:]]
    for r in results:
        print(json.dumps(r, separators=(",", ":")))
    return 0 if all(r["verdict"] == "PASS" for r in results) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
