"""Contact sheet: one column per skin (A, B, control), one row per framing (design step 8).

Run:  contact_sheet.py --renders <dir> --columns A,B,control --out <png> [--tile 800]

Tiles are downscaled (INTER_AREA) to --tile px; grade from the native renders, not the sheet.
A missing render leaves a labelled black tile.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L

FRAMINGS = ("front", "three_quarter", "face", "forearm_L", "forearm_R")
LABEL_H = 44


def sheet(renders: Path, columns: list[str], tile: int) -> np.ndarray:
    rows = []
    for f in FRAMINGS:
        cells = []
        for c in columns:
            p = renders / f"{c}-{f}.png"
            img = cv2.imread(str(p)) if p.exists() else None
            img = np.zeros((tile, tile, 3), np.uint8) if img is None else cv2.resize(img, (tile, tile), interpolation=cv2.INTER_AREA)
            lab = np.full((LABEL_H, tile, 3), 255, np.uint8)
            cv2.putText(lab, f"{c} / {f}" + ("" if p.exists() else " (missing)"), (10, 30),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2, cv2.LINE_AA)
            cells.append(np.vstack([img, lab]))
        rows.append(np.hstack(cells))
    return np.vstack(rows)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--renders", required=True)
    ap.add_argument("--columns", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--tile", type=int, default=800)
    a = ap.parse_args()
    cols = [c for c in a.columns.split(",") if c]
    img = sheet(Path(a.renders), cols, a.tile)
    out = Path(a.out)
    cv2.imwrite(str(out), img)
    L.emit({"stage": "contact_sheet", "out": str(out), "columns": cols, "size": [img.shape[1], img.shape[0]],
            "sha256": L.sha256_file(out)})


if __name__ == "__main__":
    main()
