"""Item 18z59: changed pixels below the header label between <actor>-before and <actor> in a glb-grade run.
Usage: ctl_diff.py <run> <actor> ..."""
import sys

import numpy as np
from PIL import Image

run = sys.argv[1]
for actor in sys.argv[2:]:
    for view in ("front_lit", "three_quarter_lit"):
        a, b = (np.asarray(Image.open(f"{run}/assets/{n}/{view}.png").convert("RGB")) for n in (f"{actor}-before", actor))
        ch = (a != b).any(-1)
        ch[:150] = False
        ys, xs = np.nonzero(ch)
        print(actor, view, "px", int(ch.sum()), "box" if len(xs) else "", (xs.min(), ys.min(), xs.max(), ys.max()) if len(xs) else "")
