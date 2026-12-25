"""Hospital gown from two library garments worn together in one cloth (J1-2/K1-1).

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py \\
      --glb IN_BAKE.glb --out OUT.glb [--top-mhclo FILE.mhclo] [--skirt-mhclo FILE.mhclo]

The hand-built cage (bake_mpfb_gown_inspect.py, F3c) read as cardboard: a
flat yoke off the shoulders, a step at each sleeve. The orchestrator's
first shape -- one joined mesh (fitted library top + crudegown skirt) --
was tried four ways on F41 (hem-loop join, hem-following join, and
below-chest / waist / hip plane joins): the hem joins pass bind (e) only
marginally and leave a sawtooth band at the waist; the plane joins leave
a clean seam but fail bind check (e) on the crudegown front-panel drape
verts (52 mm off the body vs a tight top's 13 mm torso p95). Per the
brief's fallback this builder therefore ships TWO garments in the same
cloth, and says so: the fitted library top (default elvs men's T-shirt;
--top-mhclo Scrub_Shirt also passes) worn over the crudegown skirt cut at
the knee, its top extending one overlap above the top's hem so the hem
stays covered in motion. One light-blue material on both meshes.

K1-1 drape (orchestrator grade of J1: the top followed the waist and its
hem stepped at the hip, reading as a scrub top over a pencil skirt): a
hospital gown has no waist. After the MakeClothes fit and before the
refit, `gown_drape_profile` pools both pieces' torso vertices below the
armpit (upperarm01 joint height, this body's skeleton) and builds ONE
outline per direction around the torso axis (spine03/spine04 midpoint):
the running maximum radius from the chest down, smoothed in angle and
height, plus a slight flare. `apply_gown_drape` puts every moved vertex
on that shared outline (top torso vertices only -- sleeves excluded by
their arm weights; the whole skirt, which is one tube below the hip).
Top and skirt therefore share one surface in the overlap (the top sits
1.5 mm proud before the refit, which then layers it 3 mm over the skirt
by its normal rule), the top hem lies flush on the skirt, and there is
no waist and no hem step. The overlap stays (motion margin, as in J1);
the outline being shared is what makes the hem line disappear.

No bespoke body numbers: both pieces are the MakeClothes library fits
(garment_swap.fitted_library_mesh: library_fit on this body's hm08,
weights barycentric from this body's skin). The only planes are derived
from this body's own skeleton/geometry: the skirt is clipped at the knee
joint (lowerleg01 world height) and at the top's own lowest point plus
SKIRT_OVERLAP_M; the drape axis/armpit come from the skeleton above.
Both pieces are named with the garment table's hospital-gown library
prefix (openclinxr_real_garment_hospital_gown...top / ...skirt), so
garment_refit ORDER ("gown", loose: no tighten) and cast_bind_check
(first-party by that prefix) classify the gown as itself on every body.
Trousers under the gown are replaced by the skirt; any declared
upper-layer marker is deleted (node+mesh removal with index remap,
skeleton remapped too). Every other mesh (body, hair, eyes, teeth,
brows, lashes, footwear) keeps its input accessors.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cast_bind_check import LIB, LIBRARY, node_world  # noqa: E402
from garment_refit import top4  # noqa: E402
from garment_swap import append_attr, fitted_library_mesh  # noqa: E402
from glb_index_io import append_index_arrays, read_glb, write_glb  # noqa: E402

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py"
MATERIAL_NAME = "openclinxr_real_garment_hospital_gown_phenotype_L0"
# The locked clinical-gown colour the shipped gown carries (Anny builder).
GOWN_FACTOR = [0.15, 0.55, 0.82, 1.0]
# How far the skirt extends above the top's hem (metres): a garment
# construction overlap, not a body measurement -- the skirt waist must
# stay under the top's hem through its undulation and motion.
SKIRT_OVERLAP_M = 0.10
# K1-1 drape constants (garment construction, not body measurements): the
# shared outline flares this much (metre of radius per metre below the
# armpit) so the hem hangs free; the top sits this far proud of the skirt
# in the overlap before the refit layers it (3 mm) over the skirt.
GOWN_FLARE = 0.03
TOP_OVER_SKIRT_M = 0.0015
DRAPE_SECTORS = 72
DRAPE_Y_STEP_M = 0.01

UPPER_TOKENS = ("toigo_t_shirt", "crude_t_shirt_male", "male_polo_shirt",
                "fisherman_sweater", "scrub_shirt", "lab_coat", "library_gown",
                "real_garment_hospital_gown")
LOWER_TOKENS = ("female_tight_jeans_pants", "straight_leg_jeans_pants",
                "bootcut_jeans_pants", "classic_jeans_pants", "wool_pants",
                "cargo_pants", "scrub_pants", "male_trousers_1",
                "male_trousers_2", "male_trouser",
                # K1-1: the gown skirt piece (own output and the J1 name) is a
                # lower-slot piece even though its name carries the gown prefix.
                "hospital_gown_skirt", "hospital_gown_pants", "gown_pants")


def _weld(pos, uv, weights, tris):
    """Weld split corners by position (1e-5 grid, as garment_swap); first
    corner's uv/weights win. Unreferenced welded verts are dropped."""
    pos = np.asarray(pos, float)
    if not np.isfinite(pos).all():
        raise SystemExit("hospital gown: non-finite vertex positions (clip produced NaN)")
    ids = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_index=True, return_inverse=True)[2].ravel()
    tris = ids[np.asarray(tris, dtype=np.int64)]
    keep_tri = (tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])
    tris = tris[keep_tri]
    used = np.unique(tris)
    remap = -np.ones(ids.max() + 1, dtype=np.int64)
    remap[used] = np.arange(len(used))
    first = np.zeros(ids.max() + 1, dtype=np.int64)
    first[ids] = np.arange(len(pos))
    src = first[used]
    return {"pos": pos[src], "uv": np.asarray(uv, float)[src],
            "weights": np.asarray(weights, float)[src], "tris": remap[tris]}


