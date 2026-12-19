#!/usr/bin/env python3
"""hairbox — the "hair model in a box".

One request in, one evaluated multi-LOD strand-hair asset out. See BOX.md for the contract.

    python3 tools/openclinxr/asset-pipeline/hair/hairbox/hairbox.py request.json --out out_dir [--max-iters 4] [--learn]

Request (JSON):
    {
      "description": "shoulder-length dark brown hair with a side part, slightly pulled back",
      "avatar": "humanoid.glb",                         # optional; default: mannequin skull
      "lods": [                                         # nearest first; last max_distance_m = null
        {"max_distance_m": 0.5, "strands": 40000, "physics": true, "gravity": true},
        {"max_distance_m": 2.0, "strands": 10000, "physics": true, "gravity": true},
        {"max_distance_m": 8.0, "strands": 2500,  "physics": false},
        {"max_distance_m": null, "guides_only": true, "physics": false}
      ],
      "overrides": {"style": "swept-back", "volume": 0.012},   # optional: pin any parameter
      "reference_envelope": "env.json"                  # optional: from hair_from_reference.py
    }

Inside the box: interpret -> (priors) -> groom -> bake -> EVALUATE -> refine with playbook rules
-> ... until every metric meets its target or --max-iters, then return the best iteration.
After returning, the harness LEARNS: rule effectiveness and per-(style, length) priors are
written back to playbook.json / priors.json, and the run is appended to runs.jsonl, so the
next request starts closer to done.
"""
import os
import argparse
import copy
import hashlib
import json
import math
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
import avatar as av_mod  # noqa: E402
import bake_hair as bh  # noqa: E402
import evaluate as ev  # noqa: E402
import hair_groom as hg  # noqa: E402
import interpret as interp_mod  # noqa: E402

STATE_DIR = os.environ.get("HAIRBOX_STATE", HERE)   # where playbook / priors / runs live
TUNABLES = ("guides", "volume", "hairline_density", "skull_inflate", "length_mul", "front_shift", "width_mul", "clump", "spread")
SEGMENTS_BY_RANK = (31, 15, 7, 7, 7, 7)
REF_CHILDREN = 40000                                # strand count the coverage targets were tuned at


def _load(name, default):
    p = os.path.join(STATE_DIR, name)
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    return copy.deepcopy(default)


def _save(name, obj):
    p = os.path.join(STATE_DIR, name)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=1, sort_keys=False)
        f.write("\n")
    os.replace(tmp, p)


class MannequinHead:
    """No avatar given: the canonical skull, no mesh."""
    def __init__(self):
        self.R = np.eye(3)
        self.centre = np.zeros(3)
        self.radii = hg.SKULL_RADII.copy()
        self.head_vertices = np.zeros((0, 3))
        self.head_triangles = np.zeros((0, 3), dtype=np.int64)
        self.neck_y = -hg.SKULL_RADII[1]
        self.sources = {"avatar": "none (mannequin skull)"}
        self.joints = {}


# ---------------------------------------------------------------------------------------------
# Parameters
# ---------------------------------------------------------------------------------------------
def initial_params(req, playbook, priors, interp):
    d = playbook["defaults"]
    style = req.get("overrides", {}).get("style", interp["style"])
    p = {
        "style": style,
        "length": interp["length"],
        "floor": interp["floor"],
        "color": interp["color"],
        "volume": interp["volume"] if interp["volume"] is not None else hg.STYLES[style]["volume"],
        "wave": interp["wave"],
        "hem": interp.get("hem", 0.04),
        "part_x": hg.STYLES[style]["part_x"],
        "pull_back": interp["pull_back"] if interp.get("pull_back") is not None else hg.STYLES[style]["pull_back"],
        "guides": d["guides"],
        "hairline_density": hg.STYLES[style].get("hairline_density", 1.0),
        "skull_inflate": 0.0,
        "length_mul": 1.0,
        "front_shift": 0.0,
        "width_mul": hg.STYLES[style].get("width_mul", 1.0),
        "clump": hg.STYLES[style].get("clump", 0.35),
        "spread": 0.0,
        "fringe": interp.get("fringe"),
        "fade": interp.get("fade"),
        "tie_u": interp.get("tie_u"),
        "strand_len": interp.get("strand_len"),
        "curl": interp.get("curl"),
        # Men's short cuts are defined by the style's strand length unless a length was named.
        "short_style": style in playbook["lexicon"].get("short_styles", ["crop"]) and not (
            interp.get("length_stated") and interp["length"] in ("long", "very-long", "shoulder")),
        "seed": d["seed"],
        "points": d["points"],
    }
    if p["curl"]:
        p["clump"] = 0.8            # curls form clumps; children must follow their guide's helix
        p["wave"] = 0.0
    if interp.get("part_side") == "right" and p["part_x"]:
        p["part_x"] = -abs(p["part_x"])
    key = f"{style}|{p['length']}" + (f"|fringe-{p['fringe']}" if p["fringe"] else "") + \
        ("|fade" if p["fade"] else "") + ("|curl" if p["curl"] else "")
    prior = priors.get(key) or priors.get(f"{style}|*")
    if prior:
        for k in TUNABLES:
            if k in prior["params"]:
                p[k] = prior["params"][k]
        g = prior.get("lod_gain", {}).get(lod_signature(req["lods"]))
        if g:
            p["lod_gain"] = list(g)
    for k, v in req.get("overrides", {}).items():
        p[k] = v
    return p, key, bool(prior)


