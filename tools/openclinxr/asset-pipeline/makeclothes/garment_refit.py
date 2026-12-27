"""Fit an actor's garments close to its own body and draw the skin that shows beside them, in every pose the app uses.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/garment_refit.py --glb IN --out OUT --poses cast-poses.npz \
    [--pose-fixture LOCAL_ROTATIONS.json] [--library part=FILE.mhclo ...] [--provenance S --output-provenance S]

Shoulders: body and clothes get a softer hand-over from shoulder to arm, so lowered arms leave a sloped shoulder.
Shape: --library puts a garment back on the surface its MakeClothes file gives on this body. The hm08 body that file needs
is recovered from the shipped GLB through the shared UV layout. Every other garment keeps its shape.
Clearance: lift() moves each vertex along the bind skin normal by one smooth scalar field until, in the bind pose and every
stored and fixture pose, it is GAP_M outside its own limb's skin and LAYER_M outside the garment beneath, under any other
limb or shoe that comes over it, and no further from the skin than the shipped garment's BULGE_PCT rest offset there. Skin: a body triangle is drawn when a ray from it leaves past the cloth in
any pose, plus MARGIN_RINGS around; the rest goes to the body's invisible material. Needs trimesh and embreex."""
import argparse
import os
import copy
import json
import math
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

DEBUG = bool(os.environ.get("GARMENT_REFIT_DEBUG"))
DEBUG_NAMES = None
TOOL = "tools/openclinxr/asset-pipeline/makeclothes/garment_refit.py"
BASE_OBJ = "Library/Application Support/Blender/5.3/extensions/user_default/mpfb/data/3dobjs/base.obj"
GAP_M, SHOULDER_GAP_M, LAYER_M, BESIDE_M, WAIST_M = 0.004, 0.0, 0.003, 0.06, 0.08
MARGIN_RINGS, ISLAND, SHOULDER, POKE_M = 2, 24, (-0.2, 0.3), 0.02
GARMENT_SHOULDER_REACH = 0.2
# Tighten: a fitted garment hangs off the skin by its authored drape (10-17 mm to the nearest body vertex, 2026-12-14).
# Each vertex nearer than TIGHT_REACH_M comes in to TIGHT_TO_M plus RELIEF of the rest, so folds keep their relief.
# Coats and gowns hang free and keep their shape.
TIGHT_TO_M, RELIEF, TIGHT_REACH_M, LOOSE = 0.003, 0.4, 0.04, ("lab_coat", "gown")
NEAR_K = 64  # body vertices whose bones a garment vertex may follow; cast_bind_check.py uses the same
# Worn order, innermost first: tucked t-shirts go into trousers, scrub shirts and coats over them.
# F3b-3: tokens cover every choice-list library name (polo/sweater loose over
# trousers; trouser/jeans are waistband garments like pants). Relative order
# of the original five tokens is unchanged, so cast worn-sort is stable.
TUCK_M, TUCK_BAND_M, TUCK_SECTORS = 0.03, 0.10, 24
ORDER = ("t_shirt", "t-shirt", "pants", "trouser", "jeans", "polo", "sweater", "scrub_shirt", "gown", "lab_coat")
PANTS_LIKE = ("pants", "trouser", "jeans")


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


def quat_matrix(q):
    x, y, z, w = q
    x2, y2, z2 = 2 * x, 2 * y, 2 * z
    return np.array([[1 - y * y2 - z * z2, x * y2 - w * z2, x * z2 + w * y2, 0],
                     [x * y2 + w * z2, 1 - x * x2 - z * z2, y * z2 - w * x2, 0],
                     [x * z2 - w * y2, y * z2 + w * x2, 1 - x * x2 - y * y2, 0],
                     [0, 0, 0, 1]], dtype=float)


def fixture_poses(doc, blob, skin, path, key):
    """Skin matrices reconstructed exactly as the committed local-rotation test fixture does."""
    actors = json.loads(Path(path).read_text())["actors"]
    rows = actors.get(key + ".glb", [])
    if not rows:
        return []
    return _poses_from_rows(doc, blob, skin, rows)


def _quat_multiply(a, b):
    """Hamilton product a*b for xyzw quaternions: R(a*b) = R(a) @ R(b)."""
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz]


def load_neutral_poses(path):
    """Stem-independent rest/check delta rotations (neutral-poses.json, F3b-6).

    Returns {pose_name: {dot-stripped joint: delta quat}} in file order. A
    non-unit or malformed rotation refuses plainly instead of silently
    scaling a joint."""
    doc = json.loads(Path(path).read_text())
    poses = doc.get("poses") if isinstance(doc, dict) else None
    if not isinstance(poses, dict) or not poses:
        raise SystemExit(f"neutral poses {path} carries no poses object")
    out = {}
    for name, row in poses.items():
        if not isinstance(row, dict):
            raise SystemExit(f"neutral poses {path}: pose {name!r} is not a joint->rotation object")
        clean = {}
        for joint, q in row.items():
            if not (isinstance(q, list) and len(q) == 4 and all(isinstance(v, (int, float)) for v in q)):
                raise SystemExit(f"neutral poses {path}: {name}.{joint} is not a 4-vector rotation: {q!r}")
            norm = float(np.linalg.norm(np.array(q, dtype=float)))
            if abs(norm - 1.0) > 1e-3:
                raise SystemExit(f"neutral poses {path}: {name}.{joint}={q} is not a unit quaternion (norm {norm:.4f})")
            clean[joint.replace(".", "")] = [float(v) for v in q]
        out[name] = clean
    return out


def neutral_pose_matrices(doc, blob, skin, path):
    """Skin matrices for the neutral rest/check poses on THIS body's rig.

    Deltas compose onto each joint node's rest local rotation as
    R_rest @ R_delta (the cast_bind_check posed convention), so the rest
    pose (identity deltas) reproduces this GLB's own rest skin matrices on
    any body -- no shipped person's pose file is copied."""
    by_pose = load_neutral_poses(path)
    rows = []
    for deltas in by_pose.values():
        rotations = {}
        for node in doc["nodes"]:
            key = node.get("name", "").replace(".", "")
            if key in deltas:
                rest_q = node.get("rotation", [0, 0, 0, 1])
                rotations[key] = _quat_multiply([float(v) for v in rest_q], deltas[key])
        rows.append({"rotations": rotations})
    return _poses_from_rows(doc, blob, skin, rows)


def _poses_from_rows(doc, blob, skin, rows):
    parent = {}
    for i, node in enumerate(doc["nodes"]):
        for child in node.get("children", []):
            parent[child] = i
    inverse = decode(doc, blob, skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)

    def local(node, rotations):
        if "matrix" in node and node.get("name", "").replace(".", "") not in rotations:
            return np.array(node["matrix"], dtype=float).reshape(4, 4).T
        source = np.array(node.get("matrix", np.eye(4).T.ravel()), dtype=float).reshape(4, 4).T
        t = np.array(node.get("translation", source[:3, 3]), dtype=float)
        s = np.array(node.get("scale", np.linalg.norm(source[:3, :3], axis=0)), dtype=float)
        q = rotations.get(node.get("name", "").replace(".", ""), node.get("rotation", [0, 0, 0, 1]))
        out = quat_matrix(q)
        out[:3, :3] *= s[None, :]
        out[:3, 3] = t
        return out

    poses = []
    for row in rows:
        world = [None] * len(doc["nodes"])

        def at(i):
            if world[i] is None:
                own = local(doc["nodes"][i], row["rotations"])
                world[i] = at(parent[i]) @ own if i in parent else own
            return world[i]

        poses.append(np.array([(at(j) @ inverse[k])[:3] for k, j in enumerate(skin["joints"])]))
    return poses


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


def covered_skin(body: Surface, p, inward, skip=None):
    """Body surface first hit behind cloth, falling back to Euclidean-nearest skin where no inward ray lands."""
    tri = body.tri if skip is None else body.tri[~skip[body.tri].any(1)]
    _, _, dist, t, bary = near(p, body.p[tri])
    covered_distance = np.abs(dist)
    mesh = trimesh.Trimesh(vertices=body.p, faces=tri, process=False)
    loc, ray, face = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh).intersects_location(
        p, inward, multiple_hits=True
    )
    distance = np.linalg.norm(loc - p[ray], axis=1)
    valid = (distance > 1e-5) & (distance < BESIDE_M)
    order = np.lexsort((distance[valid], ray[valid]))
    ray, face, loc, distance = (x[valid][order] for x in (ray, face, loc, distance))
    first = np.r_[True, ray[1:] != ray[:-1]] if len(ray) else np.zeros(0, bool)
    ray, face, loc, distance = ray[first], face[first], loc[first], distance[first]
    t[ray], covered_distance[ray] = face, distance
    bary[ray] = trimesh.triangles.points_to_barycentric(body.p[tri[face]], loc)
    return tri, t, bary, covered_distance


def follow_skin(g: Surface, body: Surface, group):
    """Loose cloth inherits the bind-surface skin weights it hangs over.

    This makes sleeves follow arms, panels follow torso, and trouser legs follow legs without changing any vertex or
    copying weights from a later external occluder such as a hand resting on the garment.
    """
    p = g.p[g.one]
    tri, t, bary, distance = covered_skin(body, p, -normals(g.p, g.tri, g.id)[g.one])
    surface = np.einsum("ij,ijk->ik", bary, body.w[tri[t]])
    # A ray hit within 30 mm is unambiguously covered skin and supplies all weights; fade to the original garment
    # weights by BESIDE_M for authored loose drape. This keeps torso panels on torso while sleeves follow arms.
    amount = np.clip((BESIDE_M - distance) / (BESIDE_M - 0.03), 0, 1)
    # Only where the ray lands on the limb segment the cloth lies nearest: from the crotch the ray meets the other leg,
    # and from the front of the armpit the arm; taking those weights notched the anxious parent's seated thigh top and
    # pulled Kevin's shirt off the top of his shoulder (2026-12-16, d10).
    near_tri = near(p, body.p[body.tri])[3]
    amount = amount * (group[tri[t, 0]] == group[body.tri[near_tri, 0]])
    return top4((1 - amount[:, None]) * g.w[g.one] + amount[:, None] * surface)[g.id]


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


def in_footwear(doc, blob, p, only=None):
    """Points inside a shoe or boot (each foot's footwear as a convex hull): what is in there cannot be seen.
    `only(name)->bool` restricts to a footwear subset (K1-2: boots vs low shoes)."""
    out = np.zeros(len(p), bool)
    for m in doc["meshes"]:
        name = m.get("name", "").lower()
        if "footwear" in name and (only is None or only(name)):
            for q in m["primitives"]:
                v = decode(doc, blob, q["attributes"]["POSITION"]).astype(float)
                for side in (v[:, 0] < 0, v[:, 0] >= 0):
                    if side.sum() > 4:
                        out |= Delaunay(v[side]).find_simplex(p) >= 0
    return out


# K3: low shoes (cloth shoes, flats) are OPEN on top. Skin is hidden only
# where shoe material actually covers it from outside (sole, side wall,
# toe box) -- the coverage test below, the same cone-ray test
# skin_to_draw uses. Skin seen through the opening (foot dorsum) stays
# drawn, with the cone's rim escape keeping a margin of drawn skin under
# the rim. The K1 hull+rim hide removed the whole foot (owner grade of
# k1/shoes.png: empty insole through the opening, torn ankle edge).
# Boots keep the shipped-choice override in run() (shaft over calf).
LOW_SHOE_TOKENS = ("cloth_shoes", "toigo_flats")
# A skin triangle counts as covered by cloth only if EVERY ray of its
# outward cone (garment_finish.cone, 70 deg) hits the cloth within this
# distance: sole->sole and dorsum->toe-box hits are millimetres; the
# gown panel stands up to ~0.1 m off the thigh at the flare.
COVER_M = 0.12
SHOE_GAP_M = 0.008


def is_low_shoe_mesh(name):
    low = str(name).lower()
    return "footwear" in low and any(t in low for t in LOW_SHOE_TOKENS)


