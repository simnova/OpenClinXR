"""Item 18z80: 1:1 eye crops (720 x 320 per eye) of r/<actor>-k<size>.png side by side (p18z77/ab.py layout),
eye centres from redit/p18z75/r/<actor>-measure.json; writes ab-<actor>.png. Per eye and size prints the
catchlight (sRGB luma >= 200 within 200 px of the eye centre): area px, bbox w x h, centroid offset from the
centre, and its px inside the pupil (luma < 40 disc in the first size, equivalent radius printed).
  python3 redit/p18z80/ab.py <actor> <size> [<size> ...]   (first size is the reference)"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
actor, sizes = sys.argv[1], sys.argv[2:]
eyes = json.loads((HERE.parent / f"p18z75/r/{actor}-measure.json").read_text())["eyes"]
ims = [np.asarray(Image.open(HERE / f"r/{actor}-k{s}.png").convert("RGB")) for s in sizes]
H, W, _ = ims[0].shape
yy, xx = np.mgrid[0:H, 0:W]
lums = [im.astype(float) @ [0.2126, 0.7152, 0.0722] for im in ims]
rows = []
for i, e in enumerate(eyes):
    cx, cy = e["centre_px"]
    rr = np.hypot(xx - cx, yy - cy)
    near = rr < 200
    pupil = near & (rr < 100) & (lums[-1] < 40)  # smallest key leaves the pupil least veiled
    print(f"{actor} eye {i} pupil {int(pupil.sum())} px, r_eq {np.sqrt(pupil.sum() / np.pi):.0f}")
    for s, lum in zip(sizes, lums):
        cl = near & (lum >= 200)
        ys, xs = np.nonzero(cl)
        if len(xs) == 0:
            print(f"  k{s:5s} no catchlight")
            continue
        print(f"  k{s:5s} area {len(xs):5d}  bbox {np.ptp(xs) + 1:3d} x {np.ptp(ys) + 1:3d}"
              f"  centroid {xs.mean() - cx:+5.0f} {ys.mean() - cy:+5.0f}  on pupil {int((cl & pupil).sum()):4d}")
    y0, x0 = cy - 160, cx - 360
    sep = np.full((320, 6, 3), 255, np.uint8)
    parts = []
    for im in ims:
        parts += [im[y0:y0 + 320, x0:x0 + 720], sep]
    rows.append(np.hstack(parts[:-1]))
Image.fromarray(np.vstack([rows[0], np.full((6, rows[0].shape[1], 3), 255, np.uint8), rows[1]])).save(
    HERE / f"ab-{actor}.png")
