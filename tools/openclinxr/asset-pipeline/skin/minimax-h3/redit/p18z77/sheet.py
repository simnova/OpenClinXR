"""Item 18z77: 1:1 right-eye crops (screen right) from the runtime renders in rt/, one row per rig, one column per
roughness tag. python3 redit/p18z77/sheet.py <actor>   (from the station dir) -> rt/<actor>-sheet.png"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent / "rt"
RIGS = ["studio-capture", "portrait", "portrait-env1"]
TAGS = ["before", "r010", "r020"]
actor = sys.argv[1]
m = np.asarray(Image.open(HERE / f"{actor}-mask.png").convert("RGB"))
ys, xs = np.nonzero(m[:, 800:].max(-1) > 128)
box = (800 + xs.min() - 20, ys.min() - 20, 800 + xs.max() + 20, ys.max() + 20)
w, h = box[2] - box[0], box[3] - box[1]
sheet = Image.new("RGB", (len(TAGS) * (w + 4), len(RIGS) * (h + 4)), (255, 255, 255))
for i, r in enumerate(RIGS):
    for j, t in enumerate(TAGS):
        sheet.paste(Image.open(HERE / f"{actor}-{t}-{r}.png").convert("RGB").crop(box), (j * (w + 4), i * (h + 4)))
sheet.save(HERE / f"{actor}-sheet.png")
print(actor, "box", box, "rows", RIGS, "cols", TAGS)