def cloth_covers(cents, tri_normals, cloth_p, cloth_tri):
    """Per-triangle coverage: the ray from the (offset) centroid along the
    triangle's own normal hits the cloth within COVER_M. Bind pose.
    Skin under a panel/toe-box/sole is covered; skin seen through an
    opening, below a hem, or in front of the cloth is not (its normal
    ray misses the cloth). Single normal ray, not skin_to_draw's wide
    cone: from a dorsum centimetres under a narrow shoe opening the
    70-degree cone mostly strikes rim/toe-box/ankle, so the cone test
    hides the very foot the opening shows (measured K3: cone coverage
    left (b) insole share at 0.54-0.73 after the hull hide was removed)."""
    cents = np.asarray(cents, float)
    n = unit(np.asarray(tri_normals, float))
    org = cents + 0.0005 * n
    mesh = trimesh.Trimesh(np.asarray(cloth_p, float), np.asarray(cloth_tri), process=False)
    inter = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh)
    loc, ray, face = inter.intersects_location(org, n, multiple_hits=True)
    covered = np.zeros(len(cents), bool)
    if len(ray):
        dist = np.linalg.norm(loc - org[ray], axis=1)
        order = np.lexsort((dist, ray))
        ray_sorted, dist_sorted = ray[order], dist[order]
        first = np.r_[True, ray_sorted[1:] != ray_sorted[:-1]] if len(ray_sorted) else np.zeros(0, bool)
        covered[ray_sorted[first]] = dist_sorted[first] <= COVER_M
    return covered


def shoe_covers(cents, tri_normals, cloth_p, cloth_tri):
    """Shoe coverage for the foot decision: covered iff EVERY ray of the
    outward cone (garment_finish.cone, 70 deg) hits the shoe within
    COVER_M -- i.e. no line of sight from the skin escapes the shoe
    through the opening. Against the shoe ONLY (skin_to_draw's cone
    also strikes the ankle/trousers/body and hides the dorsum).
    Dorsum edge tris whose normal tilts into the rim still escape
    upward through the opening and stay drawn; toe/sole/side skin
    under shoe material has no escape and is covered."""
    cents = np.asarray(cents, float)
    n = unit(np.asarray(tri_normals, float))
    org = cents + 0.0005 * n
    dirs = cone(n)
    mesh = trimesh.Trimesh(np.asarray(cloth_p, float), np.asarray(cloth_tri), process=False)
    inter = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh)
    org_rep = np.repeat(org, dirs.shape[1], 0)
    loc, ray, face = inter.intersects_location(org_rep, dirs.reshape(-1, 3), multiple_hits=True)
    covered = np.zeros(len(cents) * dirs.shape[1], bool)
    if len(ray):
        dist = np.linalg.norm(loc - org_rep[ray], axis=1)
        order = np.lexsort((dist, ray))
        ray_sorted, dist_sorted = ray[order], dist[order]
        first = np.r_[True, ray_sorted[1:] != ray_sorted[:-1]] if len(ray_sorted) else np.zeros(0, bool)
        covered[ray_sorted[first]] = dist_sorted[first] <= COVER_M
    return covered.reshape(len(cents), -1).all(1)


def _above_clear(cents, cloth_p, cloth_t):
    """True where no cloth surface lies above the centroid: a downward ray
    from above the cloth reaches the triangle's height without hitting
    cloth -- the line of sight from above passes through the opening."""
    cents = np.asarray(cents, float)
    org = cents.copy()
    org[:, 1] = float(np.asarray(cloth_p, float)[:, 1].max()) + 0.10
    mesh = trimesh.Trimesh(np.asarray(cloth_p, float), np.asarray(cloth_t), process=False)
    inter = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh)
    dirs = np.tile([0.0, -1, 0], (len(cents), 1))
    loc, ray, face = inter.intersects_location(org, dirs, multiple_hits=True)
    first_y = np.full(len(cents), -np.inf)
    if len(ray):
        dy = loc[:, 1]
        order = np.lexsort((-dy, ray))
        ray_sorted, dy_sorted = ray[order], dy[order]
        first = np.r_[True, ray_sorted[1:] != ray_sorted[:-1]]
        first_y[ray_sorted[first]] = dy_sorted[first]
    return first_y <= cents[:, 1] + 0.002


def shoe_decision_covered(cents, tri_normals, cloth_p, cloth_t):
    """Low-shoe draw decision (K4, reviews/K3 defect 1): covered (hidden)
    iff the cone test covers the triangle AND it is not seen from above
    THROUGH THE OPENING. Seen from above requires all of: no shoe above
    the centroid (down-ray clear), the triangle facing mostly up
    (normal.y > 0.5 -- a top surface, not a toe-front/side/heel wall), and
    the centroid inside the same-side shoe footprint. The K3 override
    needed only an upward-ray miss and normal.y > 0, which also drew
    toe-front triangles beside the toe box (measured on K3 cloth refits:
    ~300 such wall triangles per person, median normal.y 0.07-0.08, and
    none with normal.y > 0.5)."""
    cents = np.asarray(cents, float)
    n = unit(np.asarray(tri_normals, float))
    covered = shoe_covers(cents, n, cloth_p, cloth_t)
    if not covered.any():
        return covered
    cloth_p = np.asarray(cloth_p, float)
    inside = np.zeros(len(cents), bool)
    for side in (False, True):
        sel_p = cloth_p[:, 0] >= 0 if side else cloth_p[:, 0] < 0
        if sel_p.sum() < 5:
            continue
        lo, hi = cloth_p[sel_p].min(0), cloth_p[sel_p].max(0)
        sel_c = (cents[:, 0] >= 0) == side if side else cents[:, 0] < 0
        inside |= sel_c & (cents[:, 0] >= lo[0]) & (cents[:, 0] <= hi[0]) \
            & (cents[:, 2] >= lo[2]) & (cents[:, 2] <= hi[2])
    seen_from_above = _above_clear(cents, cloth_p, cloth_t) & (n[:, 1] > 0.5) & inside
    covered = covered & ~seen_from_above
    # K4 toe-tip (measured on K3/K4 cloth refits): sole-band skin pressed
    # OUTSIDE the shoe shell (signed distance > 0, nearest cloth tri not
    # insole-classified, below the same-side rim) pokes past the toe tip
    # outline where the coarse shell chord cuts the corner -- visible as
    # a skin speck in front/side tiles (M67: tris at y 10-13mm, forward
    # normals, signed-outside by 0.2-2mm after the >2mm set was hidden)
    # even though the cone escapes past the tip. Hide those; the shoe
    # surface behind them is what the views then show. Sole-band only
    # (y < 30mm): rim-height heel/ankle tris also measure signed-outside
    # against the open shell and must stay drawn, and dorsum tris measure
    # signed-inside (nearest toe-box/insole tri faces them).
    cloth_t = np.asarray(cloth_t)
    shoe_n = unit(np.cross(cloth_p[cloth_t[:, 1]] - cloth_p[cloth_t[:, 0]],
                           cloth_p[cloth_t[:, 2]] - cloth_p[cloth_t[:, 0]]))
    shoe_c = cloth_p[cloth_t].mean(1)
    ylo, yhi = cloth_p[:, 1].min(), cloth_p[:, 1].max()
    insole = (shoe_n[:, 1] > 0.7) & (shoe_c[:, 1] < ylo + 0.35 * (yhi - ylo))
    _, _, signed_d, nearest_tri, _ = near(cents, cloth_p[cloth_t])
    below_rim = np.zeros(len(cents), bool)
    for side in (False, True):
        sel_p = cloth_p[:, 0] >= 0 if side else cloth_p[:, 0] < 0
        if sel_p.sum() < 5:
            continue
        rim = cloth_p[sel_p][:, 1].max()
        sel_c = (cents[:, 0] >= 0) == side if side else cents[:, 0] < 0
        below_rim |= sel_c & (cents[:, 1] < rim)
    toe_tip_outside = (signed_d > 0.0) & ~insole[nearest_tri] & below_rim & (cents[:, 1] < 0.03)
    return covered | toe_tip_outside


def hide_covered_skin(show, cents, tri_normals, cloth_p, cloth_tri, allowed):
    """Hide shown skin the cloth actually covers (cloth_covers), restricted
    to `allowed` triangles. Only tris near the cloth (its bounds inflated
    by COVER_M + margin) are raycast. Returns (show, newly_hidden)."""
    out = np.asarray(show, bool).copy()
    cloth_p = np.asarray(cloth_p, float)
    lo, hi = cloth_p.min(0) - (COVER_M + 0.05), cloth_p.max(0) + (COVER_M + 0.05)
    near_cloth = np.all((cents >= lo) & (cents <= hi), axis=1)
    cand = np.flatnonzero(out & np.asarray(allowed, bool) & near_cloth)
    if not len(cand) or not len(cloth_tri):
        return out, 0
    covered = cloth_covers(cents[cand], tri_normals[cand], cloth_p, cloth_tri)
    sel = cand[covered]
    out[sel] = False
    return out, int(len(sel))


# DR2 A: a garment the drape step settled is marked by the drape step itself
# (drape_garment.py writes mesh extras["drape"] with fabric/pose/checks on
# the output GLB) -- never by a name match. For such a garment the bind-pose
# coverage hide is wrong: the cloth was settled in its drape pose (lying),
# so in bind space its panel covers thigh/shin skin it does not cover when
# lying, and hiding there cut the legs off at the knee in the foot view
# (owner grade of DR1: man67 shown tris at y 0.5-0.6 m fell 1292 -> 208).
# Rule: never hide thigh, shin or arm skin for a draped garment; hide torso
# skin only where the draped cloth covers it IN THE DRAPE POSE and the hit
# lands well inside the cloth edges -- DRAPED_TORSO_MARGIN_M from the
# nearest cloth boundary vertex (hem/neck/cuff rim).
DRAPED_TORSO_MARGIN_M = 0.030


def is_draped_mesh(mesh) -> bool:
    """True when drape_garment.py marked this mesh (extras["drape"])."""
    ex = mesh.get("extras") if isinstance(mesh, dict) else None
    return isinstance(ex, dict) and isinstance(ex.get("drape"), dict)


def draped_pose_name(mesh) -> str:
    """The pose drape_garment.py recorded. A missing pose refuses: guessing standing
    hides skin that shows when the patient lies down."""
    pose = mesh["extras"]["drape"].get("pose")
    name = pose.get("pose") if isinstance(pose, dict) else None
    if not name:
        raise SystemExit(f"draped garment {mesh.get('name')!r} does not record the pose it was draped in; drape it again")
    return name


def gown_hide_allowed(tri_seg, kinds, draped):
    """Skin segments a gown coverage hide may touch, per triangle.

    Fitted (pre-DR2 behaviour, unchanged): torso, thigh and shin.
    Draped (DR2 A): torso only -- thigh, shin and arm skin is never hidden.
    `tri_seg` indexes into `kinds` (segment_kinds order)."""
    if draped:
        idx = [k for k, kind in enumerate(kinds) if kind == "torso"]
    else:
        idx = [k for k, kind in enumerate(kinds)
               if kind == "torso" or kind.startswith(("thigh", "shin"))]
    return np.isin(np.asarray(tri_seg), idx)


def cloth_cover_hits(cents, tri_normals, cloth_p, cloth_tri):
    """cloth_covers plus the first-hit location/face/distance per ray.
    Returns (covered, hit_loc, hit_face, hit_dist); misses get NaN/-1."""
    cents = np.asarray(cents, float)
    n = unit(np.asarray(tri_normals, float))
    org = cents + 0.0005 * n
    mesh = trimesh.Trimesh(np.asarray(cloth_p, float), np.asarray(cloth_tri), process=False)
    inter = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh)
    loc, ray, face = inter.intersects_location(org, n, multiple_hits=True)
    covered = np.zeros(len(cents), bool)
    hit_loc = np.full((len(cents), 3), np.nan)
    hit_face = np.full(len(cents), -1, dtype=np.int64)
    hit_dist = np.full(len(cents), np.inf)
    if len(ray):
        dist = np.linalg.norm(loc - org[ray], axis=1)
        order = np.lexsort((dist, ray))
        ray_sorted, dist_sorted = ray[order], dist[order]
        first = np.r_[True, ray_sorted[1:] != ray_sorted[:-1]]
        r0 = ray_sorted[first]
        ok = dist_sorted[first] <= COVER_M
        covered[r0[ok]] = True
        hit_loc[r0[ok]] = loc[order][first][ok]
        hit_face[r0[ok]] = face[order][first][ok]
        hit_dist[r0[ok]] = dist_sorted[first][ok]
    return covered, hit_loc, hit_face, hit_dist


