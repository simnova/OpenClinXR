"""Vector, distance and crossing helpers, shared constants."""

import hashlib
import json
import os

import numpy as np


MMAP = np.array([[-1.0, 0, 0], [0, 0, 1], [0, 1, 0]])  # support GLB (x,y,z) -> MuJoCo (-x,z,y), det +1
UP = np.array([0.0, 1, 0])


class Refusal(Exception):
    pass


class NotAtRest(Refusal):
    """The body kept moving for the whole simulated time."""


SOLIMP = [0.9, 0.95, 0.005, 0.5, 2.0]
FOAM_PAD_SINK_MM = 15.0  # stretcher, exam table and chair tops are foam: a body presses in, the mesh does not dent
FOREARM_TWIST_LIMIT_DEG = 95.0  # adult pronation/supination is about 90 either way from thumb-up
SHOULDER_HELPS_ABOVE_DEG = 90.0  # beyond this the shoulder turns too
CONTACT_FIX_MISS_MM = 10.0  # a palm still further than this from its surface after the last reach step is a failure
BED_SPINE_STIFFNESS_FACTOR = 0.4  # bed only: spine/chest stiffness x JOINTS
# PHY6 lying pose limits. Sources: the brief's neutral-neck definition (face 0-20 deg from
# straight up, toward the feet); the tool's existing foam behaviour (15 mm foam pads, 30 mm
# bed mattress under the trunk, PHY3/PHY4 measured sinks); pillow fillers (polyester/down/
# foam) compress well beyond the mattress under a head, bounded here at 30 mm and at 40% of
# the measured pillow thickness so a thin pillow never bottoms out.
PILLOW_SINK_MAX_MM = 30.0
PILLOW_SINK_MAX_FRACTION = 0.40
PILLOW_TAPER_M = 0.06  # sink fades in over this distance inside the pillow footprint edge
FACE_TILT_MIN_DEG = 0.0  # supine face direction, + toward the feet; negative is tipped back
FACE_TILT_MAX_DEG = 20.0
FACE_TILT_TARGET_DEG = 10.0
UPPER_BACK_MEAN_MAX_MM = 10.0  # same contact tolerance as every other resting region
UPPER_BACK_P90_MAX_MM = 20.0  # thoracic curve may lift at the patch edges, not bridge
SHOULDER_PILLOW_CLEARANCE_M = 0.12  # shoulder joint sits this far footward of the pillow edge (the blade patch extends ~100 mm headward of the joint)
EXAM_TOE_OVERHANG_M = 0.10  # toes of a patient too tall for the exam table; the heels, about 0.2 m back, stay on it
NECK_FLEX_GOAL_DEG = 10.0  # calculated neutral supine goal pose: slight flexion, chin toward the chest


def unit(v):
    v = np.asarray(v, float)
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


def qw(q):
    return [float(q[3]), float(q[0]), float(q[1]), float(q[2])]  # xyzw -> MuJoCo wxyz


def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


def check_width(support_width, hip_width):
    if support_width < 0.85 * hip_width:
        raise Refusal("The support is too narrow for this person onto it.")


def mindist_pts(A, B):
    if len(A) == 0 or len(B) == 0:
        return None
    best = 1e18
    for i in range(0, len(A), 512):
        best = min(best, float(np.linalg.norm(A[i : i + 512, None, :] - B[None, :, :], axis=2).min()))
    return best * 1000


def _seg_close(P, a, b):
    ab = b - a
    t = np.clip(((P - a) @ ab) / max(float(ab @ ab), 1e-18), 0, 1)
    q = a + np.outer(t, ab)
    return q, np.linalg.norm(P - q, axis=1)


