"""Fit an actor's garments close to its own body and draw the skin that shows beside them, in every pose the app uses.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/garment_refit.py --glb IN --out OUT --poses cast-poses.npz \
    [--library part=FILE.mhclo ...] [--provenance S --output-provenance S]

Shoulders: body and clothes get a softer hand-over from shoulder to arm, so lowered arms leave a sloped shoulder.
Shape: --library puts a garment back on the surface its MakeClothes file gives on this body. The hm08 body that file needs
is recovered from the shipped GLB through the shared UV layout. Every other garment keeps its shape.
Clearance: only vertices nearer than GAP_M to the skin (LAYER_M to the garment beneath) in the bind pose or in a stored pose
move, outwards, and drag their neighbours along. Skin: a body triangle is drawn when a ray from it leaves past the cloth in
any pose, plus MARGIN_RINGS around; the rest goes to the body's invisible material. Needs trimesh and embreex."""
import argparse
import copy
import json
import re
from pathlib import Path

import numpy as np
import trimesh
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import Delaunay, cKDTree

import garment_finish
from garment_finish import cone, head_weight_of, move_triangles, weld, write_back, write_sidecar
from glb_index_io import decode, read_glb, write_glb

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/garment_refit.py"
BASE_OBJ = "Library/Application Support/Blender/5.3/extensions/user_default/mpfb/data/3dobjs/base.obj"
GAP_M, SHOULDER_GAP_M, LAYER_M, REACH_M, BESIDE_M, MOST_M, WAIST_M = 0.004, 0.0, 0.003, 0.04, 0.06, 0.008, 0.08
PASSES, MARGIN_RINGS, ISLAND, SHOULDER, POKE_M = 8, 2, 24, (-0.2, 0.3), 0.02
GARMENT_SHOULDER_REACH = 0.2
# Tighten: a fitted garment hangs off the skin by its authored drape (10-17 mm to the nearest body vertex, 2026-12-14).
# Each vertex nearer than TIGHT_REACH_M comes in to TIGHT_TO_M plus RELIEF of the rest, so folds keep their relief.
# Coats and gowns hang free and keep their shape.
TIGHT_TO_M, RELIEF, TIGHT_REACH_M, LOOSE = 0.003, 0.4, 0.04, ("lab_coat", "gown")
NEAR_K = 64  # body vertices whose bones a garment vertex may follow; cast_bind_check.py uses the same
# Worn order, innermost first: tucked t-shirts go into trousers, scrub shirts and coats over them.
TUCK_M, TUCK_BAND_M, TUCK_SECTORS = 0.03, 0.10, 24
ORDER = ("t_shirt", "pants", "scrub_shirt", "gown", "lab_coat")


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def near(p, tri, k=40):
    """Closest surface point of each p: point, unit normal, signed distance, triangle, barycentrics."""
    ids = cKDTree(tri.mean(1)).query(p, min(k, len(tri)))[1]
    a, b, c = np.moveaxis(tri[ids], 2, 0)
    ab, ac, q = b - a, c - a, p[:, None]
    n = np.cross(ab, ac)
    flat = np.linalg.norm(n, axis=2) < 1e-13
    n = unit(n)

    def dot(x, y):
        return (x * y).sum(2)

    d00, d01, d11, d20, d21 = dot(ab, ab), dot(ab, ac), dot(ac, ac), dot(q - a, ab), dot(q - a, ac)
    den = np.maximum(d00 * d11 - d01 ** 2, 1e-18)
    v, w = (d11 * d20 - d01 * d21) / den, (d00 * d21 - d01 * d20) / den
    bary = np.stack([1 - v - w, v, w], 2)
    best = np.where(bary.min(2) >= 0, ((q - (a + v[..., None] * ab + w[..., None] * ac)) ** 2).sum(2), np.inf)
    for i, j, o, e in ((0, 1, a, ab), (0, 2, a, ac), (1, 2, b, c - b)):
        t = np.clip(dot(q - o, e) / np.maximum(dot(e, e), 1e-18), 0, 1)
        d = ((q - (o + t[..., None] * e)) ** 2).sum(2)
        on = np.zeros_like(bary)
        on[:, :, i], on[:, :, j] = 1 - t, t
        bary, best = np.where((d < best)[..., None], on, bary), np.minimum(d, best)
    best = np.where(flat, np.inf, best)
    r, m = np.arange(len(p)), best.argmin(1)
    hit = np.einsum("ij,ijk->ik", bary[r, m], tri[ids[r, m]])
    # On a shared edge several triangles tie: the one that faces the point decides the side.
    tie = best <= best[r, m][:, None] + 1e-12
    face = n[r, np.where(tie, np.abs(dot(q - hit[:, None], n)), -1).argmax(1)]
    side = np.sign(((p - hit) * face).sum(1))
    return hit, face, np.where(side == 0, 1, side) * np.sqrt(best[r, m]), ids[r, m], bary[r, m]


