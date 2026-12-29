"""Item 18z75: 1:1 shipped -r126m | candidate eye crops (720 x 320 per eye) from r/<actor>-{before,<tag>}.png, eye
centres from r/<actor>-measure.json; writes ab-<actor>-<tag>.png and prints changed px (any channel > 8/255).
  python3 redit/p18z75/ab.py <actor> <tag>"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
actor, tag = sys.argv[1:3]
eyes = json.loads((HERE / f"r/{actor}-measure.json").read_text())["eyes"]
b, a = (np.asarray(Image.open(HERE / f"r/{actor}-{t}.png").convert("RGB")) for t in ("before", tag))
print(f"{actor}: px changed {int((np.abs(a.astype(int) - b.astype(int)) > 8).any(-1).sum())}")
rows = []
for e in eyes:
    cx, cy = e["centre_px"]
    y0, x0 = cy - 160, cx - 360
    rows.append(np.hstack([b[y0:y0 + 320, x0:x0 + 720], np.full((320, 6, 3), 255, np.uint8), a[y0:y0 + 320, x0:x0 + 720]]))
Image.fromarray(np.vstack([rows[0], np.full((6, rows[0].shape[1], 3), 255, np.uint8), rows[1]])).save(
    HERE / f"ab-{actor}-{tag}.png")
