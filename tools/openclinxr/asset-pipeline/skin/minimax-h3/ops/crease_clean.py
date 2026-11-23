"""Lift thin dark pigment lines from the nasolabial zone of the albedo ($0). Exploratory.

  python3 -m ops.crease_clean --run <run> --src <skin dir> --dst <skin dir> [--params JSON] [--zone nasolabial|abdomen]

The base albedo carries a 2-3 texel dark line from the subject-right ala toward the mouth corner
(UV ~3611,2193 -> 3705,2264). It has no fold in the geometry and no partner on the other side, so
it renders as a scratch. A nasolabial fold is shading of a fold, not a pigment line.
Per texel in the zone (front of the head, between the mouth top and the ala, |x| 12..55 mm, minus
the lip zone dilated 10 texels):
  depth   = closing(L*, ellipse k) - L*         (how much darker than its k-texel neighbourhood)
  line    = depth > dmin AND Hessian anisotropy > amin (elongated, pores are round)
  keep components whose minAreaRect long side >= lmin texels; dilate 1, feather 1.5
  albedo  L* += mask * depth (raise to the closing; a and b untouched)
  normal  = mix(normal, Telea inpaint, mask); --albedo-only leaves normal.png byte-identical (a late pass
            after a 16-bit normal step must not round it to 8 bits)
--zone abdomen (default nasolabial) runs the same detector on front-facing torso skin, |x| < 120 mm, height
0.58..0.68 of the body: the CC0 middle-aged male base paints a thin dark line across the belly just above the
navel (robert-body diagnosis).
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from ops import tzone

GENES = {"k": 9, "dmin": 1.5, "amin": 0.5, "lmin": 25.0, "dlo": 1.0}


def zone(mesh: dict, which: str = "nasolabial") -> np.ndarray:
    zv = zone_vertices(mesh) if which == "nasolabial" else abdomen_vertices(mesh)
    return tzone.vertex_field(mesh, zv.astype(np.float64), iters=0) > 0.5


def abdomen_vertices(mesh: dict) -> np.ndarray:
    v, vn, w = mesh["vertices"], mesh["vertex_normals"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    h = float(v[:, 2].max())
    front = (vn @ np.array([0.0, -1.0, 0.0])) > 0.5
    return front & (w[:, names.index("body")] > 0.5) & (np.abs(v[:, 0]) < 0.12) & (v[:, 2] > 0.58 * h) & (v[:, 2] < 0.68 * h)


def zone_vertices(mesh: dict) -> np.ndarray:
    v, vn, w = mesh["vertices"], mesh["vertex_normals"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    g = lambda *ns: w[:, [names.index(n) for n in ns]].max(1)
    oris = g("oris01", "oris03.L", "oris03.R", "oris05", "oris07.L", "oris07.R") > 0.3
    front = (vn @ np.array([0.0, -1.0, 0.0])) > 0.3
    ax, z = np.abs(v[:, 0]), v[:, 2]
    mouth_top, mouth_low = float(v[oris, 2].max()), float(v[oris, 2].min())
    return front & (ax > 0.012) & (ax < 0.055) & (z > mouth_low - 0.025) & (z < mouth_top + 0.03)


def zone_minus_lips(mesh: dict, run: Path, which: str = "nasolabial") -> np.ndarray:
    """The mouth-corner crease is anatomy: lip zone dilated 10 texels is excluded."""
    lips = L.read_gray(run / "regions" / "lips.png") > 0.5
    return zone(mesh, which) & ~cv2.dilate(lips.astype(np.uint8), np.ones((21, 21), np.uint8)).astype(bool)


def anisotropy(img: np.ndarray, sig: float = 2.0) -> np.ndarray:
    g = cv2.GaussianBlur(img, (0, 0), sig)
    xx, yy, xy = (cv2.Sobel(g, cv2.CV_32F, 2, 0), cv2.Sobel(g, cv2.CV_32F, 0, 2), cv2.Sobel(g, cv2.CV_32F, 1, 1))
    disc = np.sqrt(np.maximum((xx - yy) ** 2 / 4 + xy * xy, 0))
    l1, l2 = (xx + yy) / 2 + disc, (xx + yy) / 2 - disc
    a, b = np.maximum(np.abs(l1), np.abs(l2)), np.minimum(np.abs(l1), np.abs(l2))
    return (a - b) / (a + b + 1e-6)


def line_mask(Lc: np.ndarray, zm: np.ndarray, p: dict) -> tuple[np.ndarray, np.ndarray, list]:
    k = int(p["k"]) | 1
    depth = cv2.morphologyEx(Lc, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))) - Lc
    cand = (depth > p["dmin"]) & (anisotropy(Lc) > p["amin"]) & zm
    n, cc, st, _ = cv2.connectedComponentsWithStats(cand.astype(np.uint8), 8)
    keep = np.zeros(cand.shape, bool)
    comps = []
    for i in range(1, n):
        if st[i, cv2.CC_STAT_AREA] < 8:
            continue
        x0, y0, w0, h0 = st[i, :4]
        ys, xs = np.where(cc[y0:y0 + h0, x0:x0 + w0] == i)
        ys, xs = ys + y0, xs + x0
        (cx, cy), (w, h), _ = cv2.minAreaRect(np.stack([xs, ys], 1).astype(np.float32))
        if max(w, h) >= p["lmin"]:
            keep[ys, xs] = True
            comps.append({"c": [int(cx), int(cy)], "len": round(float(max(w, h)), 1), "px": int(len(xs))})
    if p.get("dlo", 0) and keep.any():   # hysteresis: grow kept lines into weaker connected texels
        lo = (depth > p["dlo"]) & (anisotropy(Lc) > p["amin"]) & zm
        _, cl = cv2.connectedComponents((lo | keep).astype(np.uint8), connectivity=8)
        keep = np.isin(cl, np.unique(cl[keep]))
    return keep, depth, comps


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--params")
    ap.add_argument("--albedo-only", action="store_true")
    ap.add_argument("--zone", choices=["nasolabial", "abdomen"], default="nasolabial")
    a = ap.parse_args()
    p = dict(GENES, **(json.loads(Path(a.params).read_text(encoding="utf-8")) if a.params else {}))
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    alb, nrm = L.read_rgb(src / "albedo.png"), L.read_rgb(src / "normal.png")
    lab = L.to_lab(alb)
    Lc = lab[..., 0].astype(np.float32)
    keep, depth, comps = line_mask(Lc, zone_minus_lips(mesh, run, a.zone), p)
    m = L.gauss(cv2.dilate(keep.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32), 1.5)
    m = np.clip(m / max(float(m.max()), 1e-6), 0, 1) if keep.any() else m
    lab[..., 0] = Lc + m * np.maximum(depth, 0)
    dst.mkdir(parents=True, exist_ok=True)
    for f in src.iterdir():
        if f.name != "albedo.png" and (a.albedo_only or f.name != "normal.png"):
            shutil.copy2(f, dst / f.name)
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(lab), 0, 1))
    if not a.albedo_only:
        n8 = (np.clip(nrm, 0, 1) * 255).astype(np.uint8)
        inp = cv2.inpaint(n8, (m > 0.05).astype(np.uint8), 3, cv2.INPAINT_TELEA).astype(np.float32) / 255
        L.write_png(dst / "normal.png", nrm * (1 - m[..., None]) + inp * m[..., None])
    L.write_png(dst / "crease-mask.png", m)
    L.emit({"params": p, "components": comps, "texels": int(keep.sum())})


if __name__ == "__main__":
    main()
