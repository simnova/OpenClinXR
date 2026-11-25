"""Inner-canthus anatomy on the face skin ($0). Exploratory.

  python3 -m ops.canthus --run <run> --src <skin dir> --dst <skin dir> [--debug]

The hm08 lid skin wraps straight into the eye socket, so the medial corner reads as plain skin.
This paints, per texel, from rest-pose positions baked into UV and the signed distance s (mm) to
the eye (convex hull of the hm08 eye helper, which the MakeHuman low-poly eye is fitted to):
  lid margin   wet, pinker band where the skin meets the eye (s within MARGIN mm)
  caruncle     reddish conical mound in the medial corner (Gray's: "small, reddish, conical body
               at the medial palpebral commissure"), ellipse medial of the aperture's medial end
  plica        pale semilunar conjunctival fold lateral to the caruncle, on the margin
  puncta       0.3 mm dark opening on a pale papilla on each lid margin (diameter 0.2-0.3 mm;
               Int J Med Sci 2021 OCT 0.41 mm), PUNCTUM_U mm lateral of the aperture's medial end
Albedo by Lab target blend, roughness lowered (wet), normal from a height field (dome, lobules,
papilla, pit). --debug paints flat colours per zone for placement checks.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial import ConvexHull

from lib import skinlib as L

BODY_VERTS = 13380          # hm08 body; helpers follow
MARGIN = (-0.6, 0.9)        # mm, s band of the wet lid margin (low-poly facet sagitta ~0.5 mm)
CARUNCLE = (1.78, 2.64, 0.96)  # mm: centre medial of the aperture end, half-width u, half-height w (evolve t17b)
CARUNCLE_SMAX = 6.0         # mm hull distance; 3.6 drops the medial upper-fold skin blob at s 3.95..5.3 (item 16t)
PLICA = (0.0, 1.6)          # mm lateral of the aperture end, along the margin
CARUNCLE_REF_L = 0.0        # >0: caruncle L offset scales by skin_l / this (darker skin, smaller drop); 0 = fixed offset
CARUNCLE_CHROMA_K = 0.0     # >0: caruncle target chroma capped at ring skin chroma x this, target hue kept; 0 = no cap
PUNCTUM_U = 2.5             # mm lateral of the aperture end (~6 mm from the commissure)
PUNCTUM_R = (0.17, 0.6)     # mm: opening radius, papilla radius
PUNCTUM_S = 0.3             # mm hull distance of the punctum centre (0.3 sits on the eye-facing margin, unseen from front)
# Lab targets (L, a, b); L relative to local skin where noted
TARGET = {"margin": (-4.0, 21.8, 14.0), "caruncle": (-7.8, 31.2, 16.6), "plica": (2.0, 14.0, 12.0),
          "papilla": (2.0, 14.0, 14.0), "pit": (28.0, 12.0, 8.0)}
ROUGH = {"margin": 0.475, "caruncle": 0.254, "plica": 0.475, "papilla": 0.3}   # evolve t17a
DEBUG = {"margin": (0, 0, 1), "caruncle": (0, 1, 0), "plica": (0, 1, 1), "papilla": (1, 1, 0), "pit": (1, 0, 1)}


def eye_hulls(mesh: dict) -> list[tuple[np.ndarray, np.ndarray]]:
    """Eye helper spheres: helper components of 72 vertices with near-constant radius."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    v, st, ct, lv = mesh["vertices"], mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    r, c = [], []
    for s0, n in zip(st.tolist(), ct.tolist(), strict=True):
        f = lv[s0:s0 + n]
        r += f.tolist()
        c += np.roll(f, 1).tolist()
    _, lab = connected_components(coo_matrix((np.ones(len(r)), (r, c)), shape=(len(v), len(v))), directed=False)
    out = []
    for k in np.unique(lab[BODY_VERTS:]):
        idx = np.where(lab == k)[0]
        cen = v[idx].mean(0)
        rad = np.linalg.norm(v[idx] - cen, axis=1)
        if len(idx) == 72 and rad.std() < 0.001 and 0.010 < rad.mean() < 0.020 and cen[1] < -0.08:
            out.append((cen, ConvexHull(v[idx]).equations))
    return sorted(out, key=lambda e: e[0][0])


