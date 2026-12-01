#!/usr/bin/env python3
"""Bounded sequential observer-off ABBA runner + scorer (harness only).

Scope: Mac Chrome wire-only loopback ABBA, then (same binary/fixture/route
per block) physical Quest ap1 wire-only ABBA. Pattern Off,On,On,Off with an
explicit Q72_SCHED_BUNDLE=0|1 child env per arm. Zero heavy observers on both
modes: no queue/runtime/native traces, no QLOGDIR, no Instruments, no qlog;
only the existing baseline app-handoff + per-pair summary counters stay armed.

Ownership: this file owns nothing outside its own --out block plus one unique
ephemeral same-dir local-wire wrapper (Mac only, removed in finally). It never
edits historical harnesses, never commits, never calls the board, never runs
Chrome/ADB itself (existing launchers do, under run-hardware.py GO_GPU lock).

Delegation of hardware contact (reviewed launchers only):
- Mac:   <lane>/bottleneck-study/egm/local-wire.mjs via a job-unique ephemeral
         same-dir wrapper that changes ONLY the REPLAY_BIN line. Headed Chrome
         is the existing harness default (headless is refused there).
- Quest: <lane>/quest-return/run-owned-bootstrapped.sh wire 1792x1792 with
         Q72_REPLAY_BIN override, marker <=44 chars ([a-z0-9-]).
- Lock:  <campaign>/run-hardware.py --seconds 180 <lane-name> <tag> -- <cmd...>
         per arm (bounded; run-hardware.py caps at 900 s).

Receipts: each arm is appended to arms.jsonl IMMEDIATELY after collection
(flush+fsync), with raw artifact paths preserved. Full-window p95 is published
only for complete windows (exact 5400 sender pairs AND complete stereo
receiver identities/byte count AND nominal 60 s span, per the existing
bottleneck-study/egm/compare_controls.py). Partial arms keep partial counts,
first failure class, failed pair id and observed cutoffs; missing telemetry
stays unknown (null), never zero. No full-window percentiles for cutoffs.

Stop rule: continue through valid negative partial trials (open/write/
receiver/proof failures with genuine artifacts); stop only on true
harness/route failure (startup with no serving/artifacts, or route mismatch).

Exit: 0 if all four arms were attempted (validity lives in JSON, not the
code), 2 if stopped early or pre-verification failed. --plan is read-only:
prints commands/requirements, touches no hardware, creates nothing.
"""
import argparse
import hashlib
import ipaddress
import json
import os
import re
import subprocess
import sys
from pathlib import Path

PATTERN = ("off", "on", "on", "off")
SCHED_ENV = {"off": "0", "on": "1"}
EXPECT_PAIRS = 5400
EXPECT_ROWS = 2 * EXPECT_PAIRS
RASTER = "1792x1792"
WATCHDOG_S = 180
TAG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
MARKER_RE = re.compile(r"^[a-z0-9-]{1,44}$")
BLOCK_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,23}$")
REPLAY_BIN_RE = re.compile(r"^const REPLAY_BIN = .*;$", re.M)
FAIL_ORDER = ("startup", "open", "write", "receiver", "route", "proof")
SEQ_RE = re.compile(r"seq=(\d+)")
COMPLETED_RE = re.compile(r"completed=(\d+)")
CUTOFF_LINE_RE = re.compile(r"deadline|time[-_ ]?limit", re.I)

# Scrubbed before each arm; then exactly these Q72_* are set (plus the
# explicit sched-bundle flag). No queue/runtime/native traces, no QLOGDIR.
SCRUB_PREFIX = ("Q72_DIAGNOSTIC_", "Q72_QUEUE_TRACE_", "Q72_RUNTIME_TRACE_",
                "Q72_NATIVE_TRACE_", "Q72_SCHED_")
SCRUB_EXACT = {"Q72_QUEUE_TRACE_FILE", "Q72_RUNTIME_TRACE_FILE",
               "Q72_NATIVE_TRACE_FILE", "Q72_REPLAY_BIN", "QLOGDIR"}
BASE_DIAG_ENV = {"Q72_DIAGNOSTIC_SEND_PATH": "baseline",
                 "Q72_DIAGNOSTIC_HANDOFF_TRACE": "1",
                 "Q72_DIAGNOSTIC_RTT_READY": "1"}


