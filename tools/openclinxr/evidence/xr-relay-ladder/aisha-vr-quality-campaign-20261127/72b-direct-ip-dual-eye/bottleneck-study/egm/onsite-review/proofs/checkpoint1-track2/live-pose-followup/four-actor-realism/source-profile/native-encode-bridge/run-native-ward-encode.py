#!/usr/bin/env python3
"""Run the bounded, exact-stamp native Ward-to-HEVC diagnostic, outside Quest."""
import argparse
import json
import os
import signal
from pathlib import Path
import subprocess
import tempfile
import time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--electron", required=True, type=Path)
parser.add_argument("--campaign", required=True, type=Path)
parser.add_argument("--out", required=True, type=Path)
parser.add_argument("--extended", action="store_true")
parser.add_argument("--shadow-every-frame", action="store_true")
guard_mode = parser.add_mutually_exclusive_group()
guard_mode.add_argument("--guard-only", action="store_true")
guard_mode.add_argument("--guard-encode", action="store_true")
guard_mode.add_argument("--guard-paced", choices=["interval", "deadline"])
guard_mode.add_argument("--guard-full", action="store_true")
guard_mode.add_argument("--optics", action="store_true")
parser.add_argument("--duration", type=int, default=120, choices=range(5,301), metavar="SECONDS")
args = parser.parse_args()
root = Path(__file__).resolve().parent
lock = args.campaign / "72b-direct-ip-dual-eye/rate-study/GO_GPU"
owner = f"codex-mac-realism-{os.getpid()}"
runner = root / "run-bridge.sh"
if args.guard_only:
    runner = root.parent / "native-encode-guard/run-guard.sh"
if args.guard_encode:
    runner = root.parent / "native-encode-guard/run-hevc.sh"
runner_args = []
if args.guard_paced:
    runner = root.parent / "native-encode-guard/run-paced-guard.sh"
    runner_args = [f"--pacer={args.guard_paced}", f"--duration-index={args.duration}"]
if args.guard_full:
    runner = root.parent / "native-encode-ticket/run-ticket-ward.sh"
    runner_args = ["--pacer=deadline", f"--duration-index={args.duration}", "--stale-ticket=0"]
if args.optics:
    runner = root.parent / "native-encode-optics/run-optics.sh"
out = args.out.resolve()
out.mkdir(parents=True, exist_ok=False)
env = os.environ | {"Q72B_OWNER": owner, "Q72G_OWNER": owner, "GO_GPU": owner, "Q72S_COMPOSE2D": "1",
                    "Q72B_EXTENDED": str(int(args.extended)), "Q72GP_OWNER": owner, "Q72O_OWNER": owner,
                    "WARD_SEALED_CAMPAIGN": str(args.campaign)}
with tempfile.TemporaryDirectory(prefix="q72-native-ward-encode-") as work:
    env["TMPDIR"] = work
    if args.guard_paced or args.guard_full:
        env["Q72GP_RESULT"] = str(out / "result.json")
    scratch = Path(work)
    exe = args.electron.resolve()
    if exe.suffix == ".zip":
        subprocess.run(["ditto", "-x", "-k", str(exe), work], check=True)
        exe = scratch / "Electron.app/Contents/MacOS/Electron"
    stage = root.parent.parent / "hardware/stage.sh"
    share = root.parent / "skeleton/harness/stage-shared-ward.sh"
    subprocess.run(["sh", str(stage)], env=env, check=True, stdout=subprocess.DEVNULL)
    lane = next(scratch.glob("openclinxr-four-actor-*/mac-lane"))
    subprocess.run(["sh", str(share), str(lane)], env=env, check=True, stdout=subprocess.DEVNULL)
    if args.shadow_every_frame:
        ward_js = lane / "ward/ward.mjs"
        lighting = root.parent / "realism-lighting/apply-lighting-overlay.mjs"
        candidate = scratch / "ward-shadow-every-frame.mjs"
        subprocess.run(["node", str(lighting), "--shadow", "--size", "2048", "--stride", "1",
                        "--in", str(ward_js), "--out", str(candidate)],
                       env=env, check=True, stdout=subprocess.DEVNULL)
        candidate.replace(ward_js)
    env["Q72S_WARD_SERVER"] = str(lane / "ward/ward-server.mjs")
    with lock.open("x") as holder:
        holder.write(owner + "\n")
    try:
        with (out / "stdout.txt").open("wb") as stdout, (out / "stderr.txt").open("wb") as stderr:
            proc = subprocess.Popen(
                ["sh", str(runner), "hardware", "--electron", str(exe), *runner_args],
                env=env, stdout=stdout, stderr=stderr, start_new_session=True,
            )
            deadline = time.monotonic() + max(165, args.duration + 100)
            reported_at = None
            owned_report = out / "result.json"
            while proc.poll() is None and time.monotonic() < deadline:
                if (args.guard_paced or args.guard_full) and owned_report.is_file() and reported_at is None:
                    reported_at = time.monotonic()
                if reported_at is not None and time.monotonic() - reported_at > 8:
                    break
                time.sleep(0.2)
            if proc.poll() is None:
                timed_out_after_report = reported_at is not None
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                if timed_out_after_report:
                    (out / "teardown.json").write_text(
                        '{"state":"owned_process_group_stopped_after_report"}\n'
                    )
    finally:
        if lock.read_text().strip() == owner:
            lock.unlink()
expected_stage = "ward-bridge-atlas-to-dualvt"
if args.guard_only:
    expected_stage = "ward-guard-3584x1824-intact-eye"
if args.guard_encode:
    expected_stage = "ward-guard-crop-dualvt-6run"
if args.guard_paced or args.guard_full:
    expected_stage = "ward-guard-paced-depth2-120s"
if args.optics:
    expected_stage = "ward-optics-exak"
result_path = out / "result.json"
if not result_path.is_file():
    for line in reversed((out / "stdout.txt").read_text().splitlines()):
        if not line.startswith("{"):
            continue
        try:
            candidate = json.loads(line)
        except json.JSONDecodeError:
            continue
        if candidate.get("scope") == "mac-only" and candidate.get("stage") == expected_stage:
            result_path.write_text(json.dumps(candidate, indent=2) + "\n")
            break
if not result_path.is_file() or json.loads(result_path.read_text()).get("stage") != expected_stage:
    raise SystemExit(f"{out}: missing a complete hardware report for {expected_stage}")
print(out, "runner_rc", proc.returncode)
raise SystemExit(0 if (out / "teardown.json").is_file() else proc.returncode)