def _cloth_boundary_points(cloth_p, cloth_tri):
    """Positions of welded cloth vertices on open edges (hem/neck/cuffs)."""
    cloth_p = np.asarray(cloth_p, float)
    wid = weld(cloth_p)
    wtri = wid[np.asarray(cloth_tri)]
    wtri = wtri[(wtri[:, 0] != wtri[:, 1]) & (wtri[:, 1] != wtri[:, 2]) & (wtri[:, 0] != wtri[:, 2])]
    if not len(wtri):
        return np.zeros((0, 3))
    e = np.sort(np.concatenate([wtri[:, [0, 1]], wtri[:, [1, 2]], wtri[:, [2, 0]]]), axis=1)
    uniq, counts = np.unique(e, axis=0, return_counts=True)
    single = uniq[counts == 1]
    if not len(single):
        return np.zeros((0, 3))
    _u, rep = np.unique(wid, return_index=True)
    return cloth_p[rep[np.unique(single)]]


def hide_draped_covered_skin(show, cents, tri_normals, cloth_p, cloth_tri, allowed,
                             margin_m=DRAPED_TORSO_MARGIN_M):
    """DR2 A draped hide: hide shown `allowed` skin (torso only, by
    gown_hide_allowed) where the cloth covers it in the frame passed in
    -- the caller passes draped-pose cents/normals/cloth -- and the cloth
    hit lands more than `margin_m` from the nearest cloth boundary
    vertex. Returns (show, newly_hidden)."""
    out = np.asarray(show, bool).copy()
    cloth_p = np.asarray(cloth_p, float)
    lo, hi = cloth_p.min(0) - (COVER_M + 0.05), cloth_p.max(0) + (COVER_M + 0.05)
    near_cloth = np.all((cents >= lo) & (cents <= hi), axis=1)
    cand = np.flatnonzero(out & np.asarray(allowed, bool) & near_cloth)
    if not len(cand) or not len(cloth_tri):
        return out, 0
    covered, hit_loc, _face, _dist = cloth_cover_hits(
        cents[cand], tri_normals[cand], cloth_p, cloth_tri)
    if covered.any():
        bnd = _cloth_boundary_points(cloth_p, cloth_tri)
        if len(bnd):
            d_bnd = cKDTree(bnd).query(hit_loc[covered])[0]
            keep = np.zeros(len(cand), bool)
            keep[np.flatnonzero(covered)[d_bnd > margin_m]] = True
            covered = keep
    sel = cand[covered]
    out[sel] = False
    return out, int(len(sel))


def subdivide_shoe_prim(doc, out, blob, q, g: Surface):
    """K3: one midpoint subdivision of a coarse shoe prim, in corner space
    (attributes lerped per corner, so UV seams keep their corners).

    The cloth shoe (556 welded verts, ~20mm edges) sags its chords inside
    the heel curve even after vertex expansion -- measured M67: 18 drawn
    heel tris outside the shell (two visible skin spots on the heel
    counter, back view) that extra expansion passes do not clear because
    the VERTICES are already at clearance; the surface between them is
    not. Subdividing before expansion puts verts on the curve. Appends
    new accessors to doc/out and repoints q; returns a fresh Surface.
    Prims with morph targets are left alone."""
    if q.get("targets"):
        return g
    from glb_index_io import append_index_arrays
    from garment_swap import append_attr

    uv = decode(doc, blob, q["attributes"]["TEXCOORD_0"]).astype(float) if "TEXCOORD_0" in q["attributes"] else None
    # per-tri corner lists (a,b,c,ab,bc,ca) with lerped attributes
    P, U, W, T = [], [], [], []
    for a, b, c in g.tri:
        base = len(P)
        corners = [a, b, c]
        mids = [(a, b), (b, c), (c, a)]
        for v in corners:
            P.append(g.p[v]); W.append(g.w[v])
            if uv is not None: U.append(uv[v])
        for x, y in mids:
            P.append(0.5 * (g.p[x] + g.p[y])); W.append(0.5 * (g.w[x] + g.w[y]))
            if uv is not None: U.append(0.5 * (uv[x] + uv[y]))
        T.extend([(base, base + 3, base + 5), (base + 3, base + 1, base + 4),
                  (base + 5, base + 4, base + 2), (base + 3, base + 4, base + 5)])
    P = np.array(P); W = np.array(W); T = np.array(T, dtype=np.int64)
    wid = weld(P)
    nrm = normals(P, T, wid)
    w4w = top4(W / np.maximum(W.sum(1, keepdims=True), 1e-12))
    order = np.argsort(-w4w, axis=1)[:, :4]
    j4 = order.astype("<u2")
    w4 = (np.take_along_axis(w4w, order, 1) / np.maximum(np.take_along_axis(w4w, order, 1).sum(1, keepdims=True), 1e-12)).astype("<f4")
    at = {"POSITION": append_attr(doc, out, P.astype("<f4"), 5126, "VEC3"),
          "NORMAL": append_attr(doc, out, nrm.astype("<f4"), 5126, "VEC3"),
          "JOINTS_0": append_attr(doc, out, j4, 5123, "VEC4"),
          "WEIGHTS_0": append_attr(doc, out, w4, 5126, "VEC4")}
    if uv is not None:
        at["TEXCOORD_0"] = append_attr(doc, out, np.array(U).astype("<f4"), 5126, "VEC2")
    q["attributes"] = at
    flat = T.ravel()
    q["indices"] = append_index_arrays(doc, out, {"i": flat}, 5123 if flat.max() < 65536 else 5125)["i"]
    return Surface(doc, bytes(out), [q], g.w.shape[1])


def expand_low_shoe(g: Surface, body: Surface):
    """K3 fit fix: push low-shoe vertices that sit inside (or within GAP_M
    of) the body outward to GAP_M clearance, as one smooth scalar field
    along the body normal under each vertex (the lift() pattern, but
    shoe-local and one-sided: never pulled toward the body, so the
    insole/shell shape is preserved and only intersected patches move).
    Ground-contact sole verts (y <= 1.5mm) stay put so the shoe keeps its
    ground plane. Returns max move in metres."""
    p0 = g.p[g.one].copy()
    start = p0.copy()
    # three near+move passes: at a surface crossing the nearest body face
    # can be tangential (the shoe vertex sits on the body's side plane),
    # so one pass along that normal slides along the surface instead of
    # leaving it; re-measuring after the move picks the face that now
    # blocks the vertex and takes it the rest of the way out.
    # 8mm clearance only for the coarse cloth shoe (556 verts, ~20mm
    # edges: its chords sag ~1-2mm inside the expanded vertex ring;
    # measured M67 cloth pokes, 64 drawn foot tris outside the shell at
    # 4mm, clear at 8mm). Dense flats keep the 4mm garment GAP.
    gap = SHOE_GAP_M if len(g.one) < 2000 else GAP_M
    for _ in range(5 if len(g.one) < 2000 else 3):
        _, bn, d, _, _ = near(p0, body.p[body.tri])
        need = np.clip(gap - d, 0, 0.025)
        need = np.where(p0[:, 1] > 0.0015, need, 0)
        # Smooth the displacement VECTORS, not just the scalar along each
        # vertex's own body normal: at the toe front the nearest body
        # face flips (dorsum -> toe front) between neighbouring verts of
        # a dense shoe, and moving along flipping normals crumples the
        # toe cap (measured M67 flats top tile). Vector smoothing keeps
        # the inflation coherent; the next pass re-measures and tops up.
        move = need[:, None] * bn
        for _ in range(8):
            move = 0.5 * move + 0.5 * g.mean(move)
        # partial scalar top-up: smoothing can leave a deep vertex short
        # of its clearance along its own normal; add back 60% of the
        # shortfall (full top-up reintroduces the toe zigzag)
        short = np.clip(need - (move * bn).sum(1), 0, None)
        topup = 1.0 if len(g.one) < 2000 else 0.6  # coarse cloth: full top-up clears heel-edge pokes
        move = move + topup * short[:, None] * bn
        move = np.where(p0[:, 1:2] > 0.0015, move, 0)
        nrm = np.linalg.norm(move, axis=1, keepdims=True)
        move = move * np.minimum(1, 0.025 / np.maximum(nrm, 1e-12))
        p0 = p0 + move
    g.p = p0[g.id]
    return float(np.linalg.norm(p0 - start, axis=1).max()) if len(p0) else 0.0


def tuck(g: Surface, waist, still=None):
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
    if still is not None:
        p[still] = g.p[g.one][still]
    g.p = p[g.id]
    return float(drop.max())


WAISTBAND_BAND_M, WAISTBAND_FADE_M, WAISTBAND_CLEAR_M = 0.055, 0.085, 0.0025
WAISTBAND_GAP_TARGET_M = 0.012
# Stated edge limit for the waistband move: no welded cloth edge stretches
# past WAISTBAND_EDGE_MAX_RATIO of its bind length (compression is the
# gather a taken-in waistband makes, guarded only against gross collapse
# at WAISTBAND_EDGE_MIN_RATIO) (CH2c). The rim band is pinned at its
# target clearance; the fade below it carries a harmonic field, and any
# edge still stretching past the limit spreads the change further down
# the hip (the fade zone extends ring by ring) until the limit holds.
WAISTBAND_EDGE_MIN_RATIO, WAISTBAND_EDGE_MAX_RATIO = 0.4, 1.5


UNDER_M = 0.008  # below the waistband a tucked top lies this far beneath the (undrawn) skin
RIM_M, SEAT_M = 0.004, 0.012  # it starts this far below the trouser top and is seated this much lower


