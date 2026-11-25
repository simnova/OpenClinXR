"""Item 18z74: native-resolution crops of the ab sheet region left of an eye's limbus (before over after).
  python3 redit/p18z74/crop.py <actor> <eye> <dx> <dy> <w> <h> [name]   offsets from the eye centre."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
actor, eye = sys.argv[1], int(sys.argv[2])
dx, dy, w, h = (int(v) for v in sys.argv[3:7])
name = sys.argv[7] if len(sys.argv) > 7 else "crop"
cx, cy = json.loads((HERE / f"r/{actor}-measure.json").read_text())["eyes"][eye]["centre_px"]
x0, y0 = cx + dx, cy + dy
ims = [np.asarray(Image.open(HERE / f"r/{actor}-{t}.png").convert("RGB"))[y0:y0 + h, x0:x0 + w]
       for t in ("before", "after")]
Image.fromarray(np.vstack([ims[0], np.full((4, w, 3), 255, np.uint8), ims[1]])).save(
    HERE / f"{name}-{actor}-e{eye}.png")
