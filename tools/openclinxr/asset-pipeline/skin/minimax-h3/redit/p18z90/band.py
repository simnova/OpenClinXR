"""Item 18z90: the R lateral sclera bands per probe: a 1:1 strip sheet and the column profile of L* across the box.

  python3 redit/p18z90/band.py <chain> <mode> [<mode> ...]   -> redit/p18z90/band-<chain>.png (modes side by side)
Column profile: mean L* per column over rows 380-440 of region px x 1995-2065 (lateral of the iris edge at 1983), minus a 9-px running mean (band contrast).
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from skimage.color import rgb2lab

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

X0, Y0 = 1400, 2200
BOX = (1940, 300, 2110, 500)
chain, modes = sys.argv[1], sys.argv[2:]
root = STORE.parent / "redit-p18z89" / chain
tiles = []
for m in modes:
    p = next((root / f"a{m}").glob("*-closeup_face_lit.png"))
    im = np.asarray(Image.open(p).convert("RGB"))[Y0:Y0 + 960, X0:X0 + 2400]
    tile = im[BOX[1]:BOX[3], BOX[0]:BOX[2]]
    tiles += [tile, np.full((tile.shape[0], 4, 3), 255, np.uint8)]
    L = rgb2lab(im[380:440, 1995:2065] / 255.0)[..., 0].mean(0)
    hp = L - np.convolve(L, np.ones(9) / 9, "same")
    print(f"{m:8s} L {L.mean():.1f} col-hp std {hp[5:-5].std():.2f} max|hp| {np.abs(hp[5:-5]).max():.2f} at x {1995 + 5 + int(np.abs(hp[5:-5]).argmax())}")
Image.fromarray(np.concatenate(tiles, 1)).save(Path(__file__).parent / f"band-{chain}.png")
