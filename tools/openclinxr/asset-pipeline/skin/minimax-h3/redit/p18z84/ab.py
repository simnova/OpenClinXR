"""Item 18z84: inner corners 1:1 (p18z83/ab.py boxes), one row per render.
  python3 redit/p18z84/ab.py <out-name> <png> [<png> ...]   (paths relative to redit/) -> <out-name>.png"""
import sys
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
rows = []
for p in sys.argv[2:]:
    im = cv2.imread(str(HERE.parent / p))
    r, l = im[520:820, 880:1280], im[520:820, 1720:2120]
    row = np.hstack([r, np.full((300, 6, 3), 255, np.uint8), l])
    cv2.putText(row, Path(p).stem, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
    rows += [row, np.full((6, row.shape[1], 3), 255, np.uint8)]
cv2.imwrite(str(HERE / f"{sys.argv[1]}.png"), np.vstack(rows[:-1]))
