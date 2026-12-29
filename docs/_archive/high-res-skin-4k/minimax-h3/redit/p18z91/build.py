"""Item 18z91: the partner's face-locked GLB through humanoid-chain/facelock-graft-chain.py (not shipped).
  python3 redit/p18z91/build.py   (from redit/p18z91) -> work/partner-facelock.glb"""
import subprocess
import sys
from pathlib import Path

import glbio

W = (Path(__file__).parent / "work").resolve()
W.mkdir(exist_ok=True)
(W / "partner-head.glb").write_bytes(glbio.git_glb("HEAD"))
subprocess.run([sys.executable, "-I", "tools/openclinxr/asset-pipeline/humanoid-chain/facelock-graft-chain.py",
                "--actor", "mpfb-family-partner-adult", "--pre", str(W / "partner-head.glb"),
                "--out", str(W / "partner-facelock.glb")], cwd=glbio.subprocess.run(
                    ["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip(), check=True)
for name in ("partner-head.glb", "partner-facelock.glb"):
    prims = glbio.body_prims((W / name).read_bytes())
    js, _ = glbio.parse((W / name).read_bytes())
    tot = sum(js["accessors"][p["indices"]]["count"] // 3 for m in js["meshes"] for p in m["primitives"] if "indices" in p)
    print(name, "prim0 verts", len(prims[0]["cols"][0][1]), "tris", len(prims[0]["idx"]), "total tris", tot)