def bake_positions(mesh: dict, cen: np.ndarray, reach: float = 0.03) -> tuple[np.ndarray, np.ndarray]:
    """Per-texel rest position for body faces within reach of cen."""
    v, st, ct, lv = mesh["vertices"], mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    polys = L.face_uv_polys(mesh)
    pos = np.zeros((L.ATLAS, L.ATLAS, 3), np.float32)
    cov = np.zeros((L.ATLAS, L.ATLAS), bool)
    for f, (s0, n) in enumerate(zip(st.tolist(), ct.tolist(), strict=True)):
        ids = lv[s0:s0 + n]
        if ids.max() >= BODY_VERTS or (np.abs(v[ids] - cen) > reach).any():
            continue
        P = polys[f]
        for k in range(1, n - 1):
            tri, X = P[[0, k, k + 1]], v[ids[[0, k, k + 1]]]
            (x0, y0), (x1, y1) = np.floor(tri.min(0)).astype(int), np.ceil(tri.max(0)).astype(int)
            xs, ys = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
            T = np.array([[tri[1, 0] - tri[0, 0], tri[2, 0] - tri[0, 0]], [tri[1, 1] - tri[0, 1], tri[2, 1] - tri[0, 1]]])
            if abs(np.linalg.det(T)) < 1e-9:
                continue
            Ti = np.linalg.inv(T)
            dx, dy = xs - tri[0, 0], ys - tri[0, 1]
            b1, b2 = Ti[0, 0] * dx + Ti[0, 1] * dy, Ti[1, 0] * dx + Ti[1, 1] * dy
            ins = (b1 >= -1e-3) & (b2 >= -1e-3) & (1 - b1 - b2 >= -1e-3)
            p = (1 - b1 - b2)[..., None] * X[0] + b1[..., None] * X[1] + b2[..., None] * X[2]
            yy, xx = np.floor(ys[ins]).astype(int), np.floor(xs[ins]).astype(int)
            ok = (yy >= 0) & (yy < L.ATLAS) & (xx >= 0) & (xx < L.ATLAS)
            pos[yy[ok], xx[ok]] = p[ins][ok]
            cov[yy[ok], xx[ok]] = True
    return pos, cov


class FrontView:
    """Orthographic -Y depth buffer over one eye: skin texels (min-filtered over 3 cells so
    texel gaps do not read as holes) and the eye's front surface."""

    def __init__(self, pos: np.ndarray, cov: np.ndarray, cen: np.ndarray, rad: float, cell: float = 0.00025,
                 half: float = 0.03):
        self.cen, self.rad, self.cell, self.half = cen, rad, cell, half
        n = int(2 * half / cell)
        p = pos[cov].astype(np.float64)
        ix, iz = self._ij(p[:, 0], p[:, 2])
        ok = (ix >= 0) & (ix < n) & (iz >= 0) & (iz < n)
        skin = np.full((n, n), np.inf)
        np.minimum.at(skin, (iz[ok], ix[ok]), p[ok, 1])
        self.skin = -cv2.dilate(-np.where(np.isinf(skin), -1e3, skin).astype(np.float32), np.ones((3, 3), np.uint8))
        self.skin[self.skin <= -1e2] = np.inf
        g = (np.arange(n) + 0.5) * cell - half
        X, Z = np.meshgrid(cen[0] + g, cen[2] + g)
        q = (X - cen[0]) ** 2 + (Z - cen[2]) ** 2
        self.eye = np.where(q < rad * rad, cen[1] - np.sqrt(np.maximum(rad * rad - q, 0)), np.inf)
        self.X, self.Z = X, Z

    def _ij(self, x, z):
        return (np.floor((x - self.cen[0] + self.half) / self.cell).astype(int),
                np.floor((z - self.cen[2] + self.half) / self.cell).astype(int))

    def visible(self, pos: np.ndarray, cov: np.ndarray, tol: float = 0.0004) -> np.ndarray:
        out = np.zeros(cov.shape, bool)
        p = pos[cov].astype(np.float64)
        ix, iz = self._ij(p[:, 0], p[:, 2])
        n = self.skin.shape[0]
        ok = (ix >= 0) & (ix < n) & (iz >= 0) & (iz < n)
        front = np.minimum(self.skin, self.eye)[np.clip(iz, 0, n - 1), np.clip(ix, 0, n - 1)]
        out[cov] = ok & (p[:, 1] <= front + tol)
        return out

    def aperture(self) -> tuple[np.ndarray, np.ndarray]:
        """(u, w) mm of cells where the eye is the front surface, largest connected region only:
        skin-texel holes at the disc edge and above the lid also show the eye (item 18z70)."""
        vis = np.isfinite(self.eye) & (self.eye < self.skin)
        _, lab, st, _ = cv2.connectedComponentsWithStats(vis.astype(np.uint8), connectivity=8)
        main = (lab == 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA])))[vis]
        side = 1.0 if self.cen[0] > 0 else -1.0
        u = (self.X[vis] - self.cen[0]) * side * 1000
        return np.where(main, u, np.inf), (self.Z[vis] - self.cen[2]) * 1000   # inf keeps the sort order of other cells