def lod_signature(req_lods):
    """LOD gains are learned per LOD setup: they depend on strand counts and switch distances."""
    return ";".join("g" if l.get("guides_only") else f"{l.get('strands')}@{l.get('max_distance_m')}"
                    for l in req_lods)


def lod_table(req_lods, children, guides):
    """Request LODs -> bake_hair LOD tuples (src, strands, segments, widthScale, dist, dynamics)."""
    out = []
    for i, l in enumerate(req_lods):
        dist = l.get("max_distance_m")
        dist = float("inf") if dist is None else float(dist)
        if l.get("guides_only"):
            src, n = bh.LOD_SOURCE_GUIDES, guides
        else:
            src, n = bh.LOD_SOURCE_CHILDREN, min(int(l["strands"]), children)
        seg = int(l.get("segments", SEGMENTS_BY_RANK[min(i, len(SEGMENTS_BY_RANK) - 1)]))
        dyn = bh.lod_dynamics(l.get("physics", i < 2), l.get("gravity", True))
        out.append([src, n, seg, children / n, dist, dyn])
    if not math.isinf(out[-1][4]):
        raise SystemExit("hairbox: the last LOD must have max_distance_m = null (draw beyond)")
    for a, b in zip(out, out[1:]):
        if b[4] < a[4]:
            raise SystemExit("hairbox: LOD distances must increase")
    return out


# ---------------------------------------------------------------------------------------------
# Build one candidate
# ---------------------------------------------------------------------------------------------
# Share of guides whose silhouette clamp fights the head mesh above which the groom uses the ellipsoid.
MESH_CONFLICT_MAX = 0.05
SHELL_INSET = 0.001      # metres: the runtime kernel adds 1 mm clearance to the SKUL radii, so the net shell is the mesh


