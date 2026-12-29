"""Item 18z93: the partner's eye-bounded face-locked GLB through facelock-graft-chain.py (lock_radius_mm 22).
  python3 redit/p18z93/build.py -> work/partner-facelock.glb; prints rung/graft/lash shas, prim 0 and total tris."""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "p18z91"))
import glbio  # noqa: E402

W = HERE / "work"
W.mkdir(exist_ok=True)
ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
(W / "partner-head.glb").write_bytes(glbio.git_glb("HEAD"))
subprocess.run([sys.executable, "-I", "tools/openclinxr/asset-pipeline/humanoid-chain/facelock-graft-chain.py",
                "--actor", "mpfb-family-partner-adult", "--pre", str(W / "partner-head.glb"),
                "--out", str(W / "partner-facelock.glb")], cwd=ROOT, check=True)
for name in ("partner-head.glb", "partner-facelock.glb"):
    raw = (W / name).read_bytes()
    js, _ = glbio.parse(raw)
    tot = sum(js["accessors"][p["indices"]]["count"] // 3 for m in js["meshes"] for p in m["primitives"]
              if "indices" in p)
    print(name, "prim0 tris", len(glbio.body_prims(raw)[0]["idx"]), "total tris", tot)
