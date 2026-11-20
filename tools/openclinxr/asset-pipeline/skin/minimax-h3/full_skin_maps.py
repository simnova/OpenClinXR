"""Normal and roughness detail on every skin texel ($0). Exploratory.

  full_skin_maps.py --run <run> --src <skin dir> --dst <skin dir>

composite.derive_maps gives normal tilt and roughness variation only inside regions/body-mask.png,
the union of the regions sent to H3 (face, forearms, hands). Torso, shoulders and legs got a flat
normal and roughness 0.55, which renders as a smooth sheen under the lit rig. This runs the same
derivation (same strength, from the CC0 base) on all skin faces and keeps the source maps inside
the old mask, blended across its edge ramp. On the scalp (above browCutZ + 30 mm, as
render_edit's scalp cut, plus head-weighted skin behind the head's median y and the temples
(|x| > 55 mm, above browCutZ - 20 mm); applied after the merge, the mask is smoothed over the mesh) the tilt is blurred by --scalp-blur
texels and scaled by --scalp-gain (as is the roughness deviation from 0.55), so the stubble albedo gives a softer relief.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import json

import cv2
import numpy as np

import composite as C
import skinlib as L
import tzone


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--scalp-gain", type=float, default=1.0)
    ap.add_argument("--scalp-blur", type=float, default=0.0)
    ap.add_argument("--scalp-albedo-fine", type=float, default=1.0,
                    help="scale of the scalp albedo's fine band (L*, sigma 2 texels): the stubble speckle")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    w = mesh["weights"][:, [str(n) for n in mesh["weight_names"]].index("body")]
    start, count, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    faces = [i for i, (s, c) in enumerate(zip(start.tolist(), count.tolist())) if (w[lv[s:s + c]] > 0.5).all()]
    skin = L.raster_faces(L.face_uv_polys(mesh), faces)
    skin = skin if skin.ndim == 2 else skin[..., 0]
    old = L.read_gray(run / "regions" / "body-mask.png")
    lips = L.read_gray(run / "regions" / "lips.png")
    tex = C.texel_size(mesh, L.ATLAS)
    s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), old, tex)
    normal, rough = C.derive_maps(L.read_rgb(src / "albedo.png"), skin, lips, s, tex)
    keep = C.edge_weight(old)[..., None]
    n_out = keep * L.read_rgb(src / "normal.png") + (1 - keep) * normal
    r_out = keep[..., 0] * L.read_gray(src / "roughness.png") + (1 - keep[..., 0]) * rough
    albedo = L.read_rgb(src / "albedo.png")
    if a.scalp_gain != 1.0 or a.scalp_blur > 0 or a.scalp_albedo_fine != 1.0:
        brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
        v = mesh["vertices"]
        head = mesh["weights"][:, [str(n) for n in mesh["weight_names"]].index("head")] > 0.5
        behind = head & (v[:, 1] > np.median(v[head, 1]))            # hair-bearing skin behind the ear line
        temple = head & (np.abs(v[:, 0]) > 0.055) & (v[:, 2] > brow - 0.02)
        scalp = tzone.vertex_field(mesh, ((v[:, 2] > brow + 0.03) | behind | temple).astype(np.float64))
        scalp = np.clip(scalp * 1.6, 0, 1)[..., None]
        xy = (n_out * 2.0 - 1.0)[..., :2] * a.scalp_gain
        if a.scalp_blur > 0:
            xy = cv2.GaussianBlur(xy.astype(np.float32), (0, 0), a.scalp_blur)
        soft = np.dstack([xy, np.ones_like(xy[..., :1])])
        soft /= np.linalg.norm(soft, axis=2, keepdims=True)
        n_out = scalp * (soft * 0.5 + 0.5) + (1 - scalp) * n_out
        r_out = scalp[..., 0] * (0.55 + a.scalp_gain * (r_out - 0.55)) + (1 - scalp[..., 0]) * r_out
        if a.scalp_albedo_fine != 1.0:
            lab = L.to_lab(albedo)
            lab[..., 0] -= (1 - a.scalp_albedo_fine) * scalp[..., 0] * L.detail_band(lab[..., 0], 2.0)
            albedo = np.clip(L.to_rgb(lab), 0, 1)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name not in ("normal.png", "roughness.png", "albedo.png"):
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", albedo)
    L.write_png(dst / "normal.png", n_out)
    L.write_png(dst / "roughness.png", r_out)
    new = (skin > 0.5) & (old < 0.5)
    L.emit({"skinTexels": int((skin > 0.5).sum()), "newTexels": int(new.sum()), "normalScale": round(s, 6),
            "scalpGain": a.scalp_gain, "scalpBlur": a.scalp_blur,
            "scalpAlbedoFine": a.scalp_albedo_fine})


if __name__ == "__main__":
    main()
