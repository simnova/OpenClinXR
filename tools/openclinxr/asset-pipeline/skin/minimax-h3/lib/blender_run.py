"""The one way the station launches Blender: kill on a CPU stall, fail on a Python traceback.

  python3 -m lib.blender_run --log <file> [--stall 90] [--budget 0] [--ledger <jsonl>] -- <render_skin.py args>

Metal once hung in ShaderCache::load_kernel at 0% CPU for 19 min (fur, closeup_uarmL); a render that
gains < STALL_CPU_S of CPU time over `stall` seconds is killed and classed "stall".
Exit 0 ok, 3 stall, 4 budget, 5 script error (Blender exits 0 on a traceback), 6 nonzero exit.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

BLENDER = "/Applications/Blender-5.3.app/Contents/MacOS/Blender"
RENDER_SKIN = Path(__file__).resolve().parents[1] / "blender" / "render_skin.py"
ROOT = Path(__file__).resolve().parents[6]
STALL_CPU_S = 1.0
POLL_S = 5.0
EXIT = {"ok": 0, "stall": 3, "budget": 4, "script_error": 5, "exit_nonzero": 6}


class BlenderFailed(RuntimeError):
    def __init__(self, rec: dict):
        super().__init__(f"blender {rec['verdict']} after {rec['elapsed_s']} s, see {rec['log']}")
        self.rec = rec


def cpu_seconds(pid: int) -> float | None:
    r = subprocess.run(["ps", "-o", "time=", "-p", str(pid)], capture_output=True, text=True, check=False)
    t = r.stdout.strip()
    if not t:
        return None
    days, _, t = t.rpartition("-")
    parts = [float(x) for x in t.split(":")]
    secs = sum(v * 60 ** i for i, v in enumerate(reversed(parts)))
    return secs + (86400 * int(days) if days else 0)


def run(args: list[str], log: Path, stall: float = 90.0, budget: float = 0.0, cwd: Path = ROOT,
        script: Path = RENDER_SKIN, ledger: Path | None = None, check: bool = True) -> dict:
    log.parent.mkdir(parents=True, exist_ok=True)
    cmd = [BLENDER, "--background", "--factory-startup", "--python", str(script), "--", *args]
    t0 = time.monotonic()
    verdict = None
    with Path(log).open("w", encoding="utf-8") as fh:
        p = subprocess.Popen(cmd, cwd=cwd, stdout=fh, stderr=subprocess.STDOUT)
        mark_t, mark_cpu = t0, 0.0
        while p.poll() is None:
            time.sleep(POLL_S)
            now, cpu = time.monotonic(), cpu_seconds(p.pid)
            if cpu is None:
                continue
            if cpu - mark_cpu >= STALL_CPU_S:
                mark_t, mark_cpu = now, cpu
            elif now - mark_t > stall:
                verdict = "stall"
            if budget and now - t0 > budget:
                verdict = "budget"
            if verdict:
                p.kill()
                p.wait()
                break
    text = log.read_text(encoding="utf-8", errors="replace")
    verdict = verdict or ("script_error" if "Traceback" in text or "Blender: error:" in text else "exit_nonzero" if p.returncode else "ok")
    rec = {"verdict": verdict, "elapsed_s": round(time.monotonic() - t0, 1), "returncode": p.returncode,
           "saved": text.count("| Saved:"), "log": str(log), "args": args, "stall_s": stall, "budget_s": budget,
           "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    if ledger:
        with Path(ledger).open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec) + "\n")
    if check and verdict != "ok":
        raise BlenderFailed(rec)
    return rec


def main() -> None:
    argv = sys.argv[1:]
    cut = argv.index("--") if "--" in argv else len(argv)
    ap = argparse.ArgumentParser()
    ap.add_argument("--log", required=True)
    ap.add_argument("--stall", type=float, default=90.0)
    ap.add_argument("--budget", type=float, default=0.0)
    ap.add_argument("--ledger")
    ap.add_argument("--script", default=str(RENDER_SKIN))
    a = ap.parse_args(argv[:cut])
    rec = run(argv[cut + 1:], Path(a.log), a.stall, a.budget, Path.cwd(), Path(a.script),
              Path(a.ledger) if a.ledger else None)
    print(json.dumps({k: rec[k] for k in ("verdict", "elapsed_s", "saved", "log")}))
    sys.exit(EXIT[rec["verdict"]])


if __name__ == "__main__":
    main()