def die(msg, code=2):
    print(f"run-abba: ERROR {msg}", file=sys.stderr)
    return code


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_sha_arg(text):
    p = Path(text)
    if p.is_file():
        text = p.read_text().split()[0]
    text = text.strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", text):
        raise SystemExit(die(f"--binary-sha must be 64 hex chars or a file holding them: {text[:40]!r}"))
    return text


def parse_manifest(manifest_path, lane):
    entries = []
    for lineno, line in enumerate(Path(manifest_path).read_text().splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) < 2 or not re.fullmatch(r"[0-9a-f]{64}", parts[0].lower()):
            raise SystemExit(die(f"fixture manifest line {lineno} not '<sha64> <relpath>'"))
        entries.append((parts[0].lower(), lane / parts[1]))
    if not entries:
        raise SystemExit(die("fixture manifest holds no entries"))
    return entries


def load_json(path):
    try:
        if path.is_file() and path.stat().st_size:
            return json.loads(path.read_text())
    except (OSError, ValueError):
        pass
    return {}


def build_env(arm):
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(SCRUB_PREFIX) and k not in SCRUB_EXACT}
    env.update(OPENCLINXR_WORKER="1")
    env.update(BASE_DIAG_ENV)
    env["Q72_SCHED_BUNDLE"] = SCHED_ENV[arm]
    return env


def sender_cutoffs(stderr_path):
    """(count|None, first_line|None, completed|None, failed_seq|None,
    open_hits, write_hits, total). Missing telemetry -> unknown (None).

    Only deadline/time-limit pair-failure lines count as cutoffs; other
    pair failures still fail the arm via total/write/open hits. Parses
    seq= and completed= from the raw diagnostic line so a local Mac
    incomplete (no sender JSON) still reports concrete completed pairs.
    """
    p = Path(stderr_path)
    if not p.is_file():
        return None, None, None, None, 0, 0, 0
    lines = [ln for ln in p.read_text(errors="replace").splitlines()
             if "diagnostic: pair failure" in ln]
    if not lines:
        return 0, None, None, None, 0, 0, 0
    n_cut, n_open, n_write = 0, 0, 0
    completed_vals = []
    for ln in lines:
        low = ln.lower()
        if CUTOFF_LINE_RE.search(ln):
            n_cut += 1
        if "pair open" in low:
            n_open += 1
        if "pair write" in low:
            n_write += 1
        m = COMPLETED_RE.search(ln)
        if m:
            try:
                completed_vals.append(int(m.group(1)))
            except ValueError:
                pass
    completed = max(completed_vals) if completed_vals else None
    mseq = SEQ_RE.search(lines[0])
    failed_seq = int(mseq.group(1)) if mseq else None
    return n_cut, lines[0][:300], completed, failed_seq, n_open, n_write, len(lines)


def classify(code, arm_paths, link, stop, sender, stderr_text, cutoff_count,
             open_hits=0, write_hits=0, total_failures=0):
    """First failure in pipeline order; None when the arm is complete."""
    low = stderr_text.lower()
    # Sandbox/harness timeout terminates the block (maps to startup).
    if code == 124 or (("sandbox" in low or "harness" in low or "watchdog" in low
                        or "run-hardware" in low)
                       and ("timeout" in low or "timed out" in low)):
        return "startup"
    open_marks = ("did not appear", "CDP open", "probe timeout", "page-hidden",
                  "insecure-context", "wire-shim-unavailable", "boot page",
                  "no owned CDP", "bridge page")
    # Separate pair-open from pair-write even when Chrome exits early.
    if open_hits > 0 or "pair open" in low:
        return "open"
    if any(m in stderr_text for m in open_marks):
        return "open"
    if code != 0 and "diagnostic: serving " not in stderr_text \
            and not stop and not sender \
            and not (open_hits or write_hits or total_failures):
        return "startup"
    if link.get("mismatch"):
        return "route"
    if (cutoff_count or 0) > 0 or total_failures > 0 or write_hits > 0 \
            or "pair write" in low \
            or not sender \
            or sender.get("pairs") != EXPECT_PAIRS \
            or sender.get("firstSeq") != 1 \
            or sender.get("lastSeq") != EXPECT_PAIRS:
        return "write"
    rec = ((stop.get("wireOnly") or {}).get("rec")) or []
    if len(rec) != EXPECT_ROWS:
        return "receiver"
    return "proof"