def _lerp(a, b, t):
    return tuple(a[k] + (b[k] - a[k]) * t for k in range(len(a)))


def clip_y_band(pos, uv, weights, tris, y_lo, y_hi):
    """Clip every triangle to y_lo <= y <= y_hi (Sutherland-Hodgman on the
    triangle polygon, attributes lerped at crossings), then weld."""
    pos = np.asarray(pos, float)

    def attrs(i):
        return (tuple(pos[i]), tuple(uv[i]), tuple(weights[i]))

    out_tris, out_attrs = [], []

    def _lerp3(a, b, t):
        return (_lerp(a[0], b[0], t), _lerp(a[1], b[1], t), _lerp(a[2], b[2], t))

    def clip(current, threshold, keep_above):
        def inside(p):
            return p[0][1] >= threshold if keep_above else p[0][1] <= threshold

        def crossing(prv, cur):
            dy = cur[0][1] - prv[0][1]
            t = (threshold - prv[0][1]) / dy if abs(dy) > 1e-12 else 0.5
            return _lerp3(prv, cur, min(1.0, max(0.0, t)))

        new = []
        for i in range(len(current)):
            cur, prv = current[i], current[i - 1]
            ci, pi = inside(cur), inside(prv)
            if ci:
                if not pi:
                    new.append(crossing(prv, cur))
                new.append(cur)
            elif pi:
                new.append(crossing(prv, cur))
        return new

    for tri in tris:
        current = [attrs(int(i)) for i in tri]
        current = clip(current, y_lo, True)
        if len(current) >= 3:
            current = clip(current, y_hi, False)
        if len(current) < 3:
            continue
        ids = []
        for p in current:
            out_attrs.append(p)
            ids.append(len(out_attrs) - 1)
        for k in range(1, len(ids) - 1):
            out_tris.append((ids[0], ids[k], ids[k + 1]))
    if not out_tris:
        raise SystemExit(f"skirt clip to [{y_lo:.3f}, {y_hi:.3f}] m left no triangles")
    P = np.array([p[0] for p in out_attrs])
    U = np.array([p[1] for p in out_attrs])
    W = np.array([p[2] for p in out_attrs])
    return _weld(P, U, W, np.array(out_tris))


