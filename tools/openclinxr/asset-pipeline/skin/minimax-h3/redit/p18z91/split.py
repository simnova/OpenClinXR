"""Item 18z91: infer the 0f460d098 per-polygon hide split and prove it through the #695 simplify.
  python3 redit/p18z91/split.py   (from redit/p18z91)
Label = the decimated 0f460d098 primitive whose UV triangles contain the polygon's UV centroid; polygons in no
or several primitives keep their 0f1d0b9c6^ label. Row evidence: every decimated row (exact record bytes) must be
used by a polygon of its primitive."""
import json
import sys
from pathlib import Path

import numpy as np

import glbio
import recon

TARGET = "0f460d098"


def cover(pool, dec):
    polys, vt = glbio.base_polys()
    cen = np.array([vt[list(p)].mean(0) for p in polys])
    hits = np.zeros((len(polys), len(dec)), bool)
    for k, p in enumerate(dec):
        uv = dict(p["cols"])["TEXCOORD_0"].astype(np.float64)
        for a, b, c in uv[p["idx"]]:
            lo, hi = np.minimum(np.minimum(a, b), c), np.maximum(np.maximum(a, b), c)
            m = np.flatnonzero(np.all((cen >= lo) & (cen <= hi), 1))
            if not len(m):
                continue
            q = cen[m]
            d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
            if d == 0:
                continue
            l1 = ((b[1] - c[1]) * (q[:, 0] - c[0]) + (c[0] - b[0]) * (q[:, 1] - c[1])) / d
            l2 = ((c[1] - a[1]) * (q[:, 0] - c[0]) + (a[0] - c[0]) * (q[:, 1] - c[1])) / d
            inside = (l1 >= 0) & (l2 >= 0) & (1 - l1 - l2 >= 0)
            hits[m[inside], k] = True
    return hits


def row_evidence(pool, labels, dec):
    """Per primitive: decimated rows whose record is not used by any polygon with that label."""
    out = []
    for k, p in enumerate(dec):
        used = {v for pi in np.flatnonzero(labels == k) for t in pool.tris[pi] for v in t}
        miss = [r for r in glbio.records(p) if pool.rec_id.get(r) not in used]
        out.append(len(miss))
    return out


if __name__ == "__main__":
    pool = recon.Pool()
    dec = glbio.body_prims(glbio.git_glb(TARGET))
    hits = cover(pool, dec)
    n = hits.sum(1)
    lab = pool.label.copy()
    one = n == 1
    lab[one] = hits[one].argmax(1)
    print("polygons covered by 0/1/2+ prims", int((n == 0).sum()), int(one.sum()), int((n >= 2).sum()))
    print("changed vs 0f1d0b9c6^", int((lab != pool.label).sum()), "label counts", np.bincount(lab, minlength=8).tolist())
    ch = np.flatnonzero(lab != pool.label)
    pairs = {}
    for pi in ch:
        pairs[(int(pool.label[pi]), int(lab[pi]))] = pairs.get((int(pool.label[pi]), int(lab[pi])), 0) + 1
    print("moves old->new", sorted(pairs.items()))
    print("rows without a polygon: old split", row_evidence(pool, pool.label, dec), "new", row_evidence(pool, lab, dec))
    kf = pool.key(recon.ORDER)
    for k in range(len(dec)):
        print(f"prim {k}:", recon.run(pool, lab, k, dec[k], kf))
    (Path(__file__).parent / "labels-0f460d098.json").write_text(json.dumps(
        {"why": "per base.obj body polygon: 0f460d098 body primitive index (split.py)", "names": pool.names,
         "label": lab.tolist()}, separators=(",", ":")) + "\n")
