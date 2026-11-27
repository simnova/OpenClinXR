"""Item 18z93: partner rung with --face-lock-radius R (mm of an eye joint) on the reconstructed undecimated body.
  python3 redit/p18z93/sweep.py R [R ...]
Prints rung sha, locked verts, prim 0 tris, the station-level total (HEAD total 42,912 + prim 0 tris - 7,461) and
the canthus edge p50/max from p18z83/normals.py (8 mm). Also checks the whole-head lock (no radius) still equals
the 18z91 rung a11f350370a9."""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
R91 = HERE.parent / "p18z91"
sys.path.insert(0, str(R91))
import glbio  # noqa: E402

ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
PRE = R91 / "glb" / "partner-recon.glb"
OUT = HERE / "glb"
OUT.mkdir(exist_ok=True)


def run(name, extra):
    out, rep = OUT / f"rung-{name}.glb", OUT / f"rung-{name}.json"
    subprocess.run(["node", "tools/openclinxr/asset-pipeline/anny/optimize_glb_meshopt.mjs", "--input", str(PRE),
                    "--output", str(out), "--report", str(rep), "--simplify-ratio", "0.4", "--simplify-error",
                    "0.001", "--simplify-only", "--face-lock", "_body$", *extra], cwd=ROOT, check=True,
                   stdout=subprocess.DEVNULL, env={**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"})
    raw = out.read_bytes()
    p0 = glbio.body_prims(raw)[0]
    n = len(p0["idx"])
    canth = json.loads(subprocess.run([sys.executable, str(HERE.parent / "p18z83" / "normals.py"), str(out)],
                                      capture_output=True, text=True, check=True).stdout)
    edges = [e.get("edge_mm_p50_max") for e in canth.get("eyes", canth.get("per_eye", []))] if isinstance(
        canth, dict) else canth
    print(name, hashlib.sha256(raw).hexdigest()[:12], "locked", json.loads(rep.read_text()).get("faceLockedVertices"),
          "prim0 tris", n, "total", 42912 + n - 7461, "canthus", edges, flush=True)
    return raw


if "--whole" in sys.argv:
    print("whole == a11f350370a9:", hashlib.sha256(run("whole", [])).hexdigest()[:12] == "a11f350370a9")
for r in [a for a in sys.argv[1:] if not a.startswith("--")]:
    run(f"r{r}", ["--face-lock-radius", r])
