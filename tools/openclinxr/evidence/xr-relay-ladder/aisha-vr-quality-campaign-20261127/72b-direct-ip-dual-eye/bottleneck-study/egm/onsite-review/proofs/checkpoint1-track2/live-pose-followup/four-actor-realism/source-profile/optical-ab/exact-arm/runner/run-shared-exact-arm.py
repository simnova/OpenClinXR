#!/usr/bin/env python3
"""Run the exact paired optical witness on a private shared-skeleton Ward."""
import datetime
import os
from pathlib import Path
import subprocess
import sys
import tempfile

runner = Path(__file__).resolve().parent
profile = runner.parents[2]
followup = profile.parents[1]
if len(sys.argv) != 2:
    sys.exit("usage: run-shared-exact-arm.py SEALED_CAMPAIGN")
stock = Path(sys.argv[1]).resolve()
tag = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
out = runner.parent / "hardware" / tag
with tempfile.TemporaryDirectory(prefix="openclinxr-optical-match-") as job:
    env = {
        **os.environ,
        "TMPDIR": job,
        "WARD_SEALED_CAMPAIGN": str(stock),
        "Q72_WARD_DIAGNOSTIC_LAUNCH": str(followup / "timeout-recovery/launch-fault.sh"),
        "Q72_FAULT_GWDIR": str(followup / "ward-encoded/transport"),
        "Q72_WARD_TRACE_DECODE": "1",
        "Q72_WARD_LIVE_PACER": "pose",
        "Q72_WARD_LIVE_POLL": "long",
        "Q72_WARD_PAIR_TIMEOUT_MS": "60",
    }
    env.pop("Q72_WARD_ENCODE_DEPTH", None)
    subprocess.run(["sh", str(profile.parent / "hardware/stage.sh")], check=True, env=env)
    mac, = Path(job).glob("openclinxr-four-actor-*/mac-lane")
    subprocess.run(["sh", str(profile / "skeleton/harness/stage-shared-ward.sh"), str(mac)], check=True, env=env)
    print(f"Optical witness output {out}", flush=True)
    code = subprocess.run([
        sys.executable, str(runner / "run-exact-arm.py"), "--followup", str(followup),
        "--lane", str(mac), "--out", str(out),
    ], env=env).returncode
    sys.exit(code)
