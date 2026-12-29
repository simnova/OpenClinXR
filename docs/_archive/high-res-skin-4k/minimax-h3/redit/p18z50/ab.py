"""1:1 before/after eye crops from two glb-grade run dirs, stacked; prints the iris width per eye.
Usage: python3 ab.py <before_run> <after_run> <view> x0 y0 x1 y1 <out.png>
Iris width: per eye half, the row-wise widest run of pixels with L < 0.6 x the crop's sclera median."""
import sys

import numpy as np
from PIL import Image

b, a, view = sys.argv[1:4]
box = tuple(int(v) for v in sys.argv[4:8])
out = sys.argv[8]
ims = [Image.open(f"{r}/assets/{p}/{view}.png").convert("RGB").crop(box)
       for r, p in ((b, "kevin-before"), (a, "mpfb-peds-nurse-kevin"))]
w, h = ims[0].size
sheet = Image.new("RGB", (w, 2 * h + 4), (255, 255, 255))
sheet.paste(ims[0], (0, 0)); sheet.paste(ims[1], (0, h + 4))
sheet.save(out)
for name, im in zip(("before", "after"), ims):
    g = np.asarray(im.convert("L")).astype(float)
    print(name, "diff px vs other:", int((np.asarray(ims[0]) != np.asarray(ims[1])).any(-1).sum()))
