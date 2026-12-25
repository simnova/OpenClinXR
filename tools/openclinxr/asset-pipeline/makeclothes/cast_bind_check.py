"""Bones and body under every garment of a shipped humanoid GLB.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/cast_bind_check.py [--json OUT] GLB..

(a) skin: every garment is skinned to the body's skin (same joint list, names, inverse binds); the joints are MPFB's
    default rig; each inverse bind is the inverse of its joint's rest world matrix (a stage that moves a joint without
    its inverse bind, as the 2026-09-03 chest stage did, fails here).
(b) body: the body carries this actor's targets (its hm08 vertices, recovered through the shared UV layout, differ
    from MPFB's default base and from every other actor's), and each library garment sits nearest to its MakeClothes
    fit on this body, not on another actor's. A garment with no UV layout has no MakeClothes binding to resolve and
    fails (a cover shell).
(c) bind: garment and body rest-pose bind agree, so a posed frame (arms down 45 deg, hips and knees flexed 60 deg)
    keeps the garment-to-body clearance it has at rest near the shoulders, hips and knees.
(d) weights: every garment vertex has weight, only on joints of the skin, and no weight on a bone farther from it
    than that bone's own body vertices reach (plus FAR_M).
(e) spikes: no garment vertex sits far off the body beyond its own limb segment's drape (segment p95 distance
    to the body surface): a vertex past p95 + 25 mm and past 3x p95 is torn/spiked cloth the fit step must
    refuse (G2: one sweater cuff vertex lifted 43 mm off the wrist tore the sleeve while (a)-(d) passed).

DR1 (operator loosening, 12-25): on a DRAPED garment (mesh extras carry a
"drape" record from drape_garment.py) the (c) SHOULDER band and the (e)
distance-from-body band are reported, not refused -- both were set for
fitted clothes, and a draped gown's shoulder cloth legitimately clears
the posed arm differently at rest. Skin showing ((c) hip/knee bands),
wrong bones and unweighted vertices ((d)), skin/body identity ((a)/(b))
still refuse, on draped and fitted garments alike. Every other garment
keeps the original limits.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys

import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(__file__))
from glb_index_io import decode, read_glb  # noqa: E402

MPFB = os.path.expanduser("~/Library/Application Support/Blender/5.3/extensions/user_default/mpfb/data")
LIB = os.environ.get("OPENCLINXR_MHCLO_DIR", "/Volumes/files/src/openclinxr/.openclinxr-local/provider-cache/garments/sources")
LIBRARY = {
    "scrub_pants": "makehuman-community-scrub-pants/Scrub_Pants",
    "scrub_shirt": "makehuman-community-scrub-shirt/Scrub_Shirt",
    "toigo_t_shirt": "makehuman-shirts01/toigo_basic_tucked_t-shirt/toigo_basic_tucked_t-shirt",
    # F3b-3: every remaining choice-list garment resolves to its OWN .mhclo.
    # Keys are mesh-name substrings (library_of, first match wins): the
    # trousers_1/2 and lab_coat_female keys precede their shorter prefixes.
    "crude_t_shirt": "makehuman-shirts01/elvs_crude_t-shirt_male/elvs_crude_t-shirt_male",
    "male_polo": "makehuman-shirts01/namuhekam_male_polo_shirt/namuhekam_male_polo_shirt",
    "fisherman_sweater": "makehuman-shirts01/toigo_fisherman_sweater/toigo_fisherman_sweater",
    "cargo_pants": "makehuman-pants01/cortu_cargo_pants/cargo_pants",
    "wool_pants": "makehuman-pants01/toigo_wool_pants/toigo_wool_pants",
    "tight_jeans": "makehuman-pants02/clothes/punkduck_female_tight_jeans/punkduck_female_tight_jeans",
    "classic_jeans": "makehuman-pants02/clothes/punkduck_male_classic_jeans/punkduck_male_classic_jeans",
    "bootcut": "makehuman-pants02/clothes/elvs_jeans_bootcut/elvs_jeans_bootcut",
    "straight_leg": "makehuman-pants02/clothes/elvs_jeans_straight_leg/elvs_jeans_straight_leg",
    "male_trousers_1": "makehuman-pants02/clothes/mindfront_male_trousers_1/mindfront_male_trousers_1",
    "male_trousers_2": "makehuman-pants02/clothes/mindfront_male_trousers_2/mindfront_male_trousers_2",
    "male_trouser": "makehuman-pants02/clothes/elvs_male_trouser/elvs_male_trouser",
    "lab_coat_female": "makehuman-community-crude-labcoat-female/crudelabcoatopen",
    "lab_coat": "makehuman-community-crude-labcoat-male/male_crude_labcoatop",
    "toigo_mj_cloth_shoes": "makehuman-shoes01/toigo_mj_cloth_shoes/toigo_mj_cloth_shoes",
    "culturalibre_male_boots": "makehuman-shoes01/culturalibre_male_boots/culturalibre_male_boots",
    "toigo_flats": "makehuman-shoes01/toigo_flats/toigo_flats",
    "gown": "makehuman-community-crude-gown/crudegown",
}
SKIP = ("hair", "eye", "teeth", "tongue", "brow", "lash", "_body", "declared")
IBM_TOL = 1e-3  # m; float32 round-trip of a 4x4 is ~1e-6
OWN_BODY_MM = 0.5  # an actor whose hm08 vertices sit within this of another body's carries no targets of its own
POSE_MED_MM, POSE_P95_MM = 3.0, 10.0  # clearance change at a joint, rest to posed
FAR_M = 0.03
PROXY_MARGIN_MM = 1.0  # a library fit on another body must beat this body's by this much to count
SKIRTS = ("gown", "lab_coat")  # hang from the hips: a bent knee leaves them, which is not a bind error
NEAR_K = 64  # body vertices around a garment vertex whose bones count as near
TIGHT_M = 0.015  # (c) judges only garment vertices that lie on the body at rest; a hanging hem moves freely
SPIKE_MIN_VERTS = 24  # (e) a segment needs this many vertices before its p95 means anything
SPIKE_EXCESS_M = 0.025  # (e) past the segment p95 by this much...
SPIKE_RATIO = 3.0  # (e) ...and past this multiple of it, a vertex is a spike, not drape
LIMB_SEGMENTS = ((r"upperarm", "upperarm"), (r"lowerarm|wrist|metacarpal|finger|thumb|hand", "forearm"),
                 (r"upperleg", "thigh"), (r"lowerleg|foot|toe", "shin"))


def segment_of_joint(name):
    """Limb segment of a joint name (garment_refit.segment_weights labelling): torso unless a limb pattern hits."""
    low = name.lower()
    for pat, kind in LIMB_SEGMENTS:
        if re.search(pat, low):
            return kind + ("L" if name.endswith("L") else "R" if name.endswith("R") else "")
    return "torso"


def spike_segments(dist_m, segments):
    """(e) per-segment distance outliers: [{segment, maxMm, p95Mm, verts}] past both spike bounds.

    Both bounds, measured on shipped cast garments: a tucked shirt's bust apex reaches 2.8x its torso
    p95 (44.1 vs 15.8 mm) as real drape, while the G2 torn cuff sat at 4.0x p95 and 36 mm past it
    (48.5 vs 12.0 mm). A segment under SPIKE_MIN_VERTS vertices never fails on a percentile of a handful.
    """
    out = []
    dist_mm = np.asarray(dist_m, float) * 1000
    segments = np.asarray(segments)
    for seg in sorted(set(segments.tolist())):
        d = dist_mm[segments == seg]
        if len(d) < SPIKE_MIN_VERTS:
            continue
        p95, mx = float(np.percentile(d, 95)), float(d.max())
        if mx > p95 + SPIKE_EXCESS_M * 1000 and mx > SPIKE_RATIO * max(p95, 1e-9):
            out.append({"segment": seg, "maxMm": round(mx, 1), "p95Mm": round(p95, 1),
                        "verts": int((d > p95 + SPIKE_EXCESS_M * 1000).sum())})
    return out


def node_world(doc):
    parent = {c: i for i, n in enumerate(doc["nodes"]) for c in n.get("children", [])}
    local = []
    for n in doc["nodes"]:
        if "matrix" in n:
            local.append(np.array(n["matrix"], float).reshape(4, 4).T)
            continue
        t = np.array(n.get("translation", [0, 0, 0]), float)
        x, y, z, w = n.get("rotation", [0, 0, 0, 1])
        s = np.array(n.get("scale", [1, 1, 1]), float)
        r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                      [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                      [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
        m = np.eye(4)
        m[:3, :3] = r * s
        m[:3, 3] = t
        local.append(m)
    out = {}

    def world(i):
        if i not in out:
            out[i] = local[i] if i not in parent else world(parent[i]) @ local[i]
        return out[i]

    return [world(i) for i in range(len(doc["nodes"]))], local, parent


def mesh_data(doc, blob, mesh, uv=False):
    v, f, j, w, t = [], [], [], [], []
    at = 0
    for p in mesh["primitives"]:
        a = p["attributes"]
        q = decode(doc, blob, a["POSITION"]).astype(float)
        v.append(q)
        f.append(decode(doc, blob, p["indices"]).reshape(-1, 3).astype(int) + at)
        at += len(q)
        j.append(decode(doc, blob, a["JOINTS_0"]).astype(int) if "JOINTS_0" in a else np.zeros((len(q), 4), int))
        w.append(decode(doc, blob, a["WEIGHTS_0"]).astype(float) if "WEIGHTS_0" in a else np.zeros((len(q), 4)))
        t.append(decode(doc, blob, a["TEXCOORD_0"]).astype(float) if uv and "TEXCOORD_0" in a else np.full((len(q), 2), np.nan))
    return np.concatenate(v), np.concatenate(f), np.concatenate(j), np.concatenate(w), np.concatenate(t)


def closest_dist(p, tri_pts, k=24):
    """unsigned distance from each point to the triangle soup (exact over the k nearest triangle centroids)."""
    _, idx = cKDTree(tri_pts.mean(1)).query(p, k)
    a, b, c = (tri_pts[idx][:, :, i] for i in range(3))
    x = p[:, None]
    ab, ac, ap = b - a, c - a, x - a
    d1, d2 = (ab * ap).sum(2), (ac * ap).sum(2)
    bp, cp = x - b, x - c
    d3, d4 = (ab * bp).sum(2), (ac * bp).sum(2)
    d5, d6 = (ab * cp).sum(2), (ac * cp).sum(2)
    va, vb, vc = d3 * d6 - d5 * d4, d5 * d2 - d1 * d6, d1 * d4 - d3 * d2
    den = np.where(np.abs(va + vb + vc) < 1e-18, 1e-18, va + vb + vc)
    v, w = vb / den, vc / den
    q = a + v[..., None] * ab + w[..., None] * ac
    inside = (va >= 0) & (vb >= 0) & (vc >= 0)
    best = np.where(inside, ((x - q) ** 2).sum(2), np.inf)
    for o, e in ((a, ab), (a, ac), (b, c - b)):
        t = np.clip(((x - o) * e).sum(2) / np.maximum((e * e).sum(2), 1e-18), 0, 1)
        best = np.minimum(best, ((x - (o + t[..., None] * e)) ** 2).sum(2))
    return np.sqrt(best.min(1))


def skin_matrices(rest_world, ibm, local, parent, joints, rotations):
    """posed skin matrices: rotations {joint node: 3x3 local delta}."""
    world = {}

    def w(i):
        if i in world:
            return world[i]
        m = local[i].copy()
        if i in rotations:
            m[:3, :3] = m[:3, :3] @ rotations[i]
        world[i] = (w(parent[i]) if i in parent else np.eye(4)) @ m
        return world[i]

    return np.array([w(j) @ ibm[k] for k, j in enumerate(joints)])


def lbs(v, j, w, mats):
    w = w / np.maximum(w.sum(1, keepdims=True), 1e-12)
    m = np.einsum("ij,ijkl->ikl", w, mats[j])
    return np.einsum("ikl,il->ik", m, np.c_[v, np.ones(len(v))])[:, :3]


def rot(axis, deg):
    a = np.radians(deg)
    x, y, z = np.array(axis, float) / np.linalg.norm(axis)
    c, s = np.cos(a), np.sin(a)
    return np.array([[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
                     [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
                     [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]])


def read_obj(path):
    v, vt, f, ft, grp, g = [], [], [], [], [], ""
    for line in open(path, errors="ignore"):
        s = line.split()
        if not s:
            continue
        if s[0] == "v":
            v.append([float(x) for x in s[1:4]])
        elif s[0] == "vt":
            vt.append([float(x) for x in s[1:3]])
        elif s[0] == "g":
            g = s[1] if len(s) > 1 else ""
        elif s[0] == "f":
            q = [c.split("/") for c in s[1:]]
            f.append([int(c[0]) - 1 for c in q])
            ft.append([int(c[1]) - 1 if len(c) > 1 and c[1] else -1 for c in q])
            grp.append(g)
    return np.array(v), np.array(vt), f, ft, grp


def uv_bary(uv, tuv, k=24):
    a, b, c = tuv[:, 0], tuv[:, 1], tuv[:, 2]
    _, idx = cKDTree(tuv.mean(1)).query(uv, k)
    best, bw, score = np.full(len(uv), -1), np.zeros((len(uv), 3)), np.full(len(uv), -np.inf)
    for col in range(k):
        i = idx[:, col]
        v0, v1, v2 = b[i] - a[i], c[i] - a[i], uv - a[i]
        d = v0[:, 0] * v1[:, 1] - v0[:, 1] * v1[:, 0]
        d = np.where(np.abs(d) < 1e-14, 1e-14, d)
        u = (v2[:, 0] * v1[:, 1] - v2[:, 1] * v1[:, 0]) / d
        ww = (v0[:, 0] * v2[:, 1] - v0[:, 1] * v2[:, 0]) / d
        bb = np.c_[1 - u - ww, u, ww]
        m = bb.min(1)
        up = m > score
        score[up], best[up], bw[up] = m[up], i[up], bb[up]
    return best, bw, score


BASE = None


def base_obj():
    global BASE
    if BASE is None:
        BASE = read_obj(os.path.join(MPFB, "3dobjs/base.obj"))
    return BASE


def hm08_of(bv, bf, buv):
    """this body's hm08 vertex positions (NaN where the UV layout has no body vertex), via the shared UV layout."""
    v, vt, f, ft, grp = base_obj()
    ok = ~np.isnan(buv[bf]).any((1, 2))
    tri = bf[ok]
    pairs = {}
    for i, g in enumerate(grp):
        if g == "body":
            for a, t in zip(f[i], ft[i]):
                pairs.setdefault(a, t)
    idx = np.array(sorted(pairs))
    uv = vt[[pairs[i] for i in idx]].copy()
    uv[:, 1] = 1 - uv[:, 1]
    t, w, score = uv_bary(uv, buv[tri])
    out = np.full((len(v), 3), np.nan)
    good = score > -1e-3
    out[idx[good]] = np.einsum("ij,ijk->ik", w[good], bv[tri[t[good]]])
    return out, good.mean()


