#!/usr/bin/env python3
"""Track 1 observer-off loopback ABBA + one GC diagnostic (harness only).

Scope: Mac loopback wire-only, observer-off, non-qualifying diagnostic per
CHECKPOINT-1-DISPOSITION.md Track 1. Reuses the historical mac-abba runner
(run-abba.py) via import and the offline scorer (compare_controls.py);
this file owns nothing outside its own --out block plus one unique
ephemeral same-dir local-wire wrapper (removed in finally). It never edits
the historical harness, never commits, never touches the board, Chrome/ADB
directly (existing launchers do, under run-hardware.py GO_GPU lock).

Treatment model: Q72_SCHED_BUNDLE is forced to "0" on every arm
(observer-off). Q72_PACER_BUNDLE carries the ABBA order Off,On,On,Off
("0","1","1","0"). Inherited GC tracing is suppressed on ABBA arms;
--gc-only runs one extra Off exact-workload observation with
Q72_GC_DIAGNOSTIC=1 and GODEBUG=gctrace=1. Zero gctrace lines is reported
as instrumentation-absent unknown, never as evidence of zero GC.

Derivation (complete arms only, full identity guard via the offline
scorer: exact 5400 stereo pairs, sealed identities/bytes, nominal 60 s
span): prior SendPair return->next entry >20 ms count/max (host monotonic
ns, one clock), receipt gaps >30 ms count/max (browser clock, one clock),
schedule-referenced arrival phase relative to the first pair arrival on
the receiver clock (p05/p50/p95/max, relative-only fact), plus pairwise
write/echo non-regression deltas with no arbitrary tolerance (regression
is any matched-control delta > 0). Partial arms keep counts, first failure
class, and raw references; no percentiles are published for cutoffs.

Outcome schema: per-arm disposition + raw references; summary comparisons
on adjacent matched complete windows only. No Track 2 in this worker.

Exit: 0 if all requested arms were attempted (validity lives in JSON),
2 if stopped early or pre-verification failed. --plan is read-only.
"""
import argparse
import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path

TRACK1_PATTERN = ("off", "on", "on", "off")
PACER_ENV = {"off": "0", "on": "1"}
FORCED_SCHED = "0"
EXPECT_PAIRS = 5400
GRID_MS = 1000.0 / 90.0
WATCHDOG_S = 180
RASTER = "1792x1792"
TAG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
BLOCK_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,23}$")
GC_LINE_RE = re.compile(r"^gc \d+ @", re.M)

_HERE = Path(__file__).resolve().parent
_DEFAULT_RUN_ABBA = _HERE.parent / "mac-abba" / "harness" / "run-abba.py"


def load_runner(path):
    p = Path(path)
    if not p.is_file():
        print(f"run-track1: ERROR missing historical runner: {p}",
              file=sys.stderr)
        raise SystemExit(2)
    spec = importlib.util.spec_from_file_location("run_abba_hist", str(p))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def strip_gctrace(godebug):
    if not godebug:
        return None
    toks = [t for t in godebug.replace(";", ",").split(",")
            if t.strip() and not t.strip().startswith("gctrace=")]
    return ",".join(toks) if toks else None


def build_track1_env(run_abba, pacer_arm, gc_diag=False):
    env = run_abba.build_env("off")  # scrub + base diag env
    env["Q72_SCHED_BUNDLE"] = FORCED_SCHED  # observer-off, always
    env["Q72_PACER_BUNDLE"] = PACER_ENV[pacer_arm]
    env.pop("Q72_GC_DIAGNOSTIC", None)  # suppress inherited GC tracing
    cleaned = strip_gctrace(env.get("GODEBUG", os.environ.get("GODEBUG", "")))
    if cleaned:
        env["GODEBUG"] = cleaned
    else:
        env.pop("GODEBUG", None)
    if gc_diag:
        env["Q72_GC_DIAGNOSTIC"] = "1"
        base = env.get("GODEBUG")
        env["GODEBUG"] = f"{base},gctrace=1" if base else "gctrace=1"
    return env


