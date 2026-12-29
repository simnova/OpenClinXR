"""Attenuate a band of the tangent-space normal map on the neck, shoulders and upper torso.

  python3 -m ops.normal_lowband --run <run> --src <skin dir> --dst <skin dir> [--keep 0.25] [--s-lo 0] [--s-hi 6]

The H3 normal map carries texel-scale relief over the whole body; under a grazing rim light it reads
as worm-like lumps on the trapezius (redit/neck-pores: band relief RMS 4.96 with the map, 1.62
without). Zone: body-weighted vertices, z 1.15..1.48 m, every head/face bone weight < 0.05, smoothed over
mesh edges and rastered to UV. Inside it the band gauss(s_lo) - gauss(s_hi) (texels; the body
atlas is ~2.0 texels/mm) is scaled by --keep. Default 0..6 texels: the worms in the neck render
are 0.25..1.3 mm (11.6 px/mm), texel-scale noise of the H3 map; a 4..16 texel pass moved band
relief only 4.53 -> 4.26. Pores come from render_skin's object-space pore shader, not this map.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from ops.tzone import vertex_field

FACE_BONES = ("head", "jaw", "oris", "levator", "risorius", "orbicularis", "oculi", "special", "eye")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--keep", type=float, default=0.25)
    ap.add_argument("--s-lo", type=float, default=0.0)
    ap.add_argument("--s-hi", type=float, default=6.0)
    ap.add_argument("--gain", type=float, default=1.4)
    ap.add_argument("--bits16", action="store_true", help="write a 16-bit normal.png (smoothed bands terrace at 8 bit)")
    ap.add_argument("--weighted", action="store_true", help="blur only zone texels (no cross-island bleed)")
    ap.add_argument("--zone", choices=["body", "perioral"], default="body", help="perioral: crease_clean cheek zone minus lips")
    ap.add_argument("--vermilion", action="store_true",
                    help="perioral: exclude lip-fields.png R > 0.5 (vermilion) instead of regions/lips.png, which is 87%% perioral skin")
    ap.add_argument("--lip-margin", type=int, default=21, help="perioral: lip mask dilation kernel, texels (21 spares the commissure)")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    v, w = mesh["vertices"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    face = w[:, [i for i, n in enumerate(names)
                 if n.startswith(FACE_BONES)]].max(1)
    if a.zone == "perioral":
        from ops.crease_clean import zone_vertices
        zone = zone_vertices(mesh)
    else:
        zone = (w[:, names.index("body")] > 0.5) & (v[:, 2] > 1.15) & (v[:, 2] < 1.48) & (face < 0.05)
    field = np.clip(vertex_field(mesh, zone.astype(np.float64), iters=4 if a.zone == "perioral" else 20) * a.gain, 0, 1).astype(np.float32)
    if a.zone == "perioral":
        lips = ((L.read_rgb(src / "lip-fields.png")[..., 0] if a.vermilion else L.read_gray(run / "regions" / "lips.png")) > 0.5).astype(np.float32)
        field = L.gauss(field, 8) * (1 - np.clip(L.gauss(cv2.dilate(lips, np.ones((a.lip_margin, a.lip_margin), np.uint8)), 3) * 1.5, 0, 1))
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "normal.png":
            shutil.copy2(p, dst / p.name)
    n = L.read_rgb(src / "normal.png").astype(np.float32) * 2 - 1
    wz = (field > 0.01).astype(np.float32)
    g = (lambda x, s: L.gauss(x * wz, s) / np.maximum(L.gauss(wz, s), 1e-4)) if a.weighted else L.gauss
    for c in (0, 1):
        n[..., c] -= (1 - a.keep) * field * (g(n[..., c], a.s_lo) - g(n[..., c], a.s_hi))
    n[..., 2] = np.sqrt(np.clip(1 - n[..., 0] ** 2 - n[..., 1] ** 2, 0, 1))
    out = np.clip((n + 1) / 2, 0, 1)
    if a.bits16:
        cv2.imwrite(str(dst / "normal.png"), np.round(out[..., ::-1] * 65535).astype(np.uint16))
    else:
        L.write_png(dst / "normal.png", out)
    L.write_png(dst / "lowband-zone.png", field)
    L.emit({"zoneVertices": int(zone.sum()), "texels": int((field > 0.5).sum()), "keep": a.keep, "band": [a.s_lo, a.s_hi], "gain": a.gain, "weighted": a.weighted})


if __name__ == "__main__":
    main()
