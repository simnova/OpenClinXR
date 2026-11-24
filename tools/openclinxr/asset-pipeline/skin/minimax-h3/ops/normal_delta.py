"""Keep a base skin's normal and add only the relief a later albedo edit introduces.

  python3 -m ops.normal_delta --run <run> --src <edited skin> --dst <dir> --base <skin dir, relative to run> [--gain 1.0]

dst = base skin files, src albedo, normal = normalize(base normal + gain * (derived(src albedo) - derived(base albedo))).
Used after render_edit bakes, whose own normal is derived from albedo alone and would drop normal_base relief.
--zones <pore_map zone>... --zone-gain g (default 1.0 = off): inside those zones (mesh-smoothed edge) both the normal
delta and the albedo edit (src - base, Lab) are scaled by g, e.g. the nose bridge where an edit's fine band reads as
speckled sheen while the age lines it carries elsewhere are kept.
--zone-gains <json file> {zone: gain}: the same per zone, several gains at once (combined with --zones by product),
e.g. cheek and chin, where a bake's high and low band reads deeper than around the eyes, nose and mouth (verdicts8).
--keep-zones <zone>... --keep-cm c --far-gain g: a soft layer mask (verdicts10 "blend the two layers"): full delta inside
the keep zones, fading over c cm (rest-pose distance, smoothstep) to g away from them; per-vertex weights rasterised
barycentrically so the mask has no per-face steps. Combined with the zone gains by product.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np

import json

import cv2

from pipeline import composite as C
from lib import skinlib as L
from ops import tzone


def keep_field(run: Path, mesh: dict, zones: list[str], cm: float, far: float, size: int) -> np.ndarray:
    from scipy.spatial import cKDTree
    from ops import pore_map
    from ops.palm_blend import raster_loops
    reg = pore_map.regions(mesh, json.loads((run / "regions" / "regions.json").read_text())["browCutZ"])
    keep = np.any([np.asarray(reg[z], bool) for z in zones], axis=0)
    v = mesh["vertices"]
    d, _ = cKDTree(v[keep]).query(v)
    t = np.clip(d / (cm / 100.0), 0, 1)
    wv = far + (1 - far) * (1 - t * t * (3 - 2 * t))
    lv = mesh["loop_vert"]
    face = np.repeat(np.arange(len(mesh["poly_start"])), mesh["poly_count"])
    act = np.unique(face[wv[lv] > far + 1e-6])
    vals, cov = raster_loops(mesh, act, wv[:, None], size)
    return np.where(cov, vals[..., 0], far).astype(np.float32)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--base", required=True)
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--scalp-gain", type=float, default=1.0, help="delta scale on the scalp field (tzone.scalp_field)")
    ap.add_argument("--scalp-blur", type=float, default=0.0, help="delta blur (texels) on the scalp field")
    ap.add_argument("--zones", nargs="*", default=[], help="pore_map zones (e.g. bridge nose) for --zone-gain")
    ap.add_argument("--zone-gain", type=float, default=1.0)
    ap.add_argument("--zone-gains", help="JSON file {pore_map zone: gain}")
    ap.add_argument("--zone-iters", type=int, default=4, help="mesh-smoothing iterations of each zone edge (wider = softer)")
    ap.add_argument("--keep-zones", nargs="*", default=[], help="pore_map zones that keep the full delta")
    ap.add_argument("--keep-cm", type=float, default=3.0, help="fade distance from the keep zones, cm")
    ap.add_argument("--far-gain", type=float, default=1.0, help="delta scale beyond --keep-cm (1 = off)")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    base = run / a.base
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    bm = L.read_gray(run / "regions" / "body-mask.png")
    lips = L.read_gray(run / "regions" / "lips.png")
    tex = C.texel_size(mesh, bm.shape[0])
    s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), bm, tex)
    a0, a1 = L.read_rgb(base / "albedo.png"), L.read_rgb(src / "albedo.png")
    n0, _ = C.derive_maps(a0, bm, lips, s, tex)
    n1, _ = C.derive_maps(a1, bm, lips, s, tex)
    d = a.gain * ((n1 * 2 - 1) - (n0 * 2 - 1))
    if a.scalp_gain != 1.0 or a.scalp_blur > 0:   # as full_skin_maps softens stubble relief
        sc = tzone.scalp_field(mesh, json.loads((run / "regions" / "regions.json").read_text())["browCutZ"])[..., None]
        soft = d * a.scalp_gain
        if a.scalp_blur > 0:
            soft = cv2.GaussianBlur(soft.astype(np.float32), (0, 0), a.scalp_blur)
        d = sc * soft + (1 - sc) * d
    gains = {z: a.zone_gain for z in a.zones} if a.zone_gain != 1.0 else {}
    extra = json.loads(Path(a.zone_gains).read_text(encoding="utf-8")) if a.zone_gains else {}
    zf = None
    if gains or extra:
        from ops import pore_map
        reg = pore_map.regions(mesh, json.loads((run / "regions" / "regions.json").read_text())["browCutZ"])
        groups = ([(list(gains), a.zone_gain)] if gains else []) + [([z], float(g)) for z, g in sorted(extra.items())]
        zf = np.ones(bm.shape + (1,))
        for zs, g in groups:
            zone = np.any([reg[z] for z in zs], axis=0).astype(np.float64)
            zf = zf * (1 - np.clip(tzone.vertex_field(mesh, zone, iters=a.zone_iters), 0, 1) * (1 - g))[..., None]
        d = d * zf
    if a.keep_zones and a.far_gain != 1.0:
        kf = keep_field(run, mesh, a.keep_zones, a.keep_cm, a.far_gain, bm.shape[0])[..., None]
        zf = kf if zf is None else zf * kf
        d = d * kf
    v = L.read_rgb(base / "normal.png") * 2 - 1 + d
    v /= np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9
    dst.mkdir(parents=True, exist_ok=True)
    for p in base.iterdir():
        if p.is_file():
            shutil.copy2(p, dst / p.name)
    if zf is None:
        shutil.copy2(src / "albedo.png", dst / "albedo.png")
    else:
        l0, l1 = L.to_lab(a0), L.to_lab(a1)
        L.write_png(dst / "albedo.png", np.clip(L.to_rgb(l0 + zf * (l1 - l0)), 0, 1))
    L.write_png(dst / "normal.png", v * 0.5 + 0.5)
    L.emit({"stage": "normal_delta", "dst": str(dst), "gain": a.gain, "scalpGain": a.scalp_gain, "scalpBlur": a.scalp_blur, **({"zones": a.zones, "zoneGain": a.zone_gain, "zoneGains": extra, "zoneIters": a.zone_iters} if zf is not None else {})})


if __name__ == "__main__":
    main()
