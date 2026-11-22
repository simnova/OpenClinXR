"""Bake the close-up H3 photo's detail band onto the hand island by camera projection. Exploratory.

  python3 -m ops.hand_project --run <run> --src <skin dir> --dst <skin dir>

Reads <run>/closeup/proj/: verts.npz (render_skin.py --dump-closeup), align.npy (affine, photo ->
render frame, fitted by ECC on the hand-dorsum silhouettes), target-aligned.png, r0/*-closeup_L.png.
Detail = photo Lab minus its Gaussian at the sigma matching composite.DETAIL_SIGMA texels; weight =
both silhouettes, x 440..700 (wrist to knuckles, fingers excluded), ramped from 6 to 30 px inside,
times a facing ramp (world normal z 0.3..0.6). Per triangle of island --unit, the weighted detail is
warped from the render frame into UV and replaces the source's detail band there.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from pipeline import composite as C
from lib import skinlib as L
from pipeline import target_fit as F

RES = 1024
RAMP = 24.0


def fg(im: np.ndarray) -> np.ndarray:
    lab = F.lab_of(im)
    bg = np.median(lab[:8].reshape(-1, 3), 0)
    m = (np.linalg.norm(lab - bg, axis=-1) > 6).astype(np.uint8)
    return cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--unit", default="forearm_hand_L-0")
    ap.add_argument("--x", default="440,700")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    P = run / "closeup" / "proj"
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    vd = np.load(P / "verts.npz")
    xy = np.stack([vd["xy"][:, 0] * RES, (1 - vd["xy"][:, 1]) * RES], 1)
    facing = np.clip((vd["normal"][:, 2] - 0.3) / 0.3, 0, 1)
    rn = cv2.imread(str(next((P / "r0").glob("*-closeup_L.png"))))
    al = cv2.imread(str(P / "target-aligned.png"))
    x0, x1 = (int(v) for v in a.x.split(","))
    inside = (fg(rn) & fg(al)).astype(np.uint8)
    inside[:, :x0] = 0
    inside[:, x1:] = 0
    # ramp 0 -> 1 over RAMP px inward from every edge (silhouettes, wrist and knuckle cuts)
    w_img = np.clip((cv2.distanceTransform(inside, cv2.DIST_L2, 5) - 6) / RAMP, 0, 1).astype(np.float32)

    mu = L.read_gray(run / "regions" / f"{a.unit}-mask.png") > 0.5
    polys = L.face_uv_polys(mesh)
    start, count, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    tris = []
    for f, p in enumerate(polys):
        cx, cy = np.clip(p.mean(0).astype(int), 0, L.ATLAS - 1)
        if not mu[cy, cx]:
            continue
        idx = lv[start[f]:start[f] + count[f]]
        for k in range(1, len(idx) - 1):
            t = [0, k, k + 1]
            tris.append((p[t].astype(np.float32), xy[idx[t]].astype(np.float32), float(facing[idx[t]].mean())))
    # texel per image px over the facing triangles -> image-space sigma for the detail band

    def area(t):
        (ax, ay), (bx, by) = t[1] - t[0], t[2] - t[0]
        return abs(ax * by - ay * bx)

    au = sum(area(u) for u, _, fc in tris if fc > 0.5)
    ai = sum(area(i) for _, i, fc in tris if fc > 0.5)
    tpp = float(np.sqrt(au / ai))
    lab_t = F.lab_of(al).astype(np.float32)
    d_img = lab_t - cv2.GaussianBlur(lab_t, (0, 0), C.DETAIL_SIGMA / tpp)
    stack = np.dstack([d_img * w_img[..., None], w_img]).astype(np.float32)

    acc = np.zeros((L.ATLAS, L.ATLAS, 4), np.float32)
    for uv, im, fc in tris:
        if fc <= 0:
            continue
        bx0, by0 = np.floor(uv.min(0)).astype(int)
        bx1, by1 = np.ceil(uv.max(0)).astype(int) + 1
        if bx1 - bx0 < 1 or by1 - by0 < 1:
            continue
        M = cv2.getAffineTransform(im, uv - np.float32([bx0, by0]))
        patch = cv2.warpAffine(stack, M, (bx1 - bx0, by1 - by0), flags=cv2.INTER_LINEAR)
        m = np.zeros((by1 - by0, bx1 - bx0), np.uint8)
        cv2.fillConvexPoly(m, np.round((uv - [bx0, by0]) * 4).astype(np.int32), 1, shift=2)
        sl = acc[by0:by1, bx0:bx1]
        sl[m > 0] = patch[m > 0] * fc        # channels: facing * w_img * detail (3), facing * w_img
    ww = np.clip(acc[..., 3].astype(np.float64), 0, 1)
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    lab = lab + acc[..., :3].astype(np.float64) - ww[..., None] * C._lab_detail(lab, C.DETAIL_SIGMA)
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
    L.write_png(dst / "project-weight.png", ww)
    L.emit({"triangles": len(tris), "texelPerPx": round(tpp, 3), "sigmaPx": round(C.DETAIL_SIGMA / tpp, 2),
            "texelsWeighted": int((ww > 0.01).sum())})


if __name__ == "__main__":
    main()