def build(p, req, head, path, envelope=None):
    canon = hg.SKULL_RADII
    radii = head.radii * (1.0 + p["skull_inflate"])
    scale = radii / canon
    floor = p["floor"]
    # Grooming happens on the avatar's own skull: floors are head-relative (scaled by the skull's
    # height), strand lengths metric -- long enough to reach the scaled floor.
    length_hi = ((0.10 + max(0.0, -floor)) * scale[1] + 0.03) * p["length_mul"]
    env = {"lowest_hair_y": floor, "length": [0.85 * length_hi, length_hi]}
    # Short cuts are defined by strand length, not by where the hair ends: no hem line.
    short = p.get("short_style") or p["style"] == "crop" or p.get("strand_len")
    if short:
        lo, hi = hg.STYLES[p["style"]]["length"] if (p.get("short_style") or p["style"] == "crop") \
            else p["strand_len"]
        env = {"lowest_hair_y": -0.6, "length": [lo * p["length_mul"], hi * p["length_mul"]]}
    if envelope:
        env.update({k: envelope[k] for k in ("half_width", "front", "back") if k in envelope})
        env["lowest_hair_y"] = envelope.get("lowest_hair_y", floor)
    ov = {"volume": p["volume"], "wave": p["wave"], "part_x": p["part_x"], "hem": p["hem"],
          "pull_back": p["pull_back"],
          "hairline_density": p["hairline_density"], "front_shift": p["front_shift"]}
    for k in ("rim_hug", "rim_join", "front_band_density", "rim_clamp",
                "cover_full", "cover_extra", "cover_grid_density", "side_hug",
                "sleek_hug", "sleek_cap", "sleek_rel", "tie_radius"):
        if p.get(k):
            ov[k] = p[k]
    if p.get("spread"):
        ov["spread"] = p["spread"]
    if p.get("fringe"):
        ov["fringe"] = p["fringe"]
    if p.get("fade"):
        ov["fade"] = {k: v for k, v in p["fade"].items() if k != "kind"}
    if p.get("curl"):
        ov["curl"] = {"radius": p["curl"]["radius"], "period": p["curl"]["period"]}
    if p.get("length") == "short" and not p.get("short_style") and "back_ratio" not in hg.STYLES[p["style"]]:
        ov["back_ratio"] = 0.7          # short versions of any cut are scissored shorter at the back
    if p.get("tie_u"):
        ov["tie"] = tuple(p["tie_u"])
    # Realistic heads (cranium-cap fit): hairline at its metric height above the brow line.
    if str(getattr(head, "sources", {}).get("skull", "")).startswith("cap("):
        ov["hairline_k"] = float(np.clip(hg.SKULL_RADII[1] / radii[1], 0.7, 1.45)) * float(p.get("hairline_mul", 1.0))
    if p.get("part_half"):
        ov["part_half"] = p["part_half"]
    info = {}
    body = getattr(head, "body_outline", None) if p.get("spread") else None
    surface = shell = None
    if len(head.head_triangles) and p.get("direct_mesh", not os.environ.get("NOMESH")):
        key = tuple(np.round(radii, 6)) + (bool(os.environ.get("NOSHELL")), bool(os.environ.get("NOGROOMSHELL")))
        cache = getattr(head, "_surface_cache", None)
        if cache is None or cache[0] != key:
            # One head shell (star-shaped, from rays through the mesh) is baked as the SHEL chunk:
            # runtime collision and the preview's scalp occluder. The groom's hanging hair below
            # the cranium collides with it too (MeshSurface blend), so it lies on the real nape;
            # NOGROOMSHELL=1 reverts that part to the skull ellipsoid for A/B runs.
            shell = None if os.environ.get("NOSHELL") else hg.build_shell(
                head.head_vertices, head.head_triangles, radii, (0.0, 0.0, 0.0), inset=SHELL_INSET)
            cache = (key, hg.MeshSurface(radii, (0.0, 0.0, 0.0), head.head_vertices, head.head_triangles,
                                         shell=shell if not os.environ.get("NOGROOMSHELL") else None), shell)
            head._surface_cache = cache
        surface, shell = cache[1], cache[2]
    curves, _ = hg.groom(p["style"], int(p["guides"]), seed=int(p["seed"]), envelope=env, overrides=ov,
                         info=info, skull_radii=radii, surface=surface, body=body)
    if surface is not None and info.get("envelope_conflict", 0.0) > MESH_CONFLICT_MAX:
        # The head mesh stands where the style silhouettes (ellipsoid-relative) say hair cannot
        # be: a stylised or boxy head. Strands grooming on it would pile up on a wall or jump, so
        # use the ellipsoid, which bounds the mesh, and no shell: it was measured from the same
        # mesh and would only expose the gap between that and the ellipsoid hair.
        info = {}
        curves, _ = hg.groom(p["style"], int(p["guides"]), seed=int(p["seed"]), envelope=env, overrides=ov,
                             info=info, skull_radii=radii, body=body)
        surface = shell = None
    intent = info["intent"]
    intent["strand_len"] = list(env["length"]) if short else None
    points = int(p["points"])
    if p.get("curl"):
        # >= 6 samples per curl turn on the longest strands (capped).
        longest = max(float(np.linalg.norm(np.diff(c, axis=0), axis=1).sum()) for c in curves)
        points = int(np.clip(np.ceil(6 * longest / p["curl"]["period"]) + 1, points, 64))   # HAIR_MAX_P
    guides = np.stack([bh.resample(c, points) for c in curves])
    ties = info.get("tie_arc") or [None] * len(curves)
    free = np.stack([bh.guide_free_param(c, points, ta) for c, ta in zip(curves, ties)])   # w: 0 = pinned
    guides = guides.astype(np.float32).astype(np.float64)

    lods_req = req["lods"]
    children = max(int(l["strands"]) for l in lods_req if not l.get("guides_only"))
    children = int(p.get("children", children))
    rng = np.random.default_rng(int(p["seed"]))
    # Children never blend guides combed in very different directions -- that would fill in a
    # real part. Short cuts with no part fan out from the whorl in every direction, and the same
    # rule leaves radial "partings" there: let them blend across wider angles.
    part_dot = p.get("part_dot", 0.15 if (p.get("part_x") is not None or not p.get("short_style")) else -0.3)
    # Child length jitter: the calm 0.10 applies to the loose straight family only
    # (the same explicit coherent_fields setting hair_groom uses); every other
    # style keeps the original 0.15, gathered styles included.
    _loose = bool(p.get("coherent_fields", hg.STYLES[p["style"]].get("coherent_fields")))
    kids = bh.build_children(guides, children, rng, 0.10 if _loose else 0.15, part_dot=part_dot,
                             layout=p.get("child_layout", "hull"), centre=(0.0, 0.0, 0.0),
                             length_compat=float(p.get("length_compat", 0.0)))
    lods = lod_table(lods_req, children, len(guides))
    if p.get("curl"):
        # Nearest LOD resolves the curls, coarser ones less -- within the per-eye vertex budget
        # (ribbon verts = strands x (segments + 1) x 2): capping segments keeps the strand count,
        # which coverage needs, instead of the budget rule cutting children afterwards.
        budget = float(p.get("_budget", 3e6))
        for i, l in enumerate(lods):
            want = int(min(points - 1, max(l[2], (points - 1) // (2 ** i))))
            cap = int(budget / (2.0 * max(l[1], 1))) - 1
            l[2] = int(max(min(want, cap), min(l[2], want)))
    gains = p.get("lod_gain", [1.0] * len(lods))
    for i, l in enumerate(lods):
        l[3] *= gains[i] if i < len(gains) else 1.0
    # Same coverage per scalp area on any head size: width follows the skull's surface area.
    area_ratio = (radii[0] * radii[1] + radii[1] * radii[2] + radii[0] * radii[2]) / \
                 (canon[0] * canon[1] + canon[1] * canon[2] + canon[0] * canon[2])
    # Coverage ~ width x count: a smaller strand budget gets proportionally wider ribbons (capped,
    # very wide ribbons read as flat cards), so the look does not depend on the budget.
    budget_comp = float(np.clip(REF_CHILDREN / children, 1.0, 2.5))
    width = 0.00012 * area_ratio * budget_comp * p.get("width_mul", 1.0)
    sk = shell if shell is not None else hg.Skull(radii, (0.0, 0.0, 0.0))
    tint_margin = hg.STYLES[p["style"]].get("tint_margin", 0.03)
    hl = hg.hairline_bins(sk, guides[:, 0], margin=tint_margin)
    if p.get("tie_u"):
        # Front tint band (tied styles only): hairline_bins takes the lowest root
        # in each bin window, so sideburn-extension roots at az~62 deg drag the
        # +-56 deg bins far below the forehead hairline curve, and linear
        # interpolation between bin centres then paints tint ~12 mm below the
        # actual roots at az~45 deg -- a pale headband strip along the temple
        # diagonal where no strands cover. Clamp the front bins (|centre| <=
        # 67.5 deg) to the hairline curve itself: tint then stops at the roots.
        for b in range(len(hl)):
            centre = -np.pi + (b + 0.5) * 2 * np.pi / len(hl)
            if abs(np.degrees(centre)) <= 67.5:
                hl[b] = max(hl[b], float(hg.hairline_at(centre)) + 0.02 - tint_margin)
    fd = p.get("fade") or {}
    if fd.get("kind") in ("skin", "bald") or fd.get("min_len", 1.0) <= 0.0015:
        # Skin fade: bare skin at the bottom. Start the scalp tint halfway up the fade, so the
        # lower half reads as skin and the tint (stubble) blends in above it.
        centres = np.linspace(-np.pi, np.pi, len(hl) + 1)[:-1] + np.pi / len(hl)
        for b, az in enumerate(centres):
            if abs(np.degrees(az)) > 45:
                h0 = float(hg.hairline_at(az))
                top = h0 + fd["width"] if "width" in fd else fd.get("top", h0 + 0.3)
                hl[b] = max(hl[b], h0 + 0.5 * (top - h0))
        intent["skin_fade"] = True
    # Requests may lower the global displacement for sleek styles.  The format has one frizz
    # value for the whole groom, so a hairline-only value cannot be represented in CXRHair v2.
    frizz = float(p.get("frizz", 0.004)) * scale.mean()
    if surface is not None:
        guides, nlift = lift_guides_off_mesh(guides, kids, p.get("clump", 0.35), frizz,
                                             head.head_vertices, head.head_triangles, head.neck_y,
                                             face_radius=0.040 if _loose else 0.010)
        intent["child_lift_points"] = nlift
    bh.write_cxrhair(path, guides, kids, lods, width, 0.3, p.get("clump", 0.35), frizz, (sk, hl, 0.9), free=free)
    no_hem = short or hg.STYLES[p["style"]].get("bun")      # a bun has no hem: length is wound up
    return {"floor_local": None if no_hem else floor * scale[1], "guides": len(guides), "children": children,
            "lods": lods, "radii": radii, "intent": intent}


CHILD_CLEARANCE = -0.0035   # metres a child strand may sit inside the head mesh (evaluate.py counts 4 mm)
CHILD_LIFT_MAX = 0.006


def lift_guides_off_mesh(guides, kids, clump, frizz, V, F, neck_y=None, iters=None,
                         face_radius=0.010, max_total_lift_m=None, spread="vector"):
    # Defaults preserve both lineages: shipped styles take main's vector-smoothed
    # lift (iters=6); the gathered caller passes spread="mean" and takes the
    # H6b scalar-mean lift capped in total (iters=3).
    """Frizz (and clump) displace children by a few millimetres in any direction, ignoring the
    head: a sleek strand grown 1 mm off the skin gets its frizz pushed into the scalp. Lift the
    guide points under any child point inside the head mesh, along the mesh normal, until its
    children clear it. Roots never move (the scalp attachment). Returns guides, points lifted.

    Optional gathered-style correction (generate.py Blender path only; the default
    is the historical behaviour other styles keep byte-identical): cap the TOTAL
    lift any guide point receives over all iterations at `max_total_lift_m`, so a
    sleek groom already lying 2 mm off the skin is not walked centimetres off
    the crown by repeated frizz-penetration iterations, and spread each lift
    along the strand by a 3-point mean instead of a 5-point max (the max spread
    propagated one deep point's lift to its neighbours)."""
    from scipy.spatial import cKDTree
    V, F = np.asarray(V, float), np.asarray(F)
    nv = ev._vertex_normals(V, F)
    tree = cKDTree(V)
    G, P = guides.shape[0], guides.shape[1]
    ch = np.asarray([c[:5] for c in kids], dtype=np.float64)
    gi = ch[:, :3].astype(np.int64)
    ls = np.asarray([c[6] for c in kids])
    ts = np.linspace(0.0, 1.0, 2 * P - 1)
    lifted = np.zeros((G, P), bool)
    cum_lift = np.zeros((G, P))
    ymin = -1e9 if neck_y is None else neck_y
    if iters is None:
        iters = 3 if spread in ("mean", "max") else 6
    for _ in range(iters):
        flat = bh.children_points(guides, kids, ts, clump, frizz).reshape(-1, 3)
        d, j = tree.query(flat)
        # Only points within 10 mm of a vertex: farther away the nearest-vertex plane
        # sign is meaningless (a hanging point beside the neck sits in some vertex's
        # back half-space while being in free air), and lifting those points along
        # unrelated normals is what put isolated spikes into the hanging hair.
        # Exception (loose family, `face_radius`): points in front of the face
        # sides keep the old 40 mm acceptance - their lift along the cheek
        # normals is what lays the front hair over the temple/ear skin; behind
        # the ears the strict 10 mm rule stands.
        # Gathered path kept its H6b 40 mm acceptance; shipped styles keep main's rule.
        near = ((d < 0.04) if spread in ("mean", "max") else (d < 0.010)) & (flat[:, 1] > ymin)
        if spread not in ("mean", "max") and face_radius > 0.010:
            face = (flat[:, 2] > 0.0) & (flat[:, 1] > -0.09) & (flat[:, 1] < 0.03) & (np.abs(flat[:, 0]) > 0.04)
            near |= (d < face_radius) & face & (flat[:, 1] > ymin)
        sd = np.einsum("ij,ij->i", flat - V[j], nv[j])
        need = np.where(near, CHILD_CLEARANCE - sd, 0.0).reshape(len(kids), len(ts))
        if need.max() <= 0.0:
            break
        need = np.minimum(need, CHILD_LIFT_MAX)
        lift = np.zeros((G, P))
        ci, ti = np.nonzero(need > 0)
        x = np.clip(ts[ti] * ls[ci], 0, 1) * (P - 1)
        i0 = np.minimum(np.floor(x).astype(np.int64), P - 2)
        for k in range(3):
            for i in (i0, i0 + 1):
                np.maximum.at(lift, (gi[ci, k], i), need[ci, ti])
        if spread in ("mean", "max"):
            # Scalar spread (H6b gathered path): mean/max along the strand, total cap, direct add.
            if spread == "mean":
                pad = np.pad(lift, ((0, 0), (1, 1)), mode="edge")
                lift = (pad[:, :-2] + pad[:, 1:-1] + pad[:, 2:]) / 3.0
            else:
                pad = np.pad(lift, ((0, 0), (2, 2)), mode="edge")
                lift = np.max(np.stack([pad[:, o:o + P] for o in range(5)]), axis=0)
            lift[:, 0] = 0.0
            if max_total_lift_m is not None:
                lift = np.minimum(lift, np.clip(max_total_lift_m - cum_lift, 0.0, None))
                cum_lift = cum_lift + lift
            _, jg = tree.query(guides.reshape(-1, 3))
            guides = guides + (lift.reshape(-1, 1) * nv[jg]).reshape(G, P, 3)
            lifted |= lift > 0
            continue
        # Smooth the displacement *vectors* along each strand (a lifted point must
        # not kink the guide, and neighbouring points must not jump between vertex
        # normals); roots stay put. The old max-dilation turned every need into a
        # flat plateau with abrupt edges, which read as sawtooth bumps at the
        # silhouette. Iterations above top the lift back up after smoothing.
        _, jg = tree.query(guides.reshape(-1, 3))
        disp = (lift.reshape(-1, 1) * nv[jg]).reshape(G, P, 3)
        for _ in range(2):
            pad = np.pad(disp, ((0, 0), (2, 2), (0, 0)), mode="edge")
            disp = sum(w * pad[:, o:o + P] for o, w in enumerate((1.0, 2.0, 3.0, 2.0, 1.0))) / 9.0
        disp[:, 0] = 0.0
        mag = np.linalg.norm(disp, axis=2, keepdims=True)
        disp = disp * np.minimum(1.0, CHILD_LIFT_MAX / np.maximum(mag, 1e-12))
        guides = guides + disp
        lifted |= lift > 0
    return guides, int(lifted.sum())


# ---------------------------------------------------------------------------------------------
# Refinement
# ---------------------------------------------------------------------------------------------
def failures(metrics, targets):
    out = {}
    for name, c in (metrics.get("conformance") or {}).items():
        if not c["pass"]:
            out[f"conformance:{name}"] = max(float(metrics.get(f"conformance:{name}", 1.0)), 1e-3) + 1.0
    for k, t in targets.items():
        if k in ("verts_per_eye_budget", "conformance_err"):
            continue
        if k in metrics and metrics[k] > t:
            out[k] = metrics[k] / max(t, 1e-9)
    if metrics.get("verts_over_budget", 0) > 0:
        out["verts_over_budget"] = 1.0 + metrics["verts_over_budget"]
    return out


def score(fails):
    return sum(min(v, 5.0) for v in fails.values())


def rule_context(p):
    """Rule statistics are kept per hair class: what fixes long hair can hurt a chin bob."""
    return "short" if p.get("length") in ("short", "chin") else "long"


def _skey(rid, ctx):
    return f"{rid}@{ctx}"


def choose_rules(fails, playbook, p, tried):
    stats = playbook.setdefault("rule_stats", {})
    ctx = rule_context(p)
    chosen = []
    for metric in sorted(fails, key=lambda k: -fails[k]):
        rules = sorted((r for r in playbook["rules"] if r["metric"] == metric),
                       key=lambda r: (r["priority"], -_rate(stats.get(_skey(r["id"], ctx)))))
        for r in rules:
            st = stats.get(_skey(r["id"], ctx), {})
            if st.get("disabled"):
                continue
            if not _can_apply(r["action"], p):
                continue
            if (r["id"], metric) in tried and tried[(r["id"], metric)] >= 3:
                continue
            chosen.append((r, metric))
            break
    return chosen


def _rate(st):
    if not st or not st.get("applied"):
        return 0.5
    return st["improved"] / st["applied"]


def _can_apply(a, p):
    if "fit" in a:
        return True
    v = p.get(a["param"], 0.0) or 0.0
    if "mul" in a:
        return v * a["mul"] <= a.get("max", float("inf")) + 1e-12 if a["mul"] > 1 else v * a["mul"] >= a.get("min", -float("inf"))
    if "add" in a:
        nv = v + a["add"]
        return (a["add"] > 0 and nv <= a.get("max", float("inf")) + 1e-12) or (a["add"] < 0 and nv >= a.get("min", -float("inf")) - 1e-12)
    return False


def apply_rule(r, p, metrics, built):
    a = r["action"]
    k = a["param"]
    if a.get("fit") == "lod_pop":
        # Scale each coarser LOD's width by the measured coverage ratio (square-root damped).
        gains = list(p.get("lod_gain", [1.0] * len(built["lods"])))
        ratios = metrics.get("lod_cov_ratio") or [1.0 - x for x in metrics.get("lod_pops", [])]
        obs = p.setdefault("_lod_obs", {})
        for i, pop in enumerate(metrics.get("lod_pops", [])):
            if i >= len(ratios) or ratios[i] <= 0:
                continue
            hist = obs.setdefault(str(i + 1), [])
            hist.append((gains[i + 1], ratios[i]))
            if pop <= 0.05:
                continue
            # Coverage saturates with width, so a fixed correction crawls. Secant step on
            # log(gain) through this LOD's own history; plain ratio step until there are two
            # points. A coarser LOD that covers MORE than the finer one gets narrower.
            (g0, r0), (g1, r1) = (hist[-2], hist[-1]) if len(hist) >= 2 else ((None, None), hist[-1])
            if g0 is not None and abs(r1 - r0) > 0.01 and abs(math.log(g1 / g0)) > 1e-3:
                slope = (r1 - r0) / math.log(g1 / g0)
                step = math.exp(np.clip((1.0 - r1) / slope, math.log(0.5), math.log(2.5)))
            else:
                step = float(np.clip(1.0 / r1, 0.6, 1.8))
            gains[i + 1] = g1 * step
        p["lod_gain"] = gains
        return f"lod_gain -> {[round(g, 3) for g in gains]}"
    if a.get("fit") == "penetration":
        # Inflate by the measured depth in one step (+1 % margin) instead of creeping up.
        step = metrics.get("mesh_penetration_depth", 0.0) / float(np.mean(built["radii"])) + 0.01
        old = p.get("skull_inflate", 0.0)
        p["skull_inflate"] = round(min(old + step, a.get("max", 0.25)), 4)
        return f"skull_inflate: {old} -> {p['skull_inflate']} (depth {metrics.get('mesh_penetration_depth')})"
    if a.get("fit") == "envelope":
        # Hair narrower (or wider) than the reference silhouette: volume moves the outer layer out
        # (or in) by about its own amount. Step 80% of the measured median width gap.
        env = metrics.get("conformance", {}).get("envelope") or {}
        d = float(env.get("width_deficit_above", env.get("width_deficit", 0.0)))   # rows on/above the skull
        old = p.get("volume", 0.0)
        p["volume"] = round(float(np.clip(old + 0.8 * d, a.get("min", 0.002), a.get("max", 0.04))), 4)
        return f"volume: {old} -> {p['volume']} (width gap {d * 100:.1f} cm)"
    if a.get("fit") == "spread":
        # Hanging hair narrower (or wider) than the reference below the skull: the flare widens the
        # hem by about spread x the style's half width, so step 80 % of the measured gap in those units.
        env = metrics.get("conformance", {}).get("envelope") or {}
        d = float(env.get("width_deficit_below", 0.0))
        old = p.get("spread", 0.0) or 0.0
        p["spread"] = round(float(np.clip(old + 0.8 * d / a.get("ref_width", 0.1), a.get("min", 0.0), a.get("max", 0.6))), 4)
        return f"spread: {old} -> {p['spread']} (hanging width gap {d * 100:.1f} cm)"
    if a.get("fit") == "budget":
        over = 1.0 + metrics["verts_over_budget"]
        p["children"] = int(built["children"] / over * 0.98)
        return f"children -> {p['children']}"
    v = p.get(k, 0.0) or 0.0
    if "mul" in a:
        nv = v * a["mul"]
        nv = min(nv, a.get("max", nv)) if a["mul"] > 1 else max(nv, a.get("min", nv))
    else:
        nv = v + a["add"]
        nv = min(nv, a.get("max", nv)) if a["add"] > 0 else max(nv, a.get("min", nv))
    p[k] = int(round(nv)) if k == "guides" else round(float(nv), 5)
    return f"{k}: {v} -> {p[k]}"


def update_rule_stats(playbook, pending, metrics, targets, ctx="long"):
    stats = playbook.setdefault("rule_stats", {})
    for rid, metric, before in pending:
        st = stats.setdefault(_skey(rid, ctx), {"applied": 0, "improved": 0, "mean_gain": 0.0})
        after = metrics.get(metric, before)
        gain = (before - after) / max(abs(before), 1e-9)
        st["applied"] += 1
        if gain > 0.05 or after <= targets.get(metric, -1):
            st["improved"] += 1
        st["mean_gain"] = round(st["mean_gain"] + (gain - st["mean_gain"]) / st["applied"], 4)
        # Demote rules that keep failing to help (the harness's own "this didn't work" memory).
        if st["applied"] >= 3 and st["improved"] / st["applied"] < 0.34:
            st["disabled"] = f"helped {st['improved']}/{st['applied']} times"


# ---------------------------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------------------------
def run(req, out_dir, max_iters=4, learn=False, log=print):
    t0 = time.time()
    os.makedirs(out_dir, exist_ok=True)
    playbook = _load("playbook.json", {})
    priors = _load("priors.json", {})
    targets = dict(playbook["targets"])
    targets.update(req.get("targets", {}))
    budget = targets.get("verts_per_eye_budget", 3e6)

    head = av_mod.intake(req["avatar"], req.get("up"), req.get("front")) if req.get("avatar") else MannequinHead()
    interp = interp_mod.interpret(req["description"], playbook)
    p, key, had_prior = initial_params(req, playbook, priors, interp)
    p["_budget"] = budget
    envelope = None
    if req.get("reference_envelope"):
        with open(req["reference_envelope"], encoding="utf-8") as f:
            envelope = json.load(f)
    log(f"[hairbox] {interp['notes']} prior={'yes' if had_prior else 'no'} intake={head.sources}")
    mesh = (head.head_vertices, head.head_triangles) if len(head.head_triangles) else None

    history, pending, tried = [], [], {}
    best = None
    for it in range(1, max_iters + 1):
        path = os.path.join(out_dir, f"iter{it}.cxrhair")
        built = build(p, req, head, path, envelope)
        metrics, renders = ev.evaluate(path, p["color"], built["floor_local"], mesh, head.neck_y, budget,
                                       intent=built["intent"], envelope=envelope)
        if pending:
            update_rule_stats(playbook, pending, metrics, targets, rule_context(p))
        fails = failures(metrics, targets)
        entry = {"iter": it, "params": {k: p[k] for k in TUNABLES + ("children",) if k in p},
                 "metrics": metrics, "failures": {k: round(v, 3) for k, v in fails.items()}}
        if p.get("lod_gain"):
            entry["params"]["lod_gain"] = p["lod_gain"]
        history.append(entry)
        log(f"[hairbox] iter {it}: " + ", ".join(f"{k}={metrics[k]}" for k in
            ("scalp_back", "scalp_top", "scalp_front", "rising_p99", "mesh_penetration", "face_cover",
             "length_err", "lod_pop", "physics_stretch")) + f"  fails={list(fails)}")
        if best is None or score(fails) < best[0]:
            best = (score(fails), it, path, copy.deepcopy(p), built, metrics, renders)
        if not fails or it == max_iters:
            break
        rules = choose_rules(fails, playbook, p, tried)
        if not rules:
            log("[hairbox] no applicable rule left for: " + ", ".join(fails))
            break
        pending = []
        actions = []
        for r, metric in rules:
            tried[(r["id"], metric)] = tried.get((r["id"], metric), 0) + 1
            actions.append(f"{r['id']}: {apply_rule(r, p, metrics, built)}")
            pending.append((r["id"], metric, metrics.get(metric, 0.0)))
        entry["actions"] = actions
        log("[hairbox]   refine -> " + "; ".join(actions))

    _, best_it, best_path, best_p, built, metrics, renders = best
    final = os.path.join(out_dir, "hair.cxrhair")
    os.replace(best_path, final)
    for f in os.listdir(out_dir):
        if f.startswith("iter") and f.endswith(".cxrhair"):
            os.remove(os.path.join(out_dir, f))
    # Colour: calibrate the albedo so lit, tone-mapped hair reads as the requested colour.
    albedo, render_hex, gain = ev.calibrate_color(final, best_p["color"])
    color_err, seen = ev.color_error(final, albedo, best_p["color"])
    if color_err > 0.02:
        # Highlights and the tone curve bend the linear model a little: one correction step.
        want = ev.srgb_to_linear(best_p["color"])
        seen_lin = np.where(seen <= 0.04045, seen / 12.92, ((seen + 0.055) / 1.055) ** 2.4)
        albedo = np.clip(albedo * ev.aces_inv(want) / np.maximum(ev.aces_inv(seen_lin), 1e-5), 0.002, 0.95)
        render_hex = ev.linear_to_srgb_hex(albedo)
        color_err, seen = ev.color_error(final, albedo, best_p["color"])
    metrics["color_err"] = round(color_err, 4)
    fails = failures(metrics, targets)

    manifest = {
        "request": req, "interpretation": interp,
        "intake": dict(head.sources, **({"parts": head.parts,
                                         "hide_meshes": head.parts["existing_hair"]} if getattr(head, "parts", None) else {})),
        "skull": {"radii_m": [round(float(x), 4) for x in head.radii * (1 + best_p["skull_inflate"])]},
        "attach": _attach(head),
        "render": {"requested_color": best_p["color"], "hair_color": render_hex,
                   "albedo_linear": [round(float(x), 4) for x in albedo],
                   "light_gain": [round(float(x), 3) for x in gain],
                   "seen_color": "#" + "".join(f"{int(round(v * 255)):02x}" for v in np.clip(seen, 0, 1)),
                   "serve_flags": f"--hair {os.path.join(out_dir, 'hair.cxrhair')} --hair-color '{render_hex}'"},
        "lods": [{"max_distance_m": None if math.isinf(l[4]) else l[4],
                  "source": "guides" if l[0] == bh.LOD_SOURCE_GUIDES else "strands", "strands": l[1],
                  "segments": l[2], "width_scale": round(l[3], 3),
                  "physics": l[5] in (2.0, 4.0, 0.0), "gravity": l[5] in (4.0, 0.0)} for l in built["lods"]],
        "result": {"iteration": best_it, "iterations_run": len(history), "met_all_targets": not fails,
                   "open_issues": {k: round(v, 3) for k, v in fails.items()}, "metrics": metrics,
                   "conformance": metrics.get("conformance", {}),
                   "params": {k: best_p[k] for k in ("style", "length", "color", "wave") + TUNABLES if k in best_p}},
        "history": history, "prior_used": had_prior, "seconds": round(time.time() - t0, 1),
    }
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1, default=float)
    _preview(final, albedo, mesh, os.path.join(out_dir, "preview.png"), manifest)

    if learn:
        _learn(playbook, priors, key, best_p, manifest, req)
    log(f"[hairbox] done in {manifest['seconds']} s: iteration {best_it}/{len(history)}, "
        f"{'all targets met' if not fails else 'open: ' + ', '.join(fails)} -> {final}")
    return manifest


def _attach(head):
    M = np.eye(4)
    M[:3, :3] = head.R.T
    M[:3, 3] = head.centre @ head.R
    out = {"head_local_to_glb": M.round(6).tolist(),
           "note": "head-local: metres, +Y up, face +Z, origin at the skull centre (the .cxrhair frame)"}
    if head.joints:
        c = head.centre @ head.R
        name, Mj = min(head.joints.items(), key=lambda kv: np.linalg.norm(kv[1][:3, 3] - c))
        out["nearest_joint"] = name
        out["head_local_to_joint"] = (np.linalg.inv(Mj) @ M).round(6).tolist()
    return out


def _learn(playbook, priors, key, p, manifest, req):
    alpha = 0.5
    entry = priors.get(key, {"runs": 0, "params": {}})
    for k in TUNABLES:
        if k in p and isinstance(p[k], (int, float)):
            old = entry["params"].get(k)
            entry["params"][k] = p[k] if old is None else round(old + alpha * (p[k] - old), 5)
    entry["params"]["guides"] = int(round(entry["params"]["guides"]))
    if p.get("lod_gain") and manifest["result"]["met_all_targets"]:
        entry.setdefault("lod_gain", {})[lod_signature(req["lods"])] = [round(float(g), 4) for g in p["lod_gain"]]
    entry["runs"] += 1
    entry["last_iterations"] = manifest["result"]["iterations_run"]
    priors[key] = entry
    style_key = key.split("|")[0] + "|*"
    priors.setdefault(style_key, {"runs": 0, "params": dict(entry["params"])})
    priors[style_key]["runs"] += 1
    _save("priors.json", priors)
    _save("playbook.json", playbook)
    with open(os.path.join(STATE_DIR, "runs.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps({
            "time": time.strftime("%Y-%m-%dT%H:%M:%S"), "key": key,
            "request_hash": hashlib.sha1(json.dumps(req, sort_keys=True).encode()).hexdigest()[:10],
            "prior_used": manifest["prior_used"], "iterations": manifest["result"]["iterations_run"],
            "met_all_targets": manifest["result"]["met_all_targets"],
            "open_issues": manifest["result"]["open_issues"], "seconds": manifest["seconds"],
            "unknown_words": manifest["interpretation"]["unknown_words"]}) + "\n")


def _preview(path, color, mesh, out_png, manifest):
    import hair_reference_render as hrr
    from PIL import Image, ImageDraw

    a = hrr.load_cxrhair(path)
    a["color"] = ev.srgb_to_linear(color) if isinstance(color, str) else np.asarray(color, float)
    tiles = []
    d = 0.75 * float(np.mean(a["skull"]["r"]) / np.mean(hg.SKULL_RADII))
    for yaw, pitch in ((0, 5), (35, 20), (90, 5), (180, 15), (180, 50)):
        im, li, _ = hrr.render_view(a, d, 360, 40.0, yaw, pitch, mesh=mesh)
        t = Image.fromarray(im)
        ImageDraw.Draw(t).text((6, 6), f"yaw {yaw} pitch {pitch} LOD{li}", fill=(235, 235, 235))
        tiles.append(t)
    sheet = Image.new("RGB", (360 * len(tiles), 380), (20, 20, 24))
    for i, t in enumerate(tiles):
        sheet.paste(t, (i * 360, 0))
    r = manifest["result"]
    ImageDraw.Draw(sheet).text((6, 364), f"{manifest['request']['description']}  |  iteration {r['iteration']}/{r['iterations_run']}"
                               f"  |  {'all targets met' if r['met_all_targets'] else 'open: ' + ', '.join(r['open_issues'])}",
                               fill=(230, 230, 230))
    sheet.save(out_png)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("request")
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-iters", type=int, default=4)
    learning = ap.add_mutually_exclusive_group()
    learning.add_argument("--learn", action="store_true",
                          help="opt in to updating playbook/priors/runs in HAIRBOX_STATE")
    learning.add_argument("--no-learn", action="store_true",
                          help="deprecated explicit spelling of the safe default")
    args = ap.parse_args()
    with open(args.request, encoding="utf-8") as f:
        req = json.load(f)
    base = os.path.dirname(os.path.abspath(args.request))
    for k in ("avatar", "reference_envelope"):
        if req.get(k) and not os.path.isabs(req[k]):
            # Repository request files name tracked inputs from the repository root and the
            # documented command runs there. Preserve upstream request-relative inputs as a
            # fallback for standalone use.
            from_cwd = os.path.abspath(req[k])
            req[k] = from_cwd if os.path.exists(from_cwd) else os.path.join(base, req[k])
    run(req, args.out, args.max_iters, learn=args.learn)


if __name__ == "__main__":
    main()