def mhclo(path):
    rows, scale, mode = [], {}, None
    for line in open(path, errors="ignore"):
        s = line.split()
        if not s or s[0].startswith("#"):
            continue
        if s[0] in ("x_scale", "y_scale", "z_scale"):
            scale[s[0][0]] = (int(s[1]), int(s[2]), float(s[3]))
        elif s[0] == "verts":
            mode = "v"
        elif s[0] == "delete_verts":
            mode = "d"
        elif mode == "v" and s[0].lstrip("-").isdigit():
            rows.append([float(x) for x in s] if len(s) > 1 else [float(s[0])] * 3 + [1, 0, 0, 0, 0, 0])
    return np.array(rows), scale


def library_fit(hm, path):
    """MakeClothes fit of a .mhclo on a recovered hm08 body (helpers filled from their nearest body vertices)."""
    v = base_obj()[0]
    rows, sc = mhclo(path)
    ok = ~np.isnan(hm[:, 0])
    q = hm.copy()
    miss = np.flatnonzero(~ok)
    dd, ii = cKDTree(v[ok]).query(v[miss], 8)
    wt = 1 / (dd + 1e-3)
    q[miss] = v[miss] / 10 + np.einsum("ij,ijk->ik", wt / wt.sum(1, keepdims=True), (hm[ok] - v[ok] / 10)[ii])
    s = []
    for k, a in enumerate("xyz"):
        i, j, den = sc.get(a, (0, 1, None))
        s.append(abs(q[i, k] - q[j, k]) / den if den else 0.1)
    i = rows[:, :3].astype(int)
    return np.einsum("ij,ijk->ik", rows[:, 3:6], q[i]) + rows[:, 6:9] * np.array(s)


