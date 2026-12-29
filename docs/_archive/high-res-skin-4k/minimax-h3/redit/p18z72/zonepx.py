"""Item 18z72: rendered pixels of the plica, papilla and pit zones (from the --debug flat-colour render) and their
Lab in the shipped render against a 4 px ring of surrounding pixels.

  python3 redit/p18z72/zonepx.py   (from the station dir; needs <run>/redit/p18z72/r/{dbg,new}-closeup_face_lit.png)
"""
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

sys.path.insert(0, str(Path(__file__).parent))
from crop import ACTORS, X0, X1, Y0, Y1  # noqa: E402

HUE = {"plica": (80, 100), "papilla": (22, 38), "pit": (140, 165), "caruncle": (50, 70)}   # OpenCV hue of the debug colours
for name, (run, _) in ACTORS.items():
    d = STORE / run / "redit/p18z72/r"
    dbg = cv2.imread(str(d / "dbg-closeup_face_lit.png"))[Y0:Y1, X0:X1]
    new = cv2.imread(str(d / "new-closeup_face_lit.png"))[Y0:Y1, X0:X1]
    hsv = cv2.cvtColor(dbg, cv2.COLOR_BGR2HSV).astype(int)
    lab = cv2.cvtColor(new.astype(np.float32) / 255, cv2.COLOR_BGR2Lab)
    painted = np.abs(dbg.astype(int) - new.astype(int)).max(axis=2) > 40   # iris and skin are the same in both renders
    any_zone = np.zeros(hsv.shape[:2], bool)
    masks = {}
    for k, (h0, h1) in HUE.items():
        masks[k] = painted & (hsv[..., 0] >= h0) & (hsv[..., 0] <= h1) & (hsv[..., 1] > 110) & (hsv[..., 2] > 50)
        any_zone |= masks[k]
    for k in ("plica", "papilla", "pit"):
        for side, sl in (("R", slice(0, (X1 - X0) // 2)), ("L", slice((X1 - X0) // 2, None))):
            m = np.zeros_like(masks[k])
            m[:, sl] = masks[k][:, sl]
            if not m.any():
                print(name, side, k, "0 px")
                continue
            ring = cv2.dilate(m.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool) & ~any_zone
            zi, ri = lab[m].mean(0), lab[ring].mean(0)
            ys, xs = m.nonzero()
            print(name, side, k, f"{int(m.sum())} px, bbox {xs.max() - xs.min() + 1}x{ys.max() - ys.min() + 1} at ({xs.min()},{ys.min()})",
                  "zone L %.1f a %.1f b %.1f | ring L %.1f a %.1f b %.1f | dL %+.1f" % (*zi, *ri, zi[0] - ri[0]))
