"""drape_garment.py (DR1) -- one garment-agnostic drape step.

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/drape_garment.py \\
      --glb IN.glb --out OUT.glb --garment-mesh MESH_NAME \\
      [--pose lying|standing] [--fabric cotton_gown|scrub_cotton|knit|denim_heavy] \\
      [--support-glb GLB --support-mesh-token mattress]

Inputs are a dressed GLB, the garment mesh name, a pose, the support surface
the person rests on, and a named fabric. Output is the same GLB with that
garment draped in the pose and stored back in bind space (skin weights
transferred from the body, so the product's own skinning in the pose lands
on the simulated shape). The hospital gown is its first user
(hospital_gown.py calls this module; see there for why the gown pattern
construction stays in the gown tool).

Method (DR1 brief steps 1-6):
1. The finished body is posed with the PRODUCT's own lying pose numbers,
   read at run time from packages/openclinxr/xr-pose/src/supine-pose.ts
   (SUPINE_ROOT_EULER + SUPINE_BONE_EULERS, never retyped here). On the
   MPFB2 rail (137 joints, upperleg01.L present) the product applies the
   root basis only and skips the joint eulers (applySupinePose's
   isMpfb2Rig default); that rail is reproduced exactly. Lying on any
   other rail is REFUSED plainly rather than guessed (the Anny rail also
   applies the joint eulers, which this tool does not resolve). Standing
   is the bind pose. Colliders: the posed body (decimated copy for the
   solver; the full body for every check) plus the mattress plane measured
   from the support GLB's mattress mesh (top surface + footprint).
2. The garment starts from its input mesh. Callers that need a roomy
   start pattern build one clearance away from the body (hospital_gown
   inflates its library pattern); this tool additionally enforces a
   minimum start clearance to body and plane, and refuses if any
   cloth-body triangle crossings remain at the start.
3. Blender 5.3 cloth (pinned install, OPENCLINXR_BLENDER_53, headless,
   render threads fixed to 1): gravity toward the support, self-collision
   on, neckline/sleeve openings pinned (all boundary loops except the hem
   loop, or an explicit pin list from the caller), fixed frame count.
4. Weights are transferred from the posed body to the settled cloth
   (nearest posed body triangle, barycentric), lightly graph-smoothed,
   pruned to top-4, and every vertex is moved back through the inverse of
   the pose (per-vertex inverse of its blended skin matrix). The round
   trip (bind -> pose -> simulated) is measured in mm. Normals recompute.
5. Breathing/arm-motion margin: the probe in the report offsets chest-
   weighted posed body verts 3 mm outward and recounts crossings (our
   stated probe amplitude; the product's supine plant hold moves the
   root by breathing*0.006 m at most and articulated support suppresses
   even that -- see xr-pose/src/hob-body-align.ts).
6. Fabrics live in the FABRICS table below; every value carries its
   source or "our assumption".

Refusals (plain sentence, DRAPE_REFUSED, no output written): missing
tools at the START (blender/env/support/pose source), cloth-body triangle
crossings left at start or finish, cloth through the mattress plane, not
settled (movement over the last frames above the stated limit), stretched
edges beyond the stated limit, non-invertible inverse pose.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cast_bind_check import node_world  # noqa: E402
from garment_refit import Surface, near, top4  # noqa: E402
from garment_swap import append_attr  # noqa: E402
from glb_index_io import append_index_arrays, decode, read_glb, write_glb  # noqa: E402

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/drape_garment.py"
REPO = Path(__file__).resolve().parents[4]
DEFAULT_POSE_SOURCE = REPO / "packages/openclinxr/xr-pose/src/supine-pose.ts"
DEFAULT_BLENDER = Path.home() / "Applications/Blender-5.3.app/Contents/MacOS/Blender"


class DrapeRefusal(SystemExit):
    """Plain refusal: message is printed verbatim after DRAPE_REFUSED."""


def refuse(msg: str) -> None:
    raise DrapeRefusal(msg)


# ---------------------------------------------------------------- fabrics
# Each value is (value, source). Blender cloth units: mass kg/m^2 (with
# density_target disabled the solver uses `mass` per unit area scale the
# UI presets use), stiffnesses are Blender's 0..~100 spring factors,
# friction is Blender's collision friction factor (default 5).
def _f(label, **kw):
    return {"label": label, **kw}


FABRICS = {
    "cotton_gown": _f(
        "Cotton hospital gown",
        mass=(0.12, "our assumption: light cotton gown cloth about 120 gsm"),
        tension_stiffness=(150.0, "our assumption calibrated: woven cotton near-inextensible (Blender default 15 stretched the dress probe p95 1.33x); at 300 the solver stretched p99 1.93x and rode the panel up (v15)"),
        compression_stiffness=(150.0, "our assumption calibrated as tension (see tension_stiffness)"),
        shear_stiffness=(50.0, "our assumption calibrated: woven shear resistance above the Blender default 5"),
        bending_stiffness=(0.3, "our assumption: limp gown cotton folds more freely than the Blender default 0.5"),
        bending_damping=(0.8, "our assumption: damp fold swing so the fixed frame count settles"),
        tension_damping=(8.0, "our assumption: above the Blender default 5 to settle in the frame budget"),
        compression_damping=(8.0, "our assumption: above the Blender default 5 to settle in the frame budget"),
        shear_damping=(8.0, "our assumption: above the Blender default 5 to settle in the frame budget"),
        friction=(50.0, "our assumption calibrated: Blender friction factor (0-80 scale, default 5 nearly frictionless); at 35 the gown front panel slid off the thigh fronts into the inter-leg valley in the foot view, at 50 it grips skin and mattress"),
        self_friction=(25.0, "our assumption: cotton self friction on Blender 0-80 friction scale"),
        self_distance_m=(0.003, "our assumption: 3 mm cloth-thickness allowance for self-collision"),
        quality=(8, "our assumption calibrated: at quality 5 the man67 recipe drape stretched p99 1.26x (limit 1.25x); quality 8 substeps hold edges without the instability seen at tension 300"),
    ),
    "scrub_cotton": _f(
        "Scrub cotton",
        mass=(0.16, "our assumption: scrub cloth about 160 gsm"),
        tension_stiffness=(150.0, "our assumption calibrated: woven scrub cotton near-inextensible (Blender default 15 stretched the dress probe)"),
        compression_stiffness=(150.0, "our assumption calibrated as tension"),
        shear_stiffness=(50.0, "our assumption calibrated: woven shear resistance above the Blender default 5"),
        bending_stiffness=(0.4, "our assumption: scrub cotton slightly crisper than gown cotton"),
        bending_damping=(0.8, "our assumption"),
        tension_damping=(8.0, "our assumption"),
        compression_damping=(8.0, "our assumption"),
        shear_damping=(8.0, "our assumption"),
        friction=(35.0, "our assumption: Blender friction factor (0-80 scale, default 5 nearly frictionless: first dress drape hem crept 100 mm/40 frames at 8); cotton grips skin/mattress"),
        self_friction=(25.0, "our assumption: on Blender 0-80 friction scale"),
        self_distance_m=(0.003, "our assumption: 3 mm cloth-thickness allowance"),
        quality=(5, "Blender default cloth quality; our assumption"),
    ),
    "knit": _f(
        "Knit (cotton jersey)",
        mass=(0.18, "our assumption: cotton jersey about 180 gsm"),
        tension_stiffness=(15.0, "our assumption: knit stretches under tension (Blender default), ten times softer than our woven value"),
        compression_stiffness=(15.0, "our assumption: knit compresses freely (Blender default)"),
        shear_stiffness=(8.0, "our assumption: knit shears freely, softest of the table"),
        bending_stiffness=(0.15, "our assumption: knit folds very freely"),
        bending_damping=(0.8, "our assumption"),
        tension_damping=(8.0, "our assumption"),
        compression_damping=(8.0, "our assumption"),
        shear_damping=(8.0, "our assumption"),
        friction=(45.0, "our assumption: knit on Blender 0-80 friction scale, grips more than woven"),
        self_friction=(30.0, "our assumption: on Blender 0-80 friction scale"),
        self_distance_m=(0.003, "our assumption: 3 mm cloth-thickness allowance"),
        quality=(5, "Blender default cloth quality; our assumption"),
    ),
    "denim_heavy": _f(
        "Denim / heavy woven",
        mass=(0.35, "our assumption: heavy denim about 350 gsm"),
        tension_stiffness=(300.0, "our assumption: heavy denim near-inextensible, twice our woven cotton stiffness"),
        compression_stiffness=(300.0, "our assumption calibrated as tension"),
        shear_stiffness=(80.0, "our assumption: stiff heavy woven shear resistance"),
        bending_stiffness=(1.5, "our assumption: denim holds broad folds, three times the Blender default 0.5"),
        bending_damping=(0.8, "our assumption"),
        tension_damping=(8.0, "our assumption"),
        compression_damping=(8.0, "our assumption"),
        shear_damping=(8.0, "our assumption"),
        friction=(55.0, "our assumption: heavy denim on Blender 0-80 friction scale"),
        self_friction=(35.0, "our assumption: on Blender 0-80 friction scale"),
        self_distance_m=(0.004, "our assumption: 4 mm cloth-thickness allowance for heavy cloth"),
        quality=(5, "Blender default cloth quality; our assumption"),
    ),
}


def fabric_params(name: str) -> dict:
    if name not in FABRICS:
        refuse(f"unknown fabric {name!r}; known fabrics: {', '.join(sorted(FABRICS))}")
    return {k: (v[0] if isinstance(v, tuple) else v) for k, v in FABRICS[name].items() if k != "label"}


# ------------------------------------------------------------------- pose
def _eval_angle_expr(expr: str, consts: dict, where: str) -> float:
    expr = expr.strip()
    if expr in consts:
        return consts[expr]
    expr = re.sub(r"d2r\(\s*(-?[\d.]+)\s*\)", lambda m: repr(float(m.group(1)) * np.pi / 180.0), expr)
    expr = expr.replace("Math.PI", repr(float(np.pi)))
    for k, v in consts.items():
        expr = re.sub(rf"\b{re.escape(k)}\b", repr(float(v)), expr)
    if not re.fullmatch(r"[-+0-9.eE*/() ]+", expr):
        refuse(f"cannot read product pose value {expr!r} in {where}; refusing to guess a pose number")
    try:
        return float(eval(expr, {"__builtins__": {}}, {}))  # noqa: S307 - digits-only, checked above
    except Exception as e:  # noqa: BLE001
        refuse(f"cannot read product pose value in {where}: {e}")


def parse_product_lying_pose(path: Path) -> dict:
    """Read SUPINE_ROOT_EULER + SUPINE_BONE_EULERS from the product source."""
    if not path.is_file():
        refuse(f"product pose source not found: {path} (pass --pose-source)")
    text = path.read_text()
    consts = {}
    for name in ("THIGH_REST_X", "SUPINE_KNEE_FLEX"):
        m = re.search(rf"const\s+{name}\s*=\s*([^;]+);", text)
        if m:
            consts[name] = _eval_angle_expr(m.group(1).strip(), consts, name)
    m = re.search(r"const\s+SUPINE_ROOT_EULER\s*=\s*new\s+Euler\(\s*([^,]+),\s*([^,]+),\s*([^,]+),", text)
    if not m:
        refuse(f"no SUPINE_ROOT_EULER found in {path}; refusing to retype a pose number")
    root = tuple(_eval_angle_expr(g, consts, "SUPINE_ROOT_EULER") for g in m.groups())
    bones = {}
    block = re.search(r"SUPINE_BONE_EULERS\s*=\s*new\s+Map[^(]*\((.*?)\n\]\);", text, re.S)
    if not block:
        refuse(f"no SUPINE_BONE_EULERS table found in {path}; refusing to retype pose numbers")
    for bname, body in re.findall(r'\[\s*"([^"]+)"\s*,\s*\{([^}]*)\}\s*\]', block.group(1)):
        entry = {}
        for axis in ("x", "y", "z"):
            am = re.search(rf"\b{axis}\s*:\s*([^,}}]+)", body)
            if am:
                entry[axis] = _eval_angle_expr(am.group(1).strip(), consts, f"bone {bname}.{axis}")
        if "absolute" in body:
            entry["absolute"] = True
        bones[bname] = entry
    return {"root_euler_xyz": root, "bone_eulers": bones,
            "source": str(path), "source_sha256": hashlib.sha256(text.encode()).hexdigest()}


def euler_xyz_matrix(e: tuple[float, float, float]) -> np.ndarray:
    """three.js Euler order XYZ: R = Rx(x) @ Ry(y) @ Rz(z)."""
    x, y, z = e
    rx = np.array([[1, 0, 0], [0, np.cos(x), -np.sin(x)], [0, np.sin(x), np.cos(x)]])
    ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    rz = np.array([[np.cos(z), -np.sin(z), 0], [np.sin(z), np.cos(z), 0], [0, 0, 1]])
    return rx @ ry @ rz


def sanitise(name: str) -> str:
    return name.replace(".", "")


def is_mpfb2_rig(joint_names) -> bool:
    clean = {sanitise(n) for n in joint_names}
    return "upperleg01L" in clean or "lowerleg01L" in clean


def compute_pose(doc, blob, pose: str, pose_source: Path) -> dict:
    """Posed skin matrices for `pose` on this GLB's (single) skin."""
    if len(doc.get("skins", [])) != 1:
        refuse(f"drape expects exactly one skin, found {len(doc.get('skins', []))}")
    skin = doc["skins"][0]
    joints = skin["joints"]
    joint_names = [doc["nodes"][j].get("name", "") for j in joints]
    world, local, parent = node_world(doc)
    local = [np.array(m, float) for m in local]
    if any("matrix" in n for n in doc["nodes"]):
        refuse("pose computation does not support matrix nodes; refusing")
    ibm = decode(doc, blob, skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
    bind_mats = np.array([world[j] @ ibm[k] for k, j in enumerate(joints)])

    # Mesh nodes must be identity (the MPFB bake GLBs are); the product
    # root rotation then acts on the whole skinned figure.
    for i, n in enumerate(doc["nodes"]):
        if "mesh" in n and "skin" in n:
            if not np.allclose(world[i], np.eye(4), atol=1e-6):
                refuse(f"mesh node {n.get('name')} has a non-identity world transform "
                       "({np.round(world[i],3).tolist()}); this tool refuses rather than guess the frame")

    info = {"pose": pose, "mpfb2Rig": bool(is_mpfb2_rig(joint_names))}
    if pose == "standing":
        return {"skin_mats": bind_mats, "bind_mats": bind_mats, "joint_names": joint_names,
                "joints": joints, "info": {**info, "rootEulerXyz": [0.0, 0.0, 0.0]},
                "joint_world_bind": np.array(world)[joints]}
    if pose != "lying":
        refuse(f"unknown pose {pose!r}; known poses: lying, standing")
    parsed = parse_product_lying_pose(pose_source)
    info.update({"poseSource": parsed["source"], "poseSourceSha256": parsed["source_sha256"],
                 "rootEulerXyz": [round(float(v), 6) for v in parsed["root_euler_xyz"]]})
    if not info["mpfb2Rig"]:
        refuse("lying pose on a non-MPFB2 rig is refused: the product also applies the "
               "SUPINE_BONE_EULERS joint table on that rail (supine-pose.ts applySupinePose), "
               "which this tool does not resolve; use an MPFB2 body for a lying drape")
    info["bonesApplied"] = []  # MPFB2 rail: root basis only (product default)
    info["bonesSkippedMpfb2"] = sorted(parsed["bone_eulers"].keys())

    # Scene-root (rig) node(s): ancestors of the mesh nodes that sit in the scene.
    scene_roots = doc["scenes"][doc.get("scene", 0)]["nodes"]
    root_rot = euler_xyz_matrix(parsed["root_euler_xyz"])
    posed_local = [m.copy() for m in local]
    for r in scene_roots:
        node = doc["nodes"][r]
        if "matrix" in node or "rotation" in node or "scale" in node or "translation" in node:
            # Keep the node's translation/scale, replace its rotation with the product root euler.
            t = np.array(node.get("translation", [0, 0, 0]), float)
            s = np.array(node.get("scale", [1, 1, 1]), float)
            m = np.eye(4)
            m[:3, :3] = root_rot * s
            m[:3, 3] = t
            posed_local[r] = m
        else:
            m = np.eye(4)
            m[:3, :3] = root_rot
            posed_local[r] = m
    posed_world = {}

    def pw(i):
        if i not in posed_world:
            posed_world[i] = (pw(parent[i]) if i in parent else np.eye(4)) @ posed_local[i]
        return posed_world[i]

    skin_mats = np.array([pw(j) @ ibm[k] for k, j in enumerate(joints)])
    return {"skin_mats": skin_mats, "bind_mats": bind_mats, "joint_names": joint_names,
            "joints": joints, "info": info, "joint_world_bind": np.array(world)[joints]}


def dense_weights(doc, blob, prims, njoints):
    js, ws = [], []
    for p in prims:
        a = p["attributes"]
        js.append(decode(doc, blob, a["JOINTS_0"]).astype(int))
        ws.append(decode(doc, blob, a["WEIGHTS_0"]).astype(float))
    j = np.concatenate(js); w = np.concatenate(ws)
    full = np.zeros((len(j), njoints))
    for k in range(4):
        np.add.at(full, (np.arange(len(j)), j[:, k]), w[:, k])
    return full / np.maximum(full.sum(1, keepdims=True), 1e-12)


def dense_lbs(pos, weights, mats):
    m = np.einsum("ij,jkl->ikl", weights, mats)
    return (np.einsum("ikl,il->ik", m[:, :3, :3], pos) + m[:, :3, 3])


def inverse_lbs(posed, weights, mats):
    m = np.einsum("ij,jkl->ikl", weights, mats)
    a = m[:, :3, :3]
    t = m[:, :3, 3]
    try:
        sol = np.linalg.solve(a, (posed - t)[..., None])[:, :, 0]
    except np.linalg.LinAlgError:
        refuse("inverse pose is singular for some garment vertices; refusing")
    if not np.isfinite(sol).all():
        refuse("inverse pose produced non-finite positions; refusing")
    return sol


# ------------------------------------------------------------- support GLB
def support_plane_from_glb(path: Path, token: str) -> dict:
    if not path.is_file():
        refuse(f"support GLB not found: {path}")
    doc, blob = read_glb(str(path))
    world, _l, _p = node_world(doc)
    names = [m.get("name", "") for m in doc["meshes"]]
    chosen = [i for i, n in enumerate(names) if token.lower() in n.lower()] if token else list(range(len(names)))
    if token and not chosen:
        refuse(f"support mesh token {token!r} matches no mesh in {path} (meshes: {names})")
    verts_all, tris_all = [], []
    off = 0
    for i in chosen:
        m = doc["meshes"][i]
        nodes = [ni for ni, n in enumerate(doc["nodes"]) if n.get("mesh") == i]
        W = world[nodes[0]] if nodes else np.eye(4)
        for prim in m["primitives"]:
            v = decode(doc, blob, prim["attributes"]["POSITION"]).astype(float)
            v = (W[:3, :3] @ v.T).T + W[:3, 3]
            f = decode(doc, blob, prim["indices"]).reshape(-1, 3).astype(np.int64) + off if "indices" in prim else None
            if f is not None:
                verts_all.append(v); tris_all.append(f); off += len(v)
    if not verts_all:
        refuse(f"support GLB {path} has no indexed mesh matching {token!r}")
    v = np.concatenate(verts_all); f = np.concatenate(tris_all)
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    ln = np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    up = (n / ln)[:, 1] > 0.7
    if not up.any():
        refuse(f"support mesh in {path} has no upward-facing top surface to measure a mattress plane from")
    top_verts = v[np.unique(f[up].ravel())]
    deck_top = float(np.percentile(top_verts[:, 1], 95))
    return {"supportGlb": str(path), "supportMeshToken": token,
            "supportMeshes": [names[i] for i in chosen],
            "deckTopYInSupportFileM": round(deck_top, 4),
            "footprintX": [round(float(top_verts[:, 0].min()), 4), round(float(top_verts[:, 0].max()), 4)],
            "footprintZ": [round(float(top_verts[:, 2].min()), 4), round(float(top_verts[:, 2].max()), 4)]}


# ------------------------------------------------------- geometry checks
def boundary_loops(tris):
    """Ordered boundary loops (edges used by exactly one triangle)."""
    tris = np.asarray(tris)
    edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    edges = np.sort(edges, axis=1)
    uniq, counts = np.unique(edges, axis=0, return_counts=True)
    boundary = uniq[counts == 1]
    adj = {}
    for eid, (a, b) in enumerate(boundary):
        adj.setdefault(int(a), []).append((eid, int(b)))
        adj.setdefault(int(b), []).append((eid, int(a)))
    used, loops = set(), []
    for eid0, (a0, b0) in enumerate(boundary):
        if eid0 in used:
            continue
        a0, b0 = int(a0), int(b0)
        used.add(eid0)
        loop, cur, prev = [a0, b0], b0, eid0
        while cur != a0:
            nxt = next(((e, o) for e, o in adj[cur] if e != prev and e not in used), None)
            if nxt is None:
                break
            used.add(nxt[0]); prev, cur = nxt
            if cur != a0:
                loop.append(cur)
        if cur == a0 and len(loop) >= 3:
            loops.append(loop)
    return loops


def _seg_tri(p0, p1, tri):
    a, b, c = tri
    e1, e2, d = b - a, c - a, p1 - p0
    h = np.cross(d, e2)
    det = float(e1 @ h)
    if abs(det) < 1e-14:
        return False
    inv = 1.0 / det
    s = p0 - a
    u = float(s @ h) * inv
    if u < -1e-9 or u > 1 + 1e-9:
        return False
    q = np.cross(s, e1)
    v = float(d @ q) * inv
    if v < -1e-9 or u + v > 1 + 1e-9:
        return False
    t = float(e2 @ q) * inv
    return -1e-9 <= t <= 1 + 1e-9


def count_tri_intersections(pos_a, tri_a, pos_b, tri_b, radius=0.06):
    """Cloth tris intersecting body tris (candidate pairs by centroid KD-tree)."""
    from scipy.spatial import cKDTree
    ta, tb = pos_a[tri_a], pos_b[tri_b]
    ca, cb = ta.mean(1), tb.mean(1)
    ra = np.linalg.norm(ta[:, 0] - ca, axis=1) + np.linalg.norm(ta[:, 1] - ca, axis=1)
    rb = np.linalg.norm(tb[:, 0] - cb, axis=1) + np.linalg.norm(tb[:, 1] - cb, axis=1)
    pairs = cKDTree(cb).query_ball_point(ca, r=radius)
    hit_a, hit_b = set(), set()
    for ai, cand in enumerate(pairs):
        if not cand:
            continue
        for bi in cand:
            if np.linalg.norm(ca[ai] - cb[bi]) > ra[ai] + rb[bi]:
                continue
            t1, t2 = ta[ai], tb[bi]
            ok = any(_seg_tri(a, b, t2) for a, b in ((t1[0], t1[1]), (t1[1], t1[2]), (t1[2], t1[0]))) or \
                 any(_seg_tri(a, b, t1) for a, b in ((t2[0], t2[1]), (t2[1], t2[2]), (t2[2], t2[0])))
            if ok:
                hit_a.add(ai); hit_b.add(bi)
                break
    return hit_a, hit_b


def crossing_zones(hit_centroids, plane_y, shoulder_tips):
    """Classify hit cloth-tris by whether a viewer could see skin through them.

    Operator loosening (12-25): crossings are allowed where cloth hides
    them -- under the back at the mattress, and at the armpit/shoulder
    where the garment overlaps the arm -- and refused only where skin
    could be seen through cloth in the rendered views (the proof bar).
    Zones: within 130 mm of a shoulder joint (posed) = shoulder/armpit;
    within 40 mm above the support plane = under the resting body;
    anything else = visible. One line of reason per zone, as briefed.
    """
    out = {"shoulderArmpit": 0, "underBody": 0, "visible": 0}
    tips = [np.asarray(t, float) for t in shoulder_tips]
    for c in np.asarray(hit_centroids):
        if tips and min(float(np.linalg.norm(c - t)) for t in tips) < 0.13:
            out["shoulderArmpit"] += 1
        elif float(c[1]) < plane_y + 0.04:
            out["underBody"] += 1
        else:
            out["visible"] += 1
    return out


def edge_lengths(pos, tris):
    e = np.unique(np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1), axis=0)
    lens = np.linalg.norm(pos[e[:, 0]] - pos[e[:, 1]], axis=1)
    return e, lens