def waistband(g: Surface, body: Surface, under, still, torso_mask):
    """CH2c: draw the trousers' top rim band in to even clearance over
    what is under it (body torso, plus any garment fitted before it — a
    tucked top), fading out below the band over WAISTBAND_FADE_M.

    Radial by construction: at each vertex's own height, the target
    radius is the farthest under-surface radius in the same angular
    sector (+WAISTBAND_CLEAR_M) — the tray flare is a radial stand-off,
    and a nearest-point/signed-distance target leaves it standing (the
    nearest under point sits down the hip, diagonally in). Runs AFTER
    lift(): lift's multi-pose field (seated-clearance demands accumulated
    into bind space) otherwise pushes the rim back out to its library
    flare (measured Mara: 26.7 mm proof gap with the step before lift,
    13.0 mm after). The check-pose clearances in the report judge the
    seated result.
    Off unless the largest rim sector gap exceeds
    WAISTBAND_GAP_TARGET_M, so an adult garment already within target is
    untouched. Returns a report dict; positions unchanged when off."""
    p = g.p[g.one].copy()
    ytop = float(p[:, 1].max())
    # The pinned band covers the physical waistband AND the top 12% of
    # the garment (the rim the proof measure judges), whichever is taller.
    band_m = max(WAISTBAND_BAND_M, 0.12 * (ytop - float(p[:, 1].min())))
    weight = np.clip((p[:, 1] - (ytop - band_m - WAISTBAND_FADE_M)) / WAISTBAND_FADE_M, 0, 1)
    rim = weight >= 1.0
    report = {"applied": False, "gapBeforeMm": None, "gapAfterMm": None, "maxMoveMm": 0.0, "edgeRatioMin": None, "edgeRatioMax": None}
    if not rim.any() or not len(g.tri):
        return report
    torso_p = body.p[torso_mask] if torso_mask is not None and torso_mask.any() else body.p
    under_p = np.concatenate([torso_p, *[s.p for s in under]]) if under else torso_p
    sectors = 16
    half_band = 0.010

    def sector_radii(q):
        """Per point: (centre, under radius in its sector at its height)."""
        centres = np.zeros((len(q), 2))
        radii = np.full(len(q), np.nan)
        for i, pt in enumerate(q):
            half = half_band
            band_t = torso_p[np.abs(torso_p[:, 1] - pt[1]) <= half]
            while len(band_t) < 8 and half < 0.04:
                half *= 2
                band_t = torso_p[np.abs(torso_p[:, 1] - pt[1]) <= half]
            if len(band_t) < 8:
                continue
            cx, cz = float(np.median(band_t[:, 0])), float(np.median(band_t[:, 2]))
            centres[i] = (cx, cz)
            band_u = under_p[np.abs(under_p[:, 1] - pt[1]) <= half]
            if not len(band_u):
                continue
            ang = math.atan2(pt[2] - cz, pt[0] - cx)
            rel = (np.arctan2(band_u[:, 2] - cz, band_u[:, 0] - cx) - ang + np.pi) % (2 * np.pi) - np.pi
            sel = band_u[np.abs(rel) <= np.pi / sectors]
            if len(sel):
                radii[i] = float(np.max(np.linalg.norm(sel[:, [0, 2]] - (cx, cz), axis=1)))
        return centres, radii

    centres, under_r = sector_radii(p)
    have = np.isfinite(under_r)
    cur_r = np.linalg.norm(p[:, [0, 2]] - centres, axis=1)
    gap = np.where(have, cur_r - under_r, -np.inf)
    gap_before = float(gap[rim].max()) if rim.any() else 0.0
    report["gapBeforeMm"] = round(gap_before * 1000, 1)
    if gap_before <= WAISTBAND_GAP_TARGET_M:
        return report
    # Inward-only radial targets at each vertex's own height (y kept, so
    # belt/buckle profile rides along unchanged).
    target_r = under_r + WAISTBAND_CLEAR_M
    pull = np.where(have & (target_r < cur_r), cur_r - np.minimum(target_r, cur_r), 0.0)
    delta = p[:, [0, 2]] - centres
    dlen = np.maximum(np.linalg.norm(delta, axis=1), 1e-12)
    raw = np.zeros_like(p)
    raw[:, [0, 2]] = -delta / dlen[:, None] * pull[:, None]
    raw[still] = 0
    raw[~have] = 0
    disp = raw * weight[:, None]
    # Rim band pinned at target; fade verts carry the harmonic field down
    # to zero at the zone edge (neighbours share the move, so no single
    # edge carries the whole pull-in).
    pinned = (rim & (pull > 0)) | still | (weight <= 0)
    disp[still] = 0
    for _ in range(240):
        smoothed = g.mean(disp)
        new = disp.copy()
        new[~pinned] = smoothed[~pinned]
        if np.max(np.abs(new - disp)) < 1e-7:
            disp = new
            break
        disp = new
    def clamp_inside(field):
        """Push fade verts the radial pull-in leaves inside the body
        surface (curvature between sector samples) back out to a small
        clearance along the body normal. Incremental and smoothed:
        each round applies at most 6 mm of the remaining depth,
        neighbour-smoothed, then re-measures — a one-shot full-depth
        correction stretches the deep vert's edges past the limit,
        and a purely smoothed one-shot dilutes to nothing."""
        for _ in range(10):
            _hit, hit_n, dist_b, _tb, _bb = near(p + field, body.p[body.tri])
            inside = (weight > 0) & (dist_b < 0.002) & ~still
            if not inside.any():
                break
            corr = np.where(inside[:, None], hit_n * (0.002 - dist_b)[:, None], 0.0)
            cn = np.linalg.norm(corr, axis=1, keepdims=True)
            corr = corr * np.minimum(1.0, 0.006 / np.maximum(cn, 1e-12))
            for _s in range(3):
                corr = np.where(inside[:, None], 0.5 * corr + 0.5 * g.mean(corr), 0.0)
            field = field + corr
            field[still] = 0
        return field

    disp = clamp_inside(disp)
    tri = g.id[g.tri]
    tri = tri[(tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2])]
    edges = np.unique(np.sort(np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]]), axis=1), axis=0)
    edges = edges[edges[:, 0] != edges[:, 1]]
    base_len = np.linalg.norm(p[edges[:, 0]] - p[edges[:, 1]], axis=1)
    # Sub-3mm edges (belt-loop/stitch detail and weld artefacts) carry no
    # cloth strain meaning — their absolute stretch under the smooth
    # field is a millimetre or two; the stated limit judges real edges.
    real = base_len >= 0.003
    edges, base_len = edges[real], base_len[real]

    def edge_ratios(q):
        return np.linalg.norm(q[edges[:, 0]] - q[edges[:, 1]], axis=1) / np.maximum(base_len, 1e-12)

    # Stretch ease: pull free verts on over-stretched edges toward their
    # neighbours; an edge between two pinned verts (rim to below-zone)
    # extends the fade zone one ring down the hip instead.
    free = ~pinned

    def ease(field, rounds):
        for _round in range(rounds):
            r = edge_ratios(p + field)
            bad = np.flatnonzero(r > WAISTBAND_EDGE_MAX_RATIO)
            if DEBUG and _round % 50 == 0:
                print(f"      waistband ease round {_round}: bad={len(bad)} max={r.max():.2f}", flush=True)
            if not len(bad):
                break
            moved = False
            for ei in bad:
                a, b = edges[ei]
                fa, fb = free[a], free[b]
                if rim[a] and rim[b] and not still[a] and not still[b]:
                    # Rim-rim edge (sector-boundary pull jump around the
                    # waist): ease mutually — the staying vert is drawn in
                    # by its neighbour, the pulling vert gives a little
                    # back. Mutual movement is required even when one side
                    # is pinned: freeing only the staying vert pulls it
                    # inside the body and the clamp pushes it back out,
                    # ping-ponging forever (measured Leo hip edge 2.84x).
                    mid = 0.5 * (field[a] + field[b])
                    field[a] += 0.25 * (mid - field[a])
                    field[b] += 0.25 * (mid - field[b])
                    moved = True
                elif fa and not fb:
                    field[a] = 0.5 * (field[a] + field[b]); moved = True
                elif fb and not fa:
                    field[b] = 0.5 * (field[b] + field[a]); moved = True
                elif fa and fb:
                    mid = 0.5 * (field[a] + field[b])
                    field[a] = 0.5 * (field[a] + mid); field[b] = 0.5 * (field[b] + mid); moved = True
                else:
                    # both pinned, not rim-rim: unpin the non-rim end and
                    # carry it halfway (extends the fade zone down the hip).
                    for v, other in ((a, b), (b, a)):
                        if not rim[v] and not still[v]:
                            free[v] = True
                            field[v] = 0.5 * field[other]
                            moved = True
                            break
            if not moved:
                break
        return field

    disp = ease(disp, 400)
    # The ease can pull clamped verts back inside (mutual rim moves);
    # clamp again and re-ease briefly so BOTH limits hold at the end:
    # no vert inside the body beyond the 2 mm clearance, and no real
    # edge stretched past the stated limit.
    disp = clamp_inside(disp)
    disp = ease(disp, 60)
    disp = clamp_inside(disp)
    disp = ease(disp, 60)
    disp = clamp_inside(disp)
    disp = ease(disp, 120)
    disp = clamp_inside(disp)
    disp[still] = 0
    new_p = p + disp
    _c2, under_r2 = sector_radii(new_p)
    cur_r2 = np.linalg.norm(new_p[:, [0, 2]] - _c2, axis=1)
    gap2 = np.where(np.isfinite(under_r2), cur_r2 - under_r2, -np.inf)
    report.update({
        "applied": True,
        "gapAfterMm": round(float(gap2[rim].max()) * 1000, 1) if rim.any() else None,
        "maxMoveMm": round(float(np.linalg.norm(disp, axis=1).max()) * 1000, 1) if len(disp) else 0.0,
        "edgeRatioMin": round(float(edge_ratios(new_p).min()), 3),
        "edgeRatioMax": round(float(edge_ratios(new_p).max()), 3),
    })
    if DEBUG:
        _r = edge_ratios(new_p)
        for _ei in np.argsort(-_r)[:3]:
            _a, _b = edges[_ei]
            print(f"      waistband worst edge r={_r[_ei]:.2f} base={base_len[_ei] * 1000:.1f}mm "
                  f"a={np.round(p[_a], 3)}->{np.round(new_p[_a], 3)} b={np.round(p[_b], 3)}->{np.round(new_p[_b], 3)} "
                  f"rim={rim[_a]},{rim[_b]} pull={pull[_a] * 1000:.1f},{pull[_b] * 1000:.1f}mm "
                  f"free={free[_a]},{free[_b]} still={still[_a]},{still[_b]} w={weight[_a]:.2f},{weight[_b]:.2f}", flush=True)
    g.p = new_p[g.id]
    return report


def seat_under(top: Surface, g: Surface, body: Surface):
    """Sink the part of a tucked top that is under the trousers, so it cannot show through the belt.

    The waistband step draws the trousers in close and its stretch limit gives a little back. Nothing below the
    trouser top is seen, so that part of the shirt moves to UNDER_M beneath the skin, easing in below the edge.
    Returns the largest move in metres."""
    p, cloth = top.p[top.one], g.p[g.one]
    high = cloth[cloth[:, 1] > cloth[:, 1].max() - WAISTBAND_BAND_M]
    axis = np.median(high[:, [0, 2]], axis=0)
    turn = lambda v: np.arctan2(v[:, 2] - axis[1], v[:, 0] - axis[0])  # noqa: E731
    sector = ((turn(high) + np.pi) / (2 * np.pi) * TUCK_SECTORS).astype(int) % TUCK_SECTORS
    rim = np.array([high[sector == k, 1].max() if (sector == k).any() else np.nan for k in range(TUCK_SECTORS)])
    centre, found = (np.arange(TUCK_SECTORS) + 0.5) / TUCK_SECTORS * 2 * np.pi - np.pi, np.isfinite(rim)
    below = np.interp(turn(p), centre[found], rim[found], period=2 * np.pi) - p[:, 1]
    _, _, off, _, _ = near(p, g.p[g.tri])
    share = np.clip((below - RIM_M) / SEAT_M, 0, 1) * (np.abs(off) < POKE_M)
    q, out, d, _, _ = near(p, body.p[body.tri])
    new = np.where(((share > 0) & (d > -UNDER_M))[:, None], p + share[:, None] * (q - UNDER_M * out - p), p)
    top.p = new[top.id]
    return float(np.linalg.norm(new - p, axis=1).max())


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


LIMB = ((r"upperarm", "upperarm"), (r"lowerarm|wrist|metacarpal|finger|thumb|hand", "forearm"), (r"upperleg", "thigh"),
        (r"lowerleg|foot|toe", "shin"))
SKIN_TOUCH_M, LIFT_UP_DEPTH_M = 0.0005, 0.01
LIFT_PASSES, LIFT_RINGS, LIFT_MIN_COS, LIFT_DONE_M, LIFT_STEP_M, LIFT_MOST_M = 24, 8, 0.3, 0.0002, 0.004, 0.06
# Bulge cap: the lift never carries a vertex further from the skin than BULGE_PCT of the shipped garment's vertices over
# the same limb segment already sit. Uncapped (2026-12-16, d8) it ballooned the street jeans over the knees and lifted
# the lab coat into tabs and over the resting right hand, up to 60-80 mm.
BULGE_PCT, BULGE_MIN_N = 95, 24
# A skin triangle is a segment's own when that segment carries SEGMENT_SHARE of its weight. Crease skin (armpit, hip)
# carries two segments; labelled by its largest one alone it patched the armpit into torso and arm triangles, and a
# shirt vertex over a torso-side triangle labelled arm had no floor there and was pushed 10.8 mm into the torso
# (Kevin, 2026-12-16, d10).
SEGMENT_SHARE = 0.25
# Where a garment underneath lifts a vertex past the bulge cap, its neighbours' cap rises with it by at most RAMP_SLOPE
# per metre along the cloth, so the raised vertex is a ramp and not a lone tooth: OB Aisha's jeans waistband had
# single vertices 13 mm proud of their neighbours above the belt at the back (2026-12-16, d10).
RAMP_SLOPE = 0.5


def segment_kinds(names):
    """Limb-segment label per joint, in segment_weights column order (sorted)."""
    label = []
    for n in names:
        kind = next((k for pat, k in LIMB if re.search(pat, n.lower())), "torso")
        label.append(kind if kind == "torso" else kind + ("L" if n.endswith("L") else "R"))
    return sorted(set(label)), label


def segment_weights(body: Surface, names):
    """Each body vertex's skin weight summed per limb segment (columns: limb_groups' segments, sorted by name)."""
    kinds, label = segment_kinds(names)
    return np.stack([body.w[:, [x == k for x in label]].sum(1) for k in kinds], 1)


def limb_groups(body: Surface, names):
    """Each body vertex's limb segment: torso, or an upper arm, forearm, thigh or shin by side. Cloth meeting another limb in a pose is occluded by it."""
    return segment_weights(body, names).argmax(1)