def tri_dist(P, tris):
    """Exact distance to nearest triangle surface point (and that point, and its normal) for each point.
    A triangle is skipped for points whose distance to its bounding ball already exceeds the
    largest possible distance to another triangle, so the answer stays exact."""
    P, tris = np.asarray(P, float), np.asarray(tris, float)
    centre = tris.mean(1)
    radius = np.linalg.norm(tris - centre[:, None], axis=2).max(1)
    near = np.zeros((len(P), len(tris)), bool)
    for i in range(0, len(P), 256):
        dc = np.linalg.norm(P[i : i + 256, None] - centre[None], axis=2)
        near[i : i + 256] = dc - radius <= (dc + radius).min(1, keepdims=True) + 1e-9
    every = P
    bestd = np.full(len(P), 1e18)
    bestq = np.zeros((len(P), 3))
    bestn = np.zeros((len(P), 3))
    for k in np.nonzero(near.any(0))[0]:
        a, b, c = tris[k]
        sel = np.nonzero(near[:, k])[0]
        P = every[sel]
        n = np.cross(b - a, c - a)
        ln = np.linalg.norm(n)
        if ln < 1e-14:
            continue
        n = n / ln
        proj = P - np.outer((P - a) @ n, n)
        v0, v1, v2 = b - a, c - a, proj - a
        d00, d01, d11, d20, d21 = v0 @ v0, v0 @ v1, v1 @ v1, v2 @ v0, v2 @ v1
        den = d00 * d11 - d01 * d01
        if abs(den) < 1e-18:
            continue
        v = (d11 * d20 - d01 * d21) / den
        w = (d00 * d21 - d01 * d20) / den
        inside = ((1 - v - w) >= -1e-9) & (v >= -1e-9) & (w >= -1e-9)
        q = proj
        d = np.where(inside, np.linalg.norm(P - q, axis=1), 1e18)
        for aa, bb in ((a, b), (b, c), (c, a)):
            qq, dd = _seg_close(P, aa, bb)
            m = (~inside) & (dd < d)
            q[m] = qq[m]
            d[m] = dd[m]
        m = d < bestd[sel]
        bestd[sel[m]] = d[m]
        bestq[sel[m]] = q[m]
        bestn[sel[m]] = n
    return bestd, bestq, bestn


def _ray_inside(P, tris):
    d = np.array([1.0, 0.37, 0.71])
    d = d / np.linalg.norm(d)
    cnt = np.zeros(len(P), int)
    for a, b, c in tris:
        e1, e2 = b - a, c - a
        pv = np.cross(d, e2)
        det = float(e1 @ pv)
        if abs(det) < 1e-14:
            continue
        tv = P - a
        u = (tv @ pv) / det
        qv = np.cross(tv, e1)
        v = (qv @ d) / det
        t = np.einsum("j,nj->n", e2, qv) / det
        cnt += (u >= 0) & (v >= 0) & (u + v < 1) & (t > 1e-9)
    return (cnt % 2) == 1


