"""Item 18z81: Kevin's right inner corner (round-18 'pale grey diagonal streak', about x 1000-1160 y 1250-1430 of the
2560 closeup_face) at 1:1 and x3 (INTER_CUBIC) from closeup_face renders.

  python3 redit/p18z81/crop.py <out stem> <png> [<png> ...]   -> <out stem>-1x.png, <out stem>-x3.png (side by side)
"""
import sys

import cv2
import numpy as np

X0, Y0, X1, Y1 = 960, 1200, 1200, 1460
stem, pngs = sys.argv[1], sys.argv[2:]
crops = [cv2.imread(p)[Y0:Y1, X0:X1] for p in pngs]
gap = np.full((Y1 - Y0, 6, 3), 255, np.uint8)
cv2.imwrite(f"{stem}-1x.png", np.hstack([c for x in crops for c in (x, gap)][:-1]))
up = [cv2.resize(c, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC) for c in crops]
# wedge = the diagonal from the inner corner up onto the lid; skin = lid skin above it (crop coords x0 y0 x1 y1)
for name, (a, b, c, d) in {"wedge": (85, 145, 120, 168), "skin": (120, 95, 160, 120)}.items():
    for p, x in zip(pngs, crops):
        lab = cv2.cvtColor(x[b:d, a:c].astype(np.float32) / 255, cv2.COLOR_BGR2Lab).reshape(-1, 3)
        L, A, B = lab.mean(0)
        print(name, p.split("/redit/")[-1], f"L {L:.1f} a {A:.1f} b {B:.1f} C {np.hypot(A, B):.1f}")
cv2.imwrite(f"{stem}-x3.png", np.hstack([c for x in up for c in (x, np.full((up[0].shape[0], 6, 3), 255, np.uint8))][:-1]))
