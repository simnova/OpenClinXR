"""Layer a base tangent-space detail normal (Vitruvian scan, vitruvian_xfer.py --pbr) under a skin's normal.png.

  python3 -m ops.normal_base --run <run> --src <skin dir> --dst <skin dir> [--base <normal.png>] [--mix 1.0]

Reoriented normal mapping: the skin's own normal (H3 relief after lowband edits; near flat on Tara t22n, std 1.3/255)
is applied on top of the base detail, so both survive. --mix scales the base toward flat first. Writes 16-bit.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L

BASE = (Path(__file__).resolve().parents[6] / ".openclinxr-local/provider-cache/skin-base/vitruvian/xfer/s4096p/normal.png")


def unit(x: np.ndarray) -> np.ndarray:
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-9)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--base", default=str(BASE))
    ap.add_argument("--mix", type=float, default=1.0)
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
    b = unit(b * [a.mix, a.mix, 1.0])
    t = b + [0, 0, 1]
    u = unit(d) * [-1, -1, 1]
    r = unit(t * (t * u).sum(-1, keepdims=True) / np.maximum(t[..., 2:3], 1e-6) - u)
    cv2.imwrite(str(dst / "normal.png"), np.round(np.clip((r + 1) / 2, 0, 1)[..., ::-1] * 65535).astype(np.uint16))
    print(f"normal_base: mix {a.mix}, base {a.base}")


if __name__ == "__main__":
    main()