class Posed:
    """A surface under one pose, with the lookups the lift needs."""

    def __init__(self, p, tri):
        self.p, self.tri, self.pts = p, tri, p[tri]
        self.tree = cKDTree(self.pts.mean(1))
        self._mesh, self._part = None, {}

    def near(self, q, part=None, rows=None):
        """near() against all triangles, or against the triangles `rows` selects, cached under `part`."""
        if part is None:
            pts, tree, at = self.pts, self.tree, None
        else:
            if part not in self._part:
                at = np.flatnonzero(rows)
                self._part[part] = (self.pts[at], cKDTree(self.pts[at].mean(1)), at)
            pts, tree, at = self._part[part]
        ids = tree.query(q, min(40, len(pts)))[1]
        hit, n, d, t, bary = near_ids(q, pts, ids)
        return hit, n, d, (t if at is None else at[t]), bary

    def exit(self, org, dirs):
        """Distance along each ray to the first surface it meets, -1 where none, and the face; only rays that leave it count."""
        if self._mesh is None:
            self._mesh = trimesh.Trimesh(self.p, self.tri, process=False)
        loc, ray, face = trimesh.ray.ray_pyembree.RayMeshIntersector(self._mesh).intersects_location(org, dirs, multiple_hits=True)
        t, f = np.full(len(org), -1.0), np.full(len(org), -1)
        if len(ray):
            dist = ((loc - org[ray]) * dirs[ray]).sum(1)
            o = np.lexsort((dist, ray))
            ray, face, dist = ray[o], face[o], dist[o]
            first = np.r_[True, ray[1:] != ray[:-1]]
            ray, face, dist = ray[first], face[first], dist[first]
            leave = (self._mesh.face_normals[face] * dirs[ray]).sum(1) > 0
            t[ray[leave]], f[ray[leave]] = dist[leave], face[leave]
        return t, f


def near_ids(p, tri, ids):
    """near() over given candidate triangles per point."""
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
    tie = best <= best[r, m][:, None] + 1e-12
    face = n[r, np.where(tie, np.abs(dot(q - hit[:, None], n)), -1).argmax(1)]
    side = np.sign(((p - hit) * face).sum(1))
    return hit, face, np.where(side == 0, 1, side) * np.sqrt(best[r, m]), ids[r, m], bary[r, m]


def bulge_cap(p, body: Surface, group):
    """Per vertex: BULGE_PCT of the rest offsets of the garment's vertices over the same limb segment (the whole garment's
    where a segment has fewer than BULGE_MIN_N)."""
    _, _, d, t, _ = near(p, body.p[body.tri])
    seg = group[body.tri[t, 0]]
    cap = np.full(len(p), np.percentile(d, BULGE_PCT))
    for k in np.unique(seg):
        if (seg == k).sum() >= BULGE_MIN_N:
            cap[seg == k] = np.percentile(d[seg == k], BULGE_PCT)
    return cap


def ramp(top, p, tri, slope, rounds=64):
    """Raise each value to within `slope` per metre of its neighbours' (a max-Lipschitz envelope over the cloth edges)."""
    e = np.r_[tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]]
    e = np.r_[e, e[:, ::-1]]
    gap = slope * np.linalg.norm(p[e[:, 0]] - p[e[:, 1]], axis=1)
    for _ in range(rounds):
        up = top.copy()
        np.maximum.at(up, e[:, 1], top[e[:, 0]] - gap)
        if np.array_equal(up, top):
            break
        top = up
    return top


def ease_folds(h, p0, normals, cloth, mean, floor):
    """Fold ease (as in tighten): a triangle the lift turned past 60 degrees or stretched past 2.5x is
    smoothed toward its neighbours' lift until none is, so no demand spike tears the cloth. Moving
    toward the neighbour mean -- not toward zero -- keeps a whole band that must lift (a waistband
    clearing skin) at its level while removing the spike differential.

    J1-5: the blend runs AFTER the clearance loop, so its result is re-clamped to that loop's floor:
    a vertex held at the layer floor on a turned face must not be pulled back inside the body by
    blending toward a lower neighbour (reviews/G2)."""
    def _face(q):
        return unit(np.cross(q[cloth[:, 1]] - q[cloth[:, 0]], q[cloth[:, 2]] - q[cloth[:, 0]]))

    was_face = _face(p0)
    base_edges = [np.linalg.norm(p0[cloth[:, j]] - p0[cloth[:, (j + 1) % 3]], axis=1) for j in range(3)]
    for _ in range(12):
        q = p0 + h[:, None] * normals
        turned = (_face(q) * was_face).sum(1) < 0.5
        stretched = np.zeros(len(cloth), bool)
        for j in range(3):
            stretched |= np.linalg.norm(q[cloth[:, j]] - q[cloth[:, (j + 1) % 3]], axis=1) > 2.5 * base_edges[j]
        bad = turned | stretched
        if not bad.any():
            break
        ease = np.zeros(len(p0), bool)
        ease[cloth[bad].ravel()] = True
        ease = mean(ease[:, None].astype(float))[:, 0] > 0
        h[ease] = 0.5 * h[ease] + 0.5 * mean(h[:, None])[ease, 0]
    return np.maximum(h, floor)


def lift(g: Surface, body: Surface, group, layers, poses, skin_gap, shoes=(), boot=None, cap=None, segments=None):
    """Move each cloth vertex along the bind skin normal under it, by one smooth scalar field, until in every pose it lies gap outside
    its own limb's skin and LAYER_M outside every garment already fitted under it, and inside any other limb or shoe
    that comes over it. Where the two cannot both hold, the skin wins.

    Layers: a skin ray (from the nearest skin point, along its normal) that leaves an inner garment must reach this
    one LAYER_M later, whether the ray starts under a vertex of this garment or under a vertex of the inner one (a
    coarse coat triangle can otherwise swallow a dense shirt vertex between its corners).

    Bulge: no vertex lifts past `cap` (rest offset from the skin, bulge_cap()); a vertex already beyond it stays put."""
    p0 = g.p[g.one].copy()
    # Outward is away from the skin under the vertex: the cloth's own normals turn inward on a waistband facing or a
    # turned hem, and a lift along them pushes those vertices into the body.
    _, N, d0, t0, _ = near(p0, body.p[body.tri])
    ceiling = np.full(len(p0), LIFT_MOST_M) if cap is None else np.clip(cap - d0, 0, LIFT_MOST_M)
    own = group[body.tri[t0, 0]]
    tri_group = group[body.tri[:, 0]]
    # a skin triangle is every segment's own that carries SEGMENT_SHARE of it (segments: segment_weights())
    member = (segments[body.tri].mean(1) >= SEGMENT_SHARE) if segments is not None else np.eye(group.max() + 1, dtype=bool)[tri_group]
    cloth = g.id[g.tri]
    keep = (cloth[:, 0] != cloth[:, 1]) & (cloth[:, 1] != cloth[:, 2]) & (cloth[:, 0] != cloth[:, 2])
    cloth = cloth[keep]
    boot = np.zeros(len(p0), bool) if boot is None else boot
    h = np.zeros(len(p0))
    # what any pass needed holds for the rest of the lift; cloth never moves inward unless something comes over it
    keep_lo, keep_hi, keep_touch = np.full(len(p0), -np.inf), np.full(len(p0), np.inf), np.full(len(p0), -np.inf)
    keep_layer = np.full(len(p0), -np.inf)
    prep = []
    for pose in poses:
        bp = body.posed(pose)[0]
        B = Posed(bp, body.tri)
        inner = []
        for x in layers:
            xp = x.posed(pose)[0]
            q = xp[x.one]
            hit, n, d, _, _ = B.near(q)
            inner.append((Posed(xp, x.tri), q, hit, n, ((q - hit) * n).sum(1)))
        S = [Posed(s.posed(pose)[0], s.tri) for s in shoes]
        m = np.einsum("ij,jkl->ikl", g.w[g.one], pose)
        prep.append((B, inner, S, m))
    for _ in range(LIFT_PASSES):
        lo, hi = np.full(len(p0), -np.inf), np.full(len(p0), np.inf)
        touch = np.full(len(p0), -np.inf)  # own skin without the gap: the floor when another limb presses down
        layer = np.full(len(p0), -np.inf)  # LAYER_M over the garments under this one, which carry their own bulge cap
        dbg = []
        for B, inner, S, m in prep:
            q = np.einsum("ikl,il->ik", m[:, :, :3], p0 + h[:, None] * N) + m[:, :, 3]
            mn = np.einsum("ikl,il->ik", m[:, :, :3], N)

            def need(n, amount, rows, sign=1):
                """Offset along N that moves the posed vertex `amount` along n (sign -1: against n). Where N runs nearly
                across n, moving along it cannot clear the contact: no demand (nan), and the neighbours carry it."""
                c = sign * (n * mn[rows]).sum(1)
                return np.where(c >= LIFT_MIN_COS, np.minimum(amount, LIFT_STEP_M) / np.maximum(c, LIFT_MIN_COS), np.nan)

            hit, n, d, t, _ = B.near(q)
            mine = member[t, own]
            # own limb: stay gap outside its skin
            for k in np.unique(own):
                at = np.flatnonzero(own == k)
                _, on, od, _, _ = B.near(q[at], k, member[:, k])
                short = od < skin_gap[at]
                r = at[short]
                lo[r] = np.fmax(lo[r], h[r] + need(on[short], (skin_gap[at] - od)[short], r))
                touch[r] = np.fmax(touch[r], h[r] + need(on[short], (SKIN_TOUCH_M - od)[short], r))
            # another limb over the cloth: go back under it; beside or under the cloth: step out of it
            other = ~mine & (d < skin_gap)
            down = other & ((n * mn).sum(1) < 0)
            hi[down] = np.fmin(hi[down], h[down] - need(n[down], (SKIN_TOUCH_M - d)[down], down, -1))
            up = other & ~down & (d > -LIFT_UP_DEPTH_M)  # deeper inside another limb than this, lifting only drives it in
            dbg.append(int(down.sum()))
            lo[up] = np.fmax(lo[up], h[up] + need(n[up], (skin_gap - d)[up], up))
            for shoe in S:  # a hem inside a shoe stays inside it
                if not boot.any():
                    break
                _, sn, sd, _, _ = shoe.near(q[boot])
                out = sd > -0.001
                at = np.flatnonzero(boot)[out]
                hi[at] = np.fmin(hi[at], h[at] - need(sn[out], sd[out] + 0.001, at, -1))
            # layers: skin -> inner -> this, along every skin ray that leaves both
            mine_now = Posed(q, cloth)
            for xs, xq, xhit, xn, xth in inner:
                tt, _ = xs.exit(hit + n * 1e-4, n)
                th = ((q - hit) * n).sum(1)
                short = (tt >= 0) & (tt < BESIDE_M) & (th < tt + LAYER_M)
                layer[short] = np.fmax(layer[short], h[short] + need(n[short], (tt + LAYER_M - th)[short], short))
                to, f = mine_now.exit(xhit + xn * 1e-4, xn)
                short = (to >= 0) & (to < BESIDE_M) & (to < xth + LAYER_M)
                for k in range(3):
                    at = cloth[f[short], k]
                    amount = need(xn[short], (xth + LAYER_M - to)[short], at)
                    np.fmax.at(layer, at, np.nan_to_num(h[at] + amount, nan=-np.inf))
        layer = np.minimum(layer, LIFT_MOST_M)
        # A layer demand lands on the vertices of the one triangle a ray exits, so as a raw floor it is a
        # lone tooth (G2: a 43 mm demand on one sweater cuff vertex tore the sleeve). Ramp it like the cap
        # below: the patch around a demanded vertex is carried to within RAMP_SLOPE of it.
        layer = ramp(layer, p0, cloth, RAMP_SLOPE)
        lo, hi = np.fmax(np.minimum(lo, ceiling), layer), np.maximum(hi, -LIFT_MOST_M)
        touch = np.minimum(touch, ceiling)
        keep_lo, keep_hi, keep_touch = np.fmax(keep_lo, lo), np.fmin(keep_hi, hi), np.fmax(keep_touch, touch)
        keep_layer = np.fmax(keep_layer, layer)
        top = ramp(np.maximum(ceiling, keep_layer), p0, cloth, RAMP_SLOPE)  # the bulge cap, raised only to clear a garment underneath
        # under another limb the gap gives way first: cloth between two skins sits under the upper one while it still
        # clears its own; where the limbs themselves overlap, it stays on its own skin
        lo, hi = np.where(keep_lo > keep_hi, np.fmax(keep_touch, np.fmin(keep_lo, keep_hi)), keep_lo), keep_hi
        floor = np.where(np.isfinite(hi), lo, np.maximum(lo, 0))
        hi = np.minimum(hi, top)
        target = np.where(lo > hi, lo, np.clip(h, floor, hi))
        step = np.abs(target - h).max()
        if DEBUG:
            print(f"      lift step={step*1000:.1f} lo={np.isfinite(lo).sum()} hi={np.isfinite(hi).sum()} clash={(lo > hi).sum()} "
                  f"h=[{h.min()*1000:.1f},{h.max()*1000:.1f}] down={dbg}", flush=True)
        h = target
        for _ in range(LIFT_RINGS):
            h = g.mean(h[:, None])[:, 0]
            h = np.where(lo > hi, lo, np.clip(h, floor, hi))
        if step < LIFT_DONE_M:
            break
    h = ease_folds(h, p0, N, cloth, g.mean, floor)
    g.p = (p0 + h[:, None] * N)[g.id]
    if DEBUG:
        for i, (B, _, _, m) in enumerate(prep):
            q = np.einsum("ikl,il->ik", m[:, :, :3], p0 + h[:, None] * N) + m[:, :, 3]
            mn = unit(np.einsum("ikl,il->ik", m[:, :, :3], N))
            _, n, d, t, _ = B.near(q)
            bad = np.flatnonzero(d < 0)
            if not len(bad):
                continue
            c = (n * mn).sum(1)
            print(f"      pose{i} inside {len(bad)} ({len(bad)/len(q)*100:.1f}%) d p10 {np.percentile(d[bad],10)*1000:.1f}: cos hist {np.histogram(c[bad], [-1, -0.3, 0, 0.3, 1])[0]} "
                  f"own==hit {(own[bad] == tri_group[t[bad]]).mean():.2f} clash {(keep_lo[bad] > keep_hi[bad]).mean():.2f} at_cap {(h[bad] >= ceiling[bad] - 1e-6).mean():.2f} "
                  f"own {np.bincount(own[bad], minlength=5)} hit {np.bincount(tri_group[t[bad]], minlength=5)}", flush=True)
            if DEBUG_NAMES is not None and i == 1:
                deep = bad[np.argsort(d[bad])[:30]]
                u, c = np.unique(np.array(DEBUG_NAMES)[body.w[body.tri[t[deep], 0]].argmax(1)], return_counts=True)
                u2, c2 = np.unique(np.array(DEBUG_NAMES)[g.w[g.one][deep].argmax(1)], return_counts=True)
                print(f"        deepest 30: skin bones {dict(zip(u, c))} cloth bones {dict(zip(u2, c2))} h {np.round(h[deep][:10]*1000)} "
                      f"bind y {np.round(p0[deep][:10, 1], 2)}", flush=True)
    return float(np.abs(h).max())


