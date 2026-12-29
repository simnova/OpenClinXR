"""Item 18z73: pixel diff of <prefix>-closeup_face_lit.png against a reference prefix, eye band only.

  python3 redit/p18z73/diff.py <run dir with r/> <ref prefix> <prefix> [...]
"""
import sys
from pathlib import Path

import cv2
import numpy as np

X0, Y0, X1, Y1 = 700, 1100, 1850, 1560
d = Path(sys.argv[1])
load = lambda p: cv2.imread(str(d / f"{p}-closeup_face_lit.png")).astype(np.int16)[Y0:Y1, X0:X1]
ref = load(sys.argv[2])
for p in sys.argv[3:]:
    a = np.abs(load(p) - ref).max(axis=2)
    ys, xs = np.nonzero(a > 2)
    box = f"x {xs.min()}..{xs.max()} y {ys.min()}..{ys.max()}" if len(xs) else "-"
    print(f"{p}: px>2 {len(xs)}, max {a.max()}, box {box}")