def tri_pen_mm(P, tris):
    """Deepest penetration (mm) of points into closed triangle components: ray-parity inside + distance to surface."""
    P = np.asarray(P, float)
    if len(P) == 0 or len(tris) == 0:
        return 0.0
    mp = {}
    parent = list(range(len(tris)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for i, t in enumerate(tris):
        for v in t:
            k = tuple(np.round(v, 4))
            if k in mp:
                ra, rb = find(i), find(mp[k])
                if ra != rb:
                    parent[ra] = rb
            else:
                mp[k] = i
    groups = {}
    for i in range(len(tris)):
        groups.setdefault(find(i), []).append(i)
    best = 0.0
    for idx in groups.values():
        ct = tris[idx]
        lo, hi = ct.reshape(-1, 3).min(0), ct.reshape(-1, 3).max(0)
        m = np.all((P >= lo) & (P <= hi), axis=1)
        if not m.any():
            continue
        inside = _ray_inside(P[m], ct)
        if inside.any():
            d, _, _ = tri_dist(P[m][inside], ct)
            best = max(best, float(d.max() * 1000))
    return best


def fitted_pen_mm(P, obstacles):
    """Deepest penetration (mm) of points into fitted capsule/box obstacles."""
    if len(P) == 0:
        return 0.0
    deepest = 0.0
    for ob in obstacles:
        if ob.get("kind") == "capsule":
            a, b, r = np.asarray(ob["p0"], float), np.asarray(ob["p1"], float), float(ob["radius"])
            ab = b - a
            t = np.clip(((P - a) @ ab) / max(float(ab @ ab), 1e-12), 0, 1)
            d = np.linalg.norm(P - (a + np.outer(t, ab)), axis=1)
            deepest = max(deepest, float(np.max(r - d)) if len(d) else 0.0)
        else:
            c, h = np.asarray(ob["center"], float), np.asarray(ob["half"], float)
            loc = np.abs(P - c)
            inside = np.all(loc <= h, axis=1)
            if inside.any():
                deepest = max(deepest, float(np.max(np.min(h - loc[inside], axis=1))))
    return float(deepest * 1000)


def _tri_components(tris):
    """Connected triangle groups sharing rounded vertex positions."""
    mp = {}
    parent = list(range(len(tris)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for i, t in enumerate(tris):
        for v in t:
            k = tuple(np.round(v, 4))
            if k in mp:
                ra, rb = find(i), find(mp[k])
                if ra != rb:
                    parent[ra] = rb
            else:
                mp[k] = i
    groups = {}
    for i in range(len(tris)):
        groups.setdefault(find(i), []).append(i)
    return [np.array(v) for v in groups.values()]


def _boundary_edges(tris):
    """Segments of edges used once (open cloth edges), plus their fraction of all edges."""
    counts = {}
    seg = {}
    for t in tris:
        ks = [tuple(np.round(v, 4)) for v in t]
        for a, b in ((0, 1), (1, 2), (2, 0)):
            k = tuple(sorted((ks[a], ks[b])))
            counts[k] = counts.get(k, 0) + 1
            seg[k] = (t[a], t[b])
    bnd = [seg[k] for k, c in counts.items() if c == 1]
    return (np.array(bnd, float) if bnd else np.zeros((0, 2, 3))), (len(bnd) / max(len(counts), 1))


def cloth_crossing_mm(P, tris):
    """Deepest penetration (mm) of points into outer clothing triangles.

    Triangles must be wound with outward normals (measure() orients garment
    triangles against the body axis first). Closed components are tested with
    ray-parity inside/outside. Open components (garments have neck/arm/hem
    openings) use the signed distance to the nearest triangle: a point behind
    its outward face counts, whatever way that face points. Points whose
    nearest surface point lies within 15 mm of an open boundary edge are
    excluded as ambiguous."""
    P = np.asarray(P, float)
    if len(P) == 0 or tris is None or len(tris) == 0:
        return 0.0
    _dg_all, _, _ = tri_dist(P, tris)  # global nearest distance: a component only counts where it is (near-)nearest
    best = 0.0
    for idx in _tri_components(tris):
        ct = tris[idx]
        lo = ct.reshape(-1, 3).min(0) - 0.05
        hi = ct.reshape(-1, 3).max(0) + 0.05
        m = np.all((P >= lo) & (P <= hi), axis=1)
        if not m.any():
            continue
        PP = P[m]
        bnd_segs, bnd_frac = _boundary_edges(ct)
        if bnd_frac <= 0.01:
            inside = _ray_inside(PP, ct)
            if inside.any():
                d, _, _ = tri_dist(PP[inside], ct)
                best = max(best, float(d.max() * 1000))
            continue
        d, q, n = tri_dist(PP, ct)
        signed = np.einsum("ij,ij->i", PP - q, n)
        pen = np.where(
            (signed < 0) & (d <= _dg_all[m] + 0.005), -signed, 0.0
        )  # only the nearest surface counts as penetration
        if len(bnd_segs) and (pen > 1e-9).any():
            Q = q[pen > 1e-9]
            bd = np.full(len(Q), 1e18)
            for a, b in bnd_segs:
                _, dd = _seg_close(Q, a, b)
                bd = np.minimum(bd, dd)
            idx_pen = np.where(pen > 1e-9)[0]
            pen[idx_pen[bd < 0.015]] = 0.0
        if len(pen):
            best = max(best, float(pen.max() * 1000))
    return float(best)


def clean(o):
    if isinstance(o, float):
        return round(float(o), 6)
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, np.integer):
        return int(o)
    return o


def dump(path, obj):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as f:
        f.write(json.dumps(clean(obj), sort_keys=True, indent=1) + "\n")
