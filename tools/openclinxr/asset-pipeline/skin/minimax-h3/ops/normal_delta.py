"""Keep a base skin's normal and add only the relief a later albedo edit introduces.

  python3 -m ops.normal_delta --run <run> --src <edited skin> --dst <dir> --base <skin dir, relative to run> [--gain 1.0]

dst = base skin files, src albedo, normal = normalize(base normal + gain * (derived(src albedo) - derived(base albedo))).
Used after render_edit bakes, whose own normal is derived from albedo alone and would drop normal_base relief.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np

import json

import cv2

from pipeline import composite as C
from lib import skinlib as L
from ops import tzone


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--base", required=True)
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--scalp-gain", type=float, default=1.0, help="delta scale on the scalp field (tzone.scalp_field)")
    ap.add_argument("--scalp-blur", type=float, default=0.0, help="delta blur (texels) on the scalp field")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    base = run / a.base
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    bm = L.read_gray(run / "regions" / "body-mask.png")
    lips = L.read_gray(run / "regions" / "lips.png")
    tex = C.texel_size(mesh, bm.shape[0])
    s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), bm, tex)
    a0, a1 = L.read_rgb(base / "albedo.png"), L.read_rgb(src / "albedo.png")
    n0, _ = C.derive_maps(a0, bm, lips, s, tex)
    n1, _ = C.derive_maps(a1, bm, lips, s, tex)
    d = a.gain * ((n1 * 2 - 1) - (n0 * 2 - 1))
    if a.scalp_gain != 1.0 or a.scalp_blur > 0:   # as full_skin_maps softens stubble relief
        sc = tzone.scalp_field(mesh, json.loads((run / "regions" / "regions.json").read_text())["browCutZ"])[..., None]
        soft = d * a.scalp_gain
        if a.scalp_blur > 0:
            soft = cv2.GaussianBlur(soft.astype(np.float32), (0, 0), a.scalp_blur)
        d = sc * soft + (1 - sc) * d
    v = L.read_rgb(base / "normal.png") * 2 - 1 + d
    v /= np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9
    dst.mkdir(parents=True, exist_ok=True)
    for p in base.iterdir():
        if p.is_file():
            shutil.copy2(p, dst / p.name)
    shutil.copy2(src / "albedo.png", dst / "albedo.png")
    L.write_png(dst / "normal.png", v * 0.5 + 0.5)
    L.emit({"stage": "normal_delta", "dst": str(dst), "gain": a.gain, "scalpGain": a.scalp_gain, "scalpBlur": a.scalp_blur})


if __name__ == "__main__":
    main()
