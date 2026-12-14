"""Even out painted shadow and pale patches on the eyelids ($0).

  python3 -m ops.lid_even --run <run> --src <skin dir> --dst <skin dir> [--reach 110]

CC0 photo skins carry eye make-up, lid shadow or bare eye white on the lid texels. In the app it shows as
a dark red-brown patch at the outer eye corner (young_caucasian_female2) or a pale one. Within --reach
texels of an eye hole, the blurred Lab may differ from the surrounding skin by at most LIMIT; texel detail is kept.
Runs before eyelid_clean, which re-derives normal and roughness there.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from ops.eyelid_clean import eye_holes

LIMIT = np.array([4.0, 2.0, 2.5])   # L*, a*, b*
RING = 80                           # texels of reference skin beyond --reach
LOW = 3.0                           # texels; patch edges are sharp, so a wider blur leaves an outline


def even(lab: np.ndarray, holes: np.ndarray, used: np.ndarray, reach: float) -> np.ndarray:
    dist = cv2.distanceTransform((~holes).astype(np.uint8), cv2.DIST_L2, 5)
    def blur(mask: np.ndarray, sigma: float) -> np.ndarray:
        w = mask.astype(np.float32)
        den = np.maximum(L.gauss(w, sigma), 1e-6)
        return np.stack([L.gauss(lab[..., i] * w, sigma) / den for i in range(3)], -1)
    ref = blur(used & (dist >= reach) & (dist < reach + RING), 60.0)
    dev = blur(used, LOW) - ref
    t = np.clip((reach - dist) / 30.0, 0, 1)
    weight = (t * t * (3 - 2 * t) * used)[..., None]
    return lab + weight * (np.clip(dev, -LIMIT, LIMIT) - dev)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--reach", type=float, default=110.0)
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    holes, (x0, y0, x1, y1), used = eye_holes(run, L.load_mesh(run / "base" / "mesh.npz"))
    if not holes.any():
        raise SystemExit("lid_even: no eye hole found in the face island")
    albedo = L.read_rgb(src / "albedo.png")
    albedo[y0:y1, x0:x1] = np.clip(L.to_rgb(even(L.to_lab(albedo[y0:y1, x0:x1]), holes, used, a.reach)), 0, 1)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.is_file() and p.name != "albedo.png":
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", albedo)


if __name__ == "__main__":
    main()
