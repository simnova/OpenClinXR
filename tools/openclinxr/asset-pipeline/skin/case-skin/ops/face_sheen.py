"""Per-zone facial roughness ($0). Exploratory.

  python3 -m ops.face_sheen --run <run> --src <skin dir> --dst <skin dir> [--gain 1.0]

Every facial zone of t13 sat at roughness 0.55-0.58, as the body: one sheen over the whole face.
Sebum output differs by zone, so the T-zone reads shiny and the cheeks matte. Target medians per
pore_map zone (operator 2026-11-20: "skin reflectivity should not be consistent for all areas of
the face"): nose 0.38, forehead 0.43, chin 0.46, eyelids 0.48, mouth area 0.50, cheek 0.56, rest
of face 0.57 (first pass; read oily with a patch edge). Now nose 0.45, forehead 0.49, chin 0.51,
eyelids 0.51, mouth area 0.53, cheek 0.59, rest of face 0.58; nose bridge (pore_map split) 0.50,
fewer sebaceous glands than the tip. Body unchanged. Each texel moves by
gain x (zone target - zone median), the shift smoothed over the mesh and BLUR texels in UV, so
local roughness detail stays. Lip texels (regions/lips.png) are kept.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np

from ops import pore_map
from lib import skinlib as L
from ops import tzone

TARGET = {"nose": 0.45, "bridge": 0.50, "forehead": 0.49, "chin": 0.51, "eyelid": 0.51, "mouth": 0.53,
          "cheek": 0.59, "face": 0.58}
BLUR = 30.0     # texels; at 10 the forehead's shiny zone showed an edge


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--offset", type=float, default=0.0, help="added to every zone target (recipe: sebum by sex, age)")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
    reg = pore_map.regions(mesh, brow)
    rough = L.read_gray(src / "roughness.png")
    st, ct, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    polys = L.face_uv_polys(mesh)
    shift_v = np.zeros(len(mesh["vertices"]))
    report = {}
    for k, base_target in TARGET.items():
        target = base_target + a.offset
        faces = [i for i, (s, c) in enumerate(zip(st.tolist(), ct.tolist(), strict=True)) if reg[k][lv[s:s + c]].all()]
        m = L.raster_faces(polys, faces)
        m = (m if m.ndim == 2 else m[..., 0]) > 0.5
        med = float(np.median(rough[m]))
        shift_v[reg[k]] = a.gain * (target - med)
        report[k] = {"median": round(med, 3), "target": target}
    used = tzone.vertex_field(mesh, np.ones(len(shift_v)), iters=0) > 0.5
    field = tzone.vertex_field(mesh, shift_v, iters=12)
    field = np.where(used, L.gauss(field * used, BLUR) / np.maximum(L.gauss(used.astype(np.float32), BLUR), 1e-3), 0)
    keep = L.read_gray(run / "regions" / "lips.png") > 0.5
    out = np.where(keep, rough, np.clip(rough + field, 0.25, 0.85))
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "roughness.png":
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "roughness.png", out)
    L.emit({"gain": a.gain, "offset": a.offset, "zones": report})


if __name__ == "__main__":
    main()