def normals(p, tri, ids):
    """Area-weighted normals of welded vertices, given back per vertex."""
    acc = np.zeros((ids.max() + 1, 3))
    n = np.cross(p[tri[:, 1]] - p[tri[:, 0]], p[tri[:, 2]] - p[tri[:, 0]])
    for k in range(3):
        np.add.at(acc, ids[tri[:, k]], n)
    return unit(acc)[ids]


class Surface:
    """Positions, triangles and dense skin weights of the primitives of one mesh, welded by position."""

    def __init__(self, doc, blob, prims, joints):
        get = lambda p, k: decode(doc, blob, p["attributes"][k])  # noqa: E731
        sizes = [doc["accessors"][p["attributes"]["POSITION"]]["count"] for p in prims]
        self.cut = np.cumsum([0, *sizes])
        self.p = np.concatenate([get(p, "POSITION").astype(float) for p in prims])
        self.tris = [decode(doc, blob, p["indices"]).reshape(-1, 3).astype(np.int64) for p in prims]
        self.tri = np.concatenate([t + o for t, o in zip(self.tris, self.cut)])
        j = np.concatenate([get(p, "JOINTS_0").astype(int) for p in prims])
        w = np.concatenate([get(p, "WEIGHTS_0").astype(float) for p in prims])
        self.w = np.zeros((len(self.p), joints))
        for k in range(4):
            np.add.at(self.w, (np.arange(len(j)), j[:, k]), w[:, k])
        self.w /= np.maximum(self.w.sum(1, keepdims=True), 1e-9)
        self.id = weld(self.p)
        self.one = np.unique(self.id, return_index=True)[1]
        e = self.id[np.concatenate([self.tri[:, [0, 1]], self.tri[:, [1, 2]], self.tri[:, [2, 0]]])]
        e = np.unique(np.sort(e[e[:, 0] != e[:, 1]], axis=1), axis=0)
        n = len(self.one)
        self.graph = coo_matrix((np.ones(2 * len(e)), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), [n, n]).tocsr()
        self.degree = np.maximum(np.asarray(self.graph.sum(1)).ravel(), 1)[:, None]

    def mean(self, x):
        return self.graph @ x / self.degree

    def posed(self, pose):
        """Vertices under the pose, and the 3x3 part that carried each of them."""
        m = np.einsum("ij,jkl->ikl", self.w, pose)
        return np.einsum("ikl,il->ik", m[:, :, :3], self.p) + m[:, :, 3], m[:, :, :3]


def read_obj(path):
    v, vt, faces, group = [], [], [], ""
    for line in Path(path).read_text(errors="ignore").splitlines():
        s = line.split()
        if not s:
            continue
        if s[0] == "v":
            v.append([float(x) for x in s[1:4]])
        elif s[0] == "vt":
            vt.append([float(x) for x in s[1:3]])
        elif s[0] == "g":
            group = s[1] if len(s) > 1 else ""
        elif s[0] == "f":
            faces.append((group, [tuple(int(x) - 1 for x in c.split("/")[:2]) for c in s[1:]]))
    vt = np.array(vt)
    vt[:, 1] = 1 - vt[:, 1]
    return np.array(v), vt, faces


def hm08_body(p, tri, uv):
    """Where each vertex of MakeHuman's base mesh lies on this actor. Helper geometry follows the skin beside it."""
    v, vt, faces = read_obj(Path.home() / BASE_OBJ)
    at = {}
    for group, corners in faces:
        if group == "body":
            for a, t in corners:
                at.setdefault(a, t)
    own = np.array(sorted(at))
    flat = np.c_[uv, np.zeros(len(uv))][tri]
    hit, _, off, t, bary = near(np.c_[vt[[at[i] for i in own]], np.zeros(len(own))], flat)
    if np.percentile(np.abs(off), 99) > 0.002:
        raise SystemExit("the body's UV layout is not hm08")
    out = np.full((len(v), 3), np.nan)
    out[own] = np.einsum("ij,ijk->ik", bary, p[tri[t]])
    rest = np.flatnonzero(np.isnan(out[:, 0]))
    d, i = cKDTree(v[own]).query(v[rest], 8)
    w = 1 / (d + 1e-3)
    out[rest] = v[rest] / 10 + np.einsum("ij,ijk->ik", w / w.sum(1, keepdims=True), (out[own] - v[own] / 10)[i])
    return out


