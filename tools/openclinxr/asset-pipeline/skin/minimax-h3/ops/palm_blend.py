"""Blend the palm lobe's albedo into the rest of the hand across the palm UV seam (colour, not relief).

  python3 -m ops.palm_blend --run <run> --src <skin dir> --dst <skin dir> [--cm 1.5] [--sigma 8] [--iters 6] [--gain 1]

The palm lobe (island_lowpass.palm_mask) and the dorsal hand / forearm meet at a UV seam, so each side's
low band is painted independently and the lit palm view shows a colour line along the ulnar edge, the
finger webs and the wrist. Per vertex, the low-band Lab (masked gauss --sigma texels inside its own lobe)
is averaged over all its UV loops, which makes it continuous across the seam, then smoothed --iters
neighbour steps over the mesh. Each texel within --cm (rest-pose distance to the nearest seam vertex)
moves its low band toward that field by gain x (1 - smoothstep(d / cm)); detail above the low band is kept.
Roughness is kept. --normal-fade k scales the normal map's tilt by (1 - k x weight) (0 = normal kept): the H3
crease detail on each side ends at the seam and shows as a faint line under grazing light (item 18z17).
Writes palm-blend.png (the weight).
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from lib import skinlib as L
from ops.island_lowpass import palm_mask
from ops.pore_map import palm_vertices


def masked_low(lab: np.ndarray, mask: np.ndarray, sigma: float) -> tuple[np.ndarray, np.ndarray]:
    """Low band inside mask and its support (gauss of the mask; near 0 = no texel of the mask nearby)."""
    m = mask.astype(np.float32)
    sup = L.gauss(m, sigma)
    den = np.maximum(sup, 1e-4)
    return np.dstack([L.gauss(lab[..., c] * m, sigma) / den for c in range(3)]), sup


def neighbours(mesh: dict):
    import scipy.sparse as sp
    rows, cols = [], []
    for s, c in zip(mesh["poly_start"].tolist(), mesh["poly_count"].tolist(), strict=True):
        idx = mesh["loop_vert"][s:s + c]
        rows += idx.tolist()
        cols += np.roll(idx, 1).tolist()
    n = len(mesh["vertices"])
    A = sp.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n)).tocsr()
    A = ((A + A.T) > 0).astype(np.float64)
    return sp.diags(1.0 / np.maximum(A.sum(1).A1, 1)) @ A


def raster_loops(mesh: dict, faces: np.ndarray, vval: np.ndarray, size: int) -> tuple[np.ndarray, np.ndarray]:
    """Barycentric raster of per-vertex values (n, k) over the given faces' UV triangles (fan split)."""
    out = np.zeros((size, size, vval.shape[1]), np.float32)
    cov = np.zeros((size, size), bool)
    ps, pc, lv, uv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"], mesh["loop_uv"]
    for f in faces.tolist():
        s, c = int(ps[f]), int(pc[f])
        p = np.stack([uv[s:s + c, 0] * size, (1 - uv[s:s + c, 1]) * size], 1)
        vals = vval[lv[s:s + c]]
        for t in range(1, c - 1):
            a, b, d = p[0], p[t], p[t + 1]
            x0, y0 = np.floor(np.minimum(np.minimum(a, b), d)).astype(int)
            x1, y1 = np.ceil(np.maximum(np.maximum(a, b), d)).astype(int)
            x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, size - 1), min(y1, size - 1)
            if x1 < x0 or y1 < y0:
                continue
            gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
            den = (b[1] - d[1]) * (a[0] - d[0]) + (d[0] - b[0]) * (a[1] - d[1])
            if abs(den) < 1e-12:
                continue
            l1 = ((b[1] - d[1]) * (gx - d[0]) + (d[0] - b[0]) * (gy - d[1])) / den
            l2 = ((d[1] - a[1]) * (gx - d[0]) + (a[0] - d[0]) * (gy - d[1])) / den
            l3 = 1 - l1 - l2
            ins = (l1 >= -1e-3) & (l2 >= -1e-3) & (l3 >= -1e-3)
            if not ins.any():
                continue
            v = l1[..., None] * vals[0] + l2[..., None] * vals[t] + l3[..., None] * vals[t + 1]
            yy, xx = np.nonzero(ins)
            out[y0 + yy, x0 + xx] = v[ins]
            cov[y0 + yy, x0 + xx] = True
    return out, cov


