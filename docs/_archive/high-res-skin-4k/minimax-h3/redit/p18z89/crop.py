"""Item 18z89: 1:1 crops of the eye region and the skin/eye change between two probe renders.

  python3 redit/p18z89/crop.py <chain> <angle A> <angle B> [x0 y0 x1 y1 (crop box in region px)]
  -> redit/p18z89/<chain>-a<A>-a<B>.png (A over B, 1:1) and prints changed px off the eye (eye-map from --eye-dump not needed:
     the eye mask is the pixels that change at all between A and B on a render with no eye change, so report them by box)
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

X0, Y0 = 1400, 2200
chain, a, b = sys.argv[1:4]
box = [int(v) for v in sys.argv[4:8]] if len(sys.argv) >= 8 else [0, 0, 2400, 960]
root = STORE.parent / "redit-p18z89" / chain
name = next((root / f"a{a}").glob("*-closeup_face_lit.png")).name


def load(ang):
    im = np.asarray(Image.open(root / f"a{ang}" / name).convert("RGB"))[Y0:Y0 + 960, X0:X0 + 2400]
    return im[box[1]:box[3], box[0]:box[2]]


A, B = load(a), load(b)
Image.fromarray(np.concatenate([A, B], 0)).save(Path(__file__).parent / f"{chain}-a{a}-a{b}-{'_'.join(map(str, box))}.png")
d = np.abs(A.astype(int) - B.astype(int)).max(2)
for t in (2, 5, 10):
    ys, xs = np.nonzero(d > t)
    print(f"|d| > {t}: {len(xs)} px", f"bbox x {xs.min()}..{xs.max()} y {ys.min()}..{ys.max()}" if len(xs) else "")