def library_fit(base, mhclo):
    rows, scale, reading, obj = [], [0.1] * 3, False, None
    for line in Path(mhclo).read_text(errors="ignore").splitlines():
        s = line.split()
        if not s or s[0] == "#":
            continue
        if s[0] in ("x_scale", "y_scale", "z_scale"):
            k = "xyz".index(s[0][0])
            scale[k] = abs(base[int(s[1]), k] - base[int(s[2]), k]) / float(s[3])
        elif s[0] == "obj_file":
            obj = Path(mhclo).parent / " ".join(s[1:])
        elif s[0] in ("verts", "delete_verts"):
            reading = s[0] == "verts"
        elif reading and s[0].isdigit():
            rows.append([float(x) for x in s[:9]] if len(s) >= 9 else [float(s[0])] * 3 + [1, 0, 0, 0, 0, 0])
    r = np.array(rows)
    return np.einsum("ij,ijk->ik", r[:, 3:6], base[r[:, :3].astype(int)]) + r[:, 6:9] * scale, obj


def library_shape(g: Surface, uv, shape, vt, faces):
    """Put g on the library garment's surface, found through the texture coordinates; seams follow their neighbours."""
    tri = np.array([[c[0], c[k], c[k + 1]] for _, c in faces for k in range(1, len(c) - 1)])
    a, b, c = np.moveaxis(vt[tri[:, :, 1]], 1, 0)
    ids = cKDTree((a + b + c) / 3).query(uv, 40)[1]
    e, f, q = (b - a)[ids], (c - a)[ids], uv[:, None] - a[ids]
    den = e[..., 0] * f[..., 1] - e[..., 1] * f[..., 0]
    den = np.where(np.abs(den) < 1e-14, np.inf, den)
    v, w = (q[..., 0] * f[..., 1] - q[..., 1] * f[..., 0]) / den, (e[..., 0] * q[..., 1] - e[..., 1] * q[..., 0]) / den
    bary = np.stack([1 - v - w, v, w], 2)
    at = np.einsum("ijk,ijkl->ijl", bary, shape[tri[ids][..., 0]])
    # Left and right share texture space: of the triangles that hold this coordinate, take the one nearest the vertex.
    far = np.where((bary.min(2) > -0.02) & np.isfinite(den), np.linalg.norm(at - g.p[:, None], axis=2), np.inf)
    best = far.argmin(1)
    rows = np.flatnonzero(far.min(1) < 0.06)
    target = np.full((len(g.one), 3), np.nan)
    target[g.id[rows]] = at[rows, best[rows]]
    found = ~np.isnan(target[:, 0])
    if found.mean() < 0.9:
        raise SystemExit(f"only {found.mean():.0%} of the garment matches its source")
    start = g.p[g.one]
    d, i = cKDTree(start[found]).query(start[~found], 4)
    w = 1 / (d + 1e-4)
    target[~found] = start[~found] + np.einsum("ij,ijk->ik", w / w.sum(1, keepdims=True), (target[found] - start[found])[i])
    g.p = target[g.id]


def top4(w):
    w = np.where(w >= np.sort(w, axis=1)[:, -4][:, None], w, 0)
    return w / w.sum(1, keepdims=True)


def joint_at(doc, blob, skin, names):
    inverse = decode(doc, blob, skin["inverseBindMatrices"]).reshape(-1, 4, 4).astype(float)
    return {n: np.linalg.inv(inverse[k].T)[:3, 3] for k, n in enumerate(names)}


def near_shoulder(p, at, reach=GARMENT_SHOULDER_REACH):
    """1 at the shoulder joints, 0 from `reach` of an upper arm away."""
    d = np.min([np.linalg.norm(p - at["upperarm01" + s], axis=1) / np.linalg.norm(at["lowerarm01" + s] - at["upperarm01" + s])
                for s in "LR"], axis=0)
    return np.clip((reach - d) / 0.25, 0, 1)[:, None]


