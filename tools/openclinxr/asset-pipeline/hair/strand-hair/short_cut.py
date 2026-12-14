"""Grow a short haircut on one adult's own head: sideburns, room around the ears, tapered sides and nape.

    mise exec -- python3 short_cut.py <hairbox groom dir> <actor.glb> <cut> <out dir>

The hairbox groom supplies only the head frame and the skull; its short cuts come out as a bowl. `<cut>` is a key of
CUTS. The outline is placed from the actor's eyes and ears. Ship the result with
`ship_strand_hair.py <out dir> <actor.glb> '#colour' --smooth 0 --clearance 0.0004 --frizz <as printed>`.
"""
import json
import pathlib
import struct
import sys

import numpy as np
from scipy.spatial import Delaunay, cKDTree

from ship_strand_hair import HEADER, Glb, closest, head_of

# Lengths in metres. lift: degrees off the skin at the root. sweep: sideways comb of the top front. curl: coil radius.
CUTS = {
    "side-swept": dict(top=0.038, side=0.011, nape=0.006, burn=0.005, lift=34, sweep=1.1, curl=0.0, frizz=0.0012, clump=0.3),
    "crop": dict(top=0.024, side=0.008, nape=0.005, burn=0.004, lift=40, sweep=0.45, curl=0.0, frizz=0.0012, clump=0.35),
    "coils": dict(top=0.016, side=0.009, nape=0.005, burn=0.004, lift=72, sweep=0.0, curl=0.0016, frizz=0.0016, clump=0.3),
}
POINTS, CHILDREN = 10, 40000
LODS = [(CHILDREN, 9, 1.0, 0.6), (14000, 6, 2.8, 2.0), (4500, 4, 8.5, float("inf"))]


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def landmarks(glb, triangles, head_to_model):
    to_groom, eyes = np.linalg.inv(head_to_model), []
    for mesh in glb.json["meshes"]:
        if "eye" in mesh["name"] and "lash" not in mesh["name"] and "brow" not in mesh["name"]:
            for prim in mesh["primitives"]:
                p = glb.accessor(prim["attributes"]["POSITION"])
                eyes.append((np.c_[p, np.ones(len(p))] @ to_groom.T)[:, :3])
    v = triangles.reshape(-1, 3)
    side = np.abs(v[:, 0])
    ear = v[side > side.max() - 0.012]
    return float(np.concatenate(eyes)[:, 1].mean()), ear.min(0), np.minimum(ear.max(0), [1, -0.012, 1])


def outline(eye_y, ear_low, ear_high):
    """Lowest hair by angle from the nose: forehead, temple, sideburn to mid-ear, over the ear, nape."""
    top, low = ear_high[1], ear_low[1]
    return np.array([
        (0, eye_y + 0.071), (14, eye_y + 0.072), (28, eye_y + 0.076), (40, eye_y + 0.068), (50, eye_y + 0.047),
        (58, eye_y + 0.024), (63, top - 0.004), (66, top - 0.026), (79, top - 0.030), (81.5, top + 0.006),
        (94, top + 0.008), (107, top - 0.008), (116, low + 0.022), (128, low + 0.004), (180, low - 0.002)]).T


def scalp(triangles, line, count, rng):
    """Even samples of the outward head skin above the neck, whether each grows hair, and its distance to the edge."""
    a, b, c = triangles.transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    area = np.linalg.norm(normal, axis=1)
    pick = rng.choice(len(a), count, p=area / area.sum())
    r = rng.random((count, 2))
    r[r.sum(1) > 1] = 1 - r[r.sum(1) > 1]
    p = a[pick] + r[:, :1] * (b - a)[pick] + r[:, 1:] * (c - a)[pick]
    n = normal[pick] / area[pick][:, None]
    out = np.einsum("ij,ij->i", n, p / np.linalg.norm(p, axis=1)[:, None]) > 0.2
    p, n = p[out], n[out]
    angle = np.degrees(np.arctan2(np.abs(p[:, 0]), p[:, 2]))
    grows = p[:, 1] > np.interp(angle, *line)
    bare = cKDTree(p[~grows]).query(p)[0]
    return p[grows], n[grows], bare[grows]


def thin(p, spacing, rng):
    """Poisson-disk choice with a spacing per point."""
    tree, free, keep = cKDTree(p), np.ones(len(p), bool), []
    for i in rng.permutation(len(p)):
        if free[i]:
            keep.append(i)
            free[tree.query_ball_point(p[i], spacing[i])] = False
    return np.array(keep)


