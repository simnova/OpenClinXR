"""1:1 before/after eye crops per actor and view from one glb-grade run (assets <actor>-before and <actor>).
Crop = changed-pixel bbox + 12 px (rows under the 150 px header label only). Prints px changed, mean/min dL*,
px darker than -3 L*, px brighter than +1 L*. Usage: python3 ab.py <run> <out_dir>"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

run, out = sys.argv[1:3]
CAST = ["mpfb-peds-nurse-kevin", "mpfb-ob-patient-aisha", "mpfb-family-partner-adult", "mpfb-clinical-physician-adult"]


def lstar(rgb):
    c = rgb.astype(float) / 255
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    y = lin @ np.array([0.2126, 0.7152, 0.0722])
    return np.where(y > 216 / 24389, 116 * np.cbrt(y) - 16, y * 24389 / 27)


Path(out).mkdir(parents=True, exist_ok=True)
for actor in CAST:
    for view in ("front_lit", "three_quarter_lit"):
        ib, ia = (np.asarray(Image.open(f"{run}/assets/{a}/{view}.png").convert("RGB"))
                  for a in (f"{actor}-before", actor))
        ch = (ib != ia).any(-1)
        ch[:150] = False
        ys, xs = np.nonzero(ch)
        if not len(xs):
            print(actor, view, "no change")
            continue
        dl = (lstar(ia) - lstar(ib))[ch]
        box = (max(xs.min() - 12, 0), max(ys.min() - 12, 0), xs.max() + 13, ys.max() + 13)
        cb, ca = (Image.fromarray(x).crop(box) for x in (ib, ia))
        w, h = cb.size
        sheet = Image.new("RGB", (w, 2 * h + 4), (255, 255, 255))
        sheet.paste(cb, (0, 0))
        sheet.paste(ca, (0, h + 4))
        sheet.save(f"{out}/{actor}-{view}-1x.png")
        sheet.resize((w * 4, (2 * h + 4) * 4), Image.NEAREST).save(f"{out}/{actor}-{view}-x4.png")
        print(f"{actor} {view}: px {int(ch.sum())}, mean dL* {dl.mean():+.2f}, min {dl.min():+.2f}, "
              f"darker>3 {int((dl < -3).sum())}, brighter>1 {int((dl > 1).sum())} (max {dl.max():+.1f}), box {box}")