def clearance(g, body, pose, skip):
    tri = body.tri if skip is None else body.tri[~skip[body.tri].any(1)]
    d = near(g.posed(pose)[0][g.one], body.posed(pose)[0][tri])[2] * 1000
    return [round(float(x), 1) for x in (*np.percentile(d, [1, 50, 90]), (d < 0).mean() * 100)]


def face_clearance(g, body, pose, skip):
    """CH2c corrected measure: cloth FACE samples (centroids + edge
    midpoints) inside the body, not only cloth vertices.

    The vertex-only figure hid the stills2 holes: bind-pose vertices sat
    0.0% inside while 7-12 tee triangles per child had a centroid or
    edge midpoint inside the body (coarse cloth chords sag between
    lifted vertices on a dense body), and drawn skin triangles poked
    through those same panels. Returns [%samples inside, %tris with any
    sample inside, min sample mm] per pose."""
    tri = body.tri if skip is None else body.tri[~skip[body.tri].any(1)]
    gp = g.posed(pose)[0]
    gt = gp[g.tri]
    if not len(gt):
        return [0.0, 0.0, 0.0]
    samples = np.concatenate([gt.mean(1), (gt[:, 0] + gt[:, 1]) / 2, (gt[:, 1] + gt[:, 2]) / 2, (gt[:, 2] + gt[:, 0]) / 2])
    d = near(samples, body.posed(pose)[0][tri])[2] * 1000
    per_tri = d.reshape(4, len(gt))
    return [round(float((d < 0).mean() * 100), 3), round(float((per_tri < 0).any(0).mean() * 100), 3), round(float(d.min()), 1)]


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
    pierced = np.zeros(len(body.tri), bool)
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
        # "through" is read along the skin normal: near()'s sign follows the cloth's winding, and Kevin's scrub
        # shirt is wound inward, so the winding-signed test showed 193 shoulder-top triangles the shirt lies on
        # (0-0.5 mm, inside the ray origin's 0.5 mm offset) as a skin patch.
        q, _, dist, _, bary = near(c[todo], np.concatenate(wear)[np.concatenate([t for _, t in cloth])])
        through = ((c[todo] - q) * n[todo]).sum(1) > 0
        poke = through & (np.abs(dist) < POKE_M) & (bary > 1e-6).all(1)
        # CH2c (skin through sleeves/shoulder seams, stills2): the old
        # centroid+interior test missed two poke shapes the pictures
        # showed — (a) a skin triangle whose CENTROID is through a cloth
        # EDGE (nearest cloth point on a triangle edge at the sleeve-cap
        # crease, barycentric component 0) yet deep inside the panel
        # (measured Tomas: 45+33 upper-arm tris, up to 8.6 mm out, hit
        # points ~70 mm from any cloth boundary vertex), and (b) a
        # PARTIAL poke: centroid under the cloth, a corner or edge
        # midpoint outside it (dense body mesh vs coarse cloth chords).
        # Sample centroid + corners + edge midpoints of every near-cloth
        # candidate; a sample counts as through when it lies outside the
        # cloth along the skin normal within POKE_M and its cloth hit is
        # either panel-interior or >12 mm from every cloth boundary
        # vertex (hem/neck/cuff skin, whose hits sit on boundary edges,
        # stays drawn).
        near_cloth = np.abs(dist) < POKE_M + 0.05
        if near_cloth.any():
            cand = todo[near_cloth]
            bnd_pts = [b for k, (g, _o) in enumerate(cloth) for b in [_cloth_boundary_points(wear[k], g.tri)] if len(b)]
            bnd_tree = cKDTree(np.concatenate(bnd_pts)) if bnd_pts else None
            bt = p[body.tri[cand]]
            samples = np.concatenate([bt.mean(1), bt[:, 0], bt[:, 1], bt[:, 2],
                                      (bt[:, 0] + bt[:, 1]) / 2, (bt[:, 1] + bt[:, 2]) / 2, (bt[:, 2] + bt[:, 0]) / 2])
            q2, _n2, d2, _t2, bary2 = near(samples, np.concatenate(wear)[np.concatenate([t for _, t in cloth])])
            through2 = ((samples - q2) * np.tile(unit(n[cand]), (7, 1))).sum(1) > 0.0005
            interior2 = (bary2 > 1e-6).all(1)
            if bnd_tree is not None:
                interior2 = interior2 | (bnd_tree.query(q2)[0] > 0.012)
            # CH2c stills3 specks: pokes NEAR a cloth edge (cuff rim,
            # armpit junction, back collar) fail the interior/boundary
            # tests yet sit visibly ON the cloth from outside. They share
            # one geometry: cloth lies directly behind the sample along
            # the skin normal. Legitimate skin past a hem has no cloth
            # behind it (the ray enters the limb and exits past the
            # hem). Add that back-ray criterion for through samples.
            back_hit = np.zeros(len(samples), bool)
            through_near = through2 & (np.abs(d2) < POKE_M)
            if through_near.any():
                cloth_mesh = trimesh.Trimesh(
                    np.concatenate(wear), np.concatenate([t for _, t in cloth]), process=False)
                inter = trimesh.ray.ray_pyembree.RayMeshIntersector(cloth_mesh)
                org = samples[through_near]
                dirs = -np.tile(unit(n[cand]), (7, 1))[through_near]
                loc, ray, _face = inter.intersects_location(org, dirs, multiple_hits=True)
                if len(ray):
                    dist_back = np.linalg.norm(loc - org[ray], axis=1)
                    order = np.lexsort((dist_back, ray))
                    ray_s, dist_s = ray[order], dist_back[order]
                    first = np.r_[True, ray_s[1:] != ray_s[:-1]]
                    back_hit[np.flatnonzero(through_near)[ray_s[first][dist_s[first] < POKE_M]]] = True
                interior2 = interior2 | back_hit
            poke2 = (through2 & (np.abs(d2) < POKE_M) & interior2).reshape(7, len(cand)).any(0)
            poke[np.flatnonzero(near_cloth)[poke2]] = True
        pierced[todo[poke]] = True
        todo = todo[~poke]
        if not len(todo):
            continue
        hit = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh).intersects_any(
            np.repeat(c[todo], rays.shape[1], 0), rays[todo].reshape(-1, 3)).reshape(len(todo), -1)
        show[todo[~hit.all(1)]] = True
    corner = body.id[body.tri]
    # The margin does not spread onto skin the cloth lies on or through in some pose: drawn, that skin fights the
    # cloth for depth. Kevin's neckline margin reached 76 triangles down the back of the shoulder that way (d11).
    for _ in range(MARGIN_RINGS):
        touched = np.zeros(len(body.one), bool)
        touched[corner[show].ravel()] = True
        show |= touched[corner].any(1) & ~pierced
    show |= was & (head > 0.5)
    # A few lone triangles seen through a gap narrower than themselves are not an opening.
    pair = np.sort(np.concatenate([corner[:, [0, 1]], corner[:, [1, 2]], corner[:, [2, 0]]]), axis=1)
    owner = np.tile(np.arange(len(corner)), 3)[order := np.lexsort(pair.T)]
    same = (pair[order][1:] == pair[order][:-1]).all(1) & show[owner[1:]] & show[owner[:-1]]
    part = connected_components(coo_matrix((np.ones(same.sum()), (owner[1:][same], owner[:-1][same])), [len(corner)] * 2))[1]
    return show & (np.bincount(part)[part] >= ISLAND)


DEFAULT_NEUTRAL_POSES = Path(__file__).with_name("neutral-poses.json")


def refit_poses(a, doc, blob, skin, key):
    """Pose skin-matrices for this refit (F3c-8).

    Explicit sources keep their legacy behaviour byte-for-byte: a poses file
    WITH this actor's key (bind + stored), a pose fixture (bind + fixture),
    an explicit --neutral-poses (bind + neutral rest/check). Without any
    usable source -- no flags at all, or a poses file with no entry for this
    actor (the shipped-cast npz handed to an invented person) -- the supplied
    person gets the neutral poses by default, no flag needed."""
    njoints = len(skin["joints"])
    poses = None
    if getattr(a, "poses", None):
        stored = np.load(a.poses)
        if key in stored.files:
            poses = [np.eye(4)[None, :3].repeat(stored[key].shape[1], 0), *stored[key].astype(float)]
        elif getattr(a, "pose_fixture", None):
            # J1-4a: a pose fixture is keyed to a cast npz; with no entry for
            # this actor the fixture would silently become the whole refit
            # while the log claims a neutral fallback. Refuse again.
            raise SystemExit(
                f"refusing: --poses {a.poses} has no entry for {key!r} "
                f"(keys: {', '.join(stored.files)}) but --pose-fixture was given; "
                "pass the poses file for this actor, or omit --poses (neutral poses are the default)")
        else:
            print(f"REFIT_POSES neutral fallback: {a.poses} has no entry for {key!r} "
                  f"(keys: {', '.join(stored.files)})")
    if getattr(a, "pose_fixture", None):
        poses = (poses if poses is not None else [np.eye(4)[None, :3].repeat(njoints, 0)]) \
            + fixture_poses(doc, blob, skin, a.pose_fixture, key)
    if getattr(a, "neutral_poses", None):
        poses = (poses if poses is not None else [np.eye(4)[None, :3].repeat(njoints, 0)]) \
            + neutral_pose_matrices(doc, blob, skin, a.neutral_poses)
    if poses is None:
        poses = neutral_pose_matrices(doc, blob, skin, DEFAULT_NEUTRAL_POSES)
        print(f"REFIT_POSES neutral default {DEFAULT_NEUTRAL_POSES}")
    return poses


