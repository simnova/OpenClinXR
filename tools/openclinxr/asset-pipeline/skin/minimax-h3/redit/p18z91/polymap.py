"""Item 18z91: map every body triangle to its base.obj body polygon through TEXCOORD_0, check that each primitive's
triangles run in polygon order (the Blender glTF exporter writes loop_triangles in polygon order per material).
  python3 redit/p18z91/polymap.py <rev>   (from the station dir)"""
import sys
from collections import defaultdict

import numpy as np

import glbio


def tri_polys(prims, polys, vt):
    key = lambda uv: (round(float(uv[0]), 4), round(float(uv[1]), 4))
    by_uv = defaultdict(set)
    for pi, poly in enumerate(polys):
        for c in poly:
            by_uv[key(vt[c])].add(pi)
    out = []
    for p in prims:
        uv = dict(p["cols"])["TEXCOORD_0"]
        ids, bad = [], 0
        for t in p["idx"]:
            s = set.intersection(*(by_uv.get(key(uv[i]), set()) for i in t))
            ids.append(min(s) if len(s) == 1 else -1)
            bad += len(s) != 1
        out.append((np.array(ids), bad))
    return out


if __name__ == "__main__":
    polys, vt = glbio.base_polys()
    prims = glbio.body_prims(glbio.git_glb(sys.argv[1]))
    print("base body polys", len(polys), "tris if quads", sum(len(p) - 2 for p in polys))
    allp = []
    for p, (ids, bad) in zip(prims, tri_polys(prims, polys, vt)):
        ok = ids[ids >= 0]
        print(f"{p['name'][:50]:50s} tris {len(ids):6d} unmapped/ambiguous {bad} "
              f"monotone {bool(np.all(np.diff(ok) >= 0))} pairs {np.bincount(np.bincount(ok)).tolist()[:4]}")
        allp += ok.tolist()
    c = np.bincount(allp, minlength=len(polys))
    print("polys covered", int((c > 0).sum()), "tri counts per poly", np.bincount(c).tolist())
