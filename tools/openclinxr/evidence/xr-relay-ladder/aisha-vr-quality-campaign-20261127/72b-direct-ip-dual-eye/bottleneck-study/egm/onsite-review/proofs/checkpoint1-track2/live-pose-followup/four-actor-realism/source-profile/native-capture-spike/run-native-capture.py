#!/usr/bin/env python3
"""Run only the native Ward surface proof on a private staged Mac source."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--electron", required=True, type=Path, help="local Electron app binary or cached arm64 zip")
parser.add_argument("--campaign", required=True, type=Path)
parser.add_argument("--out", required=True, type=Path)
parser.add_argument("--compose2d", action="store_true", help="diagnostic compositor canvas handoff from historical positive control")
options = parser.parse_args()

root = Path(__file__).resolve().parent
lock = options.campaign / "72b-direct-ip-dual-eye/rate-study/GO_GPU"
owner = f"codex-mac-realism-{os.getpid()}"
out = options.out.resolve()
out.mkdir(parents=True, exist_ok=False)
with tempfile.TemporaryDirectory(prefix="q72-native-capture-") as work:
    scratch = Path(work)
    exe = options.electron.resolve()
    if exe.suffix == ".zip":
        subprocess.run(["ditto", "-x", "-k", str(exe), work], check=True)
        exe = scratch / "Electron.app/Contents/MacOS/Electron"
    env = os.environ | {"GO_GPU": owner, "Q72S_OWNER": owner, "TMPDIR": work,
                        "WARD_SEALED_CAMPAIGN": str(options.campaign),
                        "Q72S_COMPOSE2D": "1" if options.compose2d else "0"}
    subprocess.run(["sh", str(root.parent.parent / "hardware/stage.sh")], env=env, check=True, stdout=subprocess.DEVNULL)
    lane = next(scratch.glob("openclinxr-four-actor-*/mac-lane"))
    subprocess.run(["sh", str(root.parent / "skeleton/harness/stage-shared-ward.sh"), str(lane)], env=env, check=True, stdout=subprocess.DEVNULL)
    env["Q72S_WARD_SERVER"] = str(lane / "ward/ward-server.mjs")
    with lock.open("x") as holder:
        holder.write(owner + "\n")
    try:
        with (out / "stdout.txt").open("wb") as stdout, (out / "stderr.txt").open("wb") as stderr:
            proc = subprocess.run(["sh", str(root / "run-ward-async.sh"), "hardware", "--electron", str(exe)],
                                  env=env, stdout=stdout, stderr=stderr, timeout=165)
        print(out, "runner_rc", proc.returncode, flush=True)
    finally:
        if lock.read_text().strip() == owner:
            lock.unlink()
raise SystemExit(proc.returncode)
