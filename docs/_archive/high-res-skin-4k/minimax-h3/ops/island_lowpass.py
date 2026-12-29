"""Attenuate the fine albedo band on the hand islands (forearm_hand_{L,R}-0).

  python3 -m ops.island_lowpass --run <run> --src <skin dir> --dst <skin dir> [--keep 0.25] [--s-hi 3]

The projected H3 close-up leaves texel-scale streaks on the hand dorsum (redit/island-probe: hp RMS 2.34
vs 1.31 on the wrist). Band gauss(0) - gauss(s_hi) texels of Lab albedo is scaled by --keep inside the
mask (feathered 3 texels inward); normal and roughness are re-derived there only. --orient S smooths the
0..--orient-band band along the local vein direction (structure tensor of the 4..16 band) with a Gaussian
of S texels: the projection ripples cross the veins, so they average out and the veins stay.
--chroma LO HI K scales only the a*/b* band (coarse pink mottling), leaving L* (veins, creases).
--lum LO HI K scales the L* band the same way; --spare-palm keeps both off the palm (creases); --albedo-only
keeps src normal/roughness.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from pipeline import composite as C
from lib import skinlib as L
import operator


def along(img: np.ndarray, d: np.ndarray, sigma: float) -> np.ndarray:
    h, w = img.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    k = int(np.ceil(2.5 * sigma))
    ts = np.arange(-k, k + 1, dtype=np.float32)
    ws = np.exp(-0.5 * (ts / sigma) ** 2)
    out = np.zeros_like(img)
    for t, wt in zip(ts, ws / ws.sum(), strict=True):
        out += wt * cv2.remap(img, xx + t * d[..., 0], yy + t * d[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    return out


def oriented(lab: np.ndarray, w: np.ndarray, sigma: float, s_band: float, s_tensor: float) -> tuple[np.ndarray, float]:
    ys, xs = np.nonzero(w > 1e-3)
    y0, y1, x0, x1 = max(ys.min() - 32, 0), ys.max() + 33, max(xs.min() - 32, 0), xs.max() + 33
    c = lab[y0:y1, x0:x1].astype(np.float32)
    v = L.mid_band(c[..., 0], 4.0, 16.0)
    gx, gy = cv2.Sobel(v, cv2.CV_32F, 1, 0), cv2.Sobel(v, cv2.CV_32F, 0, 1)
    jxx, jyy, jxy = (L.gauss(a, s_tensor) for a in (gx * gx, gy * gy, gx * gy))
    th = 0.5 * np.arctan2(2 * jxy, jxx - jyy)
    coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / (jxx + jyy + 1e-9)
    d = np.stack([-np.sin(th), np.cos(th)], -1).astype(np.float32)
    f = c - L.gauss(c, s_band)
    ww = w[y0:y1, x0:x1, None]
    lab[y0:y1, x0:x1] += ww * (along(f, d, sigma) - f)
    return lab, float(coh[ww[..., 0] > 0.5].mean())


def masked_band(img: np.ndarray, m: np.ndarray, lo: float, hi: float) -> np.ndarray:
    """gauss(lo) - gauss(hi) with normalised convolution inside m: no bleed from texels across the UV border."""
    mf = m.astype(np.float32)
    ex = operator.itemgetter((..., None)) if img.ndim == 3 else (lambda x: x)
    g = lambda s: L.gauss(img * ex(mf), s) / ex(np.maximum(L.gauss(mf, s), 1e-4))
    return g(lo) - g(hi)


def palm_mask(run: Path) -> np.ndarray:
    """Palm texels of both hands: hand faces split into their two UV lobes; the palm lobe has the fewer
    normals along the +thin axis of the metacarpal block (graded on the t22e UV: creases vs tendon fan)."""
    m = L.load_mesh(run / "base" / "mesh.npz")
    names = [str(n) for n in m["weight_names"]]
    W, V, N = m["weights"], m["vertices"], m["vertex_normals"]
    ps, pc, lv, uv = m["poly_start"], m["poly_count"], m["loop_vert"], m["loop_uv"]
    fn = np.array([N[lv[s:s + c]].mean(0) for s, c in zip(ps, pc, strict=True)])
    fu = np.array([uv[s:s + c].mean(0) for s, c in zip(ps, pc, strict=True)]).astype(np.float32)
    polys, out, ax_l = L.face_uv_polys(m), None, None
    for side in "LR":
        hb = [i for i, n in enumerate(names) if n.endswith("." + side) and n.startswith(("finger", "metacarpal", "wrist"))]
        hv = W[:, hb].sum(1) > 0.5
        pv = W[:, [i for i in hb if not names[i].startswith("finger1")]].sum(1) > 0.5
        p = V[pv] - V[pv].mean(0)
        ax = np.linalg.eigh(p.T @ p)[1][:, 0]
        ax_l = ax if side == "L" else ax_l
        ax = ax if side == "L" else ax * np.sign(ax @ (ax_l * [-1, 1, 1]))
        fh = np.where(np.array([hv[lv[s:s + c]].all() for s, c in zip(ps, pc, strict=True)]) & (fu[:, 1] < 0.5))[0]
        cv2.setRNGSeed(0)
        _, lab, _ = cv2.kmeans(fu[fh], 2, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 100, 1e-6), 10,
                               cv2.KMEANS_PP_CENTERS)
        lab = lab.ravel()
        k = int(np.argmin([(fn[fh[lab == j]] @ ax > 0).mean() for j in (0, 1)]))
        pm = L.raster_faces(polys, fh[lab == k]) > 0
        out = pm if out is None else out | pm
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--keep", type=float, default=0.25)
    ap.add_argument("--s-hi", type=float, default=3.0)
    ap.add_argument("--orient", type=float, default=0.0)
    ap.add_argument("--orient-band", type=float, default=4.0)
    ap.add_argument("--orient-tensor", type=float, default=10.0)
    ap.add_argument("--chroma", type=float, nargs=3, metavar=("S_LO", "S_HI", "KEEP"),
                    help="scale the a*/b* band gauss(S_LO) - gauss(S_HI) by KEEP (pink mottling; L* veins kept)")
    ap.add_argument("--lum", type=float, nargs=3, metavar=("S_LO", "S_HI", "KEEP"))
    ap.add_argument("--spare-palm", action="store_true", help="--lum/--chroma skip the palm lobes")
    ap.add_argument("--albedo-only", action="store_true", help="keep src normal/roughness")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    m = np.maximum(*[L.read_gray(run / "regions" / f"forearm_hand_{s}-0-mask.png") for s in "LR"]) > 0.5
    w = L.gauss(m.astype(np.float32), 3.0) * m
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    lab -= ((1 - a.keep) * w)[..., None] * L.mid_band(lab, 0.0, a.s_hi)
    wb = w
    if a.spare_palm:
        inner = np.clip(cv2.distanceTransform(m.astype(np.uint8), cv2.DIST_L2, 5) / 24.0, 0, 1)
        wb = w * inner * (1 - L.feather(palm_mask(run).astype(np.float32), 48.0))
    if a.chroma:
        lo, hi, k = a.chroma
        lab[..., 1:] -= ((1 - k) * wb)[..., None] * (masked_band(lab[..., 1:], m, lo, hi) if a.spare_palm else L.mid_band(lab[..., 1:], lo, hi))
    if a.lum:
        lo, hi, k = a.lum
        lab[..., 0] -= (1 - k) * wb * (masked_band(lab[..., 0], m, lo, hi) if a.spare_palm else L.mid_band(lab[..., 0], lo, hi))
    coh = []
    if a.orient > 0:
        for s in "LR":
            ms = L.read_gray(run / "regions" / f"forearm_hand_{s}-0-mask.png") > 0.5
            lab, k = oriented(lab, L.gauss(ms.astype(np.float32), 3.0) * ms, a.orient, a.orient_band, a.orient_tensor)
            coh.append(round(k, 3))
    albedo = np.clip(L.to_rgb(lab), 0, 1)
    dst.mkdir(parents=True, exist_ok=True)
    if a.albedo_only:
        for p in src.iterdir():
            if p.name != "albedo.png":
                shutil.copy2(p, dst / p.name)
        L.write_png(dst / "albedo.png", albedo)
        L.emit({"texels": int(m.sum()), "lum": a.lum, "chroma": a.chroma, "albedo_only": True})
        return
    body, lips = L.read_gray(run / "regions" / "body-mask.png"), L.read_gray(run / "regions" / "lips.png")
    tex = C.texel_size(L.load_mesh(run / "base" / "mesh.npz"), body.shape[0])
    normal, rough = C.derive_maps(albedo, body, lips, C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), body, tex), tex)
    act = w > 1e-3
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name not in {"albedo.png", "normal.png", "roughness.png"}:
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", albedo)
    L.write_png(dst / "normal.png", np.where(act[..., None], normal, L.read_rgb(src / "normal.png")))
    L.write_png(dst / "roughness.png", np.where(act, rough, L.read_gray(src / "roughness.png")))
    L.emit({"texels": int(m.sum()), "keep": a.keep, "band": [0.0, a.s_hi], "orient": a.orient, "chroma": a.chroma, "coherence": coh})


if __name__ == "__main__":
    main()
