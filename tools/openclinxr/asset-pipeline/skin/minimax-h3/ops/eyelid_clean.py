"""Clean the eyelid texels of the face albedo ($0). Exploratory.

  python3 -m ops.eyelid_clean --run <run> --src <skin dir> --dst <skin dir> [--reach 35] [--crease 0.4] [--zone 100]

The H3/photo face albedo carries a painted eye (dark slit, iris, catchlight, blue sclera) on the
lid-margin texels around each eye hole (enclosed unused UV in the face island), and lid wrinkles
at 3x the cheek's crease-band contrast. Within --reach texels of a hole, texels darker than the
ring skin (L* - 8) or bluer (b* - 6) are inpainted (cv2 Telea). Within --zone texels the
0.6..3 mm L* band is scaled by --crease, easing to 1 over the next 40 texels. Normal and
roughness are re-derived there (composite.derive_maps), elsewhere kept. --lash-line drops L* on
the lid margin (within --lash-width texels of the hole); at 20 it barely shows in renders, since
most margin texels sit behind the eyeball.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from pipeline import composite as C
from lib import skinlib as L

FACE_BOX = "face"


def eye_holes(run: Path, mesh: dict) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    import json
    box = next(r["bbox"] for r in json.loads((run / "regions" / "regions.json").read_text())["regions"] if r["id"] == FACE_BOX)
    x0, y0, x1, y1 = box
    used = L.raster_faces(L.face_uv_polys(mesh), range(len(mesh["poly_start"])))
    used = (used if used.ndim == 2 else used[..., 0])[y0:y1, x0:x1] > 0.5
    n, comp, st, _ = cv2.connectedComponentsWithStats((~used).astype(np.uint8))
    lips = L.read_gray(run / "regions" / "lips.png")[y0:y1, x0:x1] > 0.5
    holes = np.zeros(used.shape, bool)
    for i in range(1, n):
        x, y, w, h, a = st[i]
        inner = x > 0 and y > 0 and x + w < used.shape[1] and y + h < used.shape[0]
        if inner and a < 1000 and not L.dilate(lips.astype(np.float32), 30)[comp == i].any():
            holes |= comp == i
    return holes, (x0, y0, x1, y1), used


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--reach", type=float, default=35.0)
    ap.add_argument("--crease", type=float, default=0.4)
    ap.add_argument("--zone", type=float, default=100.0)
    ap.add_argument("--lash-line", type=float, default=0.0, help="L* drop on the lid margin (0..--lash-width texels from the eye hole)")
    ap.add_argument("--lash-width", type=float, default=6.0)
    ap.add_argument("--band-hi", type=float, default=3.0, help="mm, upper edge of the crease band")
    ap.add_argument("--crease-chroma", type=float, default=1.0, help="scale of the a*/b* crease band (1 = untouched)")
    ap.add_argument("--albedo-only", action="store_true", help="keep src normal/roughness (second pass after later ops)")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    holes, (x0, y0, x1, y1), used = eye_holes(run, mesh)
    d = cv2.distanceTransform((~holes).astype(np.uint8), cv2.DIST_L2, 5)

    alb = L.read_rgb(src / "albedo.png")
    lab = L.to_lab(alb[y0:y1, x0:x1])
    ring = used & (d > a.reach + 5) & (d < a.reach + 35)
    ref = lab[ring].reshape(-1, 3)
    l_ref, b_ref = float(np.median(ref[:, 0])), float(np.median(ref[:, 2]))
    near = used & (d < a.reach)
    paint = near & ((lab[..., 0] < l_ref - 8) | (lab[..., 2] < b_ref - 6))
    paint = cv2.dilate(paint.astype(np.uint8), np.ones((5, 5), np.uint8)) & near
    rgb8 = np.clip(np.round(alb[y0:y1, x0:x1] * 255), 0, 255).astype(np.uint8)
    fill = cv2.inpaint(rgb8, (paint | (~used & (d < a.reach))).astype(np.uint8), 5, cv2.INPAINT_TELEA)
    lab = np.where(paint[..., None], L.to_lab(fill.astype(np.float32) / 255), lab)

    tex = C.texel_size(mesh, L.ATLAS)[y0:y1, x0:x1]
    mm = float(np.median(tex[used & (d < a.zone)])) * 1000
    band = L.gauss(lab[..., 0], 0.6 / mm) - L.gauss(lab[..., 0], a.band_hi / mm)
    t = np.clip((d - a.zone) / 40.0, 0, 1)
    ease = t * t * (3 - 2 * t)
    k = a.crease + (1 - a.crease) * ease
    if a.crease_chroma != 1.0:
        kc = a.crease_chroma + (1 - a.crease_chroma) * ease
        for c in (1, 2):
            lab[..., c] -= ((1 - kc) * (L.gauss(lab[..., c], 0.6 / mm) - L.gauss(lab[..., c], a.band_hi / mm))) * used
    lab[..., 0] -= ((1 - k) * band) * used
    if a.lash_line > 0:
        margin = cv2.GaussianBlur((used & (d < a.lash_width)).astype(np.float32), (0, 0), 1.5) * used
        lab[..., 0] -= a.lash_line * margin
        lab[..., 1] -= 0.3 * a.lash_line * margin       # lash shadow is less red than the lid
    alb[y0:y1, x0:x1] = np.clip(L.to_rgb(lab), 0, 1)

    if a.albedo_only:
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            if p.name != "albedo.png":
                shutil.copy2(p, dst / p.name)
        L.write_png(dst / "albedo.png", alb)
        L.emit({"albedoOnly": True, "crease": a.crease, "creaseChroma": a.crease_chroma, "bandHi": a.band_hi, "zone": a.zone})
        return
    body = L.read_gray(run / "regions" / "body-mask.png")
    lips = L.read_gray(run / "regions" / "lips.png")
    s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), body, C.texel_size(mesh, L.ATLAS))
    normal, rough = C.derive_maps(alb, body, lips, s, C.texel_size(mesh, L.ATLAS))
    act = np.zeros(alb.shape[:2], bool)
    act[y0:y1, x0:x1] = used & (d < a.zone + 40)
    nrm = np.where(act[..., None], normal, L.read_rgb(src / "normal.png"))
    rgh = np.where(act, rough, L.read_gray(src / "roughness.png"))

    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name not in ("albedo.png", "normal.png", "roughness.png"):
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", alb)
    L.write_png(dst / "normal.png", nrm)
    L.write_png(dst / "roughness.png", rgh)
    L.emit({"holes": int(holes.sum()), "paintedTexels": int(paint.sum()), "ringL": round(l_ref, 2),
            "ringB": round(b_ref, 2), "mmPerTexel": round(mm, 3), "crease": a.crease, "zone": a.zone,
            "lashLine": a.lash_line, "lashWidth": a.lash_width})


if __name__ == "__main__":
    main()
