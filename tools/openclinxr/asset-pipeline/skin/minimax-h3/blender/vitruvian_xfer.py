"""Transfer Vitruvian Project BaseColor maps (VitruvianUV) onto the MPFB hm08 UV.

  blender -b -P vitruvian_xfer.py -- --pack <provider-cache/skin-base/vitruvian> --out <dir> [--size 4096]

Landmarks: heads/tails of the Rigify metarig bones both rigs share (Vitruvian 'metarig', MPFB rigify.human on the
default human; xfer/vit-bones.json, xfer/mpfb-bones.json, xfer/mesh.npz from probe/dump_bones.py, probe/mpfb_bones.py).
A 3D thin-plate spline (phi = r) maps Vitruvian rest vertices onto the MPFB body. Each hm08 texel ray-casts along
its interpolated normal into the warped Vitruvian surface (BVH), falls back to the nearest point, and samples the
hit triangle's material map at its VitruvianUV. Writes <variant>/albedo.png (sRGB), dist.npy (texel -> hit, m),
hits.npz (texel -> hit triangle + barycentrics + warped Vitruvian vertices; reused when present, skipping the
ray cast). --pbr also writes normal.png (Vitruvian tangent-space normal re-expressed in the hm08 tangent frame,
both frames per-uv-vertex accumulated and Gram-Schmidt'd as MikkTSpace approximates) and roughness.png (linear).
--mip samples the PBR maps trilinearly from a 2x2 box mip chain at each texel's source footprint (texel-to-texel
hit distance in source texels, log2) instead of one bilinear tap: hm08 body texels cover 2-3 source texels per
side, so a single tap aliases the scan's pore band into texel-scale noise (robert-body diagnosis). Default off.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import bpy  # type: ignore
import numpy as np
from mathutils import Vector  # type: ignore
from mathutils.bvhtree import BVHTree  # type: ignore

MAPS = {"light": {"Face": "Vitruvian_Face_BaseColor_Utility - Linear - sRGB.exr",
                  "Torso": "Vitruvian_Torso_BaseColor_Utility - Linear - sRGB.exr",
                  "Arms": "Vitruvian_Arms_BaseColor_Utility - Linear - sRGB.exr",
                  "Legs": "Vitruvian_Legs_BaseColor_Utility - Linear - sRGB.exr",
                  "Mouth": "Vitruvian_Mouth_BaseColor_Utility - Linear - sRGB.exr"},
        "african": {"Face": "Vitruvian_African_Face_BaseColor.exr",
                    "Torso": "Vitruvian_African_Torso_BaseColor.exr",
                    "Arms": "Vitruvian_African_Arms_BaseColor.exr"}}
TEX = "x/Vitruvian Project/Textures"
PBR = {"normal": {m: f"4K/Vitruvian_{m}_Normal_Utility - Raw.exr" for m in ("Face", "Torso", "Arms", "Legs", "Mouth")},
       "roughness": {**{m: f"4K/Vitruvian_{m}_Roughness_Utility - Raw.exr" for m in ("Face", "Arms", "Legs", "Mouth")},
                     "Torso": "8K/Vitruvian_Torso_Roughness_Utility - Raw.exr"}}
SKIP = ("DEF-", "MCH-", "ORG-")
RAY = 0.03   # m, half-length of the normal ray
EYE = ("Iris", "Pupil", "Sclera_Cornea", "Tearline")


def snap(Vw: np.ndarray, T: np.ndarray, mesh: dict, rounds: int = 4, iters: int = 60) -> np.ndarray:
    """Non-rigid refinement: per round, offset each warped vertex toward its nearest hm08 surface point,
    Laplacian-smooth the offset field over the Vitruvian mesh, apply."""
    V, st, ct, lv = mesh["vertices"], mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    bvh = BVHTree.FromPolygons([Vector(p) for p in V], [lv[s:s + c].tolist() for s, c in zip(st.tolist(), ct.tolist(), strict=True)])
    e = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    e = np.concatenate([e, e[:, ::-1]])
    deg = np.bincount(e[:, 0], minlength=len(Vw)).astype(np.float64)[:, None]
    for _ in range(rounds):
        off = np.array([np.array(bvh.find_nearest(Vector(p))[0]) - p for p in Vw])
        for _ in range(iters):
            acc = np.zeros_like(off)
            np.add.at(acc, e[:, 0], off[e[:, 1]])
            off = 0.5 * off + 0.5 * acc / np.maximum(deg, 1)
        Vw = Vw + off
    return Vw


def read_obj(path: Path):
    v, vt, tris, tuv, tmat, mats, cur = [], [], [], [], [], [], None
    for ln in path.open(encoding="utf-8"):
        if ln.startswith("v "):
            x, y, z = map(float, ln.split()[1:4])
            v.append((x, -z, y))                       # OBJ Y-up -> Blender Z-up
        elif ln.startswith("vt "):
            vt.append(tuple(map(float, ln.split()[1:3])))
        elif ln.startswith("usemtl"):
            cur = ln.split()[1]
            mats.append(cur) if cur not in mats else None
        elif ln.startswith("f "):
            c = [t.split("/") for t in ln.split()[1:]]
            for k in range(1, len(c) - 1):
                tri = (c[0], c[k], c[k + 1])
                tris.append([int(t[0]) - 1 for t in tri])
                tuv.append([int(t[1]) - 1 for t in tri])
                tmat.append(mats.index(cur))
    return np.array(v), np.array(vt), np.array(tris), np.array(tuv), np.array(tmat), mats


def landmarks(pack: Path):
    a = json.loads((pack / "xfer/mpfb-bones.json").read_text())
    b = json.loads((pack / "xfer/vit-bones.json").read_text())["metarig"]
    src, dst = [], []
    for n in sorted(set(a) & set(b)):
        if n.startswith(SKIP):
            continue
        for k in (0, 1):
            src.append(b[n][k])
            dst.append(a[n][k])
    src, dst = np.array(src), np.array(dst)
    keep = [i for i in range(len(src)) if all(np.linalg.norm(src[i] - src[j]) > 0.002 for j in range(i))]
    return src[keep], dst[keep]


def tps(src: np.ndarray, dst: np.ndarray, lam: float = 1e-6):
    n = len(src)
    K = np.linalg.norm(src[:, None] - src[None], axis=2) + lam * np.eye(n)
    P = np.hstack([np.ones((n, 1)), src])
    A = np.zeros((n + 4, n + 4))
    A[:n, :n], A[:n, n:], A[n:, :n] = K, P, P.T
    W = np.linalg.solve(A, np.vstack([dst, np.zeros((4, 3))]))

    def f(x: np.ndarray) -> np.ndarray:
        out = np.empty_like(x)
        for s in range(0, len(x), 20000):
            q = x[s:s + 20000]
            out[s:s + 20000] = np.linalg.norm(q[:, None] - src[None], axis=2) @ W[:n] + np.hstack([np.ones((len(q), 1)), q]) @ W[n:]
        return out
    return f


def uv_frames(P: np.ndarray, tri_p: np.ndarray, tri_uv: np.ndarray, UV: np.ndarray, nuv: int):
    """Per-uv-vertex tangent and bitangent: area-weighted sum of triangle dP/du, dP/dv over the triangles
    sharing that uv vertex (tri_p: (n,3) position ids, tri_uv: (n,3) uv ids)."""
    p0, p1, p2 = P[tri_p[:, 0]], P[tri_p[:, 1]], P[tri_p[:, 2]]
    u0, u1, u2 = UV[tri_uv[:, 0]], UV[tri_uv[:, 1]], UV[tri_uv[:, 2]]
    e1, e2, d1, d2 = p1 - p0, p2 - p0, u1 - u0, u2 - u0
    r = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    r = np.where(np.abs(r) < 1e-14, 1e-14, r)[:, None]
    t = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / r
    b = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) / r
    area = np.abs(r)          # uv area weights; dP/du scales cancel after normalisation
    T, B = np.zeros((nuv, 3)), np.zeros((nuv, 3))
    for k in range(3):
        np.add.at(T, tri_uv[:, k], t * area)
        np.add.at(B, tri_uv[:, k], b * area)
    return T, B


def tbn(T: np.ndarray, B: np.ndarray, N: np.ndarray):
    """Gram-Schmidt: unit N, T orthogonal to N, B = sign * N x T."""
    N = N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    T = T - N * (T * N).sum(1, keepdims=True)
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-12)
    C = np.cross(N, T)
    s = np.sign((C * B).sum(1, keepdims=True))
    return T, np.where(s == 0, 1, s) * C, N


def raster(mesh: dict, size: int, extra: list | None = None):
    """Per covered texel: 3D position and normal on the hm08 rest mesh (barycentric over fan triangles).
    extra: per-loop (n_loops, 3) arrays interpolated the same way, returned after cov."""
    V, N, uv, lv = mesh["vertices"], mesh["vertex_normals"], mesh["loop_uv"], mesh["loop_vert"]
    st, ct = mesh["poly_start"], mesh["poly_count"]
    pos = np.zeros((size, size, 3), np.float32)
    nrm = np.zeros((size, size, 3), np.float32)
    cov = np.zeros((size, size), bool)
    ex = [np.zeros((size, size, 3), np.float32) for _ in (extra or [])]
    for s, c in zip(st.tolist(), ct.tolist(), strict=True):
        for k in range(1, c - 1):
            ids = (s, s + k, s + k + 1)
            t = uv[list(ids)] * [size, size]
            t[:, 1] = size - t[:, 1]
            x0, y0 = np.floor(t.min(0)).astype(int)
            x1, y1 = np.ceil(t.max(0)).astype(int)
            xs, ys = np.meshgrid(np.arange(max(x0, 0), min(x1 + 1, size)), np.arange(max(y0, 0), min(y1 + 1, size)))
            px, py = xs.ravel() + 0.5, ys.ravel() + 0.5
            (ax, ay), (bx, by), (cx, cy) = t
            d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
            if abs(d) < 1e-12:
                continue
            w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d
            w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d
            w2 = 1 - w0 - w1
            m = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
            if not m.any():
                continue
            w = np.stack([w0[m], w1[m], w2[m]], 1)
            vi = lv[list(ids)]
            X, Y = xs.ravel()[m], ys.ravel()[m]
            pos[Y, X] = w @ V[vi]
            nrm[Y, X] = w @ N[vi]
            cov[Y, X] = True
            for e, src in zip(ex, extra or [], strict=False):
                e[Y, X] = w @ src[list(ids)]
    return (pos, nrm, cov, *ex)


def uv_islands(mesh: dict) -> np.ndarray:
    """Per-loop hm08 UV island id: faces joined where they share a vertex at the same uv."""
    lv, uv, ct = mesh["loop_vert"], mesh["loop_uv"], mesh["poly_count"]
    fl = np.repeat(np.arange(len(ct)), ct)
    _, ki = np.unique(np.column_stack([lv, np.round(uv * 1e5).astype(np.int64)]), axis=0, return_inverse=True)
    ki = ki.ravel()
    lab = np.arange(len(ct))
    while True:
        kmin = np.full(ki.max() + 1, len(ct))
        np.minimum.at(kmin, ki, lab[fl])
        new = lab.copy()
        np.minimum.at(new, fl, kmin[ki])
        if (new == lab).all():
            return lab[fl]
        lab = new


def hm08_loop_frames(mesh: dict):
    """Per-loop tangent/bitangent on the hm08 rest mesh, accumulated per (vertex, uv) key across fan triangles."""
    V, uv, lv = mesh["vertices"], mesh["loop_uv"], mesh["loop_vert"]
    st, ct = mesh["poly_start"], mesh["poly_count"]
    key = np.round(uv * 1e6).astype(np.int64)
    _, kid = np.unique(np.stack([lv, key[:, 0], key[:, 1]], 1), axis=0, return_inverse=True)
    kid = kid.ravel()
    tris = [(s, s + k, s + k + 1) for s, c in zip(st.tolist(), ct.tolist(), strict=True) for k in range(1, c - 1)]
    L = np.array(tris)
    kuv = np.zeros((kid.max() + 1, 2))
    kuv[kid] = uv
    T, B = uv_frames(V, lv[L], kid[L], kuv, len(kuv))
    return T[kid], B[kid]


def pad(img: np.ndarray, valid: np.ndarray, n: int = 8, where: np.ndarray | None = None) -> np.ndarray:
    """Grow the valid region n texels by averaging valid 4-neighbours, so seams sample skin.
    where: fill only these texels."""
    valid = valid.copy()
    for _ in range(n):
        nb = np.zeros_like(img)
        cnt = np.zeros(img.shape[:2], np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            ok = np.roll(valid, (dy, dx), (0, 1))
            nb[ok] += np.roll(img, (dy, dx), (0, 1))[ok]
            cnt += ok
        fill = ~valid & (cnt > 0)
        if where is not None:
            fill &= where
        if not fill.any():
            break
        img[fill] = nb[fill] / cnt[fill, None]
        valid |= fill
    return img


def load_exr(path: Path) -> np.ndarray:
    im = bpy.data.images.load(str(path), check_existing=False)
    w, h = im.size
    px = np.empty(w * h * 4, np.float32)
    im.pixels.foreach_get(px)
    bpy.data.images.remove(im)
    return px.reshape(h, w, 4)[..., :3]                 # row 0 = v 0 (bottom)


def bilinear(img: np.ndarray, uv: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    x = np.clip(uv[:, 0] * w - 0.5, 0, w - 1.001)
    y = np.clip(uv[:, 1] * h - 0.5, 0, h - 1.001)
    x0, y0 = x.astype(int), y.astype(int)
    fx, fy = (x - x0)[:, None], (y - y0)[:, None]
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def mips(img: np.ndarray, n: int = 5) -> list[np.ndarray]:
    out = [img]
    for _ in range(n - 1):
        h, w = out[-1].shape[:2]
        out.append(out[-1][:h // 2 * 2, :w // 2 * 2].reshape(h // 2, 2, w // 2, 2, -1).mean((1, 3)))
    return out


def trilinear(levels: list[np.ndarray], uv: np.ndarray, lod: np.ndarray) -> np.ndarray:
    lod = np.clip(lod, 0, len(levels) - 1)
    l0 = np.floor(lod).astype(int)
    f = (lod - l0)[:, None]
    out = np.zeros((len(uv), levels[0].shape[2]))
    for k, lev in enumerate(levels):
        for sel, wt in ((l0 == k, 1 - f), (l0 + 1 == k, f)):
            if sel.any():
                out[sel] += bilinear(lev, uv[sel]) * wt[sel]
    return out


def footprint(Y: np.ndarray, X: np.ndarray, huv: np.ndarray, hm: np.ndarray, size: int, jump: float = 0.004) -> np.ndarray:
    """Per texel: max uv distance to its +x / +y neighbour hitting the same material; steps over `jump` (uv) are
    source-UV seams and are skipped."""
    g = np.zeros((size, size, 2), np.float32)
    g[Y, X] = huv
    mi = np.full((size, size), -1, np.int32)
    mi[Y, X] = hm
    fp = np.zeros(len(Y))
    for dy, dx in ((0, 1), (1, 0), (0, -1), (-1, 0)):
        Y2, X2 = np.clip(Y + dy, 0, size - 1), np.clip(X + dx, 0, size - 1)
        d = np.linalg.norm(g[Y2, X2] - huv, axis=1)
        fp = np.maximum(fp, np.where((mi[Y2, X2] == hm) & (d < jump), d, 0))
    return fp


def to_srgb(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * x ** (1 / 2.4) - 0.055)


def write_png(path: Path, rgb: np.ndarray) -> None:
    h, w = rgb.shape[:2]
    im = bpy.data.images.new(path.stem, w, h, alpha=False)
    im.pixels.foreach_set(np.dstack([rgb[::-1], np.ones((h, w, 1))]).astype(np.float32).ravel())
    im.filepath_raw, im.file_format = str(path), "PNG"
    im.save()
    bpy.data.images.remove(im)


def cast(mesh: dict, Vw: np.ndarray, T: np.ndarray, sk: np.ndarray, size: int):
    """Ray-cast every covered hm08 texel into the warped Vitruvian skin triangles sk."""
    bvh = BVHTree.FromPolygons([Vector(p) for p in Vw], T[sk].tolist())
    pos, nrm, cov = raster(mesh, size)
    Y, X = np.nonzero(cov)
    P, Nn = pos[Y, X], nrm[Y, X]
    Nn /= np.maximum(np.linalg.norm(Nn, axis=1, keepdims=True), 1e-9)
    hit_t = np.full(len(P), -1, np.int64)
    hit_p = np.zeros((len(P), 3))
    dist = np.zeros(len(P), np.float32)
    nray = 0
    for i in range(len(P)):
        p, n = Vector(P[i]), Vector(Nn[i])
        loc, hn, idx, d = bvh.ray_cast(p + n * RAY, -n, 2 * RAY)
        if idx is not None and hn.dot(n) > 0.3:
            nray += 1
        else:
            loc, hn, idx, d = bvh.find_nearest(p)
        hit_t[i], hit_p[i], dist[i] = sk[idx], loc, (loc - p).length
    # barycentric of the hit in its warped triangle
    tri = Vw[T[hit_t]]
    v0, v1, v2 = tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0], hit_p - tri[:, 0]
    d00, d01, d11 = (v0 * v0).sum(1), (v0 * v1).sum(1), (v1 * v1).sum(1)
    d20, d21 = (v2 * v0).sum(1), (v2 * v1).sum(1)
    den = np.maximum(d00 * d11 - d01 * d01, 1e-18)
    b1, b2 = (d11 * d20 - d01 * d21) / den, (d00 * d21 - d01 * d20) / den
    w = np.clip(np.stack([1 - b1 - b2, b1, b2], 1), 0, 1)
    w /= w.sum(1, keepdims=True)
    return Y, X, hit_t, w, dist, nray


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", type=int, default=4096)
    ap.add_argument("--snap-rounds", type=int, default=4)
    ap.add_argument("--pbr", action="store_true", help="also write normal.png and roughness.png")
    ap.add_argument("--no-albedo", action="store_true", help="skip the albedo variants")
    ap.add_argument("--mip", action="store_true", help="--pbr: trilinear mip sampling at each texel's source footprint")
    a = ap.parse_args(argv)
    pack, out = Path(a.pack), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    with np.load(pack / "xfer/mesh.npz") as z:
        mesh = {k: z[k] for k in z.files}
    V, VT, T, TUV, TM, mats = read_obj(pack / "mesh/vitruvian.obj")
    skin = ~np.isin(TM, [mats.index(m) for m in EYE if m in mats])
    sk = np.nonzero(skin)[0]
    hits = out / "hits.npz"
    if hits.exists():
        with np.load(hits) as z:
            Y, X, hit_t, w, Vw = z["Y"], z["X"], z["hit_t"], z["w"], z["Vw"]
            if int(z["size"]) != a.size:
                raise SystemExit(f"vitruvian_xfer: {hits} was cast at {int(z['size'])}, asked {a.size}")
        stats = json.loads((out / "xfer.json").read_text()) if (out / "xfer.json").exists() else {}
        stats["hits"] = "reused"
    else:
        src, dst = landmarks(pack)
        f = tps(src, dst)
        res = np.linalg.norm(f(src) - dst, axis=1)
        Vw = snap(f(V), T, mesh, a.snap_rounds) if a.snap_rounds else f(V)
        Y, X, hit_t, w, dist, nray = cast(mesh, Vw, T, sk, a.size)
        np.savez(hits, Y=Y.astype(np.int32), X=X.astype(np.int32), hit_t=hit_t, w=w.astype(np.float32), Vw=Vw, size=a.size)
        hm = TM[hit_t]
        stats = {"snap_rounds": a.snap_rounds, "landmarks": len(src), "tps_residual_mm_max": round(float(res.max() * 1000), 3),
                 "texels": int(len(Y)), "ray_hits": nray, "dist_mm_p50_p95_p99": [round(float(np.percentile(dist, q) * 1000), 2) for q in (50, 95, 99)],
                 "material_texels": {m: int((hm == i).sum()) for i, m in enumerate(mats)}}
        dmap = np.zeros((a.size, a.size), np.float32)
        dmap[Y, X] = dist
        np.save(out / "dist.npy", dmap)
    huv = (VT[TUV[hit_t]] * w[..., None]).sum(1)
    hm = TM[hit_t]
    cov = np.zeros((a.size, a.size), bool)
    cov[Y, X] = True
    cache: dict[str, np.ndarray] = {}

    def tex(rel: str, base: Path) -> np.ndarray:
        if rel not in cache:
            cache[rel] = load_exr(base / rel)
        return cache[rel]

    # Mouth hits inside a mostly-skin hm08 island (lip corners, inner lip strip) are stray: the ray reached the
    # Vitruvian mouth interior. Refill them from their skin neighbours; the hm08 mouth-interior island keeps them.
    isl = uv_islands(mesh).astype(np.float32)
    _, _, _, ex = raster(mesh, a.size, [np.repeat(isl[:, None], 3, 1)])
    it = np.rint(ex[Y, X, 0]).astype(np.int64)
    mouth = hm == mats.index("Mouth")
    frac = np.bincount(it, mouth) / np.maximum(np.bincount(it), 1)
    stray = mouth & (frac[it] < 0.5)
    smask = np.zeros((a.size, a.size), bool)
    smask[Y[stray], X[stray]] = True
    stats["mouth_stray_texels"] = int(stray.sum())
    stats["mouth_kept_texels"] = int((mouth & ~stray).sum())
    if not a.no_albedo:
        for variant, maps in MAPS.items():
            img = np.zeros((a.size, a.size, 3), np.float32)
            for i, m in enumerate(mats):
                sel = hm == i
                if not sel.any():
                    continue
                fn = maps.get(m) or MAPS["light"].get(m) or MAPS["light"]["Torso"]
                col = bilinear(tex(fn, pack / "download"), huv[sel])
                if variant != "light" and m not in maps and m == "Legs":
                    # no African legs map: scale the light legs by the African/light torso mean ratio
                    lt, at = tex(MAPS["light"]["Torso"], pack / "download"), tex(maps["Torso"], pack / "download")
                    col = col * (at.reshape(-1, 3).mean(0) / np.maximum(lt.reshape(-1, 3).mean(0), 1e-6))
                img[Y[sel], X[sel]] = col
            (out / variant).mkdir(exist_ok=True)
            img = pad(img, cov & ~smask, 256, where=smask)
            write_png(out / variant / "albedo.png", to_srgb(pad(img, cov)))
    if a.pbr:
        # Vitruvian frames on the warped surface, per OBJ uv vertex; vertex normals per position vertex
        vt_T, vt_B = uv_frames(Vw, T[sk], TUV[sk], VT, len(VT))
        fn_ = np.cross(Vw[T[sk, 1]] - Vw[T[sk, 0]], Vw[T[sk, 2]] - Vw[T[sk, 0]])
        vN = np.zeros_like(Vw)
        for k in range(3):
            np.add.at(vN, T[sk, k], fn_)
        sT, sB, sN = tbn((vt_T[TUV[hit_t]] * w[..., None]).sum(1), (vt_B[TUV[hit_t]] * w[..., None]).sum(1),
                         (vN[T[hit_t]] * w[..., None]).sum(1))
        lT, lB = hm08_loop_frames(mesh)
        _, hN, _, gT, gB = raster(mesh, a.size, [lT, lB])
        dT, dB, dN = tbn(gT[Y, X].astype(np.float64), gB[Y, X].astype(np.float64), hN[Y, X].astype(np.float64))
        ts = np.zeros((len(Y), 3))
        rough = np.zeros(len(Y))
        fp = footprint(Y, X, huv, hm, a.size) if a.mip else None
        for i, m in enumerate(mats):
            sel = hm == i
            if not sel.any():
                continue
            fn = PBR["normal"].get(m, PBR["normal"]["Torso"])
            fr = PBR["roughness"].get(m, PBR["roughness"]["Torso"])
            if fp is None:
                ts[sel] = bilinear(tex(fn, pack / TEX), huv[sel]) * 2 - 1
                rough[sel] = bilinear(tex(fr, pack / TEX), huv[sel])[:, 0]
                continue
            for rel, dst in ((fn, "n"), (fr, "r")):
                img = tex(rel, pack / TEX)
                lod = np.log2(np.maximum(fp[sel] * img.shape[1], 1.0))
                val = trilinear(mips(img), huv[sel], lod)
                if dst == "n":
                    ts[sel] = val * 2 - 1
                else:
                    rough[sel] = val[:, 0]
            stats.setdefault("mip_lod_p50_p95", {})[m] = [round(float(np.percentile(lod, q)), 2) for q in (50, 95)]
        # carry the detail only: the source tangent frame is projected onto the hm08 tangent plane (shape
        # differences between the two bodies would otherwise imprint as normal tilt)
        pT = sT - dN * (sT * dN).sum(1, keepdims=True)
        ok = np.linalg.norm(pT, axis=1) > 0.2
        pT[~ok] = dT[~ok]
        pT /= np.linalg.norm(pT, axis=1, keepdims=True)
        hand = np.sign((np.cross(sN, sT) * sB).sum(1, keepdims=True))
        pB = np.where(hand == 0, 1, hand) * np.cross(dN, pT)
        n = ts[:, :1] * pT + ts[:, 1:2] * pB + ts[:, 2:3] * dN
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        enc = np.stack([(n * dT).sum(1), (n * dB).sum(1), (n * dN).sum(1)], 1)
        twist = (pT * dT).sum(1)
        nimg = np.zeros((a.size, a.size, 3), np.float32)
        nimg[:] = (0, 0, 1)
        nimg[Y, X] = enc
        rimg = np.zeros((a.size, a.size, 3), np.float32)
        rimg[Y, X] = rough[:, None]
        nimg = pad(nimg, cov & ~smask, 256, where=smask)
        nimg /= np.maximum(np.linalg.norm(nimg, axis=2, keepdims=True), 1e-12)
        write_png(out / "normal.png", pad(nimg, cov) * 0.5 + 0.5)
        write_png(out / "roughness.png", pad(pad(rimg, cov & ~smask, 256, where=smask), cov))
        frame = (sN * dN).sum(1)
        stats["pbr"] = {"ts_z_p1_p50": [round(float(np.percentile(ts[:, 2], q)), 3) for q in (1, 50)],
                        "enc_z_p1_p50": [round(float(np.percentile(enc[:, 2], q)), 3) for q in (1, 50)],
                        "frame_normal_dot_p1_p5_p50": [round(float(np.percentile(frame, q)), 3) for q in (1, 5, 50)],
                        "tangent_dot_p1_p5_p50": [round(float(np.percentile(twist, q)), 3) for q in (1, 5, 50)],
                        "degenerate_tangent_texels": int((~ok).sum()),
                        "roughness_p5_p50_p95": [round(float(np.percentile(rough, q)), 3) for q in (5, 50, 95)]}
    (out / "xfer.json").write_text(json.dumps(stats, indent=1))
    print("XFER", json.dumps(stats))


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