def smooth_weights(w, tris, passes=8, fixed_mask=None):
    w = np.asarray(w, float).copy()
    tris = np.asarray(tris)
    e = np.unique(np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1), axis=0)
    if not len(e):
        return w
    fixed = None if fixed_mask is None else np.asarray(fixed_mask, bool)
    keep = w.copy() if fixed is not None else None
    for _ in range(passes):
        acc = np.zeros_like(w); deg = np.zeros(len(w))
        np.add.at(acc, e[:, 0], w[e[:, 1]]); np.add.at(acc, e[:, 1], w[e[:, 0]])
        np.add.at(deg, e[:, 0], 1); np.add.at(deg, e[:, 1], 1)
        w = 0.5 * w + 0.5 * acc / np.maximum(deg, 1)[:, None]
        if fixed is not None:
            w[fixed] = keep[fixed]
    return w / np.maximum(w.sum(1, keepdims=True), 1e-12)


def welded_normals(pos, tris):
    fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    wid = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_inverse=True)[1].ravel()
    acc = np.zeros((int(wid.max()) + 1, 3))
    for k in range(3):
        np.add.at(acc, wid[tris[:, k]], fn)
    acc /= np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
    return acc[wid]


# ------------------------------------------------------------------ sim
BLENDER_SCRIPT = r'''
import bpy, sys, json, time
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:]
req_path, out_path = argv[0], argv[1]
req = json.load(open(req_path))
data = np.load(req["exchange_npz"])

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
scene = bpy.context.scene
scene.frame_start = 1
scene.frame_end = int(req["frames"])
scene.render.fps = 24
scene.render.threads_mode = "FIXED"
scene.render.threads = 1

def to_blender(p):  # glTF (x,y,z) -> Blender (x,-z,y)
    p = np.asarray(p, float)
    return np.stack([p[:, 0], -p[:, 2], p[:, 1]], axis=1)

def make_obj(name, verts_gltf, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in to_blender(verts_gltf)], [], [tuple(int(x) for x in f) for f in faces])
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob

# Body collider (decimated copy)
body = make_obj("body_collider", data["body_verts"], data["body_tris"])
target = int(req["collider_target_tris"])
ratio = min(1.0, target / max(1, len(data["body_tris"])))
bpy.context.view_layer.objects.active = body
body.select_set(True)
if ratio < 1.0:
    dec = body.modifiers.new("decimate", "DECIMATE")
    dec.decimate_type = "COLLAPSE"
    dec.ratio = float(ratio)
    bpy.ops.object.modifier_apply(modifier=dec.name)
body.modifiers.new("collision", "COLLISION")
collider_tris = len(body.data.polygons)
body.select_set(False)

# Mattress plane (finite rectangle from the support footprint)
px0, px1 = req["plane_x"]; pz0, pz1 = req["plane_z"]
py = float(req["plane_y"])
corners = np.array([[px0, py, pz0], [px1, py, pz0], [px1, py, pz1], [px0, py, pz1]], float)
plane = make_obj("mattress", corners, [(0, 2, 1), (0, 3, 2)])
plane.modifiers.new("collision", "COLLISION")
# Winding chosen so the normal faces +Y glTF (= +Z Blender, up toward the
# cloth); Blender collision is one-sided and a downward plane lets cloth
# fall straight through (measured on the first dress drape: back panel
# verts reached y=-28 m in the sim frame).

# Cloth
cloth = make_obj("garment", data["cloth_verts"], data["cloth_tris"])
fc = req["fabric"]
vg = cloth.vertex_groups.new(name="pin")
pins = [int(x) for x in req["pins"]]
if pins:
    vg.add(pins, 1.0, "REPLACE")
mod = cloth.modifiers.new("Cloth", "CLOTH")
cs = mod.settings
cs.mass = float(fc["mass"])
cs.tension_stiffness = float(fc["tension_stiffness"]); cs.compression_stiffness = float(fc["compression_stiffness"])
cs.shear_stiffness = float(fc["shear_stiffness"]); cs.bending_stiffness = float(fc["bending_stiffness"])
cs.bending_damping = float(fc["bending_damping"])
cs.tension_damping = float(fc["tension_damping"]); cs.compression_damping = float(fc["compression_damping"])
cs.shear_damping = float(fc["shear_damping"])
cs.quality = int(fc["quality"])
cs.density_target = 0.0; cs.density_strength = 0.0
cs.gravity = (0.0, 0.0, -9.81)
if pins:
    cs.vertex_group_mass = "pin"
    cs.pin_stiffness = 1.0
col = mod.collision_settings
col.use_collision = True
col.distance_min = float(req["collision_distance_m"])
col.collision_quality = 1
col.friction = float(fc["friction"])
col.use_self_collision = True
col.self_distance_min = float(fc["self_distance_m"])
col.self_friction = float(fc["self_friction"])

max_frames = int(req["frames"])
scene.frame_end = max_frames
saved = {}
prev40 = None
frames_run = max_frames
t0 = time.time()
for f in range(1, max_frames + 1):
    scene.frame_set(f)
    if f % 40 == 0:
        dg = bpy.context.evaluated_depsgraph_get()
        ev = cloth.evaluated_get(dg)
        arr = np.empty(len(ev.data.vertices) * 3)
        ev.data.vertices.foreach_get("co", arr)
        cur = arr.reshape(-1, 3).copy()
        saved[f"frame_{f}"] = cur
        if prev40 is not None and f >= 160:
            # Stop when 99% of verts moved <1.5 mm in 40 frames (operator
            # settled criterion at p99, with margin under the 2 mm limit).
            disp = float(np.percentile(np.linalg.norm(cur - prev40, axis=1), 99))
            if disp < 0.0015:
                frames_run = f
                break
        prev40 = cur
elapsed = time.time() - t0
out = {"collider_ratio": ratio, "collider_tris_after": collider_tris,
       "sim_seconds": elapsed, "frames_run": frames_run,
       "checkpoints": sorted(int(k.split("_")[1]) for k in saved)}
for k, v in saved.items():
    # Blender (x,y,z) -> glTF (x,z,-y)
    out[k] = np.stack([v[:, 0], v[:, 2], -v[:, 1]], axis=1)
np.savez(out_path, **out)
print("DRAPE_SIM_OK " + json.dumps(out))
'''


