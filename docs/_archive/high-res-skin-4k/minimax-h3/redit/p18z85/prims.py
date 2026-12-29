"""Item 18z85: body primitives of the face-locked rung against the shipped HB-05 rung (f6b335392).
  python3 redit/p18z85/prims.py   (from the station dir)"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.argv = sys.argv[:1]
from levels import GLB, body_hashes, git  # noqa: E402

ship = body_hashes(git("show", f"f6b335392:{GLB}"))
for tag, d in (("lock", "glb"), ("nolock", "glb-nolock")):
    cur = body_hashes((HERE / d / "kevin-435d85314-fp-r0.3.glb").read_bytes())
    prims = sorted({k.split(":")[0] + ":" + k.split(":")[1] for k in ship})
    for p in prims:
        keys = [k for k in ship if k.startswith(p + ":")]
        same = sum(ship[k] == cur.get(k) for k in keys)
        print(tag, p, f"{same}/{len(keys)} accessors equal", "verts", ship[f"{p}:POSITION"].split("/")[1], "->",
              cur.get(f"{p}:POSITION", "-/-").split("/")[1])
