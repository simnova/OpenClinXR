#!/usr/bin/env python3
"""run-native-batch.py — hardware-native batch driver (hardware/ only).

Builds task-local 1|4 arms from the sealed actor-wall-abba-locked.json
template (all query keys preserved, seconds=32, directProfiling=true,
task-local diag aa71-wall-four-actor-*, actors=N) and runs them through the
STOCK sealed run-batch.py run_arm (imported, read-only) with:
  - rb.root    -> hardware-local output root (evidence stays under hardware/)
  - rb.adapter -> original sealed native-control/browser-own.mjs
Native run-batch includes actorStudy directly in receipts (stock behavior).
Device launch (USB reverse, CDP drive) is owned by run-native.sh; this script
performs no ADB work.
Usage: run-native-batch.py 1|4 OUT_DIR
"""
import importlib.util
import json
import sys
from pathlib import Path

HW = Path(__file__).resolve().parent
SEALED = Path("/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference")
STOCK_RUN_BATCH = SEALED / "run-batch.py"
LOCKED = SEALED / "actor-wall-abba-locked.json"


def main():
    actors = int(sys.argv[1])
    assert actors in (1, 4), "actors must be 1 or 4"
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    (out / "native-control").mkdir(exist_ok=True)

    locked = json.loads(LOCKED.read_text())
    template = next(a for a in locked["arms"] if a.get("query", {}).get("actors") == 1)
    query = dict(template["query"])
    query["seconds"] = 32
    query["actors"] = actors

    diag = "aa71-wall-four-actor-v1" if actors == 4 else "aa71-wall-four-actor-c1"
    arm = {
        "id": diag,
        "phase": "lane71-actor-wall",
        "query": query,
        "directProfiling": True,
        "requireFoveationReadback": True,
        "retainFailureContext": True,
    }
    spec = {"id": "hardware-four-actor-native", "budgetSeconds": 450, "arms": [arm]}

    spec_path = out / "spec.json"
    spec_path.write_text(json.dumps(spec, indent=2) + "\n")

    loader = importlib.util.spec_from_file_location("stock_run_batch", STOCK_RUN_BATCH)
    rb = importlib.util.module_from_spec(loader)
    sys.modules["stock_run_batch"] = rb
    loader.loader.exec_module(rb)
    rb.root = out
    rb.adapter = SEALED / "native-control" / "browser-own.mjs"
    assert rb.adapter.is_file(), f"stock adapter missing: {rb.adapter}"

    row = rb.run_arm(spec, arm)
    (out / "worker-result.json").write_text(json.dumps(row, indent=2) + "\n")
    print(json.dumps({k: row.get(k) for k in ("id", "verdict", "reason", "failureStage")}))
    if row.get("verdict") not in ("VALID_PACING", "VALID_CAPTURE"):
        raise SystemExit(f"native arm INVALID: {row.get('reason') or row.get('failureStage')}")


main()
