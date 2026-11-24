"""1:1 before/after eye crops per actor from two glb-grade runs; the crop box is the changed-pixel bbox + 12 px.
Prints changed px, the box, and per eye the widest row run of iris pixels (L < 0.6 x the crop's bright median).
Usage: python3 ab.py <before_run> <after_run> <view> <out_dir>"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

b, a, view, out = sys.argv[1:5]
PAIRS = [("aisha-before", "mpfb-ob-patient-aisha"), ("partner-before", "mpfb-family-partner-adult"),
         ("physician-before", "mpfb-clinical-physician-adult")]


def iris_widths(im):
    g = np.asarray(im.convert("L")).astype(float)
    bright = np.median(g[g > np.percentile(g, 75)])
    dark = g < 0.6 * bright
    h, w = dark.shape
    res = []
    for half in (dark[:, : w // 2], dark[:, w // 2:]):
        best = 0
        for row in half:
            run = cur = 0
            for v in row:
                cur = cur + 1 if v else 0
                run = max(run, cur)
            best = max(best, run)
        res.append(best)
    return res


for pb, pa in PAIRS:
    ib = np.asarray(Image.open(f"{b}/assets/{pb}/{view}.png").convert("RGB"))
    ia = np.asarray(Image.open(f"{a}/assets/{pa}/{view}.png").convert("RGB"))
    diff = (np.abs(ib.astype(int) - ia.astype(int)).max(-1) > 8)
    diff[:150] = False  # the header label carries the asset name
    ys, xs = np.nonzero(diff)
    if len(xs) == 0:
        print(pa, "no change")
        continue
    box = (max(xs.min() - 12, 0), max(ys.min() - 12, 0), xs.max() + 13, ys.max() + 13)
    cb, ca = (Image.fromarray(x).crop(box) for x in (ib, ia))
    w, h = cb.size
    sheet = Image.new("RGB", (w, 2 * h + 4), (255, 255, 255))
    sheet.paste(cb, (0, 0))
    sheet.paste(ca, (0, h + 4))
    Path(out).mkdir(parents=True, exist_ok=True)
    sheet.save(f"{out}/{pa}-{view}-1x.png")
    sheet.resize((w * 4, (2 * h + 4) * 4), Image.NEAREST).save(f"{out}/{pa}-{view}-x4.png")
    print(pa, view, "changed px", int(diff.sum()), "box", box, "iris run before", iris_widths(cb), "after", iris_widths(ca))