def pct_at(sorted_vals, p):
    import math
    n = len(sorted_vals)
    return sorted_vals[max(0, math.ceil(n * p) - 1)]


def derive_track1_extras(sender, stop):
    """Complete-arm extras. Caller guarantees scorer-valid (exact 5400)."""
    handoff = sender["appHandoffNs"]
    rec = stop["wireOnly"]["rec"]
    by_eye = {(r[0], r[2]): r[1] for r in rec}
    seqs = range(1, EXPECT_PAIRS + 1)
    receipts = [max(by_eye[s, 0], by_eye[s, 1]) for s in seqs]
    # Host: prior SendPair return -> next entry, one monotonic clock (ns->ms).
    # Threshold on raw precision; rounding is display-only for maxMs.
    gaps_host_raw = [((handoff[i][1] - handoff[i - 1][2]) / 1e6)
                     for i in range(1, len(handoff))]
    over20 = [g for g in gaps_host_raw if g > 20.0]
    # Receiver: actual chronological gaps (sorted completion timestamps,
    # one browser clock in ms). Threshold on raw precision; rounding is
    # display-only for maxMs. Sequence-indexed schedule phase below unchanged.
    ordered = sorted(receipts)
    gaps_rx_raw = [(ordered[i] - ordered[i - 1])
                   for i in range(1, len(ordered))]
    over30 = [g for g in gaps_rx_raw if g > 30.0]
    # Schedule-referenced arrival phase, relative to first pair arrival only.
    t0 = receipts[0]
    phase = sorted(round(r - (t0 + i * GRID_MS), 3)
                   for i, r in enumerate(receipts))
    return {
        "priorReturnToNextEntryMs": {
            "countOver20": len(over20),
            "maxMs": round(max(gaps_host_raw), 3) if gaps_host_raw else None,
        },
        "receiptGapsOver30": {
            "count": len(over30),
            "maxMs": round(max(gaps_rx_raw), 3) if gaps_rx_raw else None,
        },
        "schedulePhaseRelMs": {
            "basis": "relative-to-first-pair-arrival; no absolute schedule claim",
            "p05Ms": pct_at(phase, 0.05),
            "p50Ms": pct_at(phase, 0.50),
            "p95Ms": pct_at(phase, 0.95),
            "maxMs": phase[-1],
        },
    }


def gc_evidence(stderr_path):
    try:
        text = Path(stderr_path).read_text(errors="replace")
    except OSError:
        return {"gctraceLines": None,
                "note": "stderr unreadable; GC correlation unknown"}
    n = len(GC_LINE_RE.findall(text))
    if n == 0:
        return {"gctraceLines": 0,
                "note": "instrumentation-absent-unknown: zero gctrace "
                        "lines is not evidence of zero GC"}
    return {"gctraceLines": n,
            "note": "gctrace present; correlate over20 gaps against "
                    "runtime.ReadMemStats/GC pauses offline"}


