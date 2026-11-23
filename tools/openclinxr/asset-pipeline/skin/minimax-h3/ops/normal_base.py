"""Layer a base tangent-space detail normal (Vitruvian scan, vitruvian_xfer.py --pbr) under a skin's normal.png.

  python3 -m ops.normal_base --run <run> --src <skin dir> --dst <skin dir> [--base <normal.png>] [--mix 1.0]

Reoriented normal mapping: the skin's own normal (H3 relief after lowband edits; near flat on Tara t22n, std 1.3/255)
is applied on top of the base detail, so both survive. --mix scales the base toward flat first. Writes 16-bit.
--level <rms> (default 0 = off) scales the base's xy by clip(level / local rms, 0, --level-max) first, local rms =
sqrt(gauss(|xy|^2, --level-sigma texels)): the Vitruvian map's detail is ~0.19 on the face and ~0.08 on the side
of the head with a sharp edge across the temple (robert-fix diagnosis); levelling evens it out.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from lib.paths import local_store

BASE = local_store() / "provider-cache/skin-base/vitruvian/xfer/s4096p/normal.png"


def unit(x: np.ndarray) -> np.ndarray:
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-9)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--base", default=str(BASE))
    ap.add_argument("--mix", type=float, default=1.0)
    ap.add_argument("--level", type=float, default=0.0, help="target local rms of the base xy (0: off)")
    ap.add_argument("--level-sigma", type=float, default=25.0, help="local rms window, texels")
    ap.add_argument("--level-max", type=float, default=1.0, help="max gain (1: only damp; >1 also lifts weak areas)")
    a = ap.parse_args()
    src, dst = Path(a.src), Path(a.dst)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "normal.png":
            shutil.copy2(p, dst / p.name)
    d = L.read_rgb(src / "normal.png").astype(np.float32) * 2 - 1
    b = L.read_rgb(Path(a.base)).astype(np.float32) * 2 - 1
    if b.shape != d.shape:
        b = cv2.resize(b, d.shape[1::-1], interpolation=cv2.INTER_AREA)
    if a.level > 0:
        rms = np.sqrt(cv2.GaussianBlur((b[..., 0] ** 2 + b[..., 1] ** 2).astype(np.float32), (0, 0), a.level_sigma))
        g = np.clip(a.level / np.maximum(rms, 1e-6), 0, a.level_max)[..., None]
        b = np.concatenate([b[..., :2] * g, b[..., 2:]], -1)
    b = unit(b * [a.mix, a.mix, 1.0])
    t = b + [0, 0, 1]
    u = unit(d) * [-1, -1, 1]
    r = unit(t * (t * u).sum(-1, keepdims=True) / np.maximum(t[..., 2:3], 1e-6) - u)
    cv2.imwrite(str(dst / "normal.png"), np.round(np.clip((r + 1) / 2, 0, 1)[..., ::-1] * 65535).astype(np.uint16))
    print(f"normal_base: mix {a.mix}, level {a.level}, base {a.base}")


if __name__ == "__main__":
    main()