def blend(run: Path, lab: np.ndarray, cm: float, sigma: float, iters: int, gain: float) -> tuple[np.ndarray, np.ndarray, dict]:
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    pm = palm_mask(run)
    n = pm.shape[0]
    used = L.raster_faces(L.face_uv_polys(mesh), range(len(mesh["poly_start"]))) > 0
    (lp, sp), (lo, so) = masked_low(lab, pm, sigma), masked_low(lab, used & ~pm, sigma)
    # a face texel the palm raster missed (or the reverse) takes the lobe that has support there
    palm_side = np.where(pm, sp > 0.05 * so, sp > so)
    low = np.where(palm_side[..., None], lp, lo)
    lv, uv = mesh["loop_vert"], mesh["loop_uv"]
    nv = len(mesh["vertices"])
    face = np.repeat(np.arange(len(mesh["poly_start"])), mesh["poly_count"])
    cen = np.add.reduceat(uv, mesh["poly_start"]) / mesh["poly_count"][:, None]
    q = uv + 0.15 * (cen[face] - uv)      # inside the face: a loop on the island rim rounds off the island
    px = np.clip((q[:, 0] * n).astype(int), 0, n - 1)
    py = np.clip(((1 - q[:, 1]) * n).astype(int), 0, n - 1)
    cnt = np.maximum(np.bincount(lv, minlength=nv), 1)
    field = np.stack([np.bincount(lv, weights=low[py, px, c], minlength=nv) / cnt for c in range(3)], 1)
    A = neighbours(mesh)
    for _ in range(iters):
        field = 0.5 * field + 0.5 * (A @ field)
    share = palm_vertices(mesh, pm)
    seam = np.nonzero((share > 1e-3) & (share < 1 - 1e-3))[0]
    if len(seam) == 0:
        raise SystemExit("palm_blend: no palm seam vertices")
    d, _ = cKDTree(mesh["vertices"][seam]).query(mesh["vertices"])
    t = np.clip(d / (cm / 100.0), 0, 1)
    wv = gain * (1 - t * t * (3 - 2 * t))
    act = np.unique(face[wv[lv] > 0])
    vals, cov = raster_loops(mesh, act, np.column_stack([field, wv]), n)
    w = np.where(cov, vals[..., 3], 0.0).astype(np.float32)
    out = lab + w[..., None] * (vals[..., :3] - low)
    return out, w, {"seamVerts": int(len(seam)), "faces": int(len(act)), "texels": int((w > 1e-3).sum())}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--cm", type=float, default=1.5, help="fade distance from the palm seam, cm (rest pose)")
    ap.add_argument("--sigma", type=float, default=8.0, help="low-band gauss, texels, inside each lobe")
    ap.add_argument("--iters", type=int, default=6, help="mesh neighbour smoothing steps of the seam colour field")
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--normal-fade", type=float, default=0.0, help="normal tilt x (1 - this x weight); 0 = normal kept")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    lab, w, info = blend(run, L.to_lab(L.read_rgb(src / "albedo.png")), a.cm, a.sigma, a.iters, a.gain)
    if src.resolve() != dst.resolve():
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            if p.is_file() and p.name not in {"albedo.png", "palm-blend.png"}:
                shutil.copy2(p, dst / p.name)
    if a.normal_fade > 0:
        nrm = L.read_rgb(src / "normal.png")
        flat = np.array([0.5, 0.5, 1.0], np.float32)
        k = (1 - a.normal_fade * np.clip(w, 0, 1))[..., None]
        L.write_png(dst / "normal.png", np.clip(flat + (nrm - flat) * k, 0, 1))
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(lab), 0, 1))
    L.write_png(dst / "palm-blend.png", np.clip(w, 0, 1))
    L.emit(info | {"cm": a.cm, "sigma": a.sigma, "iters": a.iters, "gain": a.gain, "normalFade": a.normal_fade})


if __name__ == "__main__":
    main()
