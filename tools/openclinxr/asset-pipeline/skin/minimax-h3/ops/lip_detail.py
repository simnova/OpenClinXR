"""Procedural lip detail on the face-island lip zone ($0, seeded). Exploratory.

  python3 -m ops.lip_detail --run <run> --src <skin dir> --dst <skin dir> [--seed 7]

Fields, all in UV texels of the 4096 atlas (lips ~4 texels/mm):
  vermilion v: albedo a* ramp 22..28 inside the lip zone (regions/lips.png, face-island component),
      blurred 1.5 texels. The zone also holds perioral skin; v separates the red lip from it.
      On deep skin no texel may reach the ramp (lips barely redder than skin): v falls back to
      relative_vermilion (17z): the largest Otsu component of z(a*) - z(L*) inside the zone, holes filled.
      --vermilion prior: v = vermilion-prior.png >= 0.5 (vermilion_prior.py, the CC0 MakeHuman skins' lip
      position on the hm08 UV) inside the zone, blurred 1.5 texels; for a base whose lips have no colour
      contrast (18c: Vitruvian African lip a* 8.7 vs ring 8.8, where relative_vermilion takes perioral skin).
  inner s: 0 at the mouth-opening seam (unused UV inside the zone) rising to 1 at 24 texels.
  lines h: Gaussian noise blurred anisotropically along the lip's cross direction (UV x on the
      rotated hm08 face island: sigma 7 texels across-lip, 0.9 along-lip), unit std, depth
      modulated by a second noise (sigma 6), on v, faded over 6 texels inside the border and
      toward the seam.
  roll: a 3-texel ring just outside v (the vermilion border's pale roll).
Writes: normal += slope of (h + roll ridge); albedo L* +LINE_L*h, roll +ROLL_L, inner darker and
redder; roughness: perioral skin back to the surrounding face value, vermilion 0.40 easing to 0.32
at the seam, grooves +0.08.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L

LINE_SLOPE, LINE_L = 0.10, 1.5
ROLL_L, ROLL_RIDGE = 3.0, 0.6
INNER_L, INNER_A = 5.0, 3.0
REL_SIGMA = 4.0   # texels; blur on the relative score before Otsu (vdet.py probe, spouse: core 0.172 of the zone)


def relative_vermilion(lab: np.ndarray, zone: np.ndarray) -> np.ndarray:
    """Vermilion on deep skin, where lips are only slightly redder than skin. Lips are redder than perioral
    skin in every group of the L'Oreal n=914 survey; on the spouse albedo the vermilion is also darker (L*
    17.6 vs 21.6 in the zone), with a lighter rim outside it. Score z(a*) - z(L*) over the zone, blur,
    Otsu, keep the largest component, fill its holes (the lip junction), blur 1.5 texels like v."""
    z = lambda c: (c - c[zone].mean()) / max(float(c[zone].std()), 1e-6)
    sc = cv2.GaussianBlur((z(lab[..., 1]) - z(lab[..., 0])).astype(np.float32), (0, 0), REL_SIGMA)
    vals = sc[zone]
    span = max(float(vals.max() - vals.min()), 1e-6)
    t, _ = cv2.threshold(((vals - vals.min()) / span * 255).astype(np.uint8), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    m = ((sc > vals.min() + t / 255 * span) & zone).astype(np.uint8)
    k, cc, st, _ = cv2.connectedComponentsWithStats(m)
    if k < 2:
        return np.zeros(zone.shape, np.float32)
    big = (cc == 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))).astype(np.uint8)
    ff = big.copy()
    cv2.floodFill(ff, None, (0, 0), 1)
    core = (big | (1 - ff)).astype(np.float32) * zone
    return cv2.GaussianBlur(core, (0, 0), 1.5)


def vermilion_prior(box) -> np.ndarray:
    """vermilion-prior.png >= 0.5 placed in this crop box (atlas texels)."""
    meta = json.loads((L.DATA / "vermilion-prior.json").read_text())
    png = L.DATA / meta["png"]
    if L.sha256_file(png) != meta["sha256"]:
        raise SystemExit("lip_detail: vermilion-prior.png sha differs from vermilion-prior.json")
    full = np.zeros((L.ATLAS, L.ATLAS), np.float32)
    px0, py0, px1, py1 = meta["box"]
    full[py0:py1, px0:px1] = (L.read_gray(png) >= 0.5).astype(np.float32)
    x0, y0, x1, y1 = box
    return full[y0:y1, x0:x1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--lines", type=float, default=1.0, help="gain on the procedural lines (0 when the albedo already has lip lines)")
    ap.add_argument("--vermilion", choices=["auto", "prior"], default="auto")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)

    zone_all = (L.read_gray(run / "regions" / "lips.png") > 0.5).astype(np.uint8)
    n, comp, stats, _ = cv2.connectedComponentsWithStats(zone_all)
    face = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))       # face island; others are mouth interior
    x, y, w, hgt = stats[face, :4]
    pad = 24
    x0, y0, x1, y1 = x - pad, y - pad, x + w + pad, y + hgt + pad
    zone = (comp[y0:y1, x0:x1] == face).astype(np.float32)

    alb = L.read_rgb(src / "albedo.png")
    nrm = L.read_rgb(src / "normal.png")
    rough = L.read_gray(src / "roughness.png")
    lab = L.to_lab(alb[y0:y1, x0:x1])

    mesh = L.load_mesh(run / "base" / "mesh.npz")
    used = L.raster_faces(L.face_uv_polys(mesh), range(len(mesh["poly_start"])))
    used = (used if used.ndim == 2 else used[..., 0])[y0:y1, x0:x1] > 0.5
    hole = (~used) & (L.dilate(zone, 2) > 0.5)
    s = np.clip(cv2.distanceTransform((~hole).astype(np.uint8), cv2.DIST_L2, 5) / 24.0, 0, 1)

    if a.vermilion == "prior":
        v = cv2.GaussianBlur(vermilion_prior((x0, y0, x1, y1)) * zone, (0, 0), 1.5) * used
    else:
        v = np.clip((lab[..., 1] - 22.0) / 6.0, 0, 1) * zone
        v = cv2.GaussianBlur(v, (0, 0), 1.5) * used
        if not (v > 0.5).any():
            v = relative_vermilion(lab, zone > 0.5) * used

    rng = np.random.default_rng(a.seed)
    noise = rng.standard_normal(v.shape).astype(np.float32)
    lines = cv2.GaussianBlur(noise, (0, 0), sigmaX=7.0, sigmaY=0.9)
    depth = cv2.GaussianBlur(rng.standard_normal(v.shape).astype(np.float32), (0, 0), 6.0)
    if (v > 0.5).any():
        lines /= lines[v > 0.5].std()
        depth = np.clip(0.6 + depth / depth[v > 0.5].std() * 0.4, 0.1, 1.2)   # grooves vary in depth
    else:   # no texel reaches the a* ramp (deep skin: lips barely redder than skin); std would be NaN
        lines[:] = 0.0
    core_d = cv2.distanceTransform((v > 0.5).astype(np.uint8), cv2.DIST_L2, 5)
    h = a.lines * lines * depth * v * np.clip(core_d / 6.0, 0, 1) * (0.4 + 0.6 * s)   # fade at the border

    core = (v > 0.5).astype(np.float32)
    roll = cv2.GaussianBlur(((L.dilate(core, 3) > 0.5) & (core < 0.5) & used & (s > 0.5)).astype(np.float32), (0, 0), 1.0)

    height = h + ROLL_RIDGE * roll
    gx = cv2.Sobel(height, cv2.CV_32F, 1, 0, ksize=3) / 8.0
    gy = cv2.Sobel(height, cv2.CV_32F, 0, 1, ksize=3) / 8.0
    t = nrm[y0:y1, x0:x1] * 2.0 - 1.0
    t[..., 0] -= LINE_SLOPE * gx
    t[..., 1] += LINE_SLOPE * gy        # image y runs down, tangent-space +Y up
    t /= np.linalg.norm(t, axis=2, keepdims=True)
    nrm[y0:y1, x0:x1] = t * 0.5 + 0.5

    lab[..., 0] += LINE_L * h + ROLL_L * roll - INNER_L * (1 - s) * v
    lab[..., 1] += INNER_A * (1 - s) * v
    alb[y0:y1, x0:x1] = np.clip(L.to_rgb(lab), 0, 1)

    ring = (L.dilate(zone, 20) > 0.5) & (zone < 0.5) & used
    skin_r = float(np.median(rough[y0:y1, x0:x1][ring]))
    lip_r = 0.40 - 0.08 * (1 - s) + 0.08 * np.clip(-h, 0, 2) / 2
    r = rough[y0:y1, x0:x1]
    r[:] = np.where(zone > 0.5, v * lip_r + (1 - v) * skin_r, r)

    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name not in ("albedo.png", "normal.png", "roughness.png"):
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", alb)
    L.write_png(dst / "normal.png", nrm)
    L.write_png(dst / "roughness.png", np.clip(rough, 0.25, 0.9))
    fields = np.stack([v, s, np.clip(0.5 + 0.25 * h, 0, 1)], -1)   # R vermilion, G inner, B lines
    L.write_png(dst / "lip-fields.png", np.pad(fields, ((y0, L.ATLAS - y1), (x0, L.ATLAS - x1), (0, 0))))
    L.emit({"seed": a.seed, "lines": a.lines, "vermilion": a.vermilion, "bbox": [int(x0), int(y0), int(x1), int(y1)], "vermilionTexels": int((v > 0.5).sum()),
            "rollTexels": int((roll > 0.5).sum()), "skinRoughness": round(skin_r, 3)})


if __name__ == "__main__":
    main()
