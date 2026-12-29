"""Vermilion UV prior from the CC0 MakeHuman skins ($0). Exploratory.

  python3 -m pipeline.vermilion_prior --run <run>

Every MakeHuman skin is painted on the hm08 UV, so where their lips sit is a property of the UV,
not of one skin. Per live CC0 skin in base-skins.json (Vitruvian transfers left out: they are
the case the prior is for): a* blurred 2 texels inside the face-island lip zone, Otsu split, largest
component. The prior is the fraction of skins whose component covers a texel. lip_detail --vermilion
prior uses it where a lip has no colour contrast to detect (Vitruvian African: lip a* 8.7 vs ring 8.8).
Writes vermilion-prior.png (fraction, crop) and vermilion-prior.json (crop box, skins) next to this file.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L

OUT_PNG = L.DATA / "vermilion-prior.png"
OUT_JSON = L.DATA / "vermilion-prior.json"


def lip_zone(run: Path) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    """Face-island lip zone and its crop box padded 24 texels, as lip_detail.py cuts it."""
    zone_all = (L.read_gray(run / "regions" / "lips.png") > 0.5).astype(np.uint8)
    _, comp, stats, _ = cv2.connectedComponentsWithStats(zone_all)
    face = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    x, y, w, h = stats[face, :4]
    box = (int(x) - 24, int(y) - 24, int(x + w) + 24, int(y + h) + 24)
    return comp[box[1]:box[3], box[0]:box[2]] == face, box


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    a = ap.parse_args()
    run = Path(a.run)
    plan = json.loads((run / "plan.json").read_text())
    skins = L.repo_root() / plan["skinsDir"]
    zone, (x0, y0, x1, y1) = lip_zone(run)
    acc = np.zeros(zone.shape, np.float32)
    used = []
    for r in json.loads((L.DATA / "base-skins.json").read_text())["skins"]:
        if r["excluded"] or r["license"] != "CC0" or r["id"].startswith("vitruvian"):
            continue
        rgb = np.clip(L.resize(L.read_rgb(skins / r["png"]), (L.ATLAS, L.ATLAS)), 0, 1)[y0:y1, x0:x1]
        az = cv2.GaussianBlur(L.to_lab(rgb)[..., 1].astype(np.float32), (0, 0), 2)
        v = az[zone]
        lo, span = float(v.min()), max(float(v.max() - v.min()), 1e-6)
        t, _ = cv2.threshold(((v - lo) / span * 255).astype(np.uint8), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        k, cc, st, _ = cv2.connectedComponentsWithStats(((az > lo + t / 255 * span) & zone).astype(np.uint8))
        if k < 2:
            continue
        acc += cc == 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
        used.append(r["id"])
    acc /= max(len(used), 1)
    sha = L.write_png(OUT_PNG, acc)
    L.write_json(OUT_JSON, {"box": [x0, y0, x1, y1], "atlas": L.ATLAS, "skins": used, "png": OUT_PNG.name, "sha256": sha,
                            "fromRun": str(run.relative_to(L.repo_root())) if run.is_absolute() else str(run)})
    L.emit({"stage": "vermilion-prior", "skins": len(used), "texelsAtHalf": int((acc >= 0.5).sum())})


if __name__ == "__main__":
    main()
