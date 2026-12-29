"""Item 18z92: body primitive 0 triangles by dominant joint of their vertices (all three under the head joint =
locked class), shipped vs face-locked build; which head sub-joints carry the locked triangles.
  python3 redit/p18z92/jointtris.py   (from redit/p18z92)"""
import sys
from collections import Counter
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "p18z91"))
import glbio  # noqa: E402

W = Path(__file__).resolve().parents[1] / "p18z91" / "work"


def classes(raw):
    js, blob = glbio.parse(raw)
    (bi,) = [i for i, m in enumerate(js["meshes"]) if m["name"].endswith("_body")]
    p = js["meshes"][bi]["primitives"][0]
    jn = glbio.accessor(js, blob, p["attributes"]["JOINTS_0"]).astype(int)
    wt = glbio.accessor(js, blob, p["attributes"]["WEIGHTS_0"]).astype(float)
    idx = glbio.accessor(js, blob, p["indices"]).reshape(-1, 3)
    skin = js["skins"][0]
    nodes = js["nodes"]
    names = [nodes[j]["name"] for j in skin["joints"]]
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            parent[c] = i
    head = next(j for j in skin["joints"] if nodes[j]["name"] == "head")

    def under(node):
        while node is not None:
            if node == head:
                return True
            node = parent.get(node)
        return False

    dom = jn[np.arange(len(jn)), wt.argmax(1)]
    vnames = np.array([names[d] for d in dom])
    vlock = np.array([under(skin["joints"][d]) for d in dom])
    tl = vlock[idx].all(1)
    # lid margin: body vertices within 3 mm of an eyelash vertex
    (li,) = [i for i, m in enumerate(js["meshes"]) if "eyelash" in m["name"].lower()]
    lash = glbio.accessor(js, blob, js["meshes"][li]["primitives"][0]["attributes"]["POSITION"]).astype(float)
    pos = glbio.accessor(js, blob, p["attributes"]["POSITION"]).astype(float)
    dmin = np.array([np.sqrt(((lash - v) ** 2).sum(1)).min() for v in pos])
    return len(idx), tl.sum(), Counter(vnames[idx[tl, 0]]), Counter(vnames[dmin < 0.003])


for name in ("partner-head.glb", "partner-facelock.glb"):
    n, nl, c, lid = classes((W / name).read_bytes())
    print(name, "prim0 tris", n, "all-head tris", nl)
    print("  ", c.most_common(14))
    print("   lid-margin verts by dominant joint", lid.most_common())
