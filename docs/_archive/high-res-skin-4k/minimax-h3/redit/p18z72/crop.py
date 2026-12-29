"""Item 18z72: plica and puncta crops from each skin of record's closeup_face lit render.

  python3 redit/p18z72/crop.py [actor ...]   (from the station dir) -> <run>/redit/p18z72/r/{eyes-1x,canthus{R,L}-x4}.png
                                              and redit/p18z72/sheet-{R,L}-x4.png (all actors side by side)
Canthus boxes 120 px in render pixels (band = region 700 1100 1850 1560); R is the image-left eye.
"""
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

X0, Y0, X1, Y1 = 700, 1100, 1850, 1560
B = 120
ACTORS = {   # run, (R x, L x, y) box corner in band coords; medial canthus read off eyes-1x, box 25 px lateral of it
    "tara": ("peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6", (290, 755, 160)),
    "robert": ("reference_cast/robert_reference/run2", (265, 750, 222)),
    "kevin": ("peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1", (265, 760, 202)),
    "resident": ("ward_delirium_med_rec_v1/senior_resident_ward_v1/run1", (285, 755, 205)),
    "spouse": ("ed_chest_pain/ed_chest_pain_spouse_adult/run3", (290, 760, 158)),
}
args = sys.argv[1:]
pre = "new"
if args[:1] == ["--name"]:
    pre, args = args[1], args[2:]
tag = "" if pre == "new" else f"{pre}-"
sheets = {"R": [], "L": []}
for name in args or ACTORS:
    run, (rx, lx, cy) = ACTORS[name]
    d = STORE / run / "redit/p18z72/r"
    band = cv2.imread(str(d / f"{pre}-closeup_face_lit.png"))[Y0:Y1, X0:X1]
    cv2.imwrite(str(d / f"{tag}eyes-1x.png"), band)
    for side, cx in (("R", rx), ("L", lx)):
        up = cv2.resize(band[cy:cy + B, cx:cx + B], None, fx=4, fy=4, interpolation=cv2.INTER_NEAREST)
        cv2.imwrite(str(d / f"{tag}canthus{side}-x4.png"), up)
        sheets[side].append(up)
for side, ims in sheets.items():
    if ims:
        gap = np.full((ims[0].shape[0], 8, 3), 255, np.uint8)
        cv2.imwrite(str(Path(__file__).parent / f"{tag}sheet-{side}-x4.png"), np.hstack(sum(([im, gap] for im in ims), [])[:-1]))