def flat(p):
    """Azimuthal map around the crown, so neighbours on the head stay neighbours in the plane."""
    d = p / np.linalg.norm(p, axis=1)[:, None]
    u = np.array([0, 0.94, -0.34])
    e = np.array([1.0, 0, 0])
    f = np.cross(u, e)
    r = np.arccos(np.clip(d @ u, -1, 1))
    q = np.c_[d @ e, d @ f]
    return q / np.maximum(np.linalg.norm(q, axis=1), 1e-9)[:, None] * r[:, None]


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=1), 1e-9)[:, None]


def lengths(p, edge, cut, line, ear_top, ear_low):
    up = smoothstep(ear_top + 0.004, ear_top + 0.062, p[:, 1])
    down = smoothstep(ear_top, ear_low, p[:, 1])
    angle = np.degrees(np.arctan2(np.abs(p[:, 0]), p[:, 2]))
    low = np.where(angle < 84, cut["side"] + (cut["burn"] - cut["side"]) * smoothstep(ear_top + 0.012, ear_top - 0.012, p[:, 1]),
                   cut["side"] + (cut["nape"] - cut["side"]) * down)
    soft = 0.4 + 0.6 * smoothstep(0, 0.011, edge)
    # The neck fades out over two fingers.
    soft *= np.where(angle > 108, 0.28 + 0.72 * smoothstep(0.002, 0.044, edge), 1)
    return (low + (cut["top"] - low) * up) * soft


def waves(p, rng, octave):
    """Smooth random field in [-1, 1], one value per point."""
    k = rng.normal(size=(10, 3)) * octave
    return np.sin(p @ k.T + rng.random(10) * 6.28).sum(1) / 4


def grow(roots, normals, length, cut, triangles, rng):
    whorl = np.array([0.010, 0.088, -0.048])
    along = roots - whorl
    front = smoothstep(0.0, 0.075, roots[:, 2]) * smoothstep(0.035, 0.065, roots[:, 1])
    along = unit(along - np.einsum("ij,ij->i", along, normals)[:, None] * normals)
    swirl = np.cross(normals, along) * (0.45 * np.exp(-np.linalg.norm(roots - whorl, axis=1) / 0.03))[:, None]
    comb = along + swirl + cut["sweep"] * front[:, None] * np.array([1.0, 0.1, -0.25])
    turn = np.radians(16 * waves(roots, rng, 70) + rng.normal(0, 6, len(roots)))
    comb = unit(comb - np.einsum("ij,ij->i", comb, normals)[:, None] * normals)
    comb = comb * np.cos(turn)[:, None] + np.cross(normals, comb) * np.sin(turn)[:, None]
    lift = cut["lift"] * (1 + 0.35 * front) * (1 + 0.22 * waves(roots, rng, 110)) + rng.normal(0, 4, len(roots))
    # Short hair at the edges lies flatter.
    lift = np.radians(np.clip(lift, 8, 85)) * (0.45 + 0.55 * smoothstep(0.004, 0.014, length))
    points, p, n = [roots], roots, normals
    phase = rng.random(len(roots)) * 6.28
    for i in range(1, POINTS):
        s = i / (POINTS - 1)
        a = lift * (1 - 0.8 * s)
        comb = unit(comb - np.einsum("ij,ij->i", comb, n)[:, None] * n)
        p = p + (comb * np.cos(a)[:, None] + n * np.sin(a)[:, None]) * (length / (POINTS - 1))[:, None]
        hit, n, signed = closest(p, triangles)
        low = np.minimum(0.0005 + 0.0025 * s, 0.0006 + length * 0.12)
        under = signed < low
        p = np.where(under[:, None], hit + n * low[:, None], p)
        coil = cut["curl"] * s * (np.cos(phase + 9 * s)[:, None] * comb + np.sin(phase + 9 * s)[:, None] * np.cross(n, comb))
        points.append(p + coil)
    return np.stack(points, 1)


