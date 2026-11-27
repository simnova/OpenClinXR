"""Item 18z91: which columns differ between a decimated row and the pooled rows of the same blender vertex.
  python3 redit/p18z91/rowdiff.py <rev> <prim> <vi>...   (from redit/p18z91)"""
import sys

import numpy as np

import glbio
import recon

pool = recon.Pool()
rev, k = sys.argv[1], int(sys.argv[2])
p = glbio.body_prims(glbio.git_glb(rev))[k]
src = glbio.body_prims(glbio.git_glb(recon.POOL_REV))
uvk = lambda a: (round(float(a[0]), 4), round(float(a[1]), 4))
for vi in map(int, sys.argv[3:]):
    cand = [v for v, x in pool.vi.items() if x == vi]
    cols = dict(p["cols"])
    rows = [i for i, xyz in enumerate(cols["POSITION"]) if any(np.array_equal(xyz, pool.pos[c]) for c in cand)]
    for i in rows:
        for c in cand:
            if uvk(cols["TEXCOORD_0"][i]) != uvk(pool.uv[c]):
                continue
            # pooled record split back into columns via the first source primitive holding it
            for sk, sp in enumerate(src):
                rec = glbio.records(sp)
                j = next((j for j, r in enumerate(rec) if pool.rec_id[r] == c), None)
                if j is None:
                    continue
                diff = [name for (name, a), (_, b) in zip(p["cols"], sp["cols"]) if a[i].tobytes() != b[j].tobytes()]
                print(f"vi {vi} {rev} prim {k} row {i} vs pool src prim {sk} row {j}: differ in {diff[:8]}")
                for name in diff[:3]:
                    print("   ", name, dict(p["cols"])[name][i], dict(sp["cols"])[name][j])
                break