def slope_shoulders(body: Surface, names, at):
    """The collarbone stays still while the arm comes down from the A-pose, so the top of the shoulder must stay with it.

    Hand weight over from the shoulder to the arm between SHOULDER of the upper arm's length before and after the joint."""
    for s in "LR":
        j = at["upperarm01" + s]
        bone = at["lowerarm01" + s] - j
        size = np.linalg.norm(bone)
        t = np.clip(((body.p - j) @ bone / size ** 2 - SHOULDER[0]) / (SHOULDER[1] - SHOULDER[0]), 0, 1)
        arm = [names.index("upperarm01" + s), names.index("upperarm02" + s)]
        had = body.w[:, arm].sum(1)
        new = np.where(np.linalg.norm(body.p - j, axis=1) < 0.9 * size, np.minimum(had, t * t * (3 - 2 * t)), had)
        body.w[:, arm] *= np.where(had > 1e-6, new / np.maximum(had, 1e-6), 1)[:, None]
        body.w[:, names.index("shoulder01" + s)] += had - new
    body.w = top4(body.w[body.one])[body.id]


def near_bones(w, p, body: Surface, fallback):
    """Drop weight on bones that none of the NEAR_K body vertices around a garment vertex carry (cast_bind_check (d))."""
    _, nb = cKDTree(body.p[body.one]).query(p, NEAR_K)
    carried = (body.w[body.one][nb] > 0.01).any(1)
    w = np.where(carried, w, 0)
    empty = w.sum(1) < 1e-6
    w[empty] = fallback[empty]
    return top4(w)


def rims(tri, ids):
    """Welded vertices on open edges."""
    e = np.sort(ids[np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])], axis=1)
    pair, uses = np.unique(e, axis=0, return_counts=True)
    out = np.zeros(ids.max() + 1, bool)
    out[pair[uses == 1]] = True
    return out


def beside(g: Surface, s: Surface, skip=None):
    """Triangles of s that g lies on in the bind pose: a hand resting on a lap is not something the trousers must clear."""
    keep = cKDTree(g.p[g.one]).query(s.p[s.tri].mean(1))[0] < BESIDE_M
    return s.tri[keep if skip is None else keep & ~skip[s.tri].any(1)]


def in_footwear(doc, blob, p):
    """Points inside a shoe or boot (each foot's footwear as a convex hull): what is in there cannot be seen."""
    out = np.zeros(len(p), bool)
    for m in doc["meshes"]:
        if "footwear" in m.get("name", "").lower():
            for q in m["primitives"]:
                v = decode(doc, blob, q["attributes"]["POSITION"]).astype(float)
                for side in (v[:, 0] < 0, v[:, 0] >= 0):
                    if side.sum() > 4:
                        out |= Delaunay(v[side]).find_simplex(p) >= 0
    return out


def tuck(g: Surface, waist):
    """Where a tucked-in shirt's hem stops above the waistband of the trousers worn over it, lengthen it to TUCK_M below."""
    p = g.p[g.one]
    top = waist[waist[:, 1] > np.percentile(waist[:, 1], 90)]
    axis = top[:, [0, 2]].mean(0)
    sector = lambda q: (np.floor((np.arctan2(*(q[:, [0, 2]] - axis).T) + np.pi) / (2 * np.pi) * TUCK_SECTORS).astype(int)  # noqa: E731
                        % TUCK_SECTORS)
    reach = np.linalg.norm(top[:, [0, 2]] - axis, axis=1).max() * 1.3
    torso = np.linalg.norm(p[:, [0, 2]] - axis, axis=1) < reach
    s, t = sector(p), sector(waist)
    drop = np.zeros(TUCK_SECTORS)
    for k in range(TUCK_SECTORS):
        mine, band = torso & (s == k), waist[t == k]
        if mine.any() and len(band):
            top_k = band[:, 1].max()
            if p[mine, 1].min() > top_k:  # skin shows between hem and waistband; an overlapping hem is left alone
                drop[k] = p[mine, 1].min() - (top_k - TUCK_M)
    drop = np.maximum(drop, 0.5 * (np.roll(drop, 1) + np.roll(drop, -1)))  # no sector left short beside a lowered one
    hem = np.array([p[torso & (s == k), 1].min() if (torso & (s == k)).any() else np.inf for k in range(TUCK_SECTORS)])
    # hem height and drop are per sector; read them between sector centres, or the hem steps at every sector edge
    # and the waistband shows a scallop (the re-baked child, 2026-12-15)
    ang = np.arctan2(*(p[:, [0, 2]] - axis).T)
    centre = (np.arange(TUCK_SECTORS) + 0.5) / TUCK_SECTORS * 2 * np.pi - np.pi
    found = np.isfinite(hem)
    if not found.any():
        return 0.0
    hem_at = np.interp(ang, centre[found], hem[found], period=2 * np.pi)
    drop_at = np.interp(ang, centre, drop, period=2 * np.pi)
    fall = np.clip(1 - (p[:, 1] - hem_at) / TUCK_BAND_M, 0, 1) * torso
    p = p.copy()
    p[:, 1] -= drop_at * fall
    g.p = p[g.id]
    return float(drop.max())


