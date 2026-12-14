"""Last look fixes for the app: matte level and eye-socket colour ($0).

  python3 -m ops.finish --run <run> --src <skin dir> --dst <skin dir> [--matte 0.16]

The roughness targets in face_sheen (0.45 to 0.59) look oily in the app, most on dark skin; the skins this replaced
used a flat 0.78. --matte is added to every texel, easing to 0 on wet texels (roughness below 0.40: caruncle, lid margin).
The eyeball stops short of the outer lid, so a strip of the socket behind it shows. MakeHuman skins paint it
mucosa red; body faces that look at the eyeball get a shadowed eye-white instead.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np

from lib import skinlib as L

SOCKET_LAB = (62.0, 4.0, 6.0)
SOCKET_M = 0.030     # metres from the eyeball centre


def socket_mask(mesh: dict, face: np.ndarray) -> np.ndarray:
    names = [str(n) for n in mesh["weight_names"]]
    body = mesh["weights"][:, names.index("body")] > 0.5
    v, vn, lv = mesh["vertices"], mesh["vertex_normals"], mesh["loop_vert"]
    loops = [lv[s:s + c] for s, c in zip(mesh["poly_start"].tolist(), mesh["poly_count"].tolist(), strict=True)]
    centre = np.array([v[q].mean(0) for q in loops])
    normal = np.array([vn[q].mean(0) for q in loops])
    on_body = np.array([body[q].all() for q in loops])
    hit = np.zeros(len(loops), bool)
    for side in ("eye.L", "eye.R"):
        eye = v[mesh["weights"][:, names.index(side)] > 0.5]
        if not len(eye):
            raise SystemExit(f"finish: no {side} vertices in the base mesh")
        low, high = eye.min(0), eye.max(0)
        ball = (low + high) / 2
        # The helper has a stray point in front (-Y), so the depth comes from the back of the ball.
        ball[1] = high[1] - (high[0] - low[0]) / 2
        to_eye = ball - centre
        dist = np.linalg.norm(to_eye, axis=1)
        hit |= on_body & (dist < SOCKET_M) & ((normal * to_eye).sum(1) > 0.3 * dist)
    mask = L.raster_faces(L.face_uv_polys(mesh), np.flatnonzero(hit).tolist())
    return ((mask if mask.ndim == 2 else mask[..., 0]) > 0) & ~face


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--matte", type=float, default=0.16)
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    rough = L.read_gray(src / "roughness.png")
    dry = np.clip((rough - 0.30) / 0.10, 0, 1)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.is_file() and p.name not in {"albedo.png", "roughness.png"}:
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "roughness.png", np.clip(rough + a.matte * dry, 0, 0.92))
    socket = socket_mask(L.load_mesh(run / "base" / "mesh.npz"), L.read_gray(run / "regions" / "face-mask.png") > 0.5)
    albedo = L.read_rgb(src / "albedo.png")
    albedo[socket] = np.clip(L.to_rgb(np.array([[SOCKET_LAB]], np.float32))[0, 0], 0, 1)
    L.write_png(dst / "albedo.png", albedo)
    L.emit({"matte": a.matte, "socketTexels": int(socket.sum())})


if __name__ == "__main__":
    main()
