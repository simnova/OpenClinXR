"""Copy the left arm units' detail (albedo minus base, sigma-12 band) onto the right arm units through
mesh symmetry. Exploratory.

  python3 -m ops.mirror_lr --run <run> --src <skin dir> --dst <skin dir> [--units forearm_hand_L-0,forearm_hand_L-1]

Each right-side face is matched to the face over the X-mirrored vertices (nearest vertex to
(-x, y, z)); each triangle's left-side detail is warped UV -> UV into the right side, inside the
right unit's mask. Normal and roughness are re-derived with composite.derive_maps.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial import cKDTree

from pipeline import composite as C
from lib import skinlib as L


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--units", default="forearm_hand_L-0,forearm_hand_L-1")
    ap.add_argument("--weight", help="instead of --units: left-side weight png (e.g. a render_edit redit-weight.png); "
                                     "right faces whose mirror face has weight > 0.01 take its detail, blended by it")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    v, start, count, lv = mesh["vertices"], mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    polys = L.face_uv_polys(mesh)
    dist, mirror = cKDTree(v).query(v * np.array([-1.0, 1.0, 1.0]))
    by_set = {frozenset(lv[s:s + c].tolist()): f for f, (s, c) in enumerate(zip(start.tolist(), count.tolist(), strict=True))}
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    base = L.to_lab(L.read_rgb(run / "base" / "base-atlas.png"))
    det = (C._lab_detail(lab, C.DETAIL_SIGMA) - C._lab_detail(base, C.DETAIL_SIGMA)).astype(np.float32)
    acc = np.zeros(lab.shape[:2] + (4,), np.float32)
    stack = np.dstack([det, np.ones(det.shape[:2], np.float32)])
    info = {}
    if a.weight:
        wl = L.read_gray(Path(a.weight)).astype(np.float32)
        stack[..., 3] = wl
        ml = wl > 0.01
        cent = np.array([np.clip(p.mean(0).astype(int), 0, L.ATLAS - 1) for p in polys])
        on_l = ml[cent[:, 1], cent[:, 0]]
        vx = np.array([v[lv[s0:s0 + c], 0].mean() for s0, c in zip(start.tolist(), count.tolist(), strict=True)])
        mr = np.zeros_like(ml)
        rfaces = [f for f in range(len(polys)) if vx[f] < 0 and on_l[by_set.get(frozenset(mirror[lv[start[f]:start[f] + count[f]]].tolist()), f)]]
        mr_faces = set(rfaces)
        pairs = [("weight", "weight-mirror", ml, None)]
    else:
        mr_faces = None
        pairs = [(u, u.replace("_L-", "_R-"), L.read_gray(run / "regions" / f"{u}-mask.png") > 0.5,
                  L.read_gray(run / "regions" / f"{u.replace('_L-', '_R-')}-mask.png") > 0.5) for u in a.units.split(",")]
    for _unit, runit, ml, mr in pairs:
        n_ok = n_miss = 0
        for f, p in enumerate(polys):
            cx, cy = np.clip(p.mean(0).astype(int), 0, L.ATLAS - 1)
            if (f not in mr_faces) if mr_faces is not None else not mr[cy, cx]:
                continue
            idx = lv[start[f]:start[f] + count[f]]
            g = by_set.get(frozenset(mirror[idx].tolist()))
            if g is None:
                n_miss += 1
                continue
            gidx = lv[start[g]:start[g] + count[g]].tolist()
            src_uv = np.array([polys[g][gidx.index(int(mirror[i]))] for i in idx], np.float32)
            gx, gy = np.clip(src_uv.mean(0).astype(int), 0, L.ATLAS - 1)
            if not ml[gy, gx]:
                n_miss += 1
                continue
            n_ok += 1
            for k in range(1, len(idx) - 1):
                t = [0, k, k + 1]
                uv, su = p[t].astype(np.float32), src_uv[t]
                bx0, by0 = np.floor(uv.min(0)).astype(int)
                bx1, by1 = np.ceil(uv.max(0)).astype(int) + 1
                M = cv2.getAffineTransform(su, uv - np.float32([bx0, by0]))
                patch = cv2.warpAffine(stack, M, (bx1 - bx0, by1 - by0), flags=cv2.INTER_LINEAR)
                m = np.zeros((by1 - by0, bx1 - bx0), np.uint8)
                cv2.fillConvexPoly(m, np.round((uv - [bx0, by0]) * 4).astype(np.int32), 1, shift=2)
                acc[by0:by1, bx0:bx1][m > 0] = patch[m > 0]
        info[runit] = {"faces": n_ok, "unmatched": n_miss}
    w = acc[..., 3:4].astype(np.float64)
    cur = (C._lab_detail(lab, C.DETAIL_SIGMA) - C._lab_detail(base, C.DETAIL_SIGMA))
    lab = lab + w * (acc[..., :3] - cur)
    albedo = np.clip(L.to_rgb(lab), 0, 1)
    body = L.read_gray(run / "regions" / "body-mask.png")
    lips = L.read_gray(run / "regions" / "lips.png")
    tex = C.texel_size(mesh, body.shape[0])
    s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), body, tex)
    normal, rough = C.derive_maps(albedo, body, lips, s, tex)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.glob("*.mhmat"):
        shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", albedo)
    L.write_png(dst / "normal.png", normal)
    L.write_png(dst / "roughness.png", rough)
    L.emit(info | {"mirrorDistMaxMm": round(float(dist.max()) * 1000, 2), "texels": int((w[..., 0] > 0.5).sum())})


if __name__ == "__main__":
    main()
