"""Lower roughness on the facial T-zone (forehead band and nose), smoothed over the mesh. Exploratory.

  python3 -m ops.tzone --run <run> --src <skin dir> --dst <skin dir> [--delta 0.15]

T-zone vertices (rest pose, metres): face-facing (normal . -Y > 0.3) and either the forehead band
(eyelid-zone top .. browCutZ + 30 mm, |x| < 55 mm) or the nose (|x| < 22 mm, 60 mm below the
eyelid-zone top .. its top). The 0/1 mask is smoothed over mesh edges (40 iterations) and
rastered to UV; roughness -= delta * mask.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np
import scipy.sparse as sp

from lib import skinlib as L


def vertex_field(mesh: dict, val: np.ndarray, size: int = 1024, iters: int = 40) -> np.ndarray:
    start, count, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    rows, cols = [], []
    for s0, c in zip(start.tolist(), count.tolist(), strict=True):
        idx = lv[s0:s0 + c]
        rows += idx.tolist()
        cols += np.roll(idx, 1).tolist()
    n = len(val)
    A = sp.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n)).tocsr()
    A = ((A + A.T) > 0).astype(np.float64)
    A = sp.diags(1.0 / np.maximum(A.sum(1).A1, 1)) @ A
    for _ in range(iters):
        val = 0.5 * val + 0.5 * (A @ val)
    fv = np.array([[val[lv[s0:s0 + c]].mean()] for s0, c in zip(start.tolist(), count.tolist(), strict=True)])
    f = L.raster_faces(L.face_uv_polys(mesh, size), range(len(start)), size, fv)[..., 0].astype(np.float32)
    return L.resize(f, (L.ATLAS, L.ATLAS), cv2.INTER_LINEAR)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--delta", type=float, default=0.15)
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    v, vn, w = mesh["vertices"], mesh["vertex_normals"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    eye = w[:, [i for i, n in enumerate(names) if n.startswith(("orbicularis03", "orbicularis04"))]].max(1) >= 0.3
    top = float(v[eye, 2].max())
    brow = json.loads((run / "regions" / "regions.json").read_text())["browCutZ"]
    front = (vn @ np.array([0.0, -1.0, 0.0])) > 0.3
    ax, z = np.abs(v[:, 0]), v[:, 2]
    t = front & (((z > top) & (z < brow + 0.03) & (ax < 0.055)) | ((ax < 0.022) & (z > top - 0.06) & (z <= top)))
    t &= w[:, names.index("body")] > 0.5
    field = np.clip(vertex_field(mesh, t.astype(np.float64)) * 1.6, 0, 1)
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "roughness.png":
            shutil.copy2(p, dst / p.name)
    r = L.read_gray(src / "roughness.png") - a.delta * field
    L.write_png(dst / "roughness.png", np.clip(r, 0.3, 0.9))
    L.write_png(dst / "tzone.png", field)
    L.emit({"tzoneVertices": int(t.sum()), "texels": int((field > 0.5).sum()), "delta": a.delta})


if __name__ == "__main__":
    main()


def scalp_field(mesh: dict, brow: float) -> np.ndarray:
    """Hair-bearing head skin as a texel field in [0, 1]: above browCutZ + 30 mm, head skin behind the
    head's median y, and the temples (|x| > 55 mm, above browCutZ - 20 mm); x1.6 then clipped."""
    v = mesh["vertices"]
    head = mesh["weights"][:, [str(n) for n in mesh["weight_names"]].index("head")] > 0.5
    behind = head & (v[:, 1] > np.median(v[head, 1]))
    temple = head & (np.abs(v[:, 0]) > 0.055) & (v[:, 2] > brow - 0.02)
    f = vertex_field(mesh, ((v[:, 2] > brow + 0.03) | behind | temple).astype(np.float64))
    return np.clip(f * 1.6, 0, 1)
