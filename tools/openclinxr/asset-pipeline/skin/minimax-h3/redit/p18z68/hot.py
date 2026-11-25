"""Item 18z68: Lab of the 40 highest-chroma red-hue pixels in each canthus box (old, new), plus the box's skin median.

  python3 redit/p18z68/hot.py <render dir> <x0> <y0> <Rcx0> <Lcx0> <cy0>   (band origin + band-coord boxes, 160 px)
"""
import sys
from pathlib import Path

import cv2
import numpy as np

d = Path(sys.argv[1])
x0, y0, rx, lx, cy = (int(v) for v in sys.argv[2:7])
for n in ("old", "new"):
    lab = cv2.cvtColor(cv2.imread(str(d / f"{n}-closeup_face_lit.png")).astype(np.float32) / 255, cv2.COLOR_BGR2LAB)
    for side, cx in (("R", rx), ("L", lx)):
        box = lab[y0 + cy:y0 + cy + 160, x0 + cx:x0 + cx + 160].reshape(-1, 3)
        hue = np.degrees(np.arctan2(box[:, 2], box[:, 1])) % 360
        c = np.where((hue < 50) | (hue > 330), np.hypot(box[:, 1], box[:, 2]), 0)   # red hues only, not the iris
        top = box[np.argsort(c)[-40:]].mean(axis=0)
        med = np.median(box, axis=0)
        h = lambda v: float(np.degrees(np.arctan2(v[2], v[1])) % 360)
        print(n, side, "hot L %.1f C %.1f h %.1f" % (top[0], np.hypot(top[1], top[2]), h(top)),
              "| skin L %.1f C %.1f h %.1f" % (med[0], np.hypot(med[1], med[2]), h(med)))
