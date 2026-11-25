"""Item 18z86: body prim 0 vertex and triangle counts by height band (rest pose), to see where the locked rung
spent its triangle budget.   python3 redit/p18z86/budget.py <glb|git:ref> [...]   (from the station dir)"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cmp import load  # noqa: E402
from seam import arr  # noqa: E402

BANDS = [("head>1.50", 1.50, 9), ("neck/shoulder 1.30-1.50", 1.30, 1.50), ("torso/arms 0.90-1.30", 0.90, 1.30),
         ("hips/legs 0.40-0.90", 0.40, 0.90), ("shins/feet <0.40", -9, 0.40)]
for src in sys.argv[1:]:
    doc, blob = load(src)
    body = next(m for m in doc["meshes"] if m["name"].endswith("_body"))
    p = body["primitives"][0]
    P = arr(doc, blob, p["attributes"]["POSITION"]).astype(np.float64)
    F = arr(doc, blob, p["indices"]).reshape(-1, 3).astype(np.int64)
    cy = P[F, 1].mean(axis=1)
    hands = (np.abs(P[F, 0].mean(axis=1)) > 0.4)
    row = []
    for name, *rng in BANDS:
        lo, hi = (rng[0], 9) if len(rng) == 1 else rng
        m = (cy > lo) & (cy <= hi)
        row.append(f"{name}: {int(m.sum())} tris")
    print(src, len(P), "verts", len(F), "tris |", "; ".join(row), f"; |x|>0.4 (hands): {int(hands.sum())} tris")
