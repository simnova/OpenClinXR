"""Darken the pale side-of-head strip (temple / preauricular) to the front face's lowband L* at the same height.

  python3 -m ops.side_lowband --run <run> --src <skin dir> --dst <skin dir> [--az 56 84] [--z -0.11 0.0] [--sigma 12] [--gain 1] [--blur 12]

Strip texels: head skin whose normal azimuth (0 = facing front, 90 = facing sideways) lies in --az and whose
height above browCutZ lies in --z (metres), both ramped over 6 deg / 10 mm, smoothed over mesh edges, then field and target
are blurred --blur texels in UV. Target per
10 mm height bin (30 mm window): median gauss(sigma) L* of skin at azimuth 30..54 deg, eyelid zone and lips excluded. L* += gain * field * min(0, target - lowband);
a*, b*, normal and roughness are kept.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np

from lib import skinlib as L
from ops.tzone import vertex_field


def ramp(x: np.ndarray, lo: float, hi: float, r: float) -> np.ndarray:
    return np.clip((x - lo) / r + 0.5, 0, 1) * np.clip((hi - x) / r + 0.5, 0, 1)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--az", type=float, nargs=2, default=[56.0, 84.0])
    ap.add_argument("--z", type=float, nargs=2, default=[-0.11, 0.0])
    ap.add_argument("--sigma", type=float, default=12.0)
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--blur", type=float, default=12.0)
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    v, vn, w = mesh["vertices"], mesh["vertex_normals"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
    head = (w[:, names.index("head")] > 0.5) & (w[:, names.index("body")] > 0.5)
    az = np.degrees(np.arctan2(np.abs(vn[:, 0]), -vn[:, 1]))
    z = v[:, 2] - brow
    field = np.clip(vertex_field(mesh, head * ramp(az, *a.az, 6.0) * ramp(z, *a.z, 0.01), iters=8), 0, 1)
    zt = vertex_field(mesh, z, iters=0)
    eye = w[:, [i for i, n in enumerate(names) if n.startswith(("orbicularis03", "orbicularis04"))]].max(1) >= 0.3
    skin = w[:, names.index("body")] > 0.5
    ref = vertex_field(mesh, (skin & ~eye & (az > 30) & (az < 54)).astype(np.float64), iters=0) > 0.99
    ref &= L.read_gray(run / "regions" / "lips.png") < 0.5
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    lo = L.gauss(lab[..., 0], a.sigma)
    bins = np.arange(a.z[0] - 0.02, a.z[1] + 0.03, 0.01)
    win = [ref & (zt >= b - 0.01) & (zt < b + 0.02) for b in bins]
    med = np.array([np.median(lo[m]) if m.sum() > 500 else np.nan for m in win])
    ok = ~np.isnan(med)
    target = np.interp(zt, bins[ok] + 0.005, med[ok])
    sk = (zt != 0).astype(np.float32)
    target = L.gauss(target * sk, a.blur) / np.maximum(L.gauss(sk, a.blur), 1e-4)
    field = L.gauss(field, a.blur)
    dL = a.gain * field * np.minimum(0.0, target - lo)
    lab[..., 0] += dL
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "albedo.png":
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(lab), 0, 1))
    L.write_png(dst / "side-lowband.png", np.clip(-dL / 10.0, 0, 1))
    act = field > 0.5
    L.emit({"fieldTexels": int(act.sum()), "meanDL": round(float(dL[act].mean()), 3), "minDL": round(float(dL.min()), 3),
            "target": [None if np.isnan(x) else round(float(x), 2) for x in med]})


if __name__ == "__main__":
    main()
