"""Layer a base tangent-space detail normal (Vitruvian scan, vitruvian_xfer.py --pbr) under a skin's normal.png.

  python3 -m ops.normal_base --run <run> --src <skin dir> --dst <skin dir> [--base <normal.png>] [--mix 1.0]

Reoriented normal mapping: the skin's own normal (H3 relief after lowband edits; near flat on Tara t22n, std 1.3/255)
is applied on top of the base detail, so both survive. --mix scales the base toward flat first. Writes 16-bit.
--level <rms> (default 0 = off) scales the base's xy by clip(level / local rms, 0, --level-max) first, local rms =
sqrt(gauss(|xy|^2, --level-sigma texels)): the Vitruvian map's detail is ~0.19 on the face and ~0.08 on the side
of the head with a sharp edge across the temple (robert-fix diagnosis); levelling evens it out.
--body-base <variant> (default off) takes the base from <xfer>/<variant>/normal.png (e.g. s4096pm, vitruvian_xfer
--mip) on body skin off the head, blended over mesh edges: the default base is point-sampled, so on the body, where
one hm08 texel spans 2-3 scan texels and renders 3-5 px wide, its pore band aliases into texel noise that reads
as orange peel (robert-body diagnosis). --body-scalp also gives it the scalp (head skin above browCutZ + 30 mm).
--scalp-detail K (default 1 = off) scales the base's detail band (xy - gauss 8 texels) by K inside tzone.scalp_field,
minus the forehead (rest normal azimuth < 50 deg from the front and not facing up): on the bald scalp and the side of
the head the scan relief renders as lumpy orange peel under the rim light. --hand-detail K does the same on hand
skin (wrist, metacarpal and finger weights): the scan's dorsal hand relief renders as pebbles at 5 px per texel.
--fade-zones <pore_map zone>... --fade-cm c --fade-gain g scales the base xy to g at those zones, back to 1 at c cm
(rest-pose distance, smoothstep, barycentric raster): the scan relief beside the nose renders as a line (verdicts10
robert-face; removing it within 2.5 cm took the nose-side DoG band 0.40 -> 0.34, pre-base 0.31).
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from lib.paths import local_store
from ops.tzone import scalp_field, vertex_field

HEAD_GROUPS = ("head", "jaw", "levator", "oculi", "orbicularis", "oris", "risorius", "special", "eye")   # face skin weights
BASE = local_store() / "provider-cache/skin-base/vitruvian/xfer/s4096p/normal.png"


def unit(x: np.ndarray) -> np.ndarray:
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-9)


def fade_field(run: Path, zones: list[str], cm: float, gain: float, size: int) -> np.ndarray:
    from scipy.spatial import cKDTree
    from ops import pore_map
    from ops.palm_blend import raster_loops
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    reg = pore_map.regions(mesh, json.loads((run / "regions" / "regions.json").read_text())["browCutZ"])
    v = mesh["vertices"]
    d, _ = cKDTree(v[np.any([np.asarray(reg[z], bool) for z in zones], axis=0)]).query(v)
    t = np.clip(d / (cm / 100.0), 0, 1)
    wv = gain + (1 - gain) * t * t * (3 - 2 * t)
    face = np.repeat(np.arange(len(mesh["poly_start"])), mesh["poly_count"])
    act = np.unique(face[wv[mesh["loop_vert"]] < 1 - 1e-6])
    vals, cov = raster_loops(mesh, act, wv[:, None], size)
    return np.where(cov, vals[..., 0], 1.0).astype(np.float32)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--base", default=str(BASE))
    ap.add_argument("--mix", type=float, default=1.0)
    ap.add_argument("--level", type=float, default=0.0, help="target local rms of the base xy (0: off)")
    ap.add_argument("--level-sigma", type=float, default=25.0, help="local rms window, texels")
    ap.add_argument("--level-max", type=float, default=1.0, help="max gain (1: only damp; >1 also lifts weak areas)")
    ap.add_argument("--body-base", default="", help="xfer variant dir whose normal.png is used off the head (e.g. s4096pm)")
    ap.add_argument("--body-scalp", action="store_true", help="--body-base also on the scalp")
    ap.add_argument("--scalp-detail", type=float, default=1.0, help="gain on the base detail band in the scalp field")
    ap.add_argument("--fade-zones", nargs="*", default=[], help="pore_map zones where the base is faded to --fade-gain")
    ap.add_argument("--fade-cm", type=float, default=2.0, help="distance from the fade zones back to full base, cm")
    ap.add_argument("--fade-gain", type=float, default=0.0, help="base xy gain at the fade zones")
    ap.add_argument("--hand-detail", type=float, default=1.0, help="gain on the base detail band on hand skin")
    a = ap.parse_args()
    src, dst = Path(a.src), Path(a.dst)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "normal.png":
            shutil.copy2(p, dst / p.name)
    d = L.read_rgb(src / "normal.png").astype(np.float32) * 2 - 1
    b = L.read_rgb(Path(a.base)).astype(np.float32) * 2 - 1
    if b.shape != d.shape:
        b = cv2.resize(b, d.shape[1::-1], interpolation=cv2.INTER_AREA)
    if a.body_base:
        run = Path(a.run)
        mesh = L.load_mesh(run / "base" / "mesh.npz")
        v, w = mesh["vertices"], mesh["weights"]
        names = [str(n) for n in mesh["weight_names"]]
        face = [i for i, n in enumerate(names) if n.startswith(HEAD_GROUPS)]
        far = w[:, face].sum(1) < 0.5
        if a.body_scalp:
            brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
            far |= v[:, 2] > brow + 0.03
        k = np.clip(vertex_field(mesh, far.astype(np.float64), iters=8), 0, 1)[..., None].astype(np.float32)
        bb = L.read_rgb(Path(a.base).parents[1] / a.body_base / "normal.png").astype(np.float32) * 2 - 1
        b = b * (1 - k) + bb * k
    if a.scalp_detail != 1.0 or a.hand_detail != 1.0:
        run = Path(a.run)
        mesh = L.load_mesh(run / "base" / "mesh.npz")
        vn, w = mesh["vertex_normals"], mesh["weights"]
        names = [str(n) for n in mesh["weight_names"]]
        away = (np.degrees(np.arctan2(np.abs(vn[:, 0]), -vn[:, 1])) > 50) | (vn[:, 2] > 0.7)
        f = scalp_field(mesh, json.loads((run / "regions" / "regions.json").read_text())["browCutZ"])
        f *= np.clip(vertex_field(mesh, away.astype(np.float64), iters=8), 0, 1)
        hand = w[:, [i for i, n in enumerate(names) if n.startswith(("wrist", "metacarpal", "finger"))]].sum(1) >= 0.5
        fh = np.clip(vertex_field(mesh, hand.astype(np.float64), iters=8), 0, 1)
        damp = ((1 - a.scalp_detail) * f + (1 - a.hand_detail) * fh)[..., None]
        xy = b[..., :2]
        lo = np.stack([cv2.GaussianBlur(xy[..., i], (0, 0), 8.0) for i in range(2)], -1)
        xy = xy - damp * (xy - lo)
        b = np.concatenate([xy, np.sqrt(np.clip(1 - (xy ** 2).sum(-1, keepdims=True), 0, 1))], -1).astype(np.float32)
    if a.fade_zones:
        b = np.concatenate([b[..., :2] * fade_field(Path(a.run), a.fade_zones, a.fade_cm, a.fade_gain, b.shape[0])[..., None],
                            b[..., 2:]], -1)
    if a.level > 0:
        rms = np.sqrt(cv2.GaussianBlur((b[..., 0] ** 2 + b[..., 1] ** 2).astype(np.float32), (0, 0), a.level_sigma))
        g = np.clip(a.level / np.maximum(rms, 1e-6), 0, a.level_max)[..., None]
        b = np.concatenate([b[..., :2] * g, b[..., 2:]], -1)
    b = unit(b * [a.mix, a.mix, 1.0])
    t = b + [0, 0, 1]
    u = unit(d) * [-1, -1, 1]
    r = unit(t * (t * u).sum(-1, keepdims=True) / np.maximum(t[..., 2:3], 1e-6) - u)
    cv2.imwrite(str(dst / "normal.png"), np.round(np.clip((r + 1) / 2, 0, 1)[..., ::-1] * 65535).astype(np.uint16))
    print(f"normal_base: mix {a.mix}, level {a.level}, fade {a.fade_zones} {a.fade_cm} cm gain {a.fade_gain}, base {a.base}")


if __name__ == "__main__":
    main()