def gown_drape_profile(pooled, axis_xz, armpit_y, flare=GOWN_FLARE,
                       sectors=DRAPE_SECTORS, y_step=DRAPE_Y_STEP_M):
    """K1-1 shared gown outline: per direction around the torso axis, the cloth's
    distance from the axis never decreases going down from the armpit.

    `pooled` is a list of (positions, move_mask) pieces (both gown pieces);
    only masked vertices below `armpit_y` pool into the outline. Returns a
    profile dict consumed by apply_gown_drape: for each of `sectors` angle
    bands and each height band from the armpit down, the running-maximum
    radius seen at or above that band, smoothed in angle (circular
    [1,2,1]/4) and in height -- both preserve the running-max monotonicity.
    Pure function of its inputs (no body numbers: axis/armpit are the caller's
    skeleton values)."""
    axis_xz = np.asarray(axis_xz, float)
    pts = []
    for pos, mask in pooled:
        pos = np.asarray(pos, float)
        sel = np.asarray(mask, bool) & (pos[:, 1] < armpit_y)
        if sel.any():
            pts.append(pos[sel])
    if not pts:
        raise SystemExit("gown drape: no cloth below the armpit to pool")
    allp = np.concatenate(pts)
    y_bot = float(allp[:, 1].min())
    n_levels = max(1, int(np.ceil((armpit_y - y_bot) / y_step)))
    levels = armpit_y - y_step * np.arange(n_levels + 1)  # descending band tops
    rel = allp[:, :3] - np.array([axis_xz[0], 0.0, axis_xz[1]])
    theta = np.arctan2(rel[:, 2], rel[:, 0])
    radius = np.hypot(rel[:, 0], rel[:, 2])
    sec = np.floor((theta + np.pi) / (2 * np.pi) * sectors).astype(int) % sectors
    band = np.clip(np.floor((armpit_y - allp[:, 1]) / y_step).astype(int), 0, n_levels)
    raw = np.full((sectors, n_levels + 1), -np.inf)
    np.maximum.at(raw, (sec, band), radius)
    prof = np.maximum.accumulate(raw, axis=1)  # running max from the chest down
    # sectors whose first cloth sits below the top band: backfill from their
    # first finite band so every (sector, level) has an outline value
    populated = np.isfinite(raw).any(1)
    if not populated.any():
        raise SystemExit("gown drape: pooled cloth has no vertices below the armpit")
    for s in range(sectors):
        finite = np.flatnonzero(np.isfinite(prof[s]))
        if len(finite) and finite[0] > 0:
            prof[s, :finite[0]] = prof[s, finite[0]]
    if not populated.all():
        # sectors with no cloth at all (sparse pieces): interpolate the
        # outline circularly from the populated neighbours, never from zero
        src = np.flatnonzero(populated)
        ext_src = np.concatenate([src - sectors, src, src + sectors])
        ext_vals = np.concatenate([prof[populated]] * 3)
        empty = np.flatnonzero(~populated)
        for lv in range(prof.shape[1]):
            prof[empty, lv] = np.interp(empty, ext_src, ext_vals[:, lv])
    for _ in range(2):  # angle smoothing (circular): averages of monotone sequences stay monotone
        prof = 0.5 * prof + 0.25 * (np.roll(prof, 1, axis=0) + np.roll(prof, -1, axis=0))
    pad = np.concatenate([prof[:, :1], prof, prof[:, -1:]], axis=1)  # height smoothing, edge-clamped
    prof = 0.25 * (pad[:, :-2] + 2 * pad[:, 1:-1] + pad[:, 2:])
    return {"axis_xz": axis_xz, "armpit_y": float(armpit_y), "levels": levels,
            "prof": prof, "flare": float(flare), "sectors": int(sectors), "y_step": float(y_step)}