def main():
    source, actor, cut_name, out = (pathlib.Path(a) for a in sys.argv[1:5])
    cut, rng = CUTS[str(cut_name)], np.random.default_rng(7)
    if "child" in actor.name:
        raise SystemExit("strand hair is for adults only")
    manifest = json.loads((source / "manifest.json").read_text())
    head_to_model = np.array(manifest["attach"]["head_local_to_glb"], float)
    glb = Glb(actor)
    _, _, triangles = head_of(glb, head_to_model)
    eye_y, ear_low, ear_high = landmarks(glb, triangles, head_to_model)
    line = outline(eye_y, ear_low, ear_high)
    p, n, edge = scalp(triangles, line, 900000, rng)
    few = rng.choice(len(p), 60000, replace=False)
    guide = few[thin(p[few], np.interp(edge[few], [0, 0.004, 0.014], [0.0028, 0.0038, 0.0056]), rng)]
    roots, length = p[guide], lengths(p[guide], edge[guide], cut, line, ear_high[1], ear_low[1])
    points = grow(roots, n[guide], length, cut, triangles, rng)

    tri = Delaunay(flat(roots))
    # Fewer hairs at the very edge, and a slow fade down the neck.
    neck = np.degrees(np.arctan2(np.abs(p[:, 0]), p[:, 2])) > 108
    share = np.where(neck, 0.04 + 0.96 * smoothstep(0, 0.024, edge) ** 1.5, 0.22 + 0.78 * smoothstep(0, 0.010, edge))
    pick = rng.permutation(np.flatnonzero(rng.random(len(p)) < share))
    where = tri.find_simplex(flat(p[pick]))
    corners = tri.simplices[where]
    span = np.max([np.linalg.norm(roots[corners[:, i]] - roots[corners[:, j]], axis=1) for i, j in ((0, 1), (1, 2), (2, 0))], axis=0)
    ok = (where >= 0) & (span < 0.026)
    pick, where, corners = pick[ok][:CHILDREN], where[ok][:CHILDREN], corners[ok][:CHILDREN]
    if len(pick) < CHILDREN:
        raise SystemExit(f"only {len(pick)} strands fit")
    bald = cKDTree(p[pick]).query(p[edge > 0.012])[0].max()
    if bald > 0.007:
        raise SystemExit(f"a bald spot of {bald * 1000:.1f} mm inside the hair")
    t = tri.transform[where]
    w = np.einsum("ijk,ik->ij", t[:, :2], flat(p[pick]) - t[:, 2])
    w = np.clip(np.c_[w, 1 - w.sum(1)], 0, 1)
    w /= w.sum(1, keepdims=True)
    order = np.argsort(-w, axis=1)  # clumping pulls towards the first guide: make it the nearest
    w, corners = np.take_along_axis(w, order, 1), np.take_along_axis(corners, order, 1)

    old = (source / "hair.cxrhair").read_bytes()
    g, per, kids, lods = struct.unpack("<4I", old[8:24])
    skull = old[HEADER + g * per * 16 + kids * 24 + lods * 24:]
    children = np.zeros(CHILDREN, [("g", "<u2", 4), ("w", "<f4", 2), ("seed", "<u4"), ("len", "<f4")])
    children["g"][:, :3], children["w"] = corners, w[:, :2] * 0.999999
    children["seed"] = rng.integers(0, 2**32, CHILDREN, dtype=np.uint32)
    children["len"] = 0.72 + 0.28 * rng.random(CHILDREN) ** 0.6
    rows = np.zeros((len(roots), POINTS, 4), "<f4")
    rows[:, :, :3] = points
    rows[:, :, 3] = np.linspace(0, 1, POINTS)
    q = points.reshape(-1, 3)
    data = b"CXRH" + struct.pack("<5I", 1, len(roots), POINTS, CHILDREN, len(LODS))
    data += struct.pack("<4f", 0.00019, 0.3, cut["clump"], cut["frizz"]) + struct.pack("<6f", *(q.min(0) - 0.003), *(q.max(0) + 0.003))
    data += rows.tobytes() + children.tobytes()
    data += b"".join(struct.pack("<3I3f", 0, k, seg, wide, far, 1.0) for k, seg, wide, far in LODS)  # 1.0: not simulated
    # A hairline of -2 tells the renderer to shade the scalp from the roots themselves.
    # The skull ellipsoid bulges past the real head at the sides, where it would shade hair this short as if inside it.
    radii = [0.92 * v for v in struct.unpack("<3f", skull[16:28])]
    data += skull[:16] + struct.pack("<3f", *radii) + struct.pack("<16f", *[-2.0] * 16) + skull[92:]
    out.mkdir(parents=True, exist_ok=True)
    (out / "hair.cxrhair").write_bytes(data)
    manifest["request"]["description"] = f"short_cut.py {cut_name}, grown on the actor's own head"
    (out / "manifest.json").write_text(json.dumps(manifest))
    print(json.dumps({"guides": len(roots), "bytes": len(data), "frizz": cut["frizz"], "eye": round(eye_y, 4), "earTop": round(float(ear_high[1]), 4)}))


if __name__ == "__main__":
    main()
