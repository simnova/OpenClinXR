"""Item 18z86: open edges of the visible skin (body prims whose material is mpfb_skin_*), welded by position (1e-6 m).
An edge used by one visible skin triangle is a hole or the garment-hidden border. Reports counts by height band.
  python3 redit/p18z86/seam.py <glb|git:ref> [...]   (from the station dir)"""
import sys
from collections import Counter
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cmp import load  # noqa: E402
from graft import CS, NC  # noqa: E402

DT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}


def arr(doc, blob, i):
    a = doc["accessors"][i]
    bv = doc["bufferViews"][a["bufferView"]]
    n, sz = NC[a["type"]], NC[a["type"]] * CS[a["componentType"]]
    st = bv.get("byteStride", 0) or sz
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    raw = b"".join(blob[off + k * st:off + k * st + sz] for k in range(a["count"]))
    return np.frombuffer(raw, DT[a["componentType"]]).reshape(-1, n)


for src in sys.argv[1:]:
    doc, blob = load(src)
    body = next(m for m in doc["meshes"] if m["name"].endswith("_body"))
    pts, tris = [], []
    for p in body["primitives"]:
        if not doc["materials"][p["material"]]["name"].startswith("mpfb_skin"):
            continue
        pos = arr(doc, blob, p["attributes"]["POSITION"]).astype(np.float64)
        idx = arr(doc, blob, p["indices"]).reshape(-1, 3).astype(np.int64)
        tris.append(idx + sum(len(x) for x in pts))
        pts.append(pos)
    P, F = np.concatenate(pts), np.concatenate(tris)
    _, weld = np.unique(np.round(P / 1e-6).astype(np.int64), axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    W = weld[F]
    e = Counter()
    for a, b, c in W:
        for u, v in ((a, b), (b, c), (c, a)):
            e[(min(u, v), max(u, v))] += 1
    rep = np.zeros(weld.max() + 1, np.int64)
    rep[weld] = np.arange(len(weld))
    opn = [k for k, n in e.items() if n == 1]
    ys = np.array([(P[rep[u], 1] + P[rep[v], 1]) / 2 for u, v in opn])
    bands = {"head>1.55": ys > 1.55, "neck1.40-1.55": (ys > 1.40) & (ys <= 1.55), "below": ys <= 1.40}
    nm = [k for k, n in e.items() if n > 2]
    print(src, "skin tris", len(F), "open edges", len(opn), {k: int(v.sum()) for k, v in bands.items()},
          "nonmanifold", len(nm))
    for u, v in nm:
        print("   nonmanifold edge", e[(u, v)], np.round((P[rep[u]] + P[rep[v]]) / 2, 4).tolist())
