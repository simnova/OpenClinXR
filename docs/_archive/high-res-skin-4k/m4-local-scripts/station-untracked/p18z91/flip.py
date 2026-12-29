"""Item 18z91: single-polygon flips between primitives 0 and 2 on labels-cover.npy, scored by rows equal on prim 0.
  python3 redit/p18z91/flip.py   (from redit/p18z91)"""
from pathlib import Path

import numpy as np

import glbio
import recon
import split

HERE = Path(__file__).parent
pool = recon.Pool()
dec = glbio.body_prims(glbio.git_glb(split.TARGET))
lab = np.load(HERE / "labels-cover.npy")
kf = pool.key(recon.ORDER)
hits = split.cover(pool, dec)
amb = np.flatnonzero(hits.sum(1) != 1)
print("ambiguous", [(int(p), int(pool.label[p]), int(lab[p]), np.flatnonzero(hits[p]).tolist()) for p in amb])
# polygons labelled 0 or 2 that share a blender vertex with the other label
pv = [{pool.vi[v] for t in pool.tris[pi] for v in t} for pi in range(len(lab))]
v0 = set().union(*(pv[pi] for pi in np.flatnonzero(lab == 0)))
v2 = set().union(*(pv[pi] for pi in np.flatnonzero(lab == 2)))
border = [pi for pi in np.flatnonzero((lab == 0) | (lab == 2)) if pv[pi] & (v2 if lab[pi] == 0 else v0)]
cand = sorted(set(amb.tolist()) | set(border))
print("candidates", len(cand))
base = recon.run(pool, lab, 0, dec[0], kf)
print("base prim 0", base)
best = []
for pi in cand:
    trial = lab.copy()
    trial[pi] = 2 if lab[pi] == 0 else 0 if lab[pi] == 2 else 0
    r = recon.run(pool, trial, 0, dec[0], kf)
    if r[2] > base[2] or r[3]:
        best.append((r, int(pi), int(lab[pi]), int(trial[pi])))
        print("improves", pi, lab[pi], "->", trial[pi], r, flush=True)
np.save(HERE / "flip-best.npy", np.array([b[1] for b in best]))