def run_comparator(python, comparator, tag, arms_dir, receipt_path):
    r = subprocess.run(
        [python, str(comparator), "--arm", f"{tag}={arms_dir}",
         "--out", str(receipt_path)],
        capture_output=True, text=True, timeout=120)
    if r.returncode not in (0, 2):
        return None, f"comparator-exit-{r.returncode}:{(r.stderr or '')[-200:]}"
    doc = load_json(receipt_path)
    arms = doc.get("arms") or [{}]
    return arms[0], arms[0].get("reason")


def summarize_block(mode, records):
    """Adjacent matched complete windows (Off,On) and (On,Off) only."""
    comparisons = []
    for pair in (records[:2], records[2:]):
        if len(pair) != 2 or not all(r.get("complete") for r in pair):
            continue
        off = next(r for r in pair if r["sched_bundle"] == "off")
        on = next(r for r in pair if r["sched_bundle"] == "on")
        mo, mn = off["metrics"] or {}, on["metrics"] or {}
        comparisons.append({
            "off": off["id"], "on": on["id"],
            "receiptP95DeltaMs": mn["receiptCadence"]["p95Ms"] - mo["receiptCadence"]["p95Ms"],
            "writeP95DeltaMs": mn["hostWriteService"]["p95Ms"] - mo["hostWriteService"]["p95Ms"],
            "longReceiptGapsDelta": mn["receiptCadence"]["over30"] - mo["receiptCadence"]["over30"],
            "echoP95DeltaMs": ((mn.get("browserEchoP95Ms") - mo.get("browserEchoP95Ms"))
                               if isinstance(mn.get("browserEchoP95Ms"), (int, float))
                               and isinstance(mo.get("browserEchoP95Ms"), (int, float)) else None),
            "senderCutoffsDelta": ((on["senderCutoffs"] - off["senderCutoffs"])
                                  if isinstance(on["senderCutoffs"], int)
                                  and isinstance(off["senderCutoffs"], int) else None),
        })
    summary = {"comparisons": comparisons}
    if mode == "mac":
        summary["macScreen"] = mac_screen(records, comparisons)
    else:
        summary["sameQuestEligibility"] = quest_eligibility(records, comparisons)
    return summary


def mac_screen(records, comparisons):
    ons = [r for r in records if r["sched_bundle"] == "on"]
    if len(ons) != 2:
        # Both On attempts are required; all([]) must never pass.
        if any(not r.get("complete") and r.get("artifactsPresent") for r in ons):
            return "FAIL"  # On partial with valid data fails eligibility
        return "INCONCLUSIVE"
    if not all(r.get("complete") for r in ons):
        if any(r.get("failure") in ("startup", "route") or not r.get("artifactsPresent")
               for r in ons):
            return "INCONCLUSIVE"
        return "FAIL"
    if any((r["senderCutoffs"] or 0) > 0 or r["senderCutoffs"] is None for r in ons):
        return "INCONCLUSIVE"  # cutoff-free treatment status unproven
    for r in ons:
        m = r["metrics"]
        if not (m["receiptCadence"]["p95Ms"] <= 12.5 and m["receiptCadence"]["over30"] == 0):
            return "FAIL"
    if any(r["metrics"]["hostWriteService"]["p95Ms"] >= 2 for r in ons):
        return "TARGET_MISS"  # valid cutoff-free treatment, Write subgate missed
    return "PASS"


def quest_eligibility(records, comparisons):
    ons = [r for r in records if r["sched_bundle"] == "on"]
    if len(ons) != 2:
        # Both On attempts are required; all([]) must never pass.
        if any(not r.get("complete") and r.get("artifactsPresent") for r in ons):
            return "FAIL"  # On partial with valid data fails eligibility
        return "INCONCLUSIVE"
    if not all(r.get("complete") for r in ons):
        if any(r.get("artifactsPresent") for r in ons
               if not r.get("complete")):
            return "FAIL"  # valid partial On
        return "INCONCLUSIVE"
    if any(not isinstance(r["senderCutoffs"], int) or r["senderCutoffs"] != 0
           for r in ons):
        # >0 observed, or telemetry missing (unknown is not zero)
        if any(isinstance(r["senderCutoffs"], int) and r["senderCutoffs"] > 0
               for r in ons):
            return "FAIL"
        return "INCONCLUSIVE"
    for c in comparisons:
        for f in ("receiptP95DeltaMs", "longReceiptGapsDelta",
                  "echoP95DeltaMs", "senderCutoffsDelta"):
            v = c.get(f)
            if isinstance(v, (int, float)) and v > 0:
                return "FAIL"  # measured regression on a matched control pair
    if len(comparisons) != 2:
        return "INCONCLUSIVE"  # missing control window(s)
    for c in comparisons:
        for f in ("receiptP95DeltaMs", "longReceiptGapsDelta",
                  "echoP95DeltaMs", "senderCutoffsDelta"):
            if not isinstance(c.get(f), (int, float)):
                return "INCONCLUSIVE"  # matched delta missing: cannot PASS
    return "PASS"