def smooth01(x: np.ndarray, a: float, b: float) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def zones(pos: np.ndarray, cov: np.ndarray, cen: np.ndarray, eq: np.ndarray) -> dict[str, np.ndarray]:
    s = np.full(cov.shape, 1e3, np.float32)
    p = pos[cov].astype(np.float64)
    s[cov] = (p @ eq[:, :3].T + eq[:, 3]).max(1) * 1000          # mm, >0 outside the eye
    side = 1.0 if cen[0] > 0 else -1.0
    u = (pos[..., 0] - cen[0]) * side * 1000                      # mm, + lateral
    w = (pos[..., 2] - cen[2]) * 1000                              # mm, + up
    rad = float(np.median(-eq[:, 3] - eq[:, :3] @ cen))
    fv = FrontView(pos, cov, cen, rad)
    front = cov & (pos[..., 1] < cen[1] - 0.004) & fv.visible(pos, cov)
    band = front & (s > MARGIN[0]) & (s < MARGIN[1])
    au, aw = fv.aperture()
    k = np.argsort(au)[:20]
    u0, w0 = float(au[k].mean()), float(np.median(aw[k]))       # medial end of the visible eye
    margin = band * smooth01(-np.abs(s - 0.15), -MARGIN[1], -0.3)
    cu, ch, cv = CARUNCLE
    e = ((u - (u0 - cu)) / ch) ** 2 + ((w - w0) / cv) ** 2
    caruncle = front * (s < CARUNCLE_SMAX) * smooth01(-e, -1.0, -0.4)
    plica = band * smooth01(u, u0 - 0.3, u0 + 0.2) * (1 - smooth01(u, u0 + PLICA[1] - 0.5, u0 + PLICA[1]))
    margin = margin * smooth01(u, u0 + PLICA[1] - 0.5, u0 + PLICA[1])
    rp, rq = PUNCTUM_R
    papilla = np.zeros(cov.shape, np.float32)
    pit = np.zeros(cov.shape, np.float32)
    centres = []
    for up in (True, False):
        reach = front & (s > MARGIN[0]) & (s < max(MARGIN[1], PUNCTUM_S + 0.5))
        cand = reach & (np.abs(u - (u0 + PUNCTUM_U)) < 0.6) & ((w > w0) if up else (w < w0))
        if not cand.any():
            continue
        k = np.argmin(np.where(cand, np.abs(s - PUNCTUM_S), 1e9))
        q = pos.reshape(-1, 3)[k]
        d = np.linalg.norm(pos - q, axis=2) * 1000
        papilla = np.maximum(papilla, front * (1 - smooth01(d, rq * 0.6, rq)))
        pit = np.maximum(pit, front * (1 - smooth01(d, rp * 0.7, rp)))
        centres.append([round(float(x), 2) for x in (u.reshape(-1)[k], w.reshape(-1)[k], s.reshape(-1)[k])])
    return {"margin": margin, "caruncle": caruncle, "plica": plica, "papilla": papilla, "pit": pit,
            "_u": u, "_w": w, "_s": s, "_u0": u0, "_w0": w0, "_puncta": centres}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--debug", action="store_true")
    ap.add_argument("--relief", type=float, default=0.38, help="gain on the caruncle/papilla height field")
    ap.add_argument("--wet", type=float, default=1.0, help="gain on the roughness change")
    ap.add_argument("--dry", default="", help="comma-separated zones whose roughness is kept")
    ap.add_argument("--wet-core", type=float, default=0.72,
                    help="roughness mask = clip((mask - core) / (1 - core)): shrinks the wet area inside each zone")
    ap.add_argument("--params", help="JSON overriding caruncle/caruncle_smax/caruncle_ref_L/caruncle_chroma_k/plica/punctum_s/"
                    "target_<zone>/rough_<zone>/relief/wet_core/mottle/feather")
    a = ap.parse_args()
    a.mottle, a.feather = 3.7, 1.65
    if a.params:
        global CARUNCLE, PLICA, CARUNCLE_SMAX, CARUNCLE_REF_L, CARUNCLE_CHROMA_K, PUNCTUM_S
        g = json.loads(Path(a.params).read_text(encoding="utf-8"))
        PUNCTUM_S = float(g.get("punctum_s", PUNCTUM_S))
        CARUNCLE = tuple(g.get("caruncle", CARUNCLE))
        PLICA = tuple(g.get("plica", PLICA))
        CARUNCLE_SMAX = float(g.get("caruncle_smax", CARUNCLE_SMAX))
        CARUNCLE_REF_L = float(g.get("caruncle_ref_L", CARUNCLE_REF_L))
        CARUNCLE_CHROMA_K = float(g.get("caruncle_chroma_k", CARUNCLE_CHROMA_K))
        for k in list(TARGET):
            TARGET[k] = tuple(g.get(f"target_{k}", TARGET[k]))
        for k in list(ROUGH):
            ROUGH[k] = g.get(f"rough_{k}", ROUGH[k])
        for k in ("relief", "wet_core", "mottle", "feather"):
            if k in g:
                setattr(a, k, g[k])
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    alb = L.read_rgb(src / "albedo.png")
    rough = L.read_gray(src / "roughness.png")
    nrm = L.read_rgb(src / "normal.png")
    lab = L.to_lab(alb)
    from pipeline import composite as C
    tex = C.texel_size(mesh, L.ATLAS) * 1000                       # mm per texel
    height = np.zeros(rough.shape, np.float64)
    report = []
    for cen, eq in eye_hulls(mesh):
        pos, cov = bake_positions(mesh, cen)
        z = zones(pos, cov, cen, eq)
        ring = cov & (z["_s"] > 4) & (z["_s"] < 8) & (pos[..., 1] < cen[1])
        skin_l = float(np.median(lab[ring][:, 0]))
        skin_c = float(np.hypot(*np.median(lab[ring][:, 1:], axis=0)))
        rng = np.random.default_rng(7 if cen[0] > 0 else 11)
        lob = L.gauss(rng.standard_normal(rough.shape), 1.2)
        lob = lob / (lob.std() + 1e-9)
        for k in ("margin", "caruncle", "plica", "papilla", "pit"):
            m = np.clip(L.gauss(z[k].astype(np.float32), a.feather) if k in {"margin", "caruncle", "plica"} else z[k], 0, 1)
            if a.debug:
                alb = np.where(m[..., None] > 0.5, np.array(DEBUG[k]), alb)
                continue
            t = np.array(TARGET[k], np.float64)
            if k == "caruncle" and CARUNCLE_REF_L > 0:
                t[0] *= skin_l / CARUNCLE_REF_L
            if k == "caruncle" and CARUNCLE_CHROMA_K > 0:
                t[1:] *= min(1.0, skin_c * CARUNCLE_CHROMA_K / np.hypot(*t[1:]))
            if k != "pit":
                t[0] += skin_l
            lab = lab * (1 - m[..., None]) + t * m[..., None]
            if k in ROUGH and k not in a.dry.split(","):
                mw = a.wet * np.clip((z[k] - a.wet_core) / (1 - a.wet_core), 0, 1)
                rough = rough * (1 - mw) + ROUGH[k] * mw
        if not a.debug:
            car = np.clip(z["caruncle"], 0, 1)
            lab[..., 0] += car * a.mottle * lob                         # lobule mottling
            height += a.relief * car * (0.35 + 0.05 * lob)                      # mm, conical mound with lobules
            height += a.relief * (0.12 * np.clip(z["papilla"], 0, 1) - 0.25 * np.clip(z["pit"], 0, 1))
        report.append({"x": round(float(cen[0]), 4), "u0": round(z["_u0"], 2), "w0": round(z["_w0"], 2),
                       "skinL": round(skin_l, 1), "puncta": z["_puncta"],
                       "texels": {k: int((z[k] > 0.5).sum()) for k in ("margin", "caruncle", "plica", "papilla", "pit")}})
    if not a.debug:
        alb = np.clip(L.to_rgb(lab), 0, 1)
        h = L.gauss(height, 0.8)
        dh_drow, dh_dx = np.gradient(h)
        safe = np.where(tex > 0, tex, 1.0)
        sx, sy = dh_dx / safe, dh_drow / safe
        act = np.abs(h) > 1e-4
        n0 = nrm * 2 - 1
        n = np.stack([n0[..., 0] - sx, n0[..., 1] + sy, n0[..., 2]], axis=-1)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        nrm = np.where(act[..., None], (n + 1) / 2, nrm)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name not in {"albedo.png", "normal.png", "roughness.png"}:
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", alb)
    L.write_png(dst / "normal.png", nrm)
    L.write_png(dst / "roughness.png", rough)
    L.emit({"debug": a.debug, "eyes": report})


if __name__ == "__main__":
    main()