def apply_gown_drape(pos, profile, mask, offset_m=0.0):
    """Put the masked vertices below the armpit on the shared outline (bilinear
    in angle/height over the profile, plus flare and a piece offset). Vertices
    above the armpit and unmasked vertices are returned byte-identical."""
    pos = np.asarray(pos, float)
    out = pos.copy()
    move = np.asarray(mask, bool) & (pos[:, 1] < profile["armpit_y"])
    if not move.any():
        return out
    axis = profile["axis_xz"]
    prof = profile["prof"]
    sectors, y_step = profile["sectors"], profile["y_step"]
    p = pos[move]
    rel = p - np.array([axis[0], 0.0, axis[1]])
    theta = np.arctan2(rel[:, 2], rel[:, 0])
    sec_cont = (theta + np.pi) / (2 * np.pi) * sectors - 0.5  # sector centres at integers
    lev_cont = np.clip((profile["armpit_y"] - p[:, 1]) / y_step, 0, prof.shape[1] - 1)
    s0 = np.floor(sec_cont).astype(int)
    sf = sec_cont - s0
    l0 = np.floor(lev_cont).astype(int)
    lf = lev_cont - l0
    l1 = np.minimum(l0 + 1, prof.shape[1] - 1)
    s0m, s1m = s0 % sectors, (s0 + 1) % sectors
    target = ((1 - sf) * (1 - lf) * prof[s0m, l0] + (1 - sf) * lf * prof[s0m, l1]
              + sf * (1 - lf) * prof[s1m, l0] + sf * lf * prof[s1m, l1])
    target = target + profile["flare"] * (profile["armpit_y"] - p[:, 1]) + offset_m
    r0 = np.maximum(np.hypot(rel[:, 0], rel[:, 2]), 1e-12)
    scale = target / r0
    q = p.copy()
    q[:, 0] = axis[0] + rel[:, 0] * scale
    q[:, 2] = axis[1] + rel[:, 2] * scale
    out[move] = q
    return out


def delete_meshes(doc: dict, mesh_indices: list[int]) -> dict:
    """Remove meshes and their nodes, remapping every node/mesh index.
    Refuses if a deleted node is a skin joint (it never is for garments)."""
    doomed_mesh = set(mesh_indices)
    joint_nodes = {j for s in doc.get("skins", []) for j in s.get("joints", [])}
    doomed_nodes = {i for i, n in enumerate(doc["nodes"]) if n.get("mesh") in doomed_mesh}
    if doomed_nodes & joint_nodes:
        raise SystemExit(f"refusing to delete skin-joint nodes {sorted(doomed_nodes & joint_nodes)}")
    node_map, mesh_map = {}, {}
    for i in range(len(doc["nodes"])):
        if i not in doomed_nodes:
            node_map[i] = len(node_map)
    for i in range(len(doc["meshes"])):
        if i not in doomed_mesh:
            mesh_map[i] = len(mesh_map)
    nodes = []
    for i, n in enumerate(doc["nodes"]):
        if i in doomed_nodes:
            continue
        n = dict(n)
        if "mesh" in n:
            n["mesh"] = mesh_map[n["mesh"]]
        if "children" in n:
            n["children"] = [node_map[c] for c in n["children"] if c not in doomed_nodes]
        nodes.append(n)
    doc["nodes"] = nodes
    doc["meshes"] = [m for i, m in enumerate(doc["meshes"]) if i not in doomed_mesh]
    for scene in doc.get("scenes", []):
        if "nodes" in scene:
            scene["nodes"] = [node_map[i] for i in scene["nodes"] if i not in doomed_nodes]
    for skin in doc.get("skins", []):
        skin["joints"] = [node_map[j] for j in skin["joints"]]
        # K1 (reviews/J1 FIX 1): the skin's skeleton root node remaps too --
        # leaving it written pointed past the surviving nodes when a node
        # before it was deleted.
        if "skeleton" in skin:
            if skin["skeleton"] in doomed_nodes:
                raise SystemExit(f"refusing to delete the skeleton root node {skin['skeleton']}")
            skin["skeleton"] = node_map[skin["skeleton"]]
    for anim in doc.get("animations", []):
        channels = []
        for ch in anim.get("channels", []):
            node = ch.get("target", {}).get("node")
            if node in doomed_nodes:
                continue
            if node is not None:
                ch["target"]["node"] = node_map[node]
            channels.append(ch)
        anim["channels"] = channels
    return {"deletedMeshes": sorted(doomed_mesh), "deletedNodes": sorted(doomed_nodes)}