def run(a) -> dict:
    doc, blob = read_glb(str(a.glb))
    out = bytearray(blob)
    key = re.sub(r"\.glb$", "", a.glb.name if a.actor is None else a.actor)
    body = next(m for m in doc["meshes"] if m.get("name", "").endswith("_body"))
    node = next(n for n in doc["nodes"] if "mesh" in n and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]
    poses = refit_poses(a, doc, blob, doc["skins"][node["skin"]], key)
    skin = Surface(doc, blob, body["primitives"], len(joints))
    foot = skin.w[:, [bool(re.match("foot|toe", doc["nodes"][j].get("name", "").lower())) for j in joints]].sum(1) > 0.5
    worn = [(m, p) for m in doc["meshes"] for p in m["primitives"]
            if any(k in m.get("name", "") for k in ORDER) and "JOINTS_0" in p["attributes"] and "declared" not in m["name"]]
    # K1-1: the two gown pieces share the "gown" ORDER token; the skirt must
    # fit first (inner layer) wherever it sits in the mesh list, or the refit
    # layers it over the top inside the overlap. Tie-break only: distinct
    # ORDER tokens keep their established order.
    worn.sort(key=lambda x: (next(i for i, k in enumerate(ORDER) if k in x[0]["name"]),
                             0 if "_skirt" in x[0]["name"] else 1))
    names = [doc["nodes"][j].get("name", "").replace(".", "") for j in joints]
    at = joint_at(doc, blob, doc["skins"][node["skin"]], names)
    shipped = copy.copy(skin)
    shipped.w = skin.w.copy()
    slope_shoulders(skin, names, at)
    for p, i, j in zip(body["primitives"], skin.cut, skin.cut[1:]):
        write_weights(doc, out, p, skin.w[i:j])
    base, report, done = None, {}, []
    library = dict(x.split("=", 1) for x in a.library)
    segments = segment_weights(skin, names)
    group = segments.argmax(1)
    torso_mask = group == segment_kinds(names)[0].index("torso")
    global DEBUG_NAMES
    DEBUG_NAMES = names
    shoes = [Surface(doc, blob, [q], len(joints)) for m in doc["meshes"] if "footwear" in m.get("name", "").lower()
             for q in m["primitives"] if "JOINTS_0" in q["attributes"]]
    for m, p in worn:
        g = Surface(doc, blob, [p], len(joints))
        start = g.p.copy()
        # Footwear owns this hidden overlap. Its bind-time contents stay byte-position still through every fit stage;
        # otherwise a body-clearance projection can push a trouser hem out through a boot shaft.
        fixed = in_footwear(doc, blob, start[g.one])
        cap = bulge_cap(start[g.one], skin, group)
        report.setdefault("bulge_cap_mm", {})[m["name"]] = sorted({round(float(x) * 1000, 1) for x in cap})
        before = [clearance(g, shipped, q, foot) for q in poses]
        face_before = [face_clearance(g, shipped, q, foot) for q in poses]
        if part := next((k for k in library if k in m["name"]), None):
            if base is None:
                body_uv = np.concatenate([decode(doc, blob, q["attributes"]["TEXCOORD_0"]).astype(float) if "TEXCOORD_0" in
                                          q["attributes"] else np.full((s, 2), np.nan) for q, s in zip(body["primitives"], np.diff(skin.cut))])
                whole = ~np.isnan(body_uv[skin.tri]).any((1, 2))
                base = hm08_body(skin.p, skin.tri[whole], body_uv)
            fitted, obj = library_fit(base, library[part])
            _, vt, faces = read_obj(obj)
            keep = fixed.astype(float)[:, None]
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
        over = [q for n, q in worn if any(k in n["name"] for k in PANTS_LIKE)] \
            if ("t_shirt" in m["name"] or "t-shirt" in m["name"]) else []
        if over:  # tucked in: its hem must reach under the waistband, or skin shows between them
            report.setdefault("tuck_mm", {})[m["name"]] = round(
                1000 * tuck(g, decode(doc, blob, over[0]["attributes"]["POSITION"]).astype(float), fixed), 1
            )
        w, k = g.w[g.one], near_shoulder(g.p[g.one], at)
        _, _, _, t, bary = near(g.p[g.one], skin.p[skin.tri])
        w = top4((1 - k) * w + k * np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t]]))
        g.w = near_bones(w, g.p[g.one], skin, np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t]]))[g.id]
        # Loose cloth (coat, gown) takes the skin weights it hangs over; close-fitting cloth keeps its own. On fitted
        # jeans and shirts the hit weights roughened the posed surface: parent jeans 24.2 -> 9.1 mm, Kevin's shirt
        # 11.4 -> 7.5, partner jeans 22.8 -> 14.2 (max step to a neighbour vs main, d11). The coat needs them: p1
        # 0.0 with, -2.2 mm without.
        # K1-1/DR2 A: a draped garment (drape-step marker, not a name)
        # arrives with deliberate weights (skirt panel on torso/thigh skin,
        # blended at the seam); follow_skin's bind-raycast would reassign
        # hem panel verts to the shin they hang over, and the swing thigh
        # then pokes through the panel in walk frames (measured M67 f0/f5
        # post-refit). Keep the draped garment's weights; near_bones below
        # still prunes far bones after the lift.
        if any(k in m["name"] for k in LOOSE) and not is_draped_mesh(m):
            g.w = follow_skin(g, skin, group)
        if not any(k in m["name"] for k in LOOSE):
            tighten(g, skin, foot, fixed)
        shoulder = near_shoulder(g.p[g.one], at, 0.75)[:, 0]
        skin_gap = GAP_M + shoulder * (SHOULDER_GAP_M - GAP_M)
        # Footwear hems move with the leg but never leave the boot: lift() keeps them inside the posed shoe.
        # K1-1/DR2 A: a draped garment (drape-step marker, not a name) lifts
        # in the bind pose only. The check pose flexes both hips 60deg; its
        # demands dent the skirt panel in bind space and the walk swing
        # thigh pokes through the dent (measured M67 f0/f5 hem-edge slits
        # post-refit at flare 0.085/0.10, clean pre-refit). Own-skin
        # clearance in bind (the refit criterion) is unchanged;
        # layers/shoes still apply.
        lift_poses = poses[:1] if is_draped_mesh(m) else poses
        report.setdefault("lift_mm", {})[m["name"]] = round(1000 * lift(g, skin, group, done, lift_poses, skin_gap, shoes, fixed, cap, segments), 1)
        # CH2c waistband: trousers only, AFTER lift (lift's multi-pose
        # field otherwise pushes the rim back out to the library flare),
        # over body torso + garments fitted before it (a tucked top); off
        # unless the rim sector gap exceeds the 12 mm target.
        if any(k in m["name"] for k in PANTS_LIKE):
            report.setdefault("waistband", {})[m["name"]] = waistband(g, skin, done, fixed, torso_mask)
            for (tm, tp), t in zip(worn, done):
                if "shirt" in tm["name"] and (moved := seat_under(t, g, skin)):
                    report.setdefault("seated_under_mm", {})[tm["name"]] = round(1000 * moved, 1)
                    write_back(doc, out, tp["attributes"]["POSITION"], t.p)
                    acc = doc["accessors"][tp["attributes"]["POSITION"]]
                    acc["min"], acc["max"] = [np.float32(t.p).min(0).tolist(), np.float32(t.p).max(0).tolist()]
        # the lift moved vertices: keep only bones the skin carries where they now sit
        _, _, _, t, bary = near(g.p[g.one], skin.p[skin.tri])
        g.w = near_bones(g.w[g.one], g.p[g.one], skin, np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t]]))[g.id]
        write_weights(doc, out, p, g.w)
        old, new = normals(start, g.tri, g.id), normals(g.p, g.tri, g.id)
        shade = decode(doc, blob, p["attributes"]["NORMAL"]).astype(float)
        axis, c = np.cross(old, new), (old * new).sum(1, keepdims=True)
        turned = shade * c + np.cross(axis, shade) + axis * (axis * shade).sum(1, keepdims=True) / np.maximum(1 + c, 1e-3)
        # A vertex keeps its shipped shading normal where the turn is not a surface tilt the lift could make: none on a
        # zero-area triangle (20 of Kevin's upper-back shirt normals came out NaN and drew a dark hole, d11), and none
        # past atan(RAMP_SLOPE), the steepest tilt a ramped lift field gives (the same shirt had turns to 135 deg).
        ok = np.isfinite(turned).all(1, keepdims=True) & (np.linalg.norm(turned, axis=1, keepdims=True) > 1e-6)
        turned = np.where(ok & (c > np.cos(np.arctan(RAMP_SLOPE))), turned, shade)
        write_back(doc, out, p["attributes"]["NORMAL"], unit(turned))
        write_back(doc, out, p["attributes"]["POSITION"], g.p)
        acc = doc["accessors"][p["attributes"]["POSITION"]]
        acc["min"], acc["max"] = [np.float32(g.p).min(0).tolist(), np.float32(g.p).max(0).tolist()]
        after = [clearance(g, skin, q, foot) for q in poses]
        face_after = [face_clearance(g, skin, q, foot) for q in poses]
        report[m["name"]] = {"before": before, "after": after,
                             "faceSamplesBefore": face_before, "faceSamplesAfter": face_after}
        done.append(g)
    # K3 shoe fit: low shoes are expanded off the foot where the bake fit
    # intersected it (shell/insole clearance), before any skin decision
    # reads them. Boots untouched (still fail, still unoffered).
    for m in doc["meshes"]:
        if not is_low_shoe_mesh(m.get("name", "")):
            continue
        for q in m["primitives"]:
            if "JOINTS_0" not in q["attributes"]:
                continue
            sg = Surface(doc, blob, [q], len(joints))
            if len(sg.one) < 2000:  # coarse cloth shoe: subdivide so its chords follow the heel/toe curves
                sg = subdivide_shoe_prim(doc, out, blob, q, sg)
            start = sg.p.copy()
            moved = expand_low_shoe(sg, skin)
            report.setdefault("shoe_lift_mm", {})[m["name"]] = round(1000 * moved, 1)
            if moved <= 0:
                continue
            # K5: subdivision + expansion can leave a shoe vert weighted to a
            # bone no nearby body vert carries (measured: toe-cap verts --
            # originals pushed past the toe tip and midpoints lerped between
            # toe and foot verts -- still weighted 0.10-0.17 to foot.L/R
            # while every nearby body vert carries only toe1-1;
            # cast_bind_check (d) refuses them). Shoe verts therefore
            # drop bones no nearby body vert carries (near_bones, the same
            # rule lift() applies to other garments), falling back to the
            # barycentric body weights under the vert if all its bones drop.
            # K6: only rows whose weights actually change are rewritten --
            # K5 rewrote JOINTS_0/WEIGHTS_0 for every expanded low shoe
            # (renormalised top4 on every vert), changing ordinary cloth-
            # shoe bytes wholesale. A row changes when near_bones drops a
            # bone it carried, or moves a weight by more than quantisation
            # noise (0.01); unchanged rows keep their shipped bytes.
            rows = np.arange(len(sg.p))
            if rows.size:
                _, _, _, t_hit, bary = near(sg.p[rows], skin.p[skin.tri])
                w_body = np.einsum("ij,ijk->ik", bary, skin.w[skin.tri[t_hit]])
                w_body = w_body / np.maximum(w_body.sum(1, keepdims=True), 1e-12)
                _, nb = cKDTree(skin.p[skin.one]).query(sg.p[rows], NEAR_K)
                carried = (skin.w[skin.one][nb] > 0.01).any(1)
                dropped = (np.where(carried, sg.w[rows], 0.0) != sg.w[rows]).any(1)
                new_w = near_bones(sg.w[rows], sg.p[rows], skin, w_body)
                moved_w = np.abs(new_w - sg.w[rows]).max(1) > 0.01
                changed = rows[dropped | moved_w]
                if changed.size:
                    sg.w[changed] = new_w[dropped | moved_w]
                    top = np.argsort(-sg.w[changed], axis=1)[:, :4]
                    vals = np.take_along_axis(sg.w[changed], top, 1)
                    vals = vals / np.maximum(vals.sum(1, keepdims=True), 1e-12)
                    for key, values in (("JOINTS_0", top), ("WEIGHTS_0", vals)):
                        acc_i = doc["accessors"][q["attributes"][key]]
                        dtype = {5121: "u1", 5123: "<u2", 5126: "<f4"}[acc_i["componentType"]]
                        raw = values
                        if key == "WEIGHTS_0" and dtype != "<f4":
                            full = 255 if dtype == "u1" else 65535
                            raw = np.round(values * full).astype(int)
                            raw[:, 0] += full - raw.sum(1)
                        raw = raw.astype(dtype)
                        view_i = doc["bufferViews"][acc_i["bufferView"]]
                        n_b, at_b = raw.itemsize * 4, view_i.get("byteOffset", 0) + acc_i.get("byteOffset", 0)
                        stride_b = view_i.get("byteStride") or n_b
                        for ri, row_i in enumerate(changed):
                            out[at_b + int(row_i) * stride_b:at_b + int(row_i) * stride_b + n_b] = raw[ri].tobytes()
                        acc_i.pop("min", None)
                        acc_i.pop("max", None)
                report.setdefault("shoe_weight_changed_verts", {})[m["name"]] = int(changed.size)
            if "NORMAL" in q["attributes"]:
                old, new = normals(start, sg.tri, sg.id), normals(sg.p, sg.tri, sg.id)
                shade = decode(doc, bytes(out), q["attributes"]["NORMAL"]).astype(float)
                axis, c = np.cross(old, new), (old * new).sum(1, keepdims=True)
                turned = shade * c + np.cross(axis, shade) + axis * (axis * shade).sum(1, keepdims=True) / np.maximum(1 + c, 1e-3)
                ok = np.isfinite(turned).all(1, keepdims=True) & (np.linalg.norm(turned, axis=1, keepdims=True) > 1e-6)
                turned = np.where(ok & (c > np.cos(np.arctan(RAMP_SLOPE))), turned, shade)
                write_back(doc, out, q["attributes"]["NORMAL"], unit(turned))
            write_back(doc, out, q["attributes"]["POSITION"], sg.p)
            acc = doc["accessors"][q["attributes"]["POSITION"]]
            acc["min"], acc["max"] = [np.float32(sg.p).min(0).tolist(), np.float32(sg.p).max(0).tolist()]
    name = lambda p: doc["materials"][p["material"]].get("name", "")  # noqa: E731
    # K3: include the bake's hidden_foot prims in the draw decision. They
    # were excluded (foot tris could never be resurrected), but most of
    # the dorsum lives there (measured F41 bake: 11,600 of 17,029 foot
    # tris) -- a foot drawn through an open shoe top has to come from
    # that prim. move_triangles splits a separate-stream prim by
    # material (shown tris -> skin material prim sharing the stream,
    # hidden tris -> a copy), so including them is safe; boots still
    # force was=False there via the boot override below.
    prims = list(body["primitives"])
    pick = Surface(doc, bytes(out), prims, len(joints))
    was = np.concatenate([np.full(len(t), "_hidden_" not in name(p)) for p, t in zip(prims, pick.tris)])
    # shoes read back from `out` so the expansion above is what skin_to_draw sees
    shoes = [Surface(doc, bytes(out), [q], len(joints)) for m in doc["meshes"] if "footwear" in m.get("name", "").lower()
             for q in m["primitives"] if "JOINTS_0" in q["attributes"]]
    show = skin_to_draw(pick, done + shoes, poses, head_weight_of(doc, blob, prims, pick.tris, joints), was)
    cents = pick.p[pick.tri].mean(1)
    tri_n = normals(pick.p, pick.tri, pick.id)[pick.tri].mean(1)
    boot = in_footwear(doc, blob, cents, only=lambda n: "boot" in n)
    show = np.where(boot, was, show)  # inside a boot the shipped choice stands: the shaft is tighter than the calf
    # K3 coverage hides (reviews/K1 FIX 1+3): hide only skin the cloth
    # actually covers from outside -- cone rays from the skin all hit
    # the cloth within COVER_M in bind. Low shoe: sole/side/toe skin is
    # covered, dorsum seen through the opening is not (and keeps the
    # margin the cone leaves under the rim). No hull, no rim plane.
    low_hidden = 0
    low_surfaces = [Surface(doc, bytes(out), [q], len(joints))
                    for m in doc["meshes"] if is_low_shoe_mesh(m.get("name", ""))
                    for q in m["primitives"] if "JOINTS_0" in q["attributes"]]
    if low_surfaces:
        cloth_p = np.concatenate([s.p for s in low_surfaces])
        cloth_t = np.concatenate([s.tri + sum(len(x.p) for x in low_surfaces[:i])
                                  for i, s in enumerate(low_surfaces)])
        # K3: for FOOT-segment triangles near a low shoe the coverage test
        # is the decision, not just a hide: skin_to_draw's wide cone
        # strikes rim/ankle from the dorsum and hides the foot the
        # opening shows (measured (b) share 0.54-0.73 with hide-only).
        # Drawn iff the shoe does not cover it along its normal: dorsum
        # through the opening drawn, sole/toe/side under shoe material
        # hidden. Non-foot skin near the shoe keeps its raycast decision.
        foot_cols = [k for k, nm in enumerate(names)
                     if re.match(r"foot|toe", doc["nodes"][joints[k]].get("name", "").lower())]
        foot_tri = pick.w[:, foot_cols].sum(1)[pick.tri].mean(1) > 0.5 if foot_cols else np.zeros(len(cents), bool)
        lo_b = cloth_p.min(0) - (COVER_M + 0.05)
        hi_b = cloth_p.max(0) + (COVER_M + 0.05)
        near_shoe = foot_tri & np.all((cents >= lo_b) & (cents <= hi_b), axis=1)
        cand = np.flatnonzero(near_shoe)
        if len(cand):
            # K4 (reviews/K3 defect 1): drawn only when the cone test does
            # not cover it, or it is seen from above through the opening
            # (down-ray clear + mostly up-facing + inside the shoe
            # footprint). The K3 vertical override (up-ray miss +
            # normal.y > 0) also drew toe-front wall triangles beside the
            # toe box; shoe_decision_covered is the one decision, also
            # unit-tested directly on a tilted toe box.
            covered = shoe_decision_covered(cents[cand], tri_n[cand], cloth_p, cloth_t)
            low_hidden = int((show[cand] & covered).sum())
            show[cand] = ~covered
            if DEBUG:
                print(f"      low-shoe decision: cand={len(cand)} covered={int(covered.sum())} "
                      f"foot_tri={int(foot_tri.sum())} near_shoe={int(near_shoe.sum())}", flush=True)
    # K3 gown coverage (reviews/K1 FIX 3): same test against the gown,
    # TORSO AND LEGS ONLY -- never arms or hands, so a forearm/hand in
    # front of the thigh (outside the cloth, its normal ray misses the gown)
    # stays drawn, as does skin above the seam that the gown does not
    # cover. The K1 convex-hull hide removed both (hull fills the
    # sleeve-to-hem volume; its hemY+60mm band reached above the seam).
    # DR2 A: a DRAPED gown (drape-step marker in extras, not the name) is
    # not hidden against in bind space at all -- see hide_draped_covered_skin.
    # It never hides thigh/shin/arm skin, and hides torso skin only where
    # the cloth covers it in the pose it was draped in (read from the
    # marker), well inside its edges (DRAPED_TORSO_MARGIN_M). A fitted
    # (undraped) hospital_gown keeps the K3 bind behaviour exactly.
    gown_hidden = 0
    draped_hidden = 0
    gown_surfaces = [Surface(doc, bytes(out), [q], len(joints))
                     for m in doc["meshes"]
                     if "hospital_gown" in m.get("name", "").lower() and not is_draped_mesh(m)
                     for q in m["primitives"] if "JOINTS_0" in q["attributes"]]
    draped_meshes = [m for m in doc["meshes"] if is_draped_mesh(m)
                     and any("JOINTS_0" in q["attributes"] for q in m["primitives"])]
    if gown_surfaces or draped_meshes:
        kinds, _lab = segment_kinds(names)
        seg_w = segment_weights(pick, names)
        tri_seg = seg_w[pick.tri].mean(1).argmax(1)
    if gown_surfaces:
        cloth_p = np.concatenate([s.p for s in gown_surfaces])
        cloth_t = np.concatenate([s.tri + sum(len(x.p) for x in gown_surfaces[:i])
                                  for i, s in enumerate(gown_surfaces)])
        torso_leg = gown_hide_allowed(tri_seg, kinds, draped=False)
        show, gown_hidden = hide_covered_skin(show, cents, tri_n, cloth_p, cloth_t, torso_leg)
    for m in draped_meshes:
        pose_name = draped_pose_name(m)
        import drape_garment as _dg  # lazy: drape_garment imports this module
        _mats = _dg.compute_pose(doc, bytes(out), pose_name,
                                 _dg.DEFAULT_POSE_SOURCE)["skin_mats"]
        pose34 = _mats[:, :3, :]
        body_posed = pick.posed(pose34)[0]
        cents_posed = body_posed[pick.tri].mean(1)
        n_posed = normals(body_posed, pick.tri, pick.id)[pick.tri].mean(1)
        surfaces = [Surface(doc, bytes(out), [q], len(joints))
                    for q in m["primitives"] if "JOINTS_0" in q["attributes"]]
        cloth_p = np.concatenate([s.posed(pose34)[0] for s in surfaces])
        cloth_t = np.concatenate([s.tri + sum(len(x.p) for x in surfaces[:i])
                                  for i, s in enumerate(surfaces)])
        torso_only = gown_hide_allowed(tri_seg, kinds, draped=True)
        show, _n = hide_draped_covered_skin(show, cents_posed, n_posed,
                                            cloth_p, cloth_t, torso_only)
        draped_hidden += _n
    report["skin"] = {"shown": int((show & ~was).sum()), "hidden": int((~show & was).sum()),
                      "low_shoe_hidden": low_hidden, "gown_hidden": gown_hidden,
                      "draped_torso_hidden": draped_hidden}
    move_triangles(doc, out, body, prims, pick.tris, show)
    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(a.out), doc, bytes(out))
    return report