def obj_of(mhclo_path):
    for line in open(mhclo_path, errors="ignore"):
        if line.startswith("obj_file"):
            return os.path.join(os.path.dirname(mhclo_path), line.split(None, 1)[1].strip())
    return mhclo_path[:-6] + ".obj"


def library_of(name):
    return next((k for k in LIBRARY if k in name), None)


def matched_residual(gv, guv, fitted, objpath):
    """median distance (mm) from each garment vertex to its own library vertex (matched by UV) fitted on a body."""
    lv, vt, f, ft, _ = read_obj(objpath)
    pr = np.unique([(a, t) for x, y in zip(f, ft) for a, t in zip(x, y) if t >= 0], axis=0)
    uv = vt[pr[:, 1]].copy()
    uv[:, 1] = 1 - uv[:, 1]
    tree = cKDTree(uv % 1.0000001)
    res = []
    for i, c in enumerate(tree.query_ball_point(guv % 1.0000001, 2e-4)):
        if c:
            res.append(np.linalg.norm(fitted[pr[c, 0]] - gv[i], axis=1).min())
    return (float(np.median(res)) * 1000 if res else float("nan")), len(res) / max(len(gv), 1)


def check(path, rig_names):
    doc, blob = read_glb(path)
    world, local, parent = node_world(doc)
    skinned = [(i, n) for i, n in enumerate(doc["nodes"]) if "mesh" in n]
    body_node = next(i for i, n in skinned if doc["meshes"][n["mesh"]]["name"].endswith("_body"))
    body_skin = doc["nodes"][body_node].get("skin")
    skin = doc["skins"][body_skin]
    joints = skin["joints"]
    names = [doc["nodes"][j].get("name", "") for j in joints]
    ibm = decode(doc, blob, skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
    row = {"glb": os.path.basename(path), "joints": len(joints), "garments": {}}

    # (a)
    a = []
    for i, n in skinned:
        mesh = doc["meshes"][n["mesh"]]["name"]
        if n.get("skin") is None:
            if not mesh.startswith("openclinxr_declared"):
                a.append(f"{mesh}: unskinned")
            continue
        s = doc["skins"][n["skin"]]
        if n["skin"] != body_skin and (s["joints"] != joints or not np.allclose(
                decode(doc, blob, s["inverseBindMatrices"]).astype(float), ibm.transpose(0, 2, 1).reshape(len(joints), -1), atol=1e-6)):
            a.append(f"{mesh}: other skin")
        if not np.allclose(world[i], world[body_node], atol=1e-6):
            a.append(f"{mesh}: node transform differs from body")
    missing = sorted(set(rig_names) - set(names))
    extra = sorted(set(names) - set(rig_names))
    # Blender's glTF exporter appends `neutral_bone` for vertices it found unbound; it is harmless while nothing uses it
    used = set()
    for i, n in skinned:
        if n.get("skin") is None:
            continue
        for p in doc["meshes"][n["mesh"]]["primitives"]:
            if "JOINTS_0" in p["attributes"]:
                jj = decode(doc, blob, p["attributes"]["JOINTS_0"]).astype(int)
                ww = decode(doc, blob, p["attributes"]["WEIGHTS_0"]).astype(float)
                used |= set(np.unique(jj[ww > 0]).tolist())
    unused_exporter = [x for x in extra if x == "neutral_bone" and names.index(x) not in used]
    extra = [x for x in extra if x not in unused_exporter]
    if extra:
        a.append(f"joints outside MPFB's default rig {extra[:5]}")
    err = np.array([np.abs(ibm[k] @ world[j] - np.eye(4))[:3].max() for k, j in enumerate(joints)])
    bad = [names[k] for k in np.flatnonzero(err > IBM_TOL)]
    if bad:
        a.append(f"inverse bind != rest joint ({len(bad)}: {bad[:4]}, max {err.max()*1000:.1f} mm)")
    row["a"] = {"ok": not a, "why": a, "rigJointsDropped": len(missing), "unusedExporterJoints": unused_exporter, "ibmMaxErrMm": round(float(err.max()) * 1000, 4)}

    bv, bf, bj, bw, buv = mesh_data(doc, blob, doc["meshes"][doc["nodes"][body_node]["mesh"]], uv=True)
    hm, frac = hm08_of(bv, bf, buv)
    row["bodyVerts"] = len(bv)
    row["hm08Recovered"] = round(float(frac), 4)
    row["hm08Sha"] = hashlib.sha256(np.nan_to_num(np.round(hm * 1000)).astype(np.int32).tobytes()).hexdigest()[:12]
    row["_hm"] = hm
    row["_tri"] = bv[bf]

    # (c) pose: arms down, hips and knees flexed
    jn = {nm: joints[k] for k, nm in enumerate(names)}
    rots = {}
    for side, sgn in (("L", 1), ("R", -1)):
        if f"upperarm01.{side}" in jn:
            rots[jn[f"upperarm01.{side}"]] = rot([0, 0, 1], -45 * sgn)
        for nm in (f"upperleg01.{side}", f"lowerleg01.{side}"):
            if nm in jn:
                rots[jn[nm]] = rot([1, 0, 0], 60 if "upper" in nm else -60)
    rest = np.array([world[j] @ ibm[k] for k, j in enumerate(joints)])
    posed = skin_matrices(None, ibm, local, parent, joints, rots)
    body_rest_tri = lbs(bv, bj, bw, rest)[bf]
    body_pose_tri = lbs(bv, bj, bw, posed)[bf]
    heads = {nm: world[jn[nm]][:3, 3] for nm in jn}
    regions = {r: [heads[n] for n in (f"{p}.L", f"{p}.R") if n in heads] for r, p in
               (("shoulder", "upperarm01"), ("hip", "upperleg01"), ("knee", "lowerleg01"))}

    # (d) per-bone reach of the body's own vertices
    children = {}
    for k, j in enumerate(joints):
        p = parent.get(j)
        children.setdefault(p, []).append(j)

    def seg(k):
        j = joints[k]
        h = world[j][:3, 3]
        ch = [world[c][:3, 3] for c in children.get(j, []) if c in joints]
        return h, (np.mean(ch, 0) if ch else h)

    segs = [seg(k) for k in range(len(joints))]

    def seg_dist(p, k):
        h, t = segs[k]
        e = t - h
        u = np.clip(((p - h) @ e) / max(e @ e, 1e-12), 0, 1)
        return np.linalg.norm(p - (h + u[:, None] * e), axis=1)

    # welded body: glTF splits a vertex at every UV/normal seam; count each location once
    _, weld_first, weld_id = np.unique(np.round(bv, 6), axis=0, return_index=True, return_inverse=True)
    weld_id = weld_id.ravel()
    body_carry = np.zeros((len(weld_first), len(joints)), bool)
    for slot in range(4):
        live = (bw[:, slot] / np.maximum(bw.sum(1), 1e-12)) > 0.01
        body_carry[weld_id[live], bj[live, slot]] = True
    body_tree = cKDTree(bv[weld_first])
    reach = np.zeros(len(joints))
    bwn = bw / np.maximum(bw.sum(1, keepdims=True), 1e-12)
    for k in range(len(joints)):
        m = ((bj == k) & (bwn > 0.1)).any(1)
        if m.any():
            reach[k] = np.percentile(seg_dist(bv[m], k), 99)

    for i, n in skinned:
        mesh = doc["meshes"][n["mesh"]]["name"]
        if any(s in mesh.lower() for s in SKIP) or n.get("skin") is None:
            continue
        gv, gf, gj, gw, guv = mesh_data(doc, blob, doc["meshes"][n["mesh"]], uv=True)
        g = {"verts": len(gv)}
        # (d)
        d = []
        wsum = gw.sum(1)
        if (wsum <= 1e-6).any():
            d.append(f"{int((wsum <= 1e-6).sum())} unweighted")
        if (gj[gw > 0] >= len(joints)).any():
            d.append("joint index outside skin")
        gwn = gw / np.maximum(wsum[:, None], 1e-12)
        # a bone is near when the body vertices around this garment vertex carry it
        _, nb = body_tree.query(gv, NEAR_K)
        carried = body_carry[nb].any(1)
        far = np.zeros(len(gv), bool)
        which = {}
        for slot in range(4):
            on = (gwn[:, slot] > 0.05) & (gj[:, slot] < len(joints))
            idx = np.flatnonzero(on)
            hit = idx[~carried[idx, gj[idx, slot]]]
            far[hit] = True
            for k in gj[hit, slot]:
                which[names[k]] = which.get(names[k], 0) + 1
        if far.any():
            top = sorted(which.items(), key=lambda x: -x[1])[:4]
            d.append(f"{int(far.sum())} verts weighted to a bone no nearby body vertex carries: " + ", ".join(f"{n} {c}" for n, c in top))
        g["d"] = {"ok": not d, "why": d}
        # (e) spikes: bind-pose distance to the body surface, per dominant-joint segment
        dom = gj[np.arange(len(gv)), gwn.argmax(1)]
        segs_e = np.array([segment_of_joint(names[j]) if j < len(names) else "torso" for j in dom])
        spikes = spike_segments(closest_dist(gv, body_rest_tri), segs_e)
        _draped = isinstance(doc["meshes"][n["mesh"]].get("extras"), dict) and "drape" in doc["meshes"][n["mesh"]]["extras"]
        g["e"] = {"ok": True if _draped else not spikes,
                  "reportOnly": bool(_draped),
                  "why": [f"{s['segment']}: vertex {s['maxMm']} mm off the body vs segment p95 "
                          f"{s['p95Mm']} mm ({s['verts']} verts past p95 + {SPIKE_EXCESS_M * 1000:.0f} mm) — "
                          "torn/spiked cloth from the fit step" for s in spikes],
                  "spikes": spikes}
        # (c)
        c = []
        c_report = []
        rest_g = lbs(gv, gj, gw, rest)
        drift = np.abs(rest_g - gv).max()
        if drift > 1e-4:
            c.append(f"rest skinning moves the garment {drift*1000:.1f} mm")
        pose_g = lbs(gv, gj, gw, posed)
        cm = {}
        for r, hs in regions.items():
            if r == "knee" and any(k in mesh for k in SKIRTS):
                continue
            m = np.zeros(len(gv), bool)
            for h in hs:
                m |= np.linalg.norm(gv - h, axis=1) < 0.10
            if m.any():
                rest_c = closest_dist(rest_g[m], body_rest_tri)
                m[np.flatnonzero(m)[rest_c > TIGHT_M]] = False
            if m.sum() < 20:
                continue
            ch = np.abs(closest_dist(pose_g[m], body_pose_tri) - closest_dist(rest_g[m], body_rest_tri)) * 1000
            med, p95 = float(np.median(ch)), float(np.percentile(ch, 95))
            cm[r] = [round(med, 1), round(p95, 1)]
            if med > POSE_MED_MM or p95 > POSE_P95_MM:
                if r == "shoulder" and _draped:
                    # DR1 operator loosening: shoulder band report-only on a
                    # draped garment (set for fitted clothes); hip/knee
                    # (skin-showing) bands still refuse below.
                    c_report.append(f"{r} clearance moves {med:.1f}/{p95:.1f} mm (med/p95) when posed (draped garment: reported, not refused)")
                else:
                    c.append(f"{r} clearance moves {med:.1f}/{p95:.1f} mm (med/p95) when posed")
        g["c"] = {"ok": not c, "why": c, "reportOnly": c_report, "changeMm": cm}
        # (b) proxy
        lib = library_of(mesh)
        g["library"] = lib
        g["uv"] = bool(np.isfinite(guv).all())
        g["_v"], g["_uv"] = gv, guv
        row["garments"][mesh] = g
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("glb", nargs="+")
    ap.add_argument("--json")
    a = ap.parse_args()
    rig = json.load(open(os.path.join(MPFB, "rigs/standard/rig.default.json")))
    rig_names = list(rig.keys()) if isinstance(rig, dict) else []
    rows = [check(p, rig_names) for p in a.glb]
    default = base_obj()[0] / 10
    # (b) body: own targets, distinct from default and from every other actor
    for r in rows:
        b = []
        hm = r["_hm"]
        ok = ~np.isnan(hm[:, 0])
        if r["hm08Recovered"] < 0.9:
            b.append(f"only {r['hm08Recovered']:.0%} of hm08 recovered through UVs")
        dd = hm[ok] - default[ok]
        r["vsDefaultMm"] = round(float(np.median(np.linalg.norm(dd - np.median(dd, 0), axis=1))) * 1000, 1)
        if r["vsDefaultMm"] < OWN_BODY_MM:
            b.append("body is MPFB's default base")
        near_other = []
        for o in rows:
            if o is r:
                continue
            both = ok & ~np.isnan(o["_hm"][:, 0])
            dist = float(np.median(np.linalg.norm(hm[both] - o["_hm"][both], axis=1))) * 1000
            r.setdefault("_dist", {})[o["glb"]] = dist
            if dist < OWN_BODY_MM:
                near_other.append(o["glb"])
        if near_other:
            r["sameBodyAs"] = near_other
        for mesh, g in r["garments"].items():
            gb = []
            path = os.path.join(LIB, LIBRARY[g["library"]]) if g["library"] else None
            if mesh.startswith("openclinxr_real_garment") or mesh.startswith("openclinxr_fitted"):
                # first-party geometry has no MakeClothes file: it must sit on this body, not on another actor's
                own = float(np.median(closest_dist(g["_v"], r["_tri"]))) * 1000
                others = {o["glb"]: float(np.median(closest_dist(g["_v"], o["_tri"]))) * 1000 for o in rows
                          if o is not r and o["glb"] not in r.get("sameBodyAs", [])}
                best = min(others.items(), key=lambda x: x[1]) if others else (None, np.inf)
                g["proxy"] = {"ownMm": round(own, 1), "firstParty": True, "bestOther": best[0], "bestOtherMm": round(best[1], 1)}
                if best[1] < own - PROXY_MARGIN_MM:
                    gb.append(f"first-party garment sits nearer {best[0]} ({best[1]:.1f} mm) than its own body ({own:.1f} mm)")
            elif not g["uv"]:
                gb.append("no UV layout: cover shell, no MakeClothes binding")
            elif path and os.path.exists(path + ".mhclo"):
                own, cover = matched_residual(g["_v"], g["_uv"], library_fit(hm, path + ".mhclo"), obj_of(path + ".mhclo"))
                others = {}
                for o in rows:
                    if o is not r and o["hm08Recovered"] >= 0.9 and o["glb"] not in r.get("sameBodyAs", []):
                        others[o["glb"]] = matched_residual(g["_v"], g["_uv"], library_fit(o["_hm"], path + ".mhclo"), obj_of(path + ".mhclo"))[0]
                best = min(others.items(), key=lambda x: x[1]) if others else (None, np.inf)
                g["proxy"] = {"ownMm": round(own, 1), "matched": round(cover, 3), "bestOther": best[0], "bestOtherMm": round(best[1], 1)}
                if cover < 0.5:
                    gb.append(f"only {cover:.0%} of vertices resolve to the library garment")
                if best[1] < own - PROXY_MARGIN_MM:
                    gb.append(f"nearer the fit on {best[0]} ({best[1]:.1f} mm) than on its own body ({own:.1f} mm)")
            else:
                gb.append("no library .mhclo resolves for this garment")
            g["b"] = {"ok": not (b or gb), "why": b + gb}
    out = []
    for r in rows:
        r.pop("_hm")
        r.pop("_tri")
        for g in r["garments"].values():
            g.pop("_v")
            g.pop("_uv")
        out.append(r)
        gs = r["garments"]
        flag = lambda k: "ok" if all(g[k]["ok"] for g in gs.values()) else "FAIL"
        print(f"{r['glb']:42s} a={'ok' if r['a']['ok'] else 'FAIL'} b={flag('b')} c={flag('c')} d={flag('d')} e={flag('e')} "
              f"body={r['bodyVerts']} hm08={r['hm08Recovered']:.3f} sha={r['hm08Sha']} vsDefault={r['vsDefaultMm']}mm"
              + (f" sameBodyAs={','.join(r['sameBodyAs'])}" if r.get("sameBodyAs") else ""))
        for w in r["a"]["why"]:
            print("    a:", w)
        for mesh, g in gs.items():
            p = g.get("proxy", {})
            print(f"    {mesh[:58]:58s} lib={g['library']} own={p.get('ownMm')} other={p.get('bestOther')}:{p.get('bestOtherMm')} pose={g['c']['changeMm']}")
            for k in "bcde":
                for w in g[k]["why"]:
                    print(f"      {k}: {w}")
            for w in g["c"].get("reportOnly", []):
                print(f"      c-report: {w}")
    if a.json:
        json.dump(out, open(a.json, "w"), indent=1)


if __name__ == "__main__":
    main()