def plan_text(args, lane, run_hw, local_wire, bootstrap, comparator, binary_sha):
    lines = ["run-abba PLAN (read-only; no hardware, no output, no lock):",
             f"  lane={lane}  mode={args.mode}  pattern={'-'.join(PATTERN).upper()}",
             f"  binary={args.binary}  sha={binary_sha}",
             f"  manifest={args.fixture_manifest}  out={args.out}",
             "  requirements: headed Chrome (harness default), GO_GPU lock via",
             f"    run-hardware.py ({run_hw}); Mac wrapper of {local_wire}",
             "    (same-dir ephemeral, only REPLAY_BIN changed, removed after);",
             "    Quest route ap1/wlan0/5220 MHz verified per arm from",
             "    link-preflight.json; comparator " + str(comparator),
             "  child env per arm (after scrubbing all Q72_DIAGNOSTIC_*/",
             "    Q72_*TRACE_FILE/Q72_SCHED_*/QLOGDIR): OPENCLINXR_WORKER=1,",
             "    Q72_DIAGNOSTIC_SEND_PATH=baseline,",
             "    Q72_DIAGNOSTIC_HANDOFF_TRACE=1, Q72_DIAGNOSTIC_RTT_READY=1,",
             "    Q72_REPLAY_BIN=<binary> (quest), explicit Q72_SCHED_BUNDLE=0|1.",
             "  digest gate: sha256(binary)+manifest fixtures verified once",
             "    before arm 1; binary re-hashed before every arm; route",
             "    verified after every arm; stop on startup/route failure,",
             "    otherwise continue through partials; full-window p95 only",
             "    for complete windows (5400/10800 sealed ids, ~60 s)."]
    for i, arm in enumerate(PATTERN, 1):
        tag = f"{args.block}-{i}-{arm}"
        env = dict(BASE_DIAG_ENV, Q72_SCHED_BUNDLE=SCHED_ENV[arm])
        if args.mode == "mac":
            base = Path(args.out) / f"out-{tag}"
            cmd = [sys.executable, str(run_hw), "--seconds", str(WATCHDOG_S),
                   Path(args.lane).name, tag, "--", "node",
                   f"<same-dir-block-wrapper>local-wire.abba.{args.block}.{os.getpid()}.mjs",
                   "--out", str(base), "--lock-owner", tag,
                   "--bench", "--diagnostic-handoff-trace"]
        else:
            base = Path(args.out) / f"out-{tag}"
            cmd = [sys.executable, str(run_hw), "--seconds", str(WATCHDOG_S),
                   Path(args.lane).name, tag, "--", "/bin/bash", str(bootstrap),
                   str(base), args.mac_ip, args.quest_ip, f"q72b-{tag}",
                   "wire", RASTER]
        lines.append(f"  arm{i} {arm} Q72_SCHED_BUNDLE={env['Q72_SCHED_BUNDLE']}:")
        lines.append("    " + " ".join(cmd))
    return "\n".join(lines)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--lane", required=True, help="absolute lane dir (72b-direct-ip-dual-eye)")
    p.add_argument("--binary", required=True, help="absolute bench replay binary")
    p.add_argument("--binary-sha", required=True, help="64 hex sha256 or file holding it")
    p.add_argument("--fixture-manifest", required=True, help="fixture.sha256 path")
    p.add_argument("--out", required=True, help="new/empty block output dir")
    p.add_argument("--mode", required=True, choices=("mac", "quest"))
    p.add_argument("--mac-ip", help="Mac Direct-IP (quest mode, non-loopback)")
    p.add_argument("--quest-ip", help="Quest client IP/CIDR host (quest mode)")
    p.add_argument("--block", default="abba", help="short lowercase marker base")
    p.add_argument("--plan", action="store_true", help="read-only: print commands, run nothing")
    args = p.parse_args(argv)

    lane = Path(args.lane)
    run_hw = lane.parent / "run-hardware.py"
    local_wire = lane / "bottleneck-study" / "egm" / "local-wire.mjs"
    bootstrap = lane / "quest-return" / "run-owned-bootstrapped.sh"
    comparator = lane / "bottleneck-study" / "egm" / "compare_controls.py"
    try:
        binary_sha = parse_sha_arg(args.binary_sha)
    except SystemExit as e:
        return e.code
    if not BLOCK_RE.fullmatch(args.block):
        return die("--block must match [a-z0-9][a-z0-9-]{0,23}")

    if args.plan:
        print(plan_text(args, lane, run_hw, local_wire, bootstrap, comparator, binary_sha))
        return 0

    if args.mode == "quest":
        for flag, val in (("--mac-ip", args.mac_ip), ("--quest-ip", args.quest_ip)):
            if not val:
                return die(f"{flag} required in quest mode")
        try:
            if ipaddress.ip_address(args.mac_ip).is_loopback:
                return die("--mac-ip must be the non-loopback Direct-IP bind")
            ipaddress.ip_address(args.quest_ip.split("/")[0])
        except ValueError:
            return die("bad --mac-ip/--quest-ip")

    binary, manifest = Path(args.binary), Path(args.fixture_manifest)
    if not (lane.is_dir() and binary.is_file() and manifest.is_file()):
        return die("missing --lane dir, --binary file, or --fixture-manifest file")
    if not os.access(binary, os.X_OK):
        return die(f"binary not executable: {binary}")
    out = Path(args.out)
    if out.exists() and any(out.iterdir()):
        return die(f"--out not new/empty (refusing overwrite): {out}")
    out.mkdir(parents=True, exist_ok=True)

    # Single pre-ABBA sealed gate: binary + fixture digests.
    if sha256_file(binary) != binary_sha:
        return die("binary digest mismatch (sealed gate closed before arm 1)")
    fixture_entries = parse_manifest(manifest, lane)
    for want, path in fixture_entries:
        if not path.is_file() or sha256_file(path) != want:
            return die(f"fixture digest mismatch: {path}")
    fixtures_doc = [{"sha256": s, "path": str(f)} for s, f in fixture_entries]

    ledger = out / "arms.jsonl"
    records, stop = [], "exhausted"
    wrapper = None
    try:
        if args.mode == "mac":
            try:
                src = local_wire.read_text()
            except OSError:
                return die(f"missing Mac launcher: {local_wire}")
            new_src, n = REPLAY_BIN_RE.subn(
                f"const REPLAY_BIN = {json.dumps(str(binary))};", src, count=1)
            if n != 1:
                return die("local-wire.mjs REPLAY_BIN line not found exactly once; refusing edit")
            wrapper = local_wire.parent / f"local-wire.abba.{args.block}.{os.getpid()}.mjs"
            wrapper.write_text(new_src)

        for i, arm in enumerate(PATTERN, 1):
            tag = f"{args.block}-{i}-{arm}"
            if not (TAG_RE.fullmatch(tag) and MARKER_RE.fullmatch(tag)):
                return die(f"tag violates harness marker constraints: {tag}")
            if sha256_file(binary) != binary_sha:
                stop = "binary-changed-mid-block"
                break
            env = build_env(arm)
            base = out / f"out-{tag}"
            if args.mode == "mac":
                arms_dir = base
                cmd = [sys.executable, str(run_hw), "--seconds", str(WATCHDOG_S),
                       lane.name, tag, "--", "node", str(wrapper),
                       "--out", str(arms_dir), "--lock-owner", tag,
                       "--bench", "--diagnostic-handoff-trace"]
            else:
                env["Q72_REPLAY_BIN"] = str(binary)
                arms_dir = base / "arms"
                marker = f"q72b-{tag}"
                if not MARKER_RE.fullmatch(marker):
                    return die(f"quest marker violates <=44-char constraint: {marker}")
                cmd = [sys.executable, str(run_hw), "--seconds", str(WATCHDOG_S),
                       lane.name, tag, "--", "/bin/bash", str(bootstrap),
                       str(base), args.mac_ip, args.quest_ip, marker,
                       "wire", RASTER]
            code = subprocess.run(cmd, env=env, cwd=lane).returncode

            stop_doc = load_json(arms_dir / f"stop-{RASTER}.json")
            sender = load_json(arms_dir / f"replay-{RASTER}.stdout.json")
            stderr_p = arms_dir / f"replay-{RASTER}.stderr.log"
            stderr_text = stderr_p.read_text(errors="replace")[-2000:] if stderr_p.is_file() else ""
            n_cut, failed_pair, stderr_completed, failed_seq, n_open, n_write, n_fail = sender_cutoffs(stderr_p)
            rec = ((stop_doc.get("wireOnly") or {}).get("rec")) or []
            if args.mode == "quest":
                link_raw = load_json(base / "link-preflight.json")
                route = {"questRouteInterface": link_raw.get("questRouteInterface"),
                         "frequencyMHz": link_raw.get("frequencyMHz")}
                route["mismatch"] = not (
                    route["questRouteInterface"] == "wlan0" and route["frequencyMHz"] == 5220)
            else:
                summ = load_json(arms_dir / "run-summary.json")
                route = {"linkRoute": summ.get("linkRoute", stop_doc.get("linkRoute"))}
                route["mismatch"] = bool(route["linkRoute"]) and \
                    route["linkRoute"] != "loopback-127.0.0.1"

            failure = classify(code, None, route, stop_doc, sender, stderr_text, n_cut,
                               open_hits=n_open, write_hits=n_write,
                               total_failures=n_fail)
            metrics, reason = None, None
            complete = False
            if failure == "proof" or (not failure and sender and rec):
                receipt_p = out / f"{tag}.receipt.json"
                metrics, reason = run_comparator(
                    sys.executable, comparator, tag, arms_dir, receipt_p)
                if metrics and metrics.get("valid") is True:
                    complete, failure = True, None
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
                eff_pairs = stderr_completed  # Mac incomplete: no sender JSON
            record = {
                "id": tag, "index": i, "sched_bundle": arm,
                "Q72_SCHED_BUNDLE": SCHED_ENV[arm], "mode": args.mode,
                "wrapperCode": code, "failure": failure,
                "senderPairs": eff_pairs,
                "senderFirstSeq": sender.get("firstSeq"),
                "senderLastSeq": sender.get("lastSeq"),
                "senderCutoffs": n_cut, "failedPair": failed_pair,
                "failedSeq": failed_seq, "stderrCompletedPairs": stderr_completed,
                "pairOpenHits": n_open, "pairWriteHits": n_write,
                "pairFailures": n_fail,
                "receivedEyeRows": len(rec), "complete": complete,
                "route": route, "metrics": metrics,
                "comparatorReason": reason,
                "binarySha256": binary_sha, "artifactsPresent": bool(stop_doc or sender),
                "arms": str(arms_dir.relative_to(out)),
                "stopArtifact": (f"out-{tag}/stop-{RASTER}.json"
                                 if args.mode == "mac"
                                 else f"out-{tag}/arms/stop-{RASTER}.json"),
                "senderArtifact": f"out-{tag}/replay-{RASTER}.stdout.json"
                if args.mode == "mac" else f"out-{tag}/arms/replay-{RASTER}.stdout.json",
            }
            records.append(record)
            with ledger.open("a") as f:
                f.write(json.dumps(record, separators=(",", ":")) + "\n")
                f.flush()
                os.fsync(f.fileno())
            print(json.dumps({k: record[k] for k in (
                "id", "sched_bundle", "complete", "failure",
                "receivedEyeRows", "senderCutoffs", "wrapperCode")}), flush=True)
            if failure in ("startup", "route", "proof"):
                # Explicit failed proof and sandbox/harness timeout (startup)
                # terminate the block as invalid; valid cutoff partials (write)
                # continue. complete stays False; no qualification.
                stop = ("harness-or-route-failure"
                        if failure in ("startup", "route") else "proof-failure")
                break
    finally:
        if wrapper is not None:
            try:
                wrapper.unlink()
            except OSError:
                pass

    summary = {"block": args.block, "mode": args.mode, "lane": str(lane),
               "binary": str(binary), "binarySha256": binary_sha,
               "fixtures": fixtures_doc, "pattern": list(PATTERN),
               "stopReason": stop, "validArms": sum(r["complete"] for r in records),
               "attemptedArms": len(records),
               **summarize_block(args.mode, records)}
    (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    print(json.dumps(summary))
    return 0 if stop == "exhausted" and len(records) == len(PATTERN) else 2


if __name__ == "__main__":
    raise SystemExit(main())