def main() -> None:
    ap = argparse.ArgumentParser()
    for flag in ("--glb", "--out"):
        ap.add_argument(flag, required=True, type=Path)
    ap.add_argument("--poses", type=Path, default=None,
                    help="pose skin-matrices npz keyed by actor stem; omit to fit bind pose plus --pose-fixture poses only")
    ap.add_argument("--library", action="append", default=[])
    ap.add_argument("--actor", help="pose key, when the file name differs from it")
    ap.add_argument("--pose-fixture", type=Path, help="local joint rotations, composed with this GLB's rest translations")
    ap.add_argument("--neutral-poses", type=Path, default=None,
                    help="stem-independent rest/check delta rotations (makeclothes/neutral-poses.json), composed onto this GLB's rest locals")
    ap.add_argument("--provenance", type=Path)
    ap.add_argument("--output-provenance", type=Path)
    a = ap.parse_args()
    pre = a.glb.read_bytes()
    report = run(a)
    if a.provenance:
        args = ["--poses", str(a.poses)] if a.poses else []
        if a.pose_fixture:
            args += ["--pose-fixture", str(a.pose_fixture)]
        if getattr(a, "neutral_poses", None):
            args += ["--neutral-poses", str(a.neutral_poses)]
        args += [x for v in a.library for x in ("--library", v)] + (["--actor", a.actor] if a.actor else [])
        garment_finish.TOOL = TOOL
        write_sidecar(a.provenance, a.output_provenance or a.provenance, pre, a.out.read_bytes(), args, report["skin"])
    print(a.glb.name)
    for k, v in report.items():
        if k in ("skin", "tuck_mm", "lift_mm", "bulge_cap_mm", "shoe_lift_mm", "shoe_weight_changed_verts", "waistband", "seated_under_mm"):
            print("  ", k, v)
            continue
        print("  ", k[-60:], "[p1, median, p90 mm, % inside] per pose, bind first")
        for tag in ("before", "after"):
            print("      ", tag, v[tag])
        if "faceSamplesAfter" in v:
            print("       face samples [% inside, % tris any-inside, min mm] before", v["faceSamplesBefore"], "after", v["faceSamplesAfter"])


if __name__ == "__main__":
    main()
