"""Replay every chain in replays.json and diff it against its stored skin. Exit 1 on any difference.

  python3 -m optimise.replay [--only <run substring>] [--chain <chain substring>] [--jobs N]

Chains run in parallel (default 6 jobs; each is a separate process, numpy-bound); output keeps replays.json order.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
STORE = HERE.parents[4] / ".openclinxr-local" / "minimax-skin-store" / "minimax-skin-cases"


def replay(e: dict) -> dict:
    run = STORE / e["run"]
    t = time.time()
    with tempfile.TemporaryDirectory() as out:
        r = subprocess.run([sys.executable, "-m", "optimise.redit_chain", "--run", str(run), "--chain", str(run / e["chain"]),
                            "--out", out, "--check", str(run / e["check"])], cwd=HERE, capture_output=True, text=True, check=False)
    last = (r.stdout.strip().splitlines() or [r.stderr[-400:]])[-1]
    return {"run": e["run"], "chain": e["chain"], "ok": r.returncode == 0, "s": round(time.time() - t, 1),
            "differs": json.loads(last).get("differs") if last.startswith("{") else last}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="", help="run substring")
    ap.add_argument("--chain", default="", help="chain path substring")
    ap.add_argument("--jobs", type=int, default=6)
    a = ap.parse_args()
    todo = [e for e in json.loads((HERE / "data" / "replays.json").read_text()) if a.only in e["run"] and a.chain in e["chain"]]
    t = time.time()
    with ThreadPoolExecutor(max(1, a.jobs)) as ex:
        res = list(ex.map(replay, todo))
    for r in res:
        print(json.dumps(r), flush=True)
    bad = sum(not r["ok"] for r in res)
    print(json.dumps({"replays": len(res), "ok": len(res) - bad, "wall_s": round(time.time() - t, 1)}), flush=True)
    raise SystemExit(1 if bad else 0)


if __name__ == "__main__":
    main()