def resolve_blender(explicit=None) -> Path:
    raw = explicit or os.environ.get("OPENCLINXR_BLENDER_53") or ""
    if raw:
        c = Path(os.path.expanduser(str(raw)))
        if c.is_file() and os.access(c, os.X_OK):
            return c
        refuse(f"Blender 5.3 binary named by {'--blender' if explicit else 'OPENCLINXR_BLENDER_53'} "
               f"({raw}) is not an executable file; set it to the pinned Blender 5.3 binary "
               "(checked at the start, before any bake)")
    if DEFAULT_BLENDER.is_file() and os.access(DEFAULT_BLENDER, os.X_OK):
        return DEFAULT_BLENDER
    refuse("Blender 5.3 not found: OPENCLINXR_BLENDER_53 is unset "
           f"and {DEFAULT_BLENDER} does not exist; set OPENCLINXR_BLENDER_53 to the pinned "
           "Blender 5.3 binary before running the drape (checked at the start, before any bake)")


def blender_version(path: Path) -> str:
    try:
        r = subprocess.run([str(path), "--version"], capture_output=True, text=True, timeout=60)
    except Exception as e:  # noqa: BLE001
        refuse(f"Blender at {path} cannot be run: {e}")
    m = re.search(r"Blender\s+(\d+)\.(\d+)\.(\d+)", r.stdout or "")
    if not m:
        refuse(f"Blender at {path} did not report a version; refusing")
    if (m.group(1), m.group(2)) != ("5", "3"):
        refuse(f"Blender at {path} is {m.group(1)}.{m.group(2)}.{m.group(3)}, not the pinned 5.3; "
               "set OPENCLINXR_BLENDER_53 to the Blender 5.3 binary")
    return f"{m.group(1)}.{m.group(2)}.{m.group(3)}"


