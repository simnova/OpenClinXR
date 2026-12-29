"""Item 18z76: 1:1 right-eye crops (screen right) of one actor across the runtime rigs, one row each.
  python3 redit/p18z76/sheet.py <actor>   (from the station dir) -> r/<actor>-sheet.png"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent / "r"
RIGS = ["studio-capture", "portrait", "portrait-noenv", "portrait-notone", "portrait-env1", "portrait-env1-rough0.1"]
actor = sys.argv[1]
m = np.asarray(Image.open(HERE / f"{actor}-mask.png").convert("RGB"))
ys, xs = np.nonzero(m[:, 800:].max(-1) > 128)
box = (800 + xs.min() - 20, ys.min() - 20, 800 + xs.max() + 20, ys.max() + 20)
crops = [Image.open(HERE / f"{actor}-{r}.png").convert("RGB").crop(box) for r in RIGS]
w, h = crops[0].size
sheet = Image.new("RGB", (w, len(crops) * (h + 4)), (255, 255, 255))
for i, c in enumerate(crops):
    sheet.paste(c, (0, i * (h + 4)))
sheet.save(HERE / f"{actor}-sheet.png")
print(actor, "box", box, "rows", RIGS)
