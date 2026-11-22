"""Fade a unit's H3 detail to the base's over the last few cm before a UV island seam. Exploratory.

  python3 -m ops.seam_fade --run <run> --src <skin dir> --dst <skin dir> [--unit forearm_hand_L-1] [--other forearm_hand_L-0] [--cm 4]

The seam vertices are those shared by faces of --unit and faces of --other (the hand island).
Per vertex weight = smoothstep(rest-pose distance to the seam / cm); inside the unit the albedo's
detail band (sigma 12) becomes base + weight * (src - base). Normal and roughness are re-derived
with composite.derive_maps.
--other '*' fades toward every other skin face (the unit's whole border, e.g. the elbow edge of an
H3 forearm unit), rewrites normal and roughness only where the fade acts, and keeps the source's
other files (coverage, lip fields).
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np

from pipeline import composite as C
from lib import skinlib as L


def fade_map(run: Path, unit: str, other: str, cm: float) -> tuple[np.ndarray, dict]:
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    polys = L.face_uv_polys(mesh)
    mu = L.read_gray(run / "regions" / f"{unit}-mask.png") > 0.5
    start, count, lv, v = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"], mesh["vertices"]
    if other == "*":
        bw = mesh["weights"][:, [str(n) for n in mesh["weight_names"]].index("body")]
        skin = [(bw[lv[s:s + c]] > 0.5).all() for s, c in zip(start.tolist(), count.tolist(), strict=True)]
    else:
        mo = L.read_gray(run / "regions" / f"{other}-mask.png") > 0.5
    fu, fo = [], []
    for f, p in enumerate(polys):
        cx, cy = np.clip(p.mean(0).astype(int), 0, L.ATLAS - 1)
        if mu[cy, cx]:
            fu.append(f)
        elif skin[f] if other == "*" else mo[cy, cx]:
            fo.append(f)
    vu = {int(i) for f in fu for i in lv[start[f]:start[f] + count[f]]}
    vo = {int(i) for f in fo for i in lv[start[f]:start[f] + count[f]]}
    seam = np.array(sorted(vu & vo))
    if len(seam) == 0:
        raise SystemExit("seam_fade: no shared vertices")
    vidx = np.array(sorted(vu))
    d = np.min(np.linalg.norm(v[vidx, None, :] - v[None, seam, :], axis=-1), axis=1)
    t = np.clip(d / (cm / 100.0), 0, 1)
    wv = dict(zip(vidx.tolist(), (t * t * (3 - 2 * t)).tolist(), strict=True))
    vals = [[np.mean([wv[int(i)] for i in lv[start[f]:start[f] + count[f]]])] for f in fu]
    w = L.raster_faces(polys, fu, L.ATLAS, vals)[..., 0]
    w = np.where(mu, L.gauss(w, 2.0), 1.0)
    return w, {"unitFaces": len(fu), "otherFaces": len(fo), "seamVerts": int(len(seam))}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--unit", default="forearm_hand_L-1")
    ap.add_argument("--other", default="forearm_hand_L-0")
    ap.add_argument("--cm", type=float, default=4.0)
    ap.add_argument("--local", action="store_true", help="as with --other '*': rewrite maps only where the fade acts, keep other files")
    a = ap.parse_args()
    local = a.other == "*" or a.local
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    w, info = fade_map(run, a.unit, a.other, a.cm)
    base_lab = L.to_lab(L.read_rgb(run / "base" / "base-atlas.png"))
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    d_src, d_base = C._lab_detail(lab, C.DETAIL_SIGMA), C._lab_detail(base_lab, C.DETAIL_SIGMA)
    lab = lab - (1.0 - w)[..., None] * (d_src - d_base)
    albedo = np.clip(L.to_rgb(lab), 0, 1)
    body = L.read_gray(run / "regions" / "body-mask.png")
    lips = L.read_gray(run / "regions" / "lips.png")
    tex = C.texel_size(L.load_mesh(run / "base" / "mesh.npz"), body.shape[0])
    s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), body, tex)
    normal, rough = C.derive_maps(albedo, body, lips, s, tex)
    if local:       # rewrite maps only where the fade acts; keep the rest of the skin as it was
        act = (w < 0.999)
        normal = np.where(act[..., None], normal, L.read_rgb(src / "normal.png"))
        rough = np.where(act, rough, L.read_gray(src / "roughness.png"))
    dst.mkdir(parents=True, exist_ok=True)
    for p in (src.iterdir() if local else src.glob("*.mhmat")):
        if p.name not in {"albedo.png", "normal.png", "roughness.png", "fade.png"}:
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", albedo)
    L.write_png(dst / "normal.png", normal)
    L.write_png(dst / "roughness.png", rough)
    L.write_png(dst / "fade.png", w)
    L.emit(info | {"cm": a.cm, "fadedTexels": int((w < 0.999).sum())})


if __name__ == "__main__":
    main()
