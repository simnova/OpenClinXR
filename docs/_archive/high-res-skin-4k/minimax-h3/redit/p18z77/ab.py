"""Item 18z77: 1:1 eye crops (720 x 320 per eye) of r/<actor>-<tag>.png side by side, eye centres from
redit/p18z75/r/<actor>-measure.json; writes ab-<actor>.png. Prints per eye the pupil-core disc (r 20 px about the
eye centre) sRGB luma p50/p90 and, per tag, px changed vs 'before' (any channel > 8/255) outside a 160 px disc.
  python3 redit/p18z77/ab.py <actor> <tag> [<tag> ...]   (first tag is the reference)"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
actor, tags = sys.argv[1], sys.argv[2:]
eyes = json.loads((HERE.parent / f"p18z75/r/{actor}-measure.json").read_text())["eyes"]
ims = [np.asarray(Image.open(HERE / f"r/{actor}-{t}.png").convert("RGB")) for t in tags]
H, W, _ = ims[0].shape
yy, xx = np.mgrid[0:H, 0:W]
rows = []
for i, e in enumerate(eyes):
    cx, cy = e["centre_px"]
    rr = np.hypot(xx - cx, yy - cy)
    core, outer = rr < 20, (rr > 160) & (rr < 360)
    for t, im in zip(tags, ims):
        lum = im.astype(float) @ [0.2126, 0.7152, 0.0722]
        ch = (np.abs(im.astype(int) - ims[0].astype(int)) > 8).any(-1)
        print(f"{actor} eye {i} {t:7s} pupil p50 {np.median(lum[core]):5.1f} p90 {np.percentile(lum[core], 90):5.1f}"
              f"   changed outside iris {int(ch[outer].sum())}")
    y0, x0 = cy - 160, cx - 360
    sep = np.full((320, 6, 3), 255, np.uint8)
    parts = []
    for im in ims:
        parts += [im[y0:y0 + 320, x0:x0 + 720], sep]
    rows.append(np.hstack(parts[:-1]))
Image.fromarray(np.vstack([rows[0], np.full((6, rows[0].shape[1], 3), 255, np.uint8), rows[1]])).save(
    HERE / f"ab-{actor}.png")
