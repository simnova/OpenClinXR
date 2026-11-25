"""Item 18z74: 1:1 before | after eye crops (720 x 320 per eye) from r/<actor>-{before,after}.png, eye centres from
r/<actor>-measure.json; writes ab-<actor>.png. Prints changed px (any channel > 8/255) and, per eye, the rendered
OKLab radial profile (median L*100, C*100, hue over the visible ring 2 px wide) for both renders.
  python3 redit/p18z74/ab.py <actor> [r0 r1 step]"""
import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, os.path.abspath(HERE / "../../../../eyes"))
from vitruvian_eye_resample import linear_to_oklab, srgb_to_linear  # noqa: E402

actor = sys.argv[1]
r0, r1, step = (int(v) for v in sys.argv[2:5]) if len(sys.argv) > 4 else (40, 150, 6)
eyes = json.loads((HERE / f"r/{actor}-measure.json").read_text())["eyes"]
b, a = (np.asarray(Image.open(HERE / f"r/{actor}-{t}.png").convert("RGB")) for t in ("before", "after"))
ch = (np.abs(a.astype(int) - b.astype(int)) > 8).any(-1)
print(f"{actor}: px changed {int(ch.sum())}")
H, W, _ = a.shape
yy, xx = np.mgrid[0:H, 0:W].astype(float)
labs = [linear_to_oklab(srgb_to_linear(im.astype(float) / 255).reshape(-1, 3)).reshape(H, W, 3) for im in (b, a)]
rows = []
for i, e in enumerate(eyes):
    cx, cy = e["centre_px"]
    rr = np.hypot(xx - cx, yy - cy)
    print(f"eye {i} centre {cx},{cy}   before: L C h   |   after: L C h")
    for r in range(r0, r1 + 1, step):
        sel = np.abs(rr - r) < 1.0
        out = []
        for lab in labs:
            v = lab[sel]
            L, aa, bb = (np.median(v[:, k]) for k in range(3))
            out.append(f"{L * 100:5.1f} {np.hypot(aa, bb) * 100:4.1f} {np.degrees(np.arctan2(bb, aa)) % 360:5.1f}")
        print(f"  r {r:3d}   {out[0]}   |   {out[1]}")
    box = (cx - 360, cy - 160, cx + 360, cy + 160)
    rows.append(np.hstack([b[box[1]:box[3], box[0]:box[2]], np.full((320, 6, 3), 255, np.uint8),
                           a[box[1]:box[3], box[0]:box[2]]]))
Image.fromarray(np.vstack([rows[0], np.full((6, rows[0].shape[1], 3), 255, np.uint8), rows[1]])).save(
    HERE / f"ab-{actor}.png")