def gown_material_index(doc: dict) -> int:
    for i, m in enumerate(doc.get("materials", [])):
        if m.get("name") == MATERIAL_NAME:
            return i
    doc.setdefault("materials", []).append({
        "name": MATERIAL_NAME,
        "pbrMetallicRoughness": {"baseColorFactor": GOWN_FACTOR, "roughnessFactor": 0.78, "metallicFactor": 0},
        "doubleSided": True,
    })
    return len(doc["materials"]) - 1


def _write_primitive(doc, out, prim, fit, material_idx):
    """Append one fitted mesh's accessors and point prim at them."""
    # recompute smooth normals over the welded fit when tris were clipped
    pos, tris = fit["pos"], fit["tris"]
    if "normals" in fit and len(fit["normals"]) == len(pos):
        normals = fit["normals"]
    else:
        fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        normals = np.zeros_like(pos)
        for k in range(3):
            np.add.at(normals, tris[:, k], fn)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    w = fit.get("dense")
    if w is None:
        # sparse j4/w4 back to dense for a uniform top4 finish
        nj = int(fit["j4"].max()) + 1 if len(fit["j4"]) else 1
        # caller passes dense for clipped fits; fitted_library_mesh fits carry dense
        raise SystemExit("internal: fit carries no dense weights")
    w = top4(w / np.maximum(w.sum(1, keepdims=True), 1e-12))
    order = np.argsort(-w, axis=1)[:, :4]
    j4 = order.astype("<u2")
    w4 = (np.take_along_axis(w, order, 1) / np.maximum(np.take_along_axis(w, order, 1).sum(1, keepdims=True), 1e-12)).astype("<f4")
    prim["attributes"] = {
        "POSITION": append_attr(doc, out, pos.astype("<f4"), 5126, "VEC3"),
        "NORMAL": append_attr(doc, out, normals.astype("<f4"), 5126, "VEC3"),
        "TEXCOORD_0": append_attr(doc, out, fit["uv"].astype("<f4"), 5126, "VEC2"),
        "JOINTS_0": append_attr(doc, out, j4, 5123, "VEC4"),
        "WEIGHTS_0": append_attr(doc, out, w4, 5126, "VEC4"),
    }
    flat = tris.ravel()
    prim["indices"] = append_index_arrays(doc, out, {"i": flat}, 5123 if flat.max() < 65536 else 5125)["i"]
    prim["material"] = material_idx
    prim.pop("targets", None)


def garment_slots(doc: dict):
    """(upper, lower, declared) mesh indices of a bake GLB by garment-table
    library tokens. Footwear/hair/eyes/body are never garment slots."""
    names = [m.get("name", "").lower() for m in doc["meshes"]]
    # K1 (reviews/J1 FIX 1): the gown skirt piece carries the hospital-gown
    # prefix (an UPPER token) but is the lower piece -- classify it lower
    # first, or a second run on this tool's own output sees two uppers.
    lower = [i for i, n in enumerate(names) if any(t in n for t in LOWER_TOKENS)]
    upper = [i for i, n in enumerate(names) if i not in lower
             and any(t in n for t in UPPER_TOKENS) and "declared" not in n]
    declared = [i for i, n in enumerate(names) if "declared" in n and "upper" in n]
    return upper, lower, declared


