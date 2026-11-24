"""Remove specular highlights painted into a CC0 skin's albedo (nose tip, tragus). Exploratory.

  python3 -m ops.highlight_clean --run <run> --src <skin dir> --dst <skin dir> [--q 99.5] [--sigma 12] [--min-px 100]

The MakeHuman CC0 skins bake light into the albedo: Robert's recipe-vp nose tip reads L* 62.4 / C 11.2 against the
nose side's 55.3 / 17.2 under the white rig (item 17r). Detector, inside the face mask: L* high-pass above its face
quantile q (99.5) and chroma high-pass below 0 (a highlight is brighter and less saturated than its surround),
components of at least min-px texels. Those texels take the masked low-pass of the albedo (sigma px), feathered.
Albedo only; the renderer supplies the real highlight.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--q", type=float, default=99.5)
    ap.add_argument("--sigma", type=float, default=12.0)
    ap.add_argument("--min-px", type=int, default=100)
    ap.add_argument("--grow-q", type=float, default=None, help="hysteresis: grow kept cores into texels above this face quantile")
    a = ap.parse_args()
    src, dst = Path(a.src), Path(a.dst)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.is_file() and p.name != "albedo.png":
            shutil.copy2(p, dst / p.name)
    bgr = cv2.imread(str(src / "albedo.png"))
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    L, C = lab[..., 0] * 100 / 255, np.hypot(lab[..., 1] - 128, lab[..., 2] - 128)
    hp = lambda x: x - cv2.GaussianBlur(x, (0, 0), a.sigma)
    hl, hc = hp(L), hp(C)
    face = cv2.imread(str(Path(a.run) / "regions" / "face-mask.png"), cv2.IMREAD_GRAYSCALE) > 127
    raw = face & (hl > np.percentile(hl[face], a.q)) & (hc < 0)
    n, lbl, st, _ = cv2.connectedComponentsWithStats(raw.astype(np.uint8))
    keep = np.isin(lbl, [i for i in range(1, n) if st[i, 4] >= a.min_px])
    if a.grow_q is not None:
        # hysteresis: a kept core takes the connected texels above the lower quantile (a broad baked
        # highlight whose halo sits under q); no component without a kept core is added
        low = face & (hl > np.percentile(hl[face], a.grow_q)) & (hc < 0)
        _, gl = cv2.connectedComponents((low | keep).astype(np.uint8))
        keep = np.isin(gl, np.unique(gl[keep])) & (low | keep)
    m = cv2.dilate(keep.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(np.float32)
    w = np.clip(cv2.GaussianBlur(m, (0, 0), 3) * 1.5, 0, 1)[..., None]
    f = bgr.astype(np.float32)
    lo = cv2.GaussianBlur(f * (1 - m)[..., None], (0, 0), a.sigma) / np.maximum(cv2.GaussianBlur(1 - m, (0, 0), a.sigma), 1e-3)[..., None]
    cv2.imwrite(str(dst / "albedo.png"), np.clip(f * (1 - w) + lo * w, 0, 255).round().astype(np.uint8))
    print(f"highlight_clean: {int(keep.sum())} texels in {sum(st[i, 4] >= a.min_px for i in range(1, n))} cores")


if __name__ == "__main__":
    main()
