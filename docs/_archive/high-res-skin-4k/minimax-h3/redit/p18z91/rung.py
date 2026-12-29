"""Item 18z91: the partner's face-locked rung from the reconstructed undecimated GLB (prove.py output).
  python3 redit/p18z91/rung.py   (from redit/p18z91)
nolock: --face-lock with a regex that matches no mesh must equal the unflagged run byte for byte.
lock: --face-lock '_body$'."""
import hashlib
import json
import os
import subprocess
from pathlib import Path

import glbio
import prove

D = Path(__file__).parent / "glb"
pre = (D / "partner-recon.glb").resolve()


def run(name, extra):
    out = (D / f"partner-{name}.glb").resolve()
    rep = (D / f"{name}-report.json").resolve()
    subprocess.run(["node", "tools/openclinxr/asset-pipeline/anny/optimize_glb_meshopt.mjs", "--input", str(pre),
                    "--output", str(out), "--report", str(rep), "--simplify-ratio", "0.4", "--simplify-error", "0.001",
                    "--simplify-only", *extra], cwd=prove.lv.ROOT, check=True, stdout=subprocess.DEVNULL,
                   env={**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"})
    r = json.loads(rep.read_text())
    raw = out.read_bytes()
    p0 = glbio.body_prims(raw)[0]
    print(name, hashlib.sha256(raw).hexdigest()[:12], len(raw), "tris", r["afterTriangles"], "locked",
          r.get("faceLockedVertices"), "prim0 verts", len(p0["cols"][0][1]), "tris", len(p0["idx"]))
    return raw


ctl = (D / "partner-recon-ctl.glb").read_bytes()
print("ctl", hashlib.sha256(ctl).hexdigest()[:12], len(ctl))
nolock = run("nolock", ["--face-lock", "^no-such-mesh$"])
print("nolock == ctl", nolock == ctl)
run("lock", ["--face-lock", "_body$"])
