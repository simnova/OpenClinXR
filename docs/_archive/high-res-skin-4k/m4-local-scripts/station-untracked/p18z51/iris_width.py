"""Iris width in px per eye from an ab.py 1x sheet (top = before, bottom = after).
Per eye half: the pupil row (darkest pixel), then the contiguous run around the pupil darker than
0.75 x the brightest pixel on that row (the sclera). Usage: python3 iris_width.py <sheet.png>..."""
import sys

import numpy as np
from PIL import Image

for path in sys.argv[1:]:
    g = np.asarray(Image.open(path).convert("L")).astype(float)
    h = (g.shape[0] - 4) // 2
    out = []
    for name, im in (("before", g[:h]), ("after", g[h + 4:])):
        w = im.shape[1]
        widths = []
        for x0, x1 in ((0, w // 2), (w // 2, w)):
            e = im[:, x0:x1]
            y, x = np.unravel_index(np.argmin(e), e.shape)
            row = e[y]
            thr = 0.75 * row.max()
            lo = x
            while lo > 0 and row[lo - 1] < thr:
                lo -= 1
            hi = x
            while hi < len(row) - 1 and row[hi + 1] < thr:
                hi += 1
            widths.append(hi - lo + 1)
        out.append(f"{name} {widths}")
    print(path.rsplit("/", 1)[-1], "; ".join(out))