def tighten(g: Surface, body: Surface, skip, still):
    """Bring the garment toward the skin it covers, keeping RELIEF of its distance above TIGHT_TO_M."""
    p = g.p[g.one]
    hit, _, dist, _, _ = near(p, body.p[beside(g, body, skip)])
    excess = np.where((dist > TIGHT_TO_M) & (dist < TIGHT_REACH_M), (dist - TIGHT_TO_M) * (1 - RELIEF), 0)
    move = -unit(p - hit) * excess[:, None]
    for _ in range(3):  # neighbours move together, so a fold keeps its shape instead of crinkling
        move = 0.5 * move + 0.5 * g.mean(move)
    move[still] = 0
    # where verts converge over a convex point (the bust apex) a triangle can fold: back off around it until none turns
    tri = g.id[g.tri]
    tri = tri[(tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2])]
    face = lambda q: np.cross(q[tri[:, 1]] - q[tri[:, 0]], q[tri[:, 2]] - q[tri[:, 0]])  # noqa: E731
    was = unit(face(p))
    for _ in range(8):
        turned = (unit(face(p + move)) * was).sum(1) < 0.5
        if not turned.any():
            break
        ease = np.zeros(len(p), bool)
        ease[tri[turned].ravel()] = True
        ease = g.mean(ease[:, None].astype(float))[:, 0] > 0  # and their neighbours
        move[ease] *= 0.5
    g.p = (p + move)[g.id]


def clear(g: Surface, inner: list, poses, still):
    """Push g out until it clears every inner surface in every pose, spreading each push over the cloth around it."""
    inner = [(s, gap, beside(g, s, skip), s.p, rims(s.tri, s.id)) for s, gap, skip in inner]
    samples = np.unique(np.sort(g.id[g.tri], axis=1), axis=0)
    samples = samples[(samples[:, 0] != samples[:, 1]) & (samples[:, 1] != samples[:, 2])]
    start = g.p[g.one]
    for _ in range(PASSES):
        out = normals(g.p, g.tri, g.id)[g.one]
        need = np.zeros((len(g.one), 3))
        for pose in poses:
            q, turn = (x[g.one] for x in g.posed(pose))
            back = np.linalg.inv(turn)
            rest = g.p[g.one]
            for s, gap, face, flat, rim in inner:
                sp = s.posed(pose)[0]
                sn, tri = normals(sp, s.tri, s.id), sp[face]
                for pts, at_rest, corners in ((q, rest, None), (q[samples].mean(1), rest[samples].mean(1), samples)):
                    _, _, dist, t, bary = near(pts, tri)
                    n = unit(np.einsum("ij,ijk->ik", bary, sn[face[t]]))
                    far = np.linalg.norm(np.einsum("ij,ijk->ik", bary, flat[face[t]]) - at_rest, axis=1)
                    local_gap = gap if np.ndim(gap) == 0 else (gap if corners is None else gap[corners].mean(1))
                    lack = np.where((np.abs(dist) < REACH_M) & (far < BESIDE_M), local_gap - dist, 0)
                    lack[((bary > 1e-6) & ~rim[s.id[face[t]]]).sum(1) == 0] = 0  # past the hem of an inner garment
                    for at in ([np.arange(len(q))] if corners is None else corners.T):
                        push = np.einsum("ijk,ik->ij", back[at], n * np.maximum(lack, 0)[:, None])
                        push[(unit(push) * out[at]).sum(1) < 0.3] = 0  # the far side of a crease, not the skin under it
                        more = np.linalg.norm(push, axis=1) > np.linalg.norm(need[at], axis=1)
                        need[at[more]] = push[more]
                # a convex point of the inner surface (the bust apex) can sit inside one cloth triangle, away from its
                # corners and centroid: lift that triangle until the point is gap under it
                cloth = g.id[g.tri]
                pts = np.unique(face)
                _, n, dist, t, bary = near(sp[pts], q[cloth])
                local_gap = np.full(len(dist), gap) if np.ndim(gap) == 0 else gap[cloth[t]].mean(1)
                # the skin faces the cloth it is under; the other thigh beside a trouser leg faces it
                under = ((bary > 1e-6).all(1) & (dist > -local_gap) & (dist < local_gap) & ((sn[pts] * n).sum(1) > 0.5)
                         & (np.linalg.norm(np.einsum("ij,ijk->ik", bary, rest[cloth[t]]) - flat[pts], axis=1) < BESIDE_M))
                for k in range(3):
                    at = cloth[t[under], k]
                    push = np.einsum("ijk,ik->ij", back[at], n[under] * (local_gap[under] + dist[under])[:, None])
                    more = np.linalg.norm(push, axis=1) > np.linalg.norm(need[at], axis=1)
                    need[at[more]] = push[more]
        if np.linalg.norm(need, axis=1).max() < 2e-4:
            break
        move = need
        for _ in range(4):
            around = g.mean(move)
            move = np.where((np.linalg.norm(around, axis=1) > np.linalg.norm(need, axis=1))[:, None], around, need)
        total = g.p[g.one] + move - start
        total[still] = 0
        g.p = (start + total * np.minimum(1, MOST_M / np.maximum(np.linalg.norm(total, axis=1, keepdims=True), 1e-9)))[g.id]