def summarize_track1(records):
    comparisons = []
    for pair in (records[:2], records[2:]):
        if len(pair) != 2 or not all(r.get("complete") for r in pair):
            continue
        off = next(r for r in pair if r["pacer_bundle"] == "off")
        on = next(r for r in pair if r["pacer_bundle"] == "on")
        mo, mn = off["metrics"] or {}, on["metrics"] or {}
        eo, en = off.get("extras") or {}, on.get("extras") or {}
        w_off = (mo.get("hostWriteService") or {}).get("p95Ms")
        w_on = (mn.get("hostWriteService") or {}).get("p95Ms")
        e_off, e_on = mo.get("browserEchoP95Ms"), mn.get("browserEchoP95Ms")
        s_off = ((eo.get("schedulePhaseRelMs") or {}).get("p95Ms"))
        s_on = ((en.get("schedulePhaseRelMs") or {}).get("p95Ms"))
        comparisons.append({
            "off": off["id"], "on": on["id"],
            "receiptP95DeltaMs": mn["receiptCadence"]["p95Ms"] - mo["receiptCadence"]["p95Ms"],
            "writeP95DeltaMs": (w_on - w_off)
            if isinstance(w_on, (int, float)) and isinstance(w_off, (int, float)) else None,
            "longReceiptGapsDelta": mn["receiptCadence"]["over30"] - mo["receiptCadence"]["over30"],
            "echoP95DeltaMs": (e_on - e_off)
            if isinstance(e_on, (int, float)) and isinstance(e_off, (int, float)) else None,
            "senderCutoffsDelta": ((on["senderCutoffs"] - off["senderCutoffs"])
                                   if isinstance(on["senderCutoffs"], int)
                                   and isinstance(off["senderCutoffs"], int) else None),
            "priorOver20Delta": ((en.get("priorReturnToNextEntryMs", {}).get("countOver20", 0))
                                 - (eo.get("priorReturnToNextEntryMs", {}).get("countOver20", 0)))
            if en and eo else None,
            "scheduleP95DeltaMs": (s_on - s_off)
            if isinstance(s_on, (int, float)) and isinstance(s_off, (int, float)) else None,
        })
    # Pairwise non-regression: any matched delta > 0 is a regression.
    regs = []
    for c in comparisons:
        for f in ("writeP95DeltaMs", "echoP95DeltaMs"):
            v = c.get(f)
            if isinstance(v, (int, float)):
                regs.append(v <= 0)
    non_reg = all(regs) if regs else None
    treat = [r for r in records if r["pacer_bundle"] == "on" and r.get("complete")]
    planned_on = [r for r in records if r["pacer_bundle"] == "on"]
    expected_on = TRACK1_PATTERN.count("on")
    bar = {
        "treatmentComplete": len(treat),
        "treatmentCutoffFree": bool(
            len(planned_on) == expected_on and len(treat) == expected_on
            and all(r.get("complete") and r.get("senderCutoffs") == 0
                    for r in planned_on)),
        "priorOver20Zero": all((r.get("extras") or {}).get("priorReturnToNextEntryMs", {}).get("countOver20") == 0
                               for r in treat) if treat else False,
        "receiptOver30Zero": all((r.get("extras") or {}).get("receiptGapsOver30", {}).get("count") == 0
                                 for r in treat) if treat else False,
        "writeEchoNonRegression": non_reg,
    }
    bar["carryToTrack2"] = bool(
        len(comparisons) >= 1 and bar["treatmentCutoffFree"]
        and bar["priorOver20Zero"] and bar["receiptOver30Zero"]
        and non_reg is not False)
    return {"comparisons": comparisons, "track1Acceptance": bar}