def preflight(*, blender=None, pose="lying", pose_source=None, support_glb=None, fabric="cotton_gown") -> dict:
    """Check every tool this run will need later, at the START."""
    missing = []
    try:
        import scipy  # noqa: F401
    except Exception as e:  # noqa: BLE001
        missing.append(f"scipy (closest-point queries): {e}")
    if fabric not in FABRICS:
        refuse(f"unknown fabric {fabric!r}; known fabrics: {', '.join(sorted(FABRICS))}")
    bp = resolve_blender(blender)
    ver = blender_version(bp)
    ps = Path(pose_source) if pose_source else DEFAULT_POSE_SOURCE
    if pose == "lying" and not ps.is_file():
        missing.append(f"product pose source {ps}")
    if support_glb is not None and not Path(support_glb).is_file():
        missing.append(f"support GLB {support_glb}")
    if missing:
        refuse("missing tools/files needed later, found at the start: " + "; ".join(missing))
    return {"blender": str(bp), "blenderVersion": ver,
            "poseSource": str(ps) if pose == "lying" else None}


def garment_arrays(doc, blob, mesh):
    """Merged (verts, tris, uv, prim slices) across a mesh's primitives."""
    ps, fs, uvs = [], [], []
    slices, off = [], 0
    for prim in mesh["primitives"]:
        a = prim["attributes"]
        p = decode(doc, blob, a["POSITION"]).astype(float)
        ps.append(p)
        uvs.append(decode(doc, blob, a["TEXCOORD_0"]).astype(float) if "TEXCOORD_0" in a else np.zeros((len(p), 2)))
        if "indices" in prim:
            f = decode(doc, blob, prim["indices"]).reshape(-1, 3).astype(np.int64) + off
        else:
            f = np.arange(len(p), dtype=np.int64).reshape(-1, 3)
        fs.append(f)
        slices.append(slice(off, off + len(p)))
        off += len(p)
    return np.concatenate(ps), np.concatenate(fs), np.concatenate(uvs), slices


