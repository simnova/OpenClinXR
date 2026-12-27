#!/usr/bin/env python3
"""Wrapper: extract rig data (venv python) -> run Blender export/renders -> patch timing.

Run with the GNM venv python:
    <venv>/bin/python tools/openclinxr/asset-pipeline/gnm-head/run_gnm_head.py

External wall-clock times are measured here with time.perf_counter() around the
Blender subprocess and merged into renders/blender_timing.json as
``external_blender_process_seconds`` (Blender launch to exit) and
``external_wrapper_total_seconds``. In-script times are measured inside Blender.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
RENDERS = Path(
    "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/openclinxr-gnm-trial-01/renders"
)
BLENDER = "/opt/homebrew/bin/blender"


def run(cmd: list[str], label: str) -> float:
    print(f"[run_gnm_head] {label}: {' '.join(cmd)}", flush=True)
    t0 = time.perf_counter()
    proc = subprocess.run(cmd)
    dt = time.perf_counter() - t0
    print(f"[run_gnm_head] {label} exit={proc.returncode} wall={dt:.3f}s", flush=True)
    if proc.returncode != 0:
        raise SystemExit(f"[run_gnm_head] {label} failed with exit code {proc.returncode}")
    return dt


def main() -> int:
    t_all = time.perf_counter()
    run(
        [sys.executable, str(HERE / "extract_gnm_rig_data.py")],
        "extract_gnm_rig_data",
    )
    blender_s = run(
        [
            BLENDER,
            "--background",
            "--factory-startup",
            "--python-exit-code",
            "1",
            "--python",
            str(HERE / "export_and_render_gnm_head.py"),
            "--",
        ],
        "blender export_and_render_gnm_head",
    )
    timing_path = RENDERS / "blender_timing.json"
    timing = json.loads(timing_path.read_text(encoding="utf-8"))
    timing["external_blender_process_seconds"] = blender_s
    timing["external_wrapper_total_seconds"] = time.perf_counter() - t_all
    timing_path.write_text(json.dumps(timing, indent=2) + "\n", encoding="utf-8")
    print("[run_gnm_head] patched " + str(timing_path))
    print(json.dumps({
        "external_blender_process_seconds": timing["external_blender_process_seconds"],
        "external_wrapper_total_seconds": timing["external_wrapper_total_seconds"],
        "total_in_script_seconds": timing.get("total_in_script_seconds"),
        "renders_seconds": timing.get("renders_seconds"),
        "export_seconds": timing.get("export_seconds"),
        "gnm_sample_file_read_and_parse_seconds_not_blender_import": timing.get(
            "gnm_sample_file_read_and_parse_seconds_not_blender_import"
        ),
        "reference_glb_blender_import_seconds": timing.get(
            "reference_glb_blender_import_seconds"
        ),
        "device": timing.get("device"),
    }, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
