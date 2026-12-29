"""Item 18z93: head-subtree joints of the partner's HEAD GLB with bind-pose positions (mm), and mesh names.
  python3 redit/p18z93/joints.py"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "p18z91"))
import glbio  # noqa: E402

glbio.NC["MAT4"] = 16

W = Path(__file__).resolve().parents[1] / "p18z91" / "work"
js, blob = glbio.parse((W / "partner-head.glb").read_bytes())
sk = js["skins"][0]
nodes = js["nodes"]
ibm = glbio.accessor(js, blob, sk["inverseBindMatrices"]).reshape(-1, 4, 4)
parent = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}
head = next(j for j in sk["joints"] if nodes[j]["name"] == "head")
for k, j in enumerate(sk["joints"]):
    n = j
    while n is not None and n != head:
        n = parent.get(n)
    if n == head:
        m = np.linalg.inv(ibm[k].T)
        print(k, nodes[j]["name"], np.round(m[:3, 3] * 1000, 1))
print([m["name"] for m in js["meshes"]])
