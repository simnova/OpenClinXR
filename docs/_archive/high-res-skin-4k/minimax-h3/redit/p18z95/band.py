"""Item 18z95: p18z90/band.py column profile on Robert a39, both lateral scleras.

  python3 redit/p18z95/band.py <chain> <mode> [<mode> ...]
Mean L* per column over region rows 520-580 in each lateral sclera strip, minus a 9-px running mean (band contrast).
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from skimage.color import rgb2lab

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

X0, Y0 = 1400, 2200
STRIPS = {"L_lat": (205, 300), "R_lat": (2018, 2070)}
chain, modes = sys.argv[1], sys.argv[2:]
root = STORE.parent / "redit-p18z89" / chain
for m in modes:
    p = next((root / f"a{m}").glob("*-closeup_face_lit.png"))
    im = np.asarray(Image.open(p).convert("RGB"))[Y0:Y0 + 960, X0:X0 + 2400]
    for name, (x0, x1) in STRIPS.items():
        L = rgb2lab(im[520:580, x0:x1] / 255.0)[..., 0].mean(0)
        hp = (L - np.convolve(L, np.ones(9) / 9, "same"))[5:-5]
        print(f"{m:5s} {name} L {L.mean():.1f} col-hp std {hp.std():.2f} max|hp| {np.abs(hp).max():.2f} at x {x0 + 5 + int(np.abs(hp).argmax())}")
