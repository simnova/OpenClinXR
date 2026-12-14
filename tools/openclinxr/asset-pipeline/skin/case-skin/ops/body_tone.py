"""Shift the body's albedo chroma (a*, b*) per region toward a target, keeping every texel's own variation.

  python3 -m ops.body_tone --run <run> --src <skin dir> --dst <skin dir> [--a 12.3] [--b 20.0] [--gain 1] [--head 0]
                           [--iters 12]

Robert's body albedo sat at a* 5-10 (trunk 5.1, foot 5.7) against his plan tone a* 12.3 (plan.json toneLab), so the
skin read grey (item 18z7). Regions are pore_map.body_regions, the trunk split at 0.82 H into a head region. Each
region's shift is target minus its median a*/b* over body texels, times --gain (the head times --head, so the
face keeps its own tone unless asked). Per-vertex shifts are smoothed --iters neighbour steps over the mesh and
blurred 10 texels in UV, so region borders and UV seams carry no step. L*, normal and roughness are kept.
The head median includes scalp, which left dark and medium faces 3 to 6 over the target chroma (orange in the app);
when the face is still over the target, the whole head moves by the face's remainder, so face and neck stay matched.
--a/--b default to the run's plan.json toneLab. Writes body-tone.json (per-region medians and shifts).
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np

from lib import skinlib as L
from ops.pore_map import body_regions
from ops.tzone import vertex_field


def regions(mesh: dict) -> dict[str, np.ndarray]:
    reg = body_regions(mesh)
    z = mesh["vertices"][:, 2] - mesh["vertices"][:, 2].min()
    reg["head"] = reg["trunk"] & (z > 0.82 * z.max())
    reg["trunk"] = reg["trunk"] & ~reg["head"]
    return reg


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--a", type=float, help="target a* (default plan.json toneLab)")
    ap.add_argument("--b", type=float, help="target b* (default plan.json toneLab)")
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--head", type=float, default=0.0, help="gain on the head region (0 = face keeps its tone)")
    ap.add_argument("--iters", type=int, default=12)
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    tone = json.loads((run / "plan.json").read_text())["toneLab"]
    ta, tb = a.a if a.a is not None else tone[1], a.b if a.b is not None else tone[2]
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    reg = regions(mesh)
    names = [str(n) for n in mesh["weight_names"]]
    bw = mesh["weights"][:, names.index("body")] > 0.5
    polys, ps, pc, lv = L.face_uv_polys(mesh), mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    face = L.read_gray(run / "regions" / "face-mask.png") > 0.5
    da, db = np.zeros(len(bw)), np.zeros(len(bw))
    rec = {}
    for k, r in reg.items():
        faces = [f for f, (s, c) in enumerate(zip(ps.tolist(), pc.tolist(), strict=True)) if (r[lv[s:s + c]] & bw[lv[s:s + c]]).all()]
        if not faces:
            continue
        mk = L.raster_faces(polys, faces) > 0
        ma, mb = float(np.median(lab[mk][:, 1])), float(np.median(lab[mk][:, 2]))
        g = a.gain * (a.head if k == "head" else 1.0)
        da[r], db[r] = g * (ta - ma), g * (tb - mb)
        if k == "head" and g:
            fa, fb = np.median(lab[face], 0)[1:] + (g * (ta - ma), g * (tb - mb))
            if np.hypot(fa, fb) > np.hypot(ta, tb):   # only desaturate: raising a* reddens the nose
                da[r] += g * (ta - fa)
                db[r] += g * (tb - fb)
        rec[k] = {"a": round(ma, 2), "b": round(mb, 2), "da": round(float(da[r][0]), 2), "db": round(float(db[r][0]), 2)}
    used = vertex_field(mesh, np.ones(len(bw)), iters=0) > 0.5
    smooth = lambda f: np.where(used, L.gauss(f * used, 10.0) / np.maximum(L.gauss(used.astype(np.float32), 10.0), 1e-3), 0)
    lab[..., 1] += smooth(vertex_field(mesh, da * bw, iters=a.iters))
    lab[..., 2] += smooth(vertex_field(mesh, db * bw, iters=a.iters))
    if src.resolve() != dst.resolve():
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            if p.is_file() and p.name not in {"albedo.png", "body-tone.json"}:
                shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(lab), 0, 1))
    L.write_json(dst / "body-tone.json", {"target": [ta, tb], "gain": a.gain, "head": a.head, "regions": rec})
    L.emit({"target": [ta, tb], "regions": rec})


if __name__ == "__main__":
    main()
