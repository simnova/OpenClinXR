"""Item 18z61: 1:1 before | after eye crops from the 2000 px Cycles eye-band renders (beauty-before, beauty-after).
Crop 560 x 240 around each eye centre (head-measure centres scaled 3000 -> 2000); one sheet per actor, rows = eyes.
Prints px changed (any channel > 8/255) and mean/min dL* over them."""
import json
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).parent
meas = json.loads((HERE / "head-measure/measure.json").read_text())


def lstar(rgb):
    c = rgb.astype(float) / 255
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    y = lin @ np.array([0.2126, 0.7152, 0.0722])
    return np.where(y > 216 / 24389, 116 * np.cbrt(y) - 16, y * 24389 / 27)


for actor, eyes in meas.items():
    b, a = (np.asarray(Image.open(HERE / t / f"{actor}.png").convert("RGB")) for t in ("beauty-before", "beauty-after"))
    ch = (np.abs(a.astype(int) - b.astype(int)) > 8).any(-1)
    dl = (lstar(a) - lstar(b))[ch]
    print(f"{actor}: px changed {int(ch.sum())}, mean dL* {dl.mean():+.2f}, min {dl.min():+.2f}, max {dl.max():+.2f}")
    rows = []
    for e in eyes:
        cx, cy = (round(v * 2000 / 3000) for v in e["centre_px"])
        box = (cx - 280, cy - 120, cx + 280, cy + 120)
        rows.append(np.hstack([b[box[1]:box[3], box[0]:box[2]], np.full((240, 6, 3), 255, np.uint8),
                               a[box[1]:box[3], box[0]:box[2]]]))
    Image.fromarray(np.vstack([rows[0], np.full((6, rows[0].shape[1], 3), 255, np.uint8), rows[1]])).save(
        HERE / f"ab-{actor}.png")
