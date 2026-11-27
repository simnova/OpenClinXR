"""Item 18z91: write the partner body reconstruction map for humanoid-chain/body_recon.py.
  python3 redit/p18z91/mkmap.py   (from redit/p18z91)
Per 0f460d098 body primitive: its undecimated rows and triangles as references into the 0f1d0b9c6^ body
(src_prim * 65536 + src_row, src_prim * 65536 + src_tri), in exporter order (prove.py)."""
import json

import numpy as np

import glbio
import prove
import recon

pool = recon.Pool()
labels = np.array(json.loads((recon.HERE / "labels-0f460d098.json").read_text())["label"])
src = glbio.body_prims(glbio.git_glb(recon.POOL_REV))
row_ref = {}
for k, rid in enumerate(pool.rows):
    for r, v in enumerate(rid):
        row_ref.setdefault(v, k * 65536 + r)
tri_ref = {}
for k, p in enumerate(src):
    rid = pool.rows[k]
    for t, tri in enumerate(p["idx"]):
        tri_ref[tuple(rid[i] for i in tri)] = k * 65536 + t
kf = pool.key(recon.ORDER)
prims = []
for k in range(len(src)):
    used, tris = pool.build(labels, k, kf)
    prims.append({"rows": [row_ref[int(v)] for v in used],
                  "tris": [tri_ref[tuple(int(used[i]) for i in t)] for t in tris]})
out = prove.lv.ROOT + "/tools/openclinxr/asset-pipeline/humanoid-chain/partner-body-recon-0f460d098.json"
doc = {"why": "mpfb-family-partner-adult undecimated body as the 0f460d098 rebake exported it (item 18z91): rows and "
              "triangles of each body primitive as src_prim*65536+index into the 0f1d0b9c6^ body",
       "pool": recon.POOL_REV, "actor": "mpfb-family-partner-adult", "prims": prims}
with open(out, "w") as f:
    f.write(json.dumps(doc, separators=(",", ":")) + "\n")
print(out, [(len(p["rows"]), len(p["tris"])) for p in prims])
