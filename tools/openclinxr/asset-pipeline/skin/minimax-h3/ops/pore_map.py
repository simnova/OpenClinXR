"""Per-region pore depth, size and radius for render_skin --pores ($0). Exploratory.

  python3 -m ops.pore_map --run <run> --src <skin dir> --dst <skin dir>

Writes pore-map.png into the skin: R = pit depth / 1.5, G = share of the coarse (1.5x) lattice,
B = pit radius scale / 2. Regions from vertex groups and rest-pose position, smoothed over the
mesh (tzone.vertex_field) and blurred 10 texels in UV. Each facial zone differs slightly
(operator 2026-11-20). Nose tip and alae largest and densest; bridge (more than 2 cm above the tip)
small: proximal nasal skin has fewer, smaller sebaceous glands than distal (Michelson 1996) and pore
size tracks sebum output (Roh 2006). Forehead near the nose tip, cheek slightly below: enlarged
pores nose = forehead > cheek (Lee 2018, 434 images); AI pore area nose 8.96, forehead 8.82,
buccal 7.87 px^2 (Kim 2026). Chin medium, mouth area small and shallow, eyelids near-poreless,
body fine. --temple: lateral face above the eye line gets fewer, smaller, shallower pits than the
forehead; follicle density and sebum output fall centre-to-lateral (centrolateral gradient, biopsy
of forehead/cheek/chin/nose). Values graded at grazing view (t22i: 0.7/0.1/0.8 too pebbled).
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np

from lib import skinlib as L
from ops import tzone

#            depth  coarse  radius
ZONES = {"nose":     (1.15, 1.00, 1.05),
         "bridge":   (0.80, 0.20, 0.85),
         "cheek":    (1.05, 0.70, 0.95),
         "chin":     (1.10, 0.60, 1.05),
         "forehead": (1.10, 0.70, 1.00),
         "mouth":    (0.70, 0.10, 0.80),
         "face":     (0.90, 0.30, 0.90),
         "eyelid":   (0.15, 0.00, 0.60),
         "temple":   (0.50, 0.00, 0.70),
         "body":     (0.80, 0.00, 0.80)}


def regions(mesh: dict, brow: float, temple: bool = False, temple_x: float = 0.0) -> dict[str, np.ndarray]:
    v, vn, w = mesh["vertices"], mesh["vertex_normals"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    g = lambda *ns: w[:, [names.index(n) for n in ns]].max(1)
    facial = [i for i, n in enumerate(names) if n in {"head", "jaw"} or n.startswith(
        ("levator", "oculi", "orbicularis", "oris", "risorius", "special"))]
    head = w[:, facial].sum(1) > 0.5          # face weight is split across these groups
    eyelid = g("orbicularis03.L", "orbicularis03.R", "orbicularis04.L", "orbicularis04.R") >= 0.3
    eye_top, eye_low = float(v[eyelid, 2].max()), float(v[eyelid, 2].min())
    front = (vn @ np.array([0.0, -1.0, 0.0])) > 0.3
    ax, z = np.abs(v[:, 0]), v[:, 2]
    oris = g("oris01", "oris03.L", "oris03.R", "oris05", "oris07.L", "oris07.R") > 0.3
    mouth_low = float(v[oris, 2].min())
    mouth = front & head & oris & ~eyelid
    nose = front & (ax < 0.022) & (z > eye_top - 0.06) & (z <= eye_top) & ~mouth & ~eyelid
    tip_z = float(v[nose][np.argmin(v[nose, 1]), 2])     # most forward nose vertex
    bridge = nose & (z > tip_z + 0.02)
    nose = nose & ~bridge
    cheek = front & head & ((ax > 0.02) & (ax < 0.065) & (z < eye_low) & (z > eye_low - 0.05)
                            | (g("risorius03.L", "risorius03.R") > 0.3)) & ~nose & ~bridge & ~mouth & ~eyelid
    chin = front & head & (z < mouth_low) & (ax < 0.045) & ~mouth
    forehead = (vn[:, 1] < 0) & head & (z > eye_top + 0.01) & (z < brow + 0.045) & (ax < 0.06)
    taken = eyelid | mouth | nose | bridge | cheek | chin | forehead
    out = {"nose": nose, "bridge": bridge, "cheek": cheek, "chin": chin, "forehead": forehead, "mouth": mouth}
    if temple:
        out["temple"] = head & ~taken & (z > eye_low) & (ax >= 0.05) & (v[:, 1] < -0.03)
        if temple_x > 0:      # lateral forehead joins the temple (lowest follicle count, Korean 1998)
            lat = forehead & (ax > temple_x)
            out["temple"] |= lat
            out["forehead"] = forehead & ~lat
        taken = taken | out["temple"]
    return {**out, "face": head & ~taken, "eyelid": eyelid, "body": ~head & ~eyelid}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--radius", type=float, default=1.0, help="facial pit radius x this (recipe: sex)")
    ap.add_argument("--coarse", type=float, default=1.0, help="facial coarse-lattice share x this, max 1 (recipe: age)")
    ap.add_argument("--temple", action="store_true", help="separate temple zone (off: temple is generic face)")
    ap.add_argument("--temple-x", type=float, default=0.0, help="with --temple: forehead beyond |x| > this (m) joins the temple")
    ap.add_argument("--glabrous", action="store_true",
                    help="also write furrow-weight.png: pore-body minus the palms (render_skin --furrow-lines/--furrow weight); "
                         "palms are glabrous, ridged skin without the rhomboid furrow net")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
    reg = regions(mesh, brow, a.temple, a.temple_x)
    zones = {k: z if k == "body" else (z[0], min(z[1] * a.coarse, 1.0), z[2] * a.radius) for k, z in ZONES.items()}
    used = tzone.vertex_field(mesh, np.ones(len(mesh["vertices"])), iters=0) > 0.5
    smooth = lambda f: np.where(used, L.gauss(f * used, 10.0) / np.maximum(L.gauss(used.astype(np.float32), 10.0), 1e-3), 0)
    chans = []
    for c, scale in ((0, 1.5), (1, 1.0), (2, 2.0)):
        val = sum(zones[k][c] * m.astype(np.float64) for k, m in reg.items())
        chans.append(np.clip(smooth(tzone.vertex_field(mesh, val, iters=12)) / scale, 0, 1))
    if src.resolve() != dst.resolve():
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "pore-map.png", np.dstack(chans))
    # body weight for render_skin --pore-body-spacing (follicle-spaced lattice off the face)
    body = np.clip(smooth(tzone.vertex_field(mesh, reg["body"].astype(np.float64), iters=12)), 0, 1)
    L.write_png(dst / "pore-body.png", body)
    if a.glabrous:
        from ops.island_lowpass import palm_mask
        L.write_png(dst / "furrow-weight.png", body * (1 - L.feather(palm_mask(run).astype(np.float32), 24.0)))
    L.emit({k: int(m.sum()) for k, m in reg.items()})


if __name__ == "__main__":
    main()
