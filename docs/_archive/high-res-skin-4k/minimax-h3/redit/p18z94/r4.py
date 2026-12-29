"""Item 18z94: where the R4 partner defect triangle (HEAD body prim 0 triangle 6626) sits in the shipped build.
Matches triangles by their vertex position set; prints candidates with their dominant joints.
  python3 redit/p18z94/r4.py   (from the repo root)"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "p18z91"))
import glbio  # noqa: E402

T = 6626


def prim0(raw):
    p = glbio.body_prims(raw)[0]
    return p["idx"], dict(p["cols"])


old_idx, old = prim0(glbio.git_glb("HEAD"))
new_idx, new = prim0(Path(glbio.GLB).read_bytes())
key = sorted(map(tuple, old["POSITION"][old_idx[T]].round(6)))
print("HEAD tri", T, old_idx[T], key)
pos = new["POSITION"].round(6)
hits = [i for i, t in enumerate(new_idx) if sorted(map(tuple, pos[t])) == key]
print("exact position-set matches in the build:", hits)
for i in hits:
    print(i, new_idx[i], "uv", new["TEXCOORD_0"][new_idx[i]].tolist())
# nearest by centroid if no exact match
c = old["POSITION"][old_idx[T]].mean(0)
cent = new["POSITION"][new_idx].mean(1)
d = np.linalg.norm(cent - c, axis=1)
for i in np.argsort(d)[:5]:
    print("near", int(i), round(float(d[i]) * 1000, 3), "mm", new_idx[i].tolist())