def plan_text(args, lane, run_hw, local_wire, comparator, binary_sha, gc_only):
    pats = ["off"] if gc_only else list(TRACK1_PATTERN)
    lines = [
        "run-track1 PLAN (read-only; no hardware, no output, no lock):",
        f"  lane={lane}  pattern={'-'.join(pats) if gc_only else '-'.join(TRACK1_PATTERN).upper()}",
        f"  binary={args.binary}  sha={binary_sha}",
        f"  manifest={args.fixture_manifest}  out={args.out}",
        "  requirements: headed Chrome (harness default), GO_GPU lock via",
        f"    run-hardware.py ({run_hw}); Mac wrapper of {local_wire}",
        "    (same-dir ephemeral, only REPLAY_BIN changed, removed after);",
        f"    offline scorer {comparator}; base send path baseline only.",
        "  child env per arm (after historical scrub + Q72_SCHED_* scrub):",
        "    OPENCLINXR_WORKER=1, Q72_DIAGNOSTIC_SEND_PATH=baseline,",
        "    Q72_DIAGNOSTIC_HANDOFF_TRACE=1, Q72_DIAGNOSTIC_RTT_READY=1,",
        "    Q72_SCHED_BUNDLE=0 (forced observer-off),",
        "    Q72_PACER_BUNDLE=0|1 per ABBA order; inherited GODEBUG",
        "    gctrace + Q72_GC_DIAGNOSTIC suppressed (gc-only arm re-arms",
        "    Q72_GC_DIAGNOSTIC=1 GODEBUG=gctrace=1).",
        "  digest gate: sha256(binary)+manifest verified once before arm 1;",
        "    binary re-hashed every arm; stop on startup/route/proof,",
        "    otherwise continue through valid cutoff partials; full-window",
        "    percentiles + track1 extras only for scorer-complete windows",
        "    (exact 5400 stereo identities, sealed bytes, ~60 s span).",
    ]
    for i, pac in enumerate(pats, 1):
        tag = f"{args.block}-{i}-{pac}"
        env = {"Q72_SCHED_BUNDLE": FORCED_SCHED,
               "Q72_PACER_BUNDLE": PACER_ENV[pac]}
        if gc_only:
            env.update({"Q72_GC_DIAGNOSTIC": "1", "GODEBUG": "gctrace=1"})
        base = Path(args.out) / f"out-{tag}"
        cmd = [sys.executable, str(run_hw), "--seconds", str(WATCHDOG_S),
               Path(lane).name, tag, "--", "node",
               f"<same-dir-block-wrapper>local-wire.track1.{args.block}.{os.getpid()}.mjs",
               "--out", str(base), "--lock-owner", tag,
               "--bench", "--diagnostic-handoff-trace"]
        lines.append(f"  arm{i} pacer={pac} {' '.join(f'{k}={v}' for k, v in env.items())}:")
        lines.append("    " + " ".join(cmd))
    return "\n".join(lines)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--lane", required=True, help="absolute lane dir (72b-direct-ip-dual-eye)")
    p.add_argument("--binary", required=True, help="absolute bench replay binary")
    p.add_argument("--binary-sha", required=True, help="64 hex sha256 or file holding it")
    p.add_argument("--fixture-manifest", required=True, help="fixture.sha256 path")
    p.add_argument("--out", required=True, help="new/empty block output dir")
    p.add_argument("--block", default="track1", help="short lowercase marker base")
    p.add_argument("--run-abba", default=str(_DEFAULT_RUN_ABBA),
                   help="historical runner path (read-only import)")
    p.add_argument("--comparator", default=None, help="offline scorer override")
    p.add_argument("--local-wire", default=None, help="Mac launcher override")
    p.add_argument("--run-hardware", default=None, help="run-hardware.py override")
    p.add_argument("--gc-only", action="store_true",
                   help="single Off exact-workload GC observation instead of ABBA")
    p.add_argument("--plan", action="store_true", help="read-only: print commands, run nothing")
    args = p.parse_args(argv)

    run_abba = load_runner(args.run_abba)
    lane = Path(args.lane)
    run_hw = Path(args.run_hardware) if args.run_hardware else lane.parent / "run-hardware.py"
    local_wire = Path(args.local_wire) if args.local_wire else lane / "bottleneck-study" / "egm" / "local-wire.mjs"
    comparator = Path(args.comparator) if args.comparator else lane / "bottleneck-study" / "egm" / "compare_controls.py"
    try:
        binary_sha = run_abba.parse_sha_arg(args.binary_sha)
    except SystemExit as e:
        return e.code
    if not BLOCK_RE.fullmatch(args.block):
        print("run-track1: ERROR --block must match [a-z0-9][a-z0-9-]{0,23}",
              file=sys.stderr)
        return 2

    if args.plan:
        print(plan_text(args, lane, run_hw, local_wire, comparator,
                        binary_sha, args.gc_only))
        return 0

    pats = ["off"] if args.gc_only else list(TRACK1_PATTERN)
    binary, manifest = Path(args.binary), Path(args.fixture_manifest)
    if not (lane.is_dir() and binary.is_file() and manifest.is_file()):
        print("run-track1: ERROR missing --lane dir, --binary file, or --fixture-manifest file",
              file=sys.stderr)
        return 2
    if not os.access(binary, os.X_OK):
        print(f"run-track1: ERROR binary not executable: {binary}", file=sys.stderr)
        return 2
    out = Path(args.out)
    if out.exists() and any(out.iterdir()):
        print(f"run-track1: ERROR --out not new/empty (refusing overwrite): {out}",
              file=sys.stderr)
        return 2
    out.mkdir(parents=True, exist_ok=True)

    if run_abba.sha256_file(binary) != binary_sha:
        print("run-track1: ERROR binary digest mismatch (sealed gate closed before arm 1)",
              file=sys.stderr)
        return 2
    fixture_entries = run_abba.parse_manifest(manifest, lane)
    for want, fpath in fixture_entries:
        if not fpath.is_file() or run_abba.sha256_file(fpath) != want:
            print(f"run-track1: ERROR fixture digest mismatch: {fpath}", file=sys.stderr)
            return 2
    fixtures_doc = [{"sha256": s, "path": str(f)} for s, f in fixture_entries]

    ledger = out / "arms.jsonl"
    records, stop = [], "exhausted"
    wrapper = None
    try:
        try:
            src = local_wire.read_text()
        except OSError:
            print(f"run-track1: ERROR missing Mac launcher: {local_wire}", file=sys.stderr)
            return 2
        new_src, n = run_abba.REPLAY_BIN_RE.subn(
            f"const REPLAY_BIN = {json.dumps(str(binary))};", src, count=1)
        if n != 1:
            print("run-track1: ERROR local-wire.mjs REPLAY_BIN line not found exactly once; refusing edit",
                  file=sys.stderr)
            return 2
        wrapper = local_wire.parent / f"local-wire.track1.{args.block}.{os.getpid()}.mjs"
        wrapper.write_text(new_src)

        for i, pacer in enumerate(pats, 1):
            tag = f"{args.block}-{i}-{pacer}"
            if not (TAG_RE.fullmatch(tag)):
                print(f"run-track1: ERROR tag violates harness marker constraints: {tag}",
                      file=sys.stderr)
                return 2
            if run_abba.sha256_file(binary) != binary_sha:
                stop = "binary-changed-mid-block"
                break
            env = build_track1_env(run_abba, pacer, gc_diag=args.gc_only)
            base = out / f"out-{tag}"
            arms_dir = base
            cmd = [sys.executable, str(run_hw), "--seconds", str(WATCHDOG_S),
                   lane.name, tag, "--", "node", str(wrapper),
                   "--out", str(arms_dir), "--lock-owner", tag,
                   "--bench", "--diagnostic-handoff-trace"]
            code = subprocess.run(env=env, cwd=lane, args=cmd).returncode

            stop_doc = run_abba.load_json(arms_dir / f"stop-{RASTER}.json")
            sender = run_abba.load_json(arms_dir / f"replay-{RASTER}.stdout.json")
            stderr_p = arms_dir / f"replay-{RASTER}.stderr.log"
            stderr_text = stderr_p.read_text(errors="replace")[-2000:] if stderr_p.is_file() else ""
            n_cut, failed_pair, stderr_completed, failed_seq, n_open, n_write, n_fail = \
                run_abba.sender_cutoffs(stderr_p)
            summ = run_abba.load_json(arms_dir / "run-summary.json")
            route = {"linkRoute": summ.get("linkRoute", stop_doc.get("linkRoute"))}
            route["mismatch"] = bool(route["linkRoute"]) and \
                route["linkRoute"] != "loopback-127.0.0.1"

            failure = run_abba.classify(code, None, route, stop_doc, sender,
                                        stderr_text, n_cut, open_hits=n_open,
                                        write_hits=n_write, total_failures=n_fail)
            metrics, reason, extras, complete = None, None, None, False
            if failure == "proof" or (not failure and sender and stop_doc):
                receipt_p = out / f"{tag}.receipt.json"
                metrics, reason = run_abba.run_comparator(
                    sys.executable, comparator, tag, arms_dir, receipt_p)
                if metrics and metrics.get("valid") is True:
                    try:
                        extras = derive_track1_extras(sender, stop_doc)
                    except (KeyError, TypeError, ValueError, IndexError):
                        extras, metrics, reason = None, None, "track1-derive-guard-failed"
                        failure = "proof"
                    else:
                        complete = True
                        failure = None
                        metrics = {k: metrics.get(k) for k in (
                            "pairs", "bytes", "receiptCadence", "browserEchoP95Ms",
                            "hostEntryCadence", "hostReturnCadence",
                            "hostEntryAgainstNominalRelease", "hostWriteService",
                            "transportCadencePass")}
                else:
                    failure, metrics = "proof", None
            elif failure is None:
                failure = "receiver"

            eff_pairs = sender.get("pairs")
            if not isinstance(eff_pairs, int) and isinstance(stderr_completed, int):
                eff_pairs = stderr_completed
            if complete:
                cut_ok = (n_cut == 0)
                pri_ok = (extras["priorReturnToNextEntryMs"]["countOver20"] == 0)
                rx_ok = (extras["receiptGapsOver30"]["count"] == 0)
                disposition = "PASS" if (cut_ok and pri_ok and rx_ok) else "FAIL"
            else:
                disposition = "FAIL" if (stop_doc or sender) else "INCONCLUSIVE"
            if args.gc_only:
                disposition = "DIAGNOSTIC_ONLY"
            record = {
                "id": tag, "index": i, "pacer_bundle": pacer,
                "Q72_SCHED_BUNDLE": FORCED_SCHED,
                "Q72_PACER_BUNDLE": PACER_ENV[pacer], "mode": "mac",
                "wrapperCode": code, "failure": failure,
                "disposition": disposition,
                "senderPairs": eff_pairs,
                "senderFirstSeq": sender.get("firstSeq"),
                "senderLastSeq": sender.get("lastSeq"),
                "senderCutoffs": n_cut, "failedPair": failed_pair,
                "failedSeq": failed_seq, "stderrCompletedPairs": stderr_completed,
                "pairOpenHits": n_open, "pairWriteHits": n_write,
                "pairFailures": n_fail,
                "receivedEyeRows": len(((stop_doc.get("wireOnly") or {}).get("rec")) or []),
                "complete": complete,
                "route": route, "metrics": metrics, "extras": extras,
                "comparatorReason": reason,
                "gcEvidence": gc_evidence(stderr_p) if args.gc_only else None,
                "binarySha256": binary_sha, "artifactsPresent": bool(stop_doc or sender),
                "arms": str(arms_dir.relative_to(out)),
                "stopArtifact": f"out-{tag}/stop-{RASTER}.json",
                "senderArtifact": f"out-{tag}/replay-{RASTER}.stdout.json",
            }
            records.append(record)
            with ledger.open("a") as f:
                f.write(json.dumps(record, separators=(",", ":")) + "\n")
                f.flush()
                os.fsync(f.fileno())
            print(json.dumps({k: record[k] for k in (
                "id", "pacer_bundle", "complete", "disposition", "failure",
                "receivedEyeRows", "senderCutoffs", "wrapperCode")}), flush=True)
            if failure in ("startup", "route", "proof"):
                stop = ("harness-or-route-failure"
                        if failure in ("startup", "route") else "proof-failure")
                break
    finally:
        if wrapper is not None:
            try:
                wrapper.unlink()
            except OSError:
                pass

    summary = {"block": args.block, "mode": "mac", "track": "track1",
               "provisionalDiagnostic": True,
               "transportQualification": "PENDING_DEDICATED_LINK",
               "lane": str(lane), "binary": str(binary),
               "binarySha256": binary_sha, "fixtures": fixtures_doc,
               "pattern": [f"Q72_PACER_BUNDLE={PACER_ENV[a]}+Q72_SCHED_BUNDLE=0"
                           for a in pats],
               "gcOnly": args.gc_only,
               "stopReason": stop, "validArms": sum(r["complete"] for r in records),
               "attemptedArms": len(records),
               **summarize_track1(records)}
    (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    print(json.dumps(summary))
    want = 1 if args.gc_only else len(TRACK1_PATTERN)
    return 0 if stop == "exhausted" and len(records) == want else 2


if __name__ == "__main__":
    raise SystemExit(main())