def clearance(g, body, pose, skip):
    d = near(g.posed(pose)[0][g.one], body.posed(pose)[0][beside(g, body, skip)])[2] * 1000
    return [round(float(x), 1) for x in (*np.percentile(d, [1, 50, 90]), (d < 0).mean() * 100)]


def write_weights(doc, out, prim, w):
    top = np.argsort(-w, axis=1)[:, :4]
    v = np.take_along_axis(w, top, 1)
    v /= v.sum(1, keepdims=True)
    for key, values in (("JOINTS_0", top), ("WEIGHTS_0", v)):
        a = doc["accessors"][prim["attributes"][key]]
        dtype = {5121: "u1", 5123: "<u2", 5126: "<f4"}[a["componentType"]]
        if key == "WEIGHTS_0" and dtype != "<f4":
            full = 255 if dtype == "u1" else 65535
            values = np.round(values * full).astype(int)
            values[:, 0] += full - values.sum(1)
        view = doc["bufferViews"][a["bufferView"]]
        raw = values.astype(dtype)
        n, at = raw.itemsize * 4, view.get("byteOffset", 0) + a.get("byteOffset", 0)
        stride = view.get("byteStride") or n
        for i, row in enumerate(raw):
            out[at + i * stride:at + i * stride + n] = row.tobytes()
        a.pop("min", None)
        a.pop("max", None)


def skin_to_draw(body: Surface, garments, poses, head, was):
    """Body triangles that some line of sight reaches past the cloth in some pose, with a margin under every edge."""
    show = np.zeros(len(body.tri), bool)
    cloth = [(g, g.tri + o) for g, o in zip(garments, np.cumsum([0, *[len(g.p) for g in garments]]))]
    for pose in poses:
        p = body.posed(pose)[0]
        wear = [g.posed(pose)[0] for g, _ in cloth]
        n = normals(p, body.tri, body.id)[body.tri].mean(1)
        c = p[body.tri].mean(1) + 0.0005 * unit(n)
        mesh = trimesh.Trimesh(np.concatenate([*wear, p]), np.concatenate([*[t for _, t in cloth], body.tri + sum(map(len, wear))]),
                               process=False)
        rays = cone(unit(n))
        todo = np.flatnonzero(~show)
        # skin pushed through the middle of a cloth panel in this pose is not seen through an opening: drawing it
        # would show it through the cloth, so it stays hidden; skin at a hem or neckline lies past a cloth edge
        _, _, dist, _, bary = near(c[todo], np.concatenate(wear)[np.concatenate([t for _, t in cloth])])
        todo = todo[~((dist > 0) & (dist < POKE_M) & (bary > 1e-6).all(1))]
        hit = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh).intersects_any(
            np.repeat(c[todo], rays.shape[1], 0), rays[todo].reshape(-1, 3)).reshape(len(todo), -1)
        show[todo[~hit.all(1)]] = True
    corner = body.id[body.tri]
    for _ in range(MARGIN_RINGS):
        touched = np.zeros(len(body.one), bool)
        touched[corner[show].ravel()] = True
        show |= touched[corner].any(1)
    show |= was & (head > 0.5)
    # A few lone triangles seen through a gap narrower than themselves are not an opening.
    pair = np.sort(np.concatenate([corner[:, [0, 1]], corner[:, [1, 2]], corner[:, [2, 0]]]), axis=1)
    owner = np.tile(np.arange(len(corner)), 3)[order := np.lexsort(pair.T)]
    same = (pair[order][1:] == pair[order][:-1]).all(1) & show[owner[1:]] & show[owner[:-1]]
    part = connected_components(coo_matrix((np.ones(same.sum()), (owner[1:][same], owner[:-1][same])), [len(corner)] * 2))[1]
    return show & (np.bincount(part)[part] >= ISLAND)


