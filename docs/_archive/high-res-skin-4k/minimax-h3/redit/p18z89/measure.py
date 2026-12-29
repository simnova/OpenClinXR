"""Item 18z89: sclera x-high-pass (L std of L - gaussian_x(L, sigma 4)) in four sclera boxes, and skin change off the eye.

  python3 redit/p18z89/measure.py <chain> <angle> [<angle> ...]   (first angle = reference for the skin change)
Boxes in region px (2400x960 crop at 1400,2200 of the 5120 render). Skin = pixels whose eye-key change cannot come
from the eye: outside the union of the eye boxes grown by 40 px.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter1d
from skimage.color import rgb2lab

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

X0, Y0 = 1400, 2200
BOXES = {"tara": {"L_lat": (250, 360, 330, 460), "L_med": (670, 380, 730, 450),
                  "R_med": (1590, 400, 1650, 455), "R_lat": (1990, 360, 2060, 450)}}
EYES = {"tara": [(220, 310, 800, 520), (1500, 310, 2120, 520)]}   # aperture boxes, lids excluded by eye
chain, angles = sys.argv[1], sys.argv[2:]
actor = {"chain-t25": "tara"}[chain]
root = STORE.parent / "redit-p18z89" / chain


def load(ang):
    p = next((root / f"a{ang}").glob("*-closeup_face_lit.png"))
    return np.asarray(Image.open(p).convert("RGB"))[Y0:Y0 + 960, X0:X0 + 2400]


ref = load(angles[0])
skin = np.ones(ref.shape[:2], bool)
for x0, y0, x1, y1 in EYES[actor]:
    skin[max(y0 - 40, 0):y1 + 40, max(x0 - 40, 0):x1 + 40] = False
for ang in angles:
    im = load(ang)
    L = rgb2lab(im / 255.0)[..., 0]
    hp = L - gaussian_filter1d(L, 4, axis=1)
    vals = {k: float(hp[y0:y1, x0:x1].std()) for k, (x0, y0, x1, y1) in BOXES[actor].items()}
    d = np.abs(im.astype(int) - ref.astype(int)).max(2)[skin]
    print(f"a{ang}", " ".join(f"{k} {v:.2f}" for k, v in vals.items()), f"mean {np.mean(list(vals.values())):.2f}",
          f"| skin off-eye px changed >2: {int((d > 2).sum())} >5: {int((d > 5).sum())} max {int(d.max())}")
