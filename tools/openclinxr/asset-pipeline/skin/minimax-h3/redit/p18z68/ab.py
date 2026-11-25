"""Item 18z68: old chain (top) vs new t17c chain (bottom) eye band at 1:1, plus x3 canthus crops.

  python3 redit/p18z68/ab.py <render dir> <x0> <y0> <x1> <y1> [<Rcx0> <Lcx0> <cy0>]   (canthus boxes 160 px, band coords)
"""
import sys
from pathlib import Path

import cv2
import numpy as np

d = Path(sys.argv[1])
x0, y0, x1, y1 = (int(v) for v in sys.argv[2:6])
a, b = (cv2.imread(str(d / f"{n}-closeup_face_lit.png"))[y0:y1, x0:x1] for n in ("old", "new"))
print(a.shape, float(np.abs(a.astype(int) - b.astype(int)).mean()))
cv2.imwrite(str(d / "ab-eyes.png"), np.vstack([a, np.full((6, a.shape[1], 3), 255, np.uint8), b]))
rx, lx, cy = (int(v) for v in sys.argv[6:9]) if len(sys.argv) > 8 else (280, 720, 200)
for side, cx0 in (("R", rx), ("L", lx)):
    ca, cb = a[cy:cy + 160, cx0:cx0 + 160], b[cy:cy + 160, cx0:cx0 + 160]
    diff = np.abs(ca.astype(int) - cb.astype(int)).max(axis=2)
    print(side, "px changed >2:", int((diff > 2).sum()), "max", int(diff.max()))
    up = [cv2.resize(c, None, fx=3, fy=3, interpolation=cv2.INTER_NEAREST) for c in (ca, cb)]
    cv2.imwrite(str(d / f"ab-canthus{side}-x3.png"), np.hstack([up[0], np.full((up[0].shape[0], 6, 3), 255, np.uint8), up[1]]))
