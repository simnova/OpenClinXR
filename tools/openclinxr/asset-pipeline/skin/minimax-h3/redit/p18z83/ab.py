"""Item 18z83: inner corners 1:1 (p18z81/glbcrop.py boxes), one row per tag.
  python3 redit/p18z83/ab.py <actor> <tag> [<tag> ...] -> ab-<actor>.png"""
import sys
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
actor, tags = sys.argv[1], sys.argv[2:]
rows = []
for t in tags:
    im = cv2.imread(str(HERE / f"r/{actor}-{t}.png"))
    r, l = im[520:820, 880:1280], im[520:820, 1720:2120]
    row = np.hstack([r, np.full((300, 6, 3), 255, np.uint8), l])
    cv2.putText(row, t, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
    rows += [row, np.full((6, row.shape[1], 3), 255, np.uint8)]
cv2.imwrite(str(HERE / f"ab-{actor}.png"), np.vstack(rows[:-1]))