def run(a) -> dict:
    doc, blob = read_glb(str(a.glb))
    out = bytearray(blob)
    stored = np.load(a.poses)
    key = re.sub(r"\.glb$", "", a.glb.name if a.actor is None else a.actor)
    poses = [np.eye(4)[None, :3].repeat(stored[key].shape[1], 0), *stored[key].astype(float)]
    body = next(m for m in doc["meshes"] if m.get("name", "").endswith("_body"))
    node = next(n for n in doc["nodes"] if "mesh" in n and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]
    skin = Surface(doc, blob, body["primitives"], len(joints))
    foot = skin.w[:, [bool(re.match("foot|toe", doc["nodes"][j].get("name", "").lower())) for j in joints]].sum(1) > 0.5
    worn = [(m, p) for m in doc["meshes"] for p in m["primitives"]
            if any(k in m.get("name", "") for k in ORDER) and "JOINTS_0" in p["attributes"] and "declared" not in m["name"]]
    worn.sort(key=lambda x: next(i for i, k in enumerate(ORDER) if k in x[0]["name"]))
    names = [doc["nodes"][j].get("name", "").replace(".", "") for j in joints]
    at = joint_at(doc, blob, doc["skins"][node["skin"]], names)
    shipped = copy.copy(skin)
    shipped.w = skin.w.copy()
    slope_shoulders(skin, names, at)
    for p, i, j in zip(body["primitives"], skin.cut, skin.cut[1:]):
        write_weights(doc, out, p, skin.w[i:j])
    base, report, done = None, {}, []
    library = dict(x.split("=", 1) for x in a.library)
    for m, p in worn:
        g = Surface(doc, blob, [p], len(joints))
        start = g.p.copy()
        before = [clearance(g, shipped, q, foot) for q in poses]
        if part := next((k for k in library if k in m["name"]), None):
            if base is None:
                body_uv = np.concatenate([decode(doc, blob, q["attributes"]["TEXCOORD_0"]).astype(float) if "TEXCOORD_0" in
                                          q["attributes"] else np.full((s, 2), np.nan) for q, s in zip(body["primitives"], np.diff(skin.cut))])
                whole = ~np.isnan(body_uv[skin.tri]).any((1, 2))
                base = hm08_body(skin.p, skin.tri[whole], body_uv)
            fitted, obj = library_fit(base, library[part])
            _, vt, faces = read_obj(obj)
            keep = in_footwear(doc, blob, start[g.one]).astype(float)[:, None]
            if "TEXCOORD_0" in p["attributes"]:
                library_shape(g, decode(doc, blob, p["attributes"]["TEXCOORD_0"]).astype(float), fitted, vt, faces)
            else:  # a shell remeshed without texture coordinates: lay it on the library surface
                tri = np.array([[c[0][0], c[k][0], c[k + 1][0]] for _, c in faces for k in range(1, len(c) - 1)])
                g.p = near(g.p[g.one], fitted[tri])[0][g.id]
                # its waistband is where the shirt hem was made to cover: keep it there
                y = start[g.one][:, 1]
                keep = np.maximum(keep, np.clip((y - (y.max() - WAIST_M)) / (0.5 * WAIST_M), 0, 1)[:, None])
            for _ in range(6):
                keep = np.maximum(keep, g.mean(keep) * 0.85)
            g.p = g.p + (keep * (start[g.one] - g.p[g.one]))[g.id]
        over = [q for n, q in worn if "pants" in n["name"]] if "t_shirt" in m["name"] else []
        if over:  # tucked in: its hem must reach under the waistband, or skin shows between them
            report.setdefault("tuck_mm", {})[m["name"]] = round(1000 * tuck(g, decode(doc, blob, over[0]["attributes"]["POSITION"]).astype(float)), 1)
        w, k = g.w[g.one], near_shoulder(g.p[g.one], at)
        _, _, _, t, bary = near(g.p[g.one], skin.p[skin.tri])
        w = top4((1 - k) * w + k * np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t]]))
        g.w = near_bones(w, g.p[g.one], skin, np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t]]))[g.id]
        if not any(k in m["name"] for k in LOOSE):
            tighten(g, skin, foot, in_footwear(doc, blob, g.p[g.one]))
        shoulder = near_shoulder(g.p[g.one], at, 0.75)[:, 0]
        skin_gap = GAP_M + shoulder * (SHOULDER_GAP_M - GAP_M)
        clear(g, [(skin, skin_gap, foot), *[(x, LAYER_M, None) for x in done]], poses, in_footwear(doc, blob, g.p[g.one]))
        # the clearance push moved vertices: keep only bones the skin carries where they now sit
        _, _, _, t, bary = near(g.p[g.one], skin.p[skin.tri])
        g.w = near_bones(g.w[g.one], g.p[g.one], skin, np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t]]))[g.id]
        write_weights(doc, out, p, g.w)
        old, new = normals(start, g.tri, g.id), normals(g.p, g.tri, g.id)
        shade = decode(doc, blob, p["attributes"]["NORMAL"]).astype(float)
        axis, c = np.cross(old, new), (old * new).sum(1, keepdims=True)
        turned = shade * c + np.cross(axis, shade) + axis * (axis * shade).sum(1, keepdims=True) / np.maximum(1 + c, 1e-3)
        write_back(doc, out, p["attributes"]["NORMAL"], unit(turned))
        write_back(doc, out, p["attributes"]["POSITION"], g.p)
        acc = doc["accessors"][p["attributes"]["POSITION"]]
        acc["min"], acc["max"] = [np.float32(g.p).min(0).tolist(), np.float32(g.p).max(0).tolist()]
        after = [clearance(g, skin, q, foot) for q in poses]
        report[m["name"]] = {"before": before, "after": after}
        done.append(g)
    name = lambda p: doc["materials"][p["material"]].get("name", "")  # noqa: E731
    prims = [p for p in body["primitives"] if "hidden_foot" not in name(p)]
    pick = Surface(doc, bytes(out), prims, len(joints))
    was = np.concatenate([np.full(len(t), "_hidden_" not in name(p)) for p, t in zip(prims, pick.tris)])
    shoes = [Surface(doc, blob, [q], len(joints)) for m in doc["meshes"] if "footwear" in m.get("name", "").lower()
             for q in m["primitives"] if "JOINTS_0" in q["attributes"]]
    show = skin_to_draw(pick, done + shoes, poses, head_weight_of(doc, blob, prims, pick.tris, joints), was)
    boot = in_footwear(doc, blob, pick.p[pick.tri].mean(1))
    show = np.where(boot, was, show)  # inside a boot the shipped choice stands: the shaft is tighter than the calf
    report["skin"] = {"shown": int((show & ~was).sum()), "hidden": int((~show & was).sum())}
    move_triangles(doc, out, body, prims, pick.tris, show)
    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(a.out), doc, bytes(out))
    return report


def main() -> None:
    ap = argparse.ArgumentParser()
    for flag in ("--glb", "--out", "--poses"):
        ap.add_argument(flag, required=True, type=Path)
    ap.add_argument("--library", action="append", default=[])
    ap.add_argument("--actor", help="pose key, when the file name differs from it")
    ap.add_argument("--provenance", type=Path)
    ap.add_argument("--output-provenance", type=Path)
    a = ap.parse_args()
    pre = a.glb.read_bytes()
    report = run(a)
    if a.provenance:
        args = ["--poses", str(a.poses)]
        args += [x for v in a.library for x in ("--library", v)] + (["--actor", a.actor] if a.actor else [])
        garment_finish.TOOL = TOOL
        write_sidecar(a.provenance, a.output_provenance or a.provenance, pre, a.out.read_bytes(), args, report["skin"])
    print(a.glb.name)
    for k, v in report.items():
        if k in ("skin", "tuck_mm"):
            print("  ", k, v)
            continue
        print("  ", k[-60:], "[p1, median, p90 mm, % inside] per pose, bind first")
        for tag in ("before", "after"):
            print("      ", tag, v[tag])


if __name__ == "__main__":
    main()