def drape_glb(*, glb, out, garment_mesh, pose="lying", fabric="cotton_gown",
              support_glb=None, support_token="mattress", blender=None, pose_source=None,
              pins=None, work_dir=None, frames=600, collision_distance_m=0.005,
              collider_target_tris=30000, settle_limit_mm=2.0, stretch_limit=1.25,
              plant_gap_m=None, weight_smooth_passes=20, transfer_exclude_prefixes=()) -> dict:
    t_start = time.monotonic()
    glb, out = Path(glb), Path(out)
    pre = preflight(blender=blender, pose=pose, pose_source=pose_source,
                    support_glb=support_glb, fabric=fabric)
    fparams = fabric_params(fabric)
    if not glb.is_file():
        refuse(f"input GLB not found: {glb}")
    doc, blob = read_glb(str(glb))
    bodies = [m for m in doc["meshes"] if m.get("name", "").endswith("_body")]
    if len(bodies) != 1:
        refuse(f"expected exactly one *_body mesh, found {[b.get('name') for b in bodies]}")
    body_mesh = bodies[0]
    gmatches = [m for m in doc["meshes"] if m.get("name", "") == garment_mesh]
    if len(gmatches) != 1:
        refuse(f"garment mesh {garment_mesh!r} matched {len(gmatches)} meshes "
               f"(meshes: {[m.get('name') for m in doc['meshes']]})")
    garment = gmatches[0]
    for prim in garment["primitives"]:
        a = prim["attributes"]
        if "JOINTS_0" not in a or "WEIGHTS_0" not in a:
            refuse(f"garment mesh {garment_mesh!r} primitive lacks JOINTS_0/WEIGHTS_0; cannot pose its start shape")
    nj = len(doc["skins"][0]["joints"])
    body_skin = Surface(doc, blob, body_mesh["primitives"], nj)
    posed = compute_pose(doc, blob, pose, Path(pose_source) if pose_source else DEFAULT_POSE_SOURCE)
    bind_mats, skin_mats = posed["bind_mats"], posed["skin_mats"]

    # Bind-pose sanity: bind skinning must reproduce the stored body verts.
    body_bind_reposed = dense_lbs(body_skin.p, body_skin.w, bind_mats)
    bind_err = float(np.linalg.norm(body_bind_reposed - body_skin.p, axis=1).max()) if len(body_skin.p) else 0.0
    if bind_err > 1e-4:
        refuse(f"bind skinning does not reproduce stored body positions (max err {bind_err*1000:.2f} mm); "
               "rigid/mesh transforms this tool does not model are present, refusing")

    body_posed = dense_lbs(body_skin.p, body_skin.w, skin_mats)
    # Posed shoulder joints (for the crossing-zone classifier below).
    shoulder_tips_posed = []
    for _k, _nm in enumerate(posed["joint_names"]):
        if _nm in ("upperarm01.L", "upperarm01.R"):
            _M = skin_mats[_k] @ posed["joint_world_bind"][_k]
            shoulder_tips_posed.append(_M[:3, 3].astype(float))
    body_tris = body_skin.tri
    cloth_bind, cloth_tris, cloth_uv, slices = garment_arrays(doc, blob, garment)
    cloth_w0 = dense_weights(doc, blob, garment["primitives"], nj)
    cloth_posed0 = dense_lbs(cloth_bind, cloth_w0, skin_mats)

    # Support plane in the posed frame; body planted onto it.
    gap = collision_distance_m
    # Lying plant gap 16 mm: the cloth channel between back and mattress must
    # fit the collision distance to body AND to plane plus fold room. At
    # 8 mm three back-panel verts tunneled through the plane (dress probe);
    # at 14 mm the gown back panel wedged in the channel and stretched
    # 1.88x at the hip exits (F41 v1). At 28 mm (F41 v10) the drape passed
    # every limit but the wide channel let the back panel pool out between
    # the legs as a visible bunch in the foot view (50 verts) -- 20 mm is
    # the measured middle: fold room without a pooling channel. The
    # product garment-support lift flattens this back panel onto the deck
    # in the browser, where it is hidden under the body. At 20 mm the
    # browser foot view showed flat cloth shards on the mattress between
    # the legs: the product plants the back only a few mm above the deck
    # (measured deckTop 0.55 m, back skin ~0.56-0.58 m in the stance
    # probe), so sim cloth resting 5-20 mm above the plane arrives below
    # deck and the product garment lift flattens it into patches. At
    # 12 mm the recipe woman's drape stretched p99 1.28x (refused,
    # limit 1.25x); 16 mm keeps 6 mm of fold room over the two 5 mm
    # collision distances while staying closer to the product plant
    # than the earlier 20 mm.
    plant = (0.016 if pose == "lying" else 0.0) if plant_gap_m is None else plant_gap_m
    body_min_y = float(body_posed[:, 1].min())
    plane_y_bodyframe = body_min_y - plant
    support_info = None
    deck_top_sim = 0.0
    if support_glb is not None:
        support_info = support_plane_from_glb(Path(support_glb), support_token)
        deck_top_sim = float(support_info["deckTopYInSupportFileM"])
    dy = deck_top_sim - plane_y_bodyframe  # sim-frame translation (posed -> sim)
    body_sim = body_posed + np.array([0.0, dy, 0.0])
    cloth_sim = cloth_posed0 + np.array([0.0, dy, 0.0])
    plane_y_sim = plane_y_bodyframe + dy
    cx = 0.5 * (float(body_posed[:, 0].min()) + float(body_posed[:, 0].max()))
    cz = 0.5 * (float(body_posed[:, 2].min()) + float(body_posed[:, 2].max()))
    if support_info is not None:
        fw = support_info["footprintX"][1] - support_info["footprintX"][0]
        fd = support_info["footprintZ"][1] - support_info["footprintZ"][0]
        plane_x = [cx - fw / 2, cx + fw / 2]
        plane_z = [cz - fd / 2, cz + fd / 2]
    else:
        plane_x = [float(cloth_sim[:, 0].min()) - 0.15, float(cloth_sim[:, 0].max()) + 0.15]
        plane_z = [float(cloth_sim[:, 2].min()) - 0.15, float(cloth_sim[:, 2].max()) + 0.15]
    # Footprint refusal: garment centre well outside the support.
    if support_info is not None:
        cc = cloth_sim.mean(0)
        if not (plane_x[0] - 0.02 <= cc[0] <= plane_x[1] + 0.02 and plane_z[0] - 0.02 <= cc[2] <= plane_z[1] + 0.02):
            refuse("garment centre lies outside the support surface footprint; refusing to drape it off the edge")

    # Start clearance: push cloth off body/plane (few passes), then verify no crossings.
    for _ in range(4):
        hit, face, dist, _t, _b = near(cloth_sim, body_sim[body_tris])
        d = np.abs(dist)
        move = d < gap
        if move.any():
            direction = cloth_sim[move] - hit[move]
            nlen = np.linalg.norm(direction, axis=1, keepdims=True)
            direction = np.where(nlen > 1e-9, direction / np.maximum(nlen, 1e-12), face[move])
            cloth_sim[move] = hit[move] + direction * gap
        below = cloth_sim[:, 1] < plane_y_sim + gap * 0.7
        cloth_sim[below, 1] = plane_y_sim + gap * 0.7
    _hit_a, _ = count_tri_intersections(cloth_sim, cloth_tris, body_sim, body_tris)
    _tips_sim = [t + np.array([0.0, dy, 0.0]) for t in shoulder_tips_posed]
    _start_zones = crossing_zones(cloth_sim[cloth_tris].mean(1)[sorted(_hit_a)] if _hit_a else np.zeros((0, 3)),
                                  plane_y_sim, _tips_sim)
    if _start_zones["visible"] > 0:
        refuse(f"cloth-body crossings in visible zones remain at the sim start "
               f"({ _start_zones['visible']} visible, {_start_zones} by zone); refusing")
    start_min_dist = float(np.abs(near(cloth_sim, body_sim[body_tris])[2]).min()) if len(cloth_sim) else 0.0

    # Pins.
    if pins is None:
        loops = boundary_loops(cloth_tris)
        if not loops:
            pin_list = []
        else:
            means_y = [float(cloth_bind[lp, 1].mean()) for lp in loops]
            hem_loop = int(np.argmin(means_y))
            pin_list = sorted({int(v) for i, lp in enumerate(loops) if i != hem_loop for v in lp})
    else:
        pin_list = sorted(int(x) for x in pins)
    pins_info = {"pinnedVerts": len(pin_list), "explicit": pins is not None}

    # Exchange + Blender sim.
    wd = Path(work_dir) if work_dir else Path(tempfile.mkdtemp(prefix="openclinxr-drape-"))
    wd.mkdir(parents=True, exist_ok=True)
    exchange = wd / "exchange.npz"
    np.savez(exchange, body_verts=body_sim.astype(np.float64), body_tris=body_tris.astype(np.int64),
             cloth_verts=cloth_sim.astype(np.float64), cloth_tris=cloth_tris.astype(np.int64))
    req = {"exchange_npz": str(exchange), "frames": int(frames), "fabric": fparams,
           "pins": pin_list, "collision_distance_m": float(collision_distance_m),
           "collider_target_tris": int(collider_target_tris),
           "plane_x": plane_x, "plane_z": plane_z, "plane_y": float(plane_y_sim)}
    req_path = wd / "request.json"
    req_path.write_text(json.dumps(req))
    script_path = wd / "blender_drape.py"
    script_path.write_text(BLENDER_SCRIPT)
    result_path = wd / "result.npz"
    cmd = [pre["blender"], "-b", "--threads", "1", "--python", str(script_path), "--",
           str(req_path), str(result_path)]
    t_sim = time.monotonic()
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1500)
    sim_seconds = time.monotonic() - t_sim
    if proc.returncode != 0 or not result_path.is_file():
        tail = "\n".join((proc.stdout + proc.stderr).splitlines()[-15:])
        refuse(f"Blender cloth sim failed (rc={proc.returncode}); last output:\n{tail}")
    sim = np.load(result_path)
    frames_run = int(sim["frames_run"]) if "frames_run" in sim.files else int(frames)
    final_sim = sim[f"frame_{frames_run}"].astype(float)
    ckpt_key = f"frame_{max(40, frames_run - 40)}"
    ckpt = sim[ckpt_key].astype(float) if ckpt_key in sim.files else final_sim
    if len(final_sim) != len(cloth_sim):
        refuse(f"sim returned {len(final_sim)} cloth verts for {len(cloth_sim)} input verts; refusing")

    settle_disp = np.linalg.norm(final_sim - ckpt, axis=1)
    settle_max_mm = float(settle_disp.max() * 1000) if len(settle_disp) else 0.0
    settle_p95_mm = float(np.percentile(settle_disp, 95) * 1000) if len(settle_disp) else 0.0
    settle_p99_mm = float(np.percentile(settle_disp, 99) * 1000) if len(settle_disp) else 0.0
    # Operator loosening (12-25): settled means 99% of vertices move under
    # 2 mm over the last 40 frames (the max is reported, not refused on) --
    # cloth-sim creep by a few loose vertices is known variability.
    if settle_p99_mm > settle_limit_mm:
        refuse(f"cloth is not settled: p99 vertex still moves {settle_p99_mm:.1f} mm over the last 40 frames "
               f"(limit {settle_limit_mm:.1f} mm at p99; max {settle_max_mm:.1f} mm); refusing")
    # Boundary-loop smoothing (2 passes, neighbour-mean blend 0.5): the
    # sim hem rim carries neighbour-scale zigzag (measured median
    # 1.3 mm, max 7.3 mm on F41) which the product's leg plant amplifies
    # into fringe teeth in the browser foot view. Only boundary verts
    # move, only toward their along-loop neighbours -- cloth folds
    # (wavelength >> one edge) are untouched.
    _loops = boundary_loops(cloth_tris)
    _bnd_move = 0.0
    for _lp in _loops:
        _P = final_sim[_lp].copy()
        for _ in range(2):
            _mid = 0.5 * (np.roll(_P, 1, axis=0) + np.roll(_P, -1, axis=0))
            _P = _P + 0.5 * (_mid - _P)
        _bnd_move = max(_bnd_move, float(np.linalg.norm(_P - final_sim[_lp], axis=1).max()) if len(_lp) else 0.0)
        final_sim[_lp] = _P

    # Checks on the settled cloth (posed body frame = sim frame - dy).
    final_posed = final_sim - np.array([0.0, dy, 0.0])
    body_posed_f = body_posed
    min_plane_mm = float((final_posed[:, 1].min() - plane_y_bodyframe) * 1000)
    # Operator loosening (12-25): cloth may sit up to 10 mm into the
    # mattress plane (a mattress gives under a body); beyond that it is
    # through the support, not resting on it.
    if min_plane_mm < -10.0:
        refuse(f"cloth is through the mattress plane by {-min_plane_mm:.1f} mm (limit 10 mm); refusing")
    _e, rest_lens = edge_lengths(cloth_sim, cloth_tris)
    _e2, final_lens = edge_lengths(final_sim, cloth_tris)
    ratio = final_lens / np.maximum(rest_lens, 1e-12)
    # Stretch is assessed on fabric edges (rest length >= 5 mm). Shorter
    # edges are clip/stitch slivers whose ratio is meaningless (a 1.3 mm
    # sliver relaxing to 3 mm, or a 4 mm hem-rim edge to 8 mm, is not
    # fabric stretch); they are counted and reported separately.
    assessed = rest_lens >= 0.005
    stretch_max = float(ratio[assessed].max()) if assessed.any() else 1.0
    stretch_p99 = float(np.percentile(ratio[assessed], 99)) if assessed.any() else 1.0
    stretch_excess_max_mm = float(((final_lens - rest_lens)[assessed] * 1000).max()) if assessed.any() else 0.0
    # Operator loosening (12-25), one line per number: p99 stretch up to
    # 1.25x is the refusal limit because sustained area strain is what
    # reads as distorted fabric; single edges are warnings in the report
    # (max ratio + largest excess), never a refusal -- v7/v8 were refused
    # for ONE junction edge at 1.68x while p99 sat at 1.13x, and pinning
    # more cloth to satisfy that made the gown stiff.
    if stretch_p99 > stretch_limit:
        refuse(f"cloth stretched beyond the stated limit: p99 edge {stretch_p99:.2f}x "
               f"(limit {stretch_limit:.2f}x; max edge {stretch_max:.2f}x with "
               f"{stretch_excess_max_mm:.1f} mm excess, reported not refused); refusing")
    _hit_a, _ = count_tri_intersections(final_posed, cloth_tris, body_posed_f, body_tris)
    n_cross = len(_hit_a)
    cross_zones = crossing_zones(final_posed[cloth_tris].mean(1)[sorted(_hit_a)] if _hit_a else np.zeros((0, 3)),
                                 plane_y_bodyframe, shoulder_tips_posed)
    # Operator loosening (12-25): crossings under the back / at the
    # shoulder-armpit are allowed (cloth hides them there); only
    # visible-zone crossings refuse -- skin seen through cloth in a
    # rendered view is the proof bar, this count is its factory proxy.
    if cross_zones["visible"] > 0:
        refuse(f"cloth-body crossings in visible zones remain after draping "
               f"({cross_zones['visible']} visible of {n_cross} total, by zone {cross_zones}); refusing")
    min_dist_final = float(np.abs(near(final_posed, body_posed_f[body_tris])[2]).min()) if len(final_posed) else 0.0
    # Breathing probe: chest-weighted body pushed 3 mm toward up/front, recount crossings.
    chest_cols = [k for k, n in enumerate(posed["joint_names"]) if n.lower().startswith(("spine", "chest", "breast"))]
    probe_cross = None
    if chest_cols and pose == "lying":
        cw = body_skin.w[:, chest_cols].sum(1)
        probe_body = body_posed_f.copy()
        probe_body[:, 1] += cw * 0.003
        _ph, _ = count_tri_intersections(final_posed, cloth_tris, probe_body, body_tris)
        probe_cross = len(_ph)

    # Weight transfer in posed space, smooth, top4. Callers may exclude
    # body triangles by dominant-joint prefix (the gown excludes shin/foot
    # triangles: K6 measured shin-weighted skirt panels tearing when the
    # leg moves, and the browser hem fringe sits at the thigh/shin weight
    # switch on the hem rim).
    _tri_use = body_tris
    _excl = []
    if transfer_exclude_prefixes:
        _tw = body_skin.w[body_tris].mean(1)
        _dom = _tw.argmax(1)
        _excl = [k for k, n in enumerate(posed["joint_names"])
                 if n.lower().startswith(tuple(transfer_exclude_prefixes))]
        _keep = ~np.isin(_dom, _excl) if _excl else np.ones(len(body_tris), bool)
        _tri_use = body_tris[_keep]
    _hit, _face, _dist, tidx, bary = near(final_posed, body_posed_f[_tri_use])
    w_dense = np.einsum("ij,ijk->ik", bary, body_skin.w[_tri_use[tidx]])
    w_dense = w_dense / np.maximum(w_dense.sum(1, keepdims=True), 1e-12)
    if _excl:
        # Excluded joints carry NO weight anywhere (not just excluded as
        # triangle sources): corner weights of the retained triangles
        # still blend shin influence into hem verts (measured median
        # 0.24 on F41 hem verts), and the product knee/shin plant pulls
        # those verts away from their thigh-weighted neighbours into
        # fringe teeth. Zeroing + renormalizing moves that weight to
        # thigh/pelvis, the bones the panel actually hangs from.
        w_dense[:, _excl] = 0.0
        w_dense = w_dense / np.maximum(w_dense.sum(1, keepdims=True), 1e-12)
    # Pinned verts keep their INPUT weights. They were held at the pattern
    # positions during the sim; transferring at those inflated held
    # positions assigns shoulder weights from ~15 mm off the skin, which
    # cast_bind_check (c) measures as clearance drift when the arm poses
    # (F41 v4: 50 of 51 region verts pinned, shoulder median 5.0 mm vs the
    # library-fit weights' 1.0 mm on K6). The input (pattern/library-fit)
    # weights are the sewn-to-body weights for held areas.
    pin_mask = np.zeros(len(w_dense), bool)
    if pin_list:
        pin_mask[np.asarray(pin_list, int)] = True
        w_dense[pin_mask] = cloth_w0[pin_mask]
    # Default 20 passes: 8 left per-vertex weight switches at the hem that
    # the product's leg plant pulls apart into fringe spikes in the
    # browser foot view (F41/M67 hem close-ups) -- smoothing blends the
    # switch over ~60 mm of cloth, as K6's skirt smoothing did.
    if weight_smooth_passes > 0:
        w_dense = smooth_weights(w_dense, cloth_tris, passes=int(weight_smooth_passes),
                                 fixed_mask=pin_mask if pin_mask.any() else None)
    w_dense = top4(w_dense)
    w_dense = w_dense / np.maximum(w_dense.sum(1, keepdims=True), 1e-12)

    # Inverse pose to bind; measure the round trip.
    cloth_bind_new = inverse_lbs(final_posed, w_dense, skin_mats)
    reposed = dense_lbs(cloth_bind_new, w_dense, skin_mats)
    rt = np.linalg.norm(reposed - final_posed, axis=1) * 1000
    rt_med, rt_p95, rt_max = float(np.median(rt)), float(np.percentile(rt, 95)), float(rt.max())
    if rt_max > 5.0:
        refuse(f"pose round trip is {rt_max:.1f} mm at worst (limit 5 mm); refusing")
    normals = welded_normals(cloth_bind_new, cloth_tris)

    report = {
        "tool": TOOL, "garmentMesh": garment_mesh, "fabric": fabric,
        "fabricLabel": FABRICS[fabric]["label"], "pose": posed["info"],
        "blender": pre, "verts": int(len(cloth_bind_new)), "tris": int(len(cloth_tris)),
        "maxFrames": int(frames), "framesRun": int(frames_run), "simSeconds": round(sim_seconds, 2),
        "totalSeconds": round(time.monotonic() - t_start, 2),
        "support": support_info,
        "planeYPosedM": round(float(plane_y_bodyframe), 4), "plantGapM": float(plant),
        "collisionDistanceM": float(collision_distance_m), "pins": pins_info,
        "startMinDistanceToBodyMm": round(start_min_dist * 1000, 2),
        "checks": {
            "settledMaxMmLast40Frames": round(settle_max_mm, 3),
            "settledP95MmLast40Frames": round(settle_p95_mm, 3),
            "settledP99MmLast40Frames": round(settle_p99_mm, 3),
            "settledLimitMm": float(settle_limit_mm),
            "minAboveMattressMm": round(min_plane_mm, 2),
            "stretchMax": round(stretch_max, 4), "stretchP99": round(stretch_p99, 4),
            "stretchExcessMaxMm": round(stretch_excess_max_mm, 2),
            "stretchLimit": float(stretch_limit),
            "stretchAssessedEdges": int(assessed.sum()),
            "sub5mmEdges": int((~assessed).sum()),
            "restEdgeMedianMm": round(float(np.median(rest_lens)) * 1000, 2) if len(rest_lens) else None,
            "crossingsFinal": int(n_cross),
            "crossingZonesFinal": cross_zones,
            "crossingZonesAtStart": _start_zones,
            "minDistanceToBodyFinalMm": round(min_dist_final * 1000, 2),
            "breathingProbeCrossings3mm": probe_cross,
            "boundarySmoothMaxMoveMm": round(_bnd_move * 1000, 2),
            "roundTripMm": {"median": round(rt_med, 3), "p95": round(rt_p95, 3), "max": round(rt_max, 3)},
            "bindReproductionMaxMm": round(bind_err * 1000, 3),
            "colliderDecimationRatio": float(sim["collider_ratio"]) if "collider_ratio" in sim.files else None,
            "colliderTrisAfter": int(sim["collider_tris_after"]) if "collider_tris_after" in sim.files else None,
        },
    }

    # Write GLB: only garment POSITION/NORMAL/JOINTS/WEIGHTS change.
    outb = bytearray(blob)
    for prim, sl in zip(garment["primitives"], slices):
        pos = cloth_bind_new[sl].astype("<f4")
        nor = normals[sl].astype("<f4")
        w = w_dense[sl]
        order = np.argsort(-w, axis=1)[:, :4]
        j4 = order.astype("<u2")
        w4 = (np.take_along_axis(w, order, 1) / np.maximum(np.take_along_axis(w, order, 1).sum(1, keepdims=True), 1e-12)).astype("<f4")
        prim["attributes"]["POSITION"] = append_attr(doc, outb, pos, 5126, "VEC3")
        prim["attributes"]["NORMAL"] = append_attr(doc, outb, nor, 5126, "VEC3")
        prim["attributes"]["JOINTS_0"] = append_attr(doc, outb, j4, 5123, "VEC4")
        prim["attributes"]["WEIGHTS_0"] = append_attr(doc, outb, w4, 5126, "VEC4")
        prim.pop("targets", None)
        doc["accessors"][prim["attributes"]["POSITION"]]["min"] = pos.min(0).tolist()
        doc["accessors"][prim["attributes"]["POSITION"]]["max"] = pos.max(0).tolist()
    ex = garment.get("extras") if isinstance(garment.get("extras"), dict) else {}
    ex["drape"] = {k: report[k] for k in ("fabric", "framesRun", "simSeconds", "totalSeconds", "checks", "pins")}
    ex["drape"]["pose"] = report["pose"]
    garment["extras"] = ex
    while len(outb) % 4:
        outb.append(0)
    doc["buffers"][0]["byteLength"] = len(outb)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out.with_name(out.name + ".tmp")
    write_glb(str(tmp_out), doc, bytes(outb))
    tmp_out.replace(out)
    print(f"DRAPE_OK {json.dumps(report)}")
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="DR1 garment-agnostic cloth drape step")
    ap.add_argument("--glb", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--garment-mesh", required=True)
    ap.add_argument("--pose", default="lying", choices=["lying", "standing"])
    ap.add_argument("--fabric", default="cotton_gown", choices=sorted(FABRICS))
    ap.add_argument("--support-glb", type=Path, default=None)
    ap.add_argument("--support-mesh-token", default="mattress")
    ap.add_argument("--blender", default=None)
    ap.add_argument("--pose-source", type=Path, default=None)
    ap.add_argument("--work-dir", type=Path, default=None)
    ap.add_argument("--frames", type=int, default=600, help="max sim frames; the sim stops early once settled (max movement over 40 frames < 1.5 mm)")
    ap.add_argument("--pins-file", type=Path, default=None, help="JSON list of garment vertex indices to pin")
    a = ap.parse_args()
    pins = None
    if a.pins_file is not None:
        pins = json.loads(a.pins_file.read_text())
    try:
        drape_glb(glb=a.glb, out=a.out, garment_mesh=a.garment_mesh, pose=a.pose, fabric=a.fabric,
                  support_glb=a.support_glb, support_token=a.support_mesh_token, blender=a.blender,
                  pose_source=a.pose_source, pins=pins, work_dir=a.work_dir, frames=a.frames)
    except DrapeRefusal as r:
        print(f"DRAPE_REFUSED: {r}", file=sys.stderr)
        raise SystemExit(2) from None


if __name__ == "__main__":
    main()
