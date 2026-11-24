"""Carry a donor skin's knee crease detail onto an actor whose base albedo has none ($0). Exploratory.

  python3 -m ops.knee_crease --run <run> --src <skin dir> --dst <skin dir> --donor <skin dir> [--gain 1]
                             [--s-lo 1] [--s-hi 12] [--band 0.05] [--knee 0.285]

The CC0 base under Robert paints no suprapatellar or popliteal creases; Tara's H3 albedo does, and they survive
--normal-strength 0, so they are albedo (item 18z41). Every hm08 skin shares one UV atlas, so the donor's knee band
maps texel for texel. Zone: leg vertices within --band H of the knee height (--knee H, Drillis and Contini 1966),
weight smoothed over the mesh and 10 texels in UV. Transfer: donor L* mid band (gauss s_lo - gauss s_hi) scaled by
actor/donor low-pass L* (a crease darkens in proportion), times --gain, added to the actor's L*; a*, b*, normal and
roughness are kept. --lines JSON (crease_clean.line_mask params) transfers only the donor's elongated dark lines:
L* -= gain x ratio x line depth under the feathered line mask (--min-z: above that height only; l4-l6 put two mid-knee components on Robert as
smudges), so the donor's blotchy knee pigment stays behind
(k2/k3: the full band moved Tara's patches onto Robert). Writes knee-crease.json (band amplitude in the zone, donor and actor, before and after).
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from ops.crease_clean import line_mask
from ops.pore_map import body_regions
from ops.tzone import vertex_field


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--donor", required=True, help="skin dir whose albedo carries the knee creases")
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--s-lo", type=float, default=1.0)
    ap.add_argument("--s-hi", type=float, default=12.0)
    ap.add_argument("--band", type=float, default=0.05, help="half-height of the zone, fraction of body height")
    ap.add_argument("--lines", help='JSON line_mask params, e.g. {"k": 15, "dmin": 1.0, "amin": 0.3, "lmin": 25, "dlo": 0.5}')
    ap.add_argument("--min-z", type=float, help="keep line texels above this body-height fraction (suprapatellar arcs only)")
    ap.add_argument("--knee", type=float, default=0.285, help="knee height, fraction of body height")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    reg = body_regions(mesh)
    z = mesh["vertices"][:, 2] - mesh["vertices"][:, 2].min()
    h = float(z.max())
    leg = reg["thigh"] | reg["lower_leg"]
    w = np.clip(1.0 - np.abs(z - a.knee * h) / (a.band * h), 0, 1) * leg
    used = vertex_field(mesh, np.ones(len(z)), iters=0) > 0.5
    wf = vertex_field(mesh, w.astype(np.float64), iters=8)
    wf = np.where(used, L.gauss(wf * used, 10.0) / np.maximum(L.gauss(used.astype(np.float32), 10.0), 1e-3), 0)
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    dl = L.to_lab(L.read_rgb(Path(a.donor) / "albedo.png"))[..., 0]
    band = L.mid_band(dl, a.s_lo, a.s_hi)
    ratio = np.clip(L.gauss(lab[..., 0], a.s_hi) / np.maximum(L.gauss(dl, a.s_hi), 1.0), 0.5, 2.0)
    zone = wf > 0.5
    amp = lambda x: round(float(np.std(L.mid_band(x, a.s_lo, a.s_hi)[zone])), 3)
    before = amp(lab[..., 0])
    comps = []
    if a.lines:
        zm = wf > 0.05
        if a.min_z is not None:
            zm &= vertex_field(mesh, z / h, iters=0) > a.min_z
        keep, depth, comps = line_mask(dl.astype(np.float32), zm, json.loads(a.lines))
        m = L.gauss(cv2.dilate(keep.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32), 1.5)
        m = np.clip(m / max(float(m.max()), 1e-6), 0, 1) if keep.any() else m
        lab[..., 0] -= a.gain * wf * ratio * m * np.maximum(depth, 0)
    else:
        lab[..., 0] += a.gain * wf * ratio * band
    rec = {"gain": a.gain, "s_lo": a.s_lo, "s_hi": a.s_hi, "band": a.band, "knee": a.knee, "donor": str(a.donor),
           "zone_texels": int(zone.sum()), "donor_amp": amp(dl), "actor_amp_before": before, "actor_amp_after": amp(lab[..., 0]),
           "lines": a.lines, "min_z": a.min_z, "components": comps}
    if src.resolve() != dst.resolve():
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            if p.is_file() and p.name not in {"albedo.png", "knee-crease.json"}:
                shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(lab), 0, 1))
    L.write_json(dst / "knee-crease.json", rec)
    L.emit(rec)


if __name__ == "__main__":
    main()