def run(a) -> dict:
    doc, blob = read_glb(str(a.glb))
    out = bytearray(blob)
    bodies = [m for m in doc["meshes"] if m.get("name", "").endswith("_body")]
    if len(bodies) != 1:
        raise SystemExit(f"expected exactly one mesh ending in _body, found {len(bodies)}")
    body = bodies[0]
    subject = body["name"][: -len("_body")].removeprefix("mpfb_")
    upper, lower, declared = garment_slots(doc)
    if len(upper) != 1:
        raise SystemExit(
            f"hospital gown needs exactly one upper garment mesh to host the top, found "
            f"{[doc['meshes'][i]['name'] for i in upper]}")
    if len(lower) > 1:
        raise SystemExit(f"hospital gown needs at most one lower garment mesh, found "
                         f"{[doc['meshes'][i]['name'] for i in lower]}")

    node = next(n for n in doc["nodes"] if "mesh" in n and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]
    body_skin = node["skin"]
    world, _, _ = node_world(doc)
    joint_pos = {doc["nodes"][j].get("name", ""): world[j][:3, 3].astype(float) for j in joints}
    joint_y = {n: float(p[1]) for n, p in joint_pos.items()}
    knee_vals = [joint_y[n] for n in ("lowerleg01.L", "lowerleg01.R") if n in joint_y]
    if not knee_vals:
        raise SystemExit("body skeleton has no lowerleg01 (knee) joint to cut the skirt at")
    knee_y = float(np.mean(knee_vals))
    # K1-1 drape frame from this body's skeleton: armpit at the upperarm01
    # (shoulder) joints, torso axis through the spine03/spine04 midpoint.
    armpit_vals = [joint_y[n] for n in ("upperarm01.L", "upperarm01.R") if n in joint_y]
    spine_vals = [joint_pos[n] for n in ("spine03", "spine04") if n in joint_pos]
    if not armpit_vals or len(spine_vals) != 2:
        raise SystemExit("body skeleton lacks upperarm01/spine03/spine04 for the gown drape frame")
    armpit_y = float(np.mean(armpit_vals))
    axis_xz = np.mean(spine_vals, axis=0)[[0, 2]]

    top_fit = fitted_library_mesh(doc, blob, body, joints, a.top_mhclo)
    skirt_fit = fitted_library_mesh(doc, blob, body, joints, a.skirt_mhclo)
    top_hem_y = float(np.min(top_fit["pos"][:, 1]))
    skirt_top_y = top_hem_y + SKIRT_OVERLAP_M
    skirt = clip_y_band(skirt_fit["pos"], skirt_fit["uv"], skirt_fit["dense"],
                        skirt_fit["tris"], knee_y, skirt_top_y)
    skirt = {**skirt, "dense": skirt["weights"]}

    # K1-1: drape both pieces onto ONE shared outline before any refit.
    # Top: torso-weighted vertices only (sleeves keep their shape). Skirt:
    # every vertex (one tube below the hip). Normals recompute in
    # _write_primitive from the draped positions.
    joint_names = [doc["nodes"][j].get("name", "") for j in joints]
    torso_cols = [k for k, n in enumerate(joint_names)
                  if n.startswith(("spine", "chest", "neck", "clavicle", "pelvis"))]
    top_mask = top_fit["dense"][:, torso_cols].sum(1) >= 0.5
    skirt_mask = np.ones(len(skirt["pos"]), bool)
    profile = gown_drape_profile(
        [(top_fit["pos"], top_mask), (skirt["pos"], skirt_mask)], axis_xz, armpit_y)
    top_fit = {**top_fit, "pos": apply_gown_drape(top_fit["pos"], profile, top_mask, TOP_OVER_SKIRT_M)}
    top_fit.pop("normals", None)
    skirt = {**skirt, "pos": apply_gown_drape(skirt["pos"], profile, skirt_mask, 0.0)}

    material_idx = gown_material_index(doc)
    drape_info = {"armpitY": round(armpit_y, 4), "axisXz": [round(float(v), 4) for v in axis_xz],
                  "flare": GOWN_FLARE, "profileLevels": int(len(profile["levels"])),
                  "topMovedVerts": int((top_mask & (top_fit["pos"][:, 1] < armpit_y)).sum())}
    extras_top = {"sourceRecipe": f"{TOOL}#two-garments-same-cloth-draped",
                  "garmentClass": "gown-top", "topMhclo": Path(str(a.top_mhclo)).name, **drape_info}
    extras_skirt = {"sourceRecipe": f"{TOOL}#two-garments-same-cloth-draped",
                    "garmentClass": "gown-skirt", "skirtMhclo": Path(str(a.skirt_mhclo)).name,
                    "kneeY": round(knee_y, 4), "skirtTopY": round(skirt_top_y, 4), **drape_info}

    host = doc["meshes"][upper[0]]
    if len(host["primitives"]) != 1:
        raise SystemExit(f"host upper mesh {host['name']!r} has {len(host['primitives'])} primitives, expected 1")
    _write_primitive(doc, out, host["primitives"][0], top_fit, material_idx)
    host["name"] = f"{a.top_library}_mpfb_{subject}_mesh"
    host["extras"] = extras_top
    for n in doc["nodes"]:
        if n.get("mesh") == upper[0]:
            n["name"] = host["name"]

    skirt_name = f"{a.skirt_library}_mpfb_{subject}_mesh"
    if lower:
        slot = doc["meshes"][lower[0]]
        if len(slot["primitives"]) != 1:
            raise SystemExit(f"lower mesh {slot['name']!r} has {len(slot['primitives'])} primitives, expected 1")
        _write_primitive(doc, out, slot["primitives"][0], skirt, material_idx)
        slot["name"] = skirt_name
        slot["extras"] = extras_skirt
        for n in doc["nodes"]:
            if n.get("mesh") == lower[0]:
                n["name"] = skirt_name
    else:
        prim: dict = {}
        _write_primitive(doc, out, prim, skirt, material_idx)
        doc["meshes"].append({"name": skirt_name, "primitives": [prim], "extras": extras_skirt})
        doc["nodes"].append({"name": skirt_name, "mesh": len(doc["meshes"]) - 1, "skin": body_skin})
        if doc.get("scenes"):
            doc["scenes"][doc.get("scene", 0)].setdefault("nodes", []).append(len(doc["nodes"]) - 1)

    deleted = delete_meshes(doc, declared) if declared else {"deletedMeshes": [], "deletedNodes": []}

    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(a.out), doc, bytes(out))
    report = {"mode": "two-garments-same-cloth-draped", "top": host["name"], "skirt": skirt_name,
              "topVerts": int(len(top_fit["pos"])), "skirtVerts": int(len(skirt["pos"])),
              "kneeY": round(knee_y, 4), "skirtTopY": round(skirt_top_y, 4), "drape": drape_info,
              "deleted": deleted, "material": MATERIAL_NAME,
              "topMhclo": str(a.top_mhclo), "skirtMhclo": str(a.skirt_mhclo)}
    print(f"HOSPITAL_GOWN_TWO_GARMENTS {json.dumps(report)}")
    from glb_index_io import decode
    back, back_blob = read_glb(str(a.out))
    for want in (host["name"], skirt_name):
        mesh = next(m for m in back["meshes"] if m.get("name") == want)
        for ai in mesh["primitives"][0]["attributes"].values():
            decode(back, back_blob, ai)
        decode(back, back_blob, mesh["primitives"][0]["indices"])
    print(f"re-read {a.out.name}: gown accessors decode, meshes={[m.get('name') for m in back['meshes']]}")
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="hospital gown: fitted library top over a knee-cut crudegown skirt, one cloth")
    ap.add_argument("--glb", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--top-mhclo", type=Path, default=Path(LIB) / (LIBRARY["scrub_shirt"] + ".mhclo"))
    ap.add_argument("--skirt-mhclo", type=Path, default=Path(LIB) / (LIBRARY["gown"] + ".mhclo"))
    # K1 (reviews/J1 FIX 1): both pieces carry the garment table's
    # hospital-gown library prefix, so the table row, garment_refit ORDER
    # ("gown") and cast_bind_check (first-party) all classify them as the
    # gown. The skirt suffix keeps garment_slots/refit layering the skirt
    # UNDER the top (see garment_slots and the refit sort tie-break).
    ap.add_argument("--top-library", default="openclinxr_real_garment_hospital_gown_top",
                    help="mesh library prefix for the top (garment-table hospital_gown row)")
    ap.add_argument("--skirt-library", default="openclinxr_real_garment_hospital_gown_skirt")
    a = ap.parse_args()
    print(a.out.name, run(a))


if __name__ == "__main__":
    main()
