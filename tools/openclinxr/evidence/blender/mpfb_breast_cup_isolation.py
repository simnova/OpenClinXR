"""MPFB cup-isolated breast-volume isolation (aisha-anny-w7 T1/T2 solve script).

Reuses the materializer's own human-construction code path; does NOT
re-implement macro setup. Builds the P human (exact macros + belly from
anny_solved_phenotype_transfer) with belly fixed, varies only MPFB cupsize,
measures closed-mesh volume via bmesh calc_volume, and computes the
cup-isolated ratio R(c) = (V(c)-V(0))/(V(c0)-V(0)).

Cross-check: same differences restricted above the underbust plane
(closed-body volume above the plane, divergence theorem, no cap), with the
underbust plane from min torso girth between the waist ring (guide
waistHeightStatureFraction 0.6062) and bust height (max girth 0.70-0.78).
Girths are convex-hull torso contours (arm-excluded, no x cut).

If R(anny_solved) is outside 1.187 +- 0.01, bisects MPFB cupsize in
[c0, 1] to R = 1.1873 (firmness fixed 0.55). Otherwise keeps the identity
mapping (MPFB cup = Anny cup) and records the residual.

Run (foreground, one at a time):
  blender --background --python <this file> -- --output /Volumes/.../w7/mpfb_breast_cup_isolation.json

Only writes the given --output JSON. Commit beside the materializer so a
hard-coded MPFB cup value reproduces from this file.
"""
import argparse
import json
import pathlib
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[4]
if str(REPO_ROOT / "tools/openclinxr/evidence/blender") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "tools/openclinxr/evidence/blender"))

import bpy  # noqa: E402

bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mpfb")

import materialize_mpfb_humanoid_candidate as MAT  # noqa: E402
from bl_ext.user_default.mpfb.services.humanservice import HumanService  # noqa: E402
from bl_ext.user_default.mpfb.services.targetservice import TargetService  # noqa: E402
from bl_ext.user_default.mpfb.services.exportservice import ExportService  # noqa: E402

import bmesh  # noqa: E402
import numpy as np  # noqa: E402

ARM_SUBSTRINGS = ("clavicle", "shoulder", "upperarm", "lowerarm", "wrist", "finger", "metacarpal")
WAIST_FRAC = 0.6062  # guide waistHeightStatureFraction (Anthropometry WHO-site analogue)
TARGET_WUNDERLE = 1.1873465435556938  # breastSolve.targetRatio (34 wk interpolated)
TARGET_SOLVE = 1.1873  # brief T2 bisection target (rounded)
TOL = 0.01
C0_DEFAULT = 0.35
CITATION = "Wunderle et al., Sci Rep 2020;10:5171, PMC7083828 (CGATE n=100: 413.1 mL wk12 -> 511.6 mL wk40)."


def convex_hull_perimeter(points_xy):
    pts = np.unique(np.asarray(points_xy, dtype=np.float64), axis=0)
    if len(pts) < 3:
        return 0.0
    pts = pts[np.lexsort((pts[:, 1], pts[:, 0]))]

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = np.array(lower[:-1] + upper[:-1])
    if len(hull) < 3:
        return 0.0
    return float(np.linalg.norm(np.roll(hull, -1, axis=0) - hull, axis=1).sum())


def girth_at_height(yup_xyz, faces, tmask, height_m):
    vertices = np.asarray(yup_xyz)
    tri_y = vertices[faces][:, :, 1]
    delta = tri_y - height_m
    delta[delta == 0.0] = 1e-12
    crossing = tmask & (tri_y.min(axis=1) < height_m) & (tri_y.max(axis=1) > height_m)
    if not bool(crossing.any()):
        raise RuntimeError(f"no torso cross-section at {height_m:.4f}")
    points = []
    for first, second in ((0, 1), (1, 2), (2, 0)):
        straddle = crossing & (delta[:, first] * delta[:, second] < 0)
        if not bool(straddle.any()):
            continue
        mix = (delta[straddle, first] / (delta[straddle, first] - delta[straddle, second]))[:, None]
        ca = vertices[faces[straddle][:, first]]
        cb = vertices[faces[straddle][:, second]]
        points.append(ca + mix * (cb - ca))
    cloud = np.concatenate(points, axis=0)[:, (0, 2)]
    if cloud.shape[0] < 3:
        raise RuntimeError(f"contour holds {cloud.shape[0]} points at {height_m:.4f}")
    return convex_hull_perimeter(cloud)


def volume_above_plane_zup(pos, faces, h):
    """Volume of the closed body above z=h.

    Divergence theorem with F = (0, 0, z - h): V = sum over the clipped surface
    of integral (z - h) n_z dA. F vanishes on the cut plane, so the cap adds
    nothing and any number of cut loops (torso, both arms) is handled without
    building a cap. Exact per triangle because z is linear on it. The body must
    be closed; the arms and head above the plane are cup-invariant, so they
    cancel in cup differences.
    """
    tris = pos[faces]
    d = tris[:, :, 2] - h
    vol = 0.0
    for tri, dd in zip(tris, d):
        if (dd < 0).all():
            continue
        if (dd >= 0).all():
            polys = [tri]
        else:
            poly = []
            for k in range(3):
                cur, nxt = tri[k], tri[(k + 1) % 3]
                dc, dn = dd[k], dd[(k + 1) % 3]
                if dc >= 0:
                    poly.append(cur)
                if (dc >= 0) != (dn >= 0):
                    t = dc / (dc - dn)
                    poly.append(cur + t * (nxt - cur))
            polys = [np.array([poly[0], poly[k], poly[k + 1]]) for k in range(1, len(poly) - 1)]
        for t3 in polys:
            nz = 0.5 * np.cross(t3[1] - t3[0], t3[2] - t3[0])[2]
            vol += nz * (t3[:, 2].mean() - h)
    return float(vol)


def build_state(cupsize, height_macro, belly_weight):
    """Build P body at one cupsize via the materializer's construction path."""
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    transfer, _ = MAT.anny_solved_phenotype_transfer("ob_patient_aisha_v1", control=False)
    macro = dict(transfer)
    macro["height"] = float(height_macro)
    macro["cupsize"] = float(cupsize)
    human = HumanService.create_human(feet_on_ground=True, macro_detail_dict=macro)
    TargetService.bake_targets(human)
    bpy.context.view_layer.update()
    stock = (
        REPO_ROOT
        / ".openclinxr-local/provider-cache/mpfb/extracted/data/targets/stomach/stomach-pregnant-incr.target.gz"
    )
    key = TargetService.load_target(human, str(stock), weight=float(belly_weight))
    bpy.context.view_layer.update()
    restore = []
    for kb in list(human.data.shape_keys.key_blocks):
        if key is not None and kb.name == key.name:
            continue
        if abs(kb.value) > 1e-9:
            restore.append((kb, kb.value))
            kb.value = 0.0
    TargetService.bake_targets(human)
    for kb, v in restore:
        kb.value = v
    bpy.context.view_layer.update()
    # Rig for dominant-bone arm exclusion (same order as the materializer:
    # rig before the #318 strip).
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = human
    human.select_set(True)
    bpy.ops.mpfb.add_standard_rig()
    bpy.context.view_layer.update()
    rig = next((o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None)
    bone_names = set(b.name for b in rig.data.bones) if rig is not None else set()
    ExportService.bake_modifiers_remove_helpers(
        human, bake_masks=False, bake_subdiv=False, remove_helpers=True, also_proxy=True
    )
    bpy.context.view_layer.update()
    if human.data.shape_keys:
        for kb in list(human.data.shape_keys.key_blocks):
            if kb.name.startswith("$md"):
                human.shape_key_remove(kb)
    bm = bmesh.new()
    bm.from_mesh(human.data)
    bm.faces.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    nonman = sum(1 for e in bm.edges if not e.is_manifold)
    bnd = sum(1 for e in bm.edges if e.is_boundary)
    vol = float(bm.calc_volume())
    bm.free()
    mesh = human.data
    xyz = np.array([tuple(v.co) for v in mesh.vertices], dtype=np.float64)
    tris = []
    for poly in mesh.polygons:
        vs = list(poly.vertices)
        for i in range(1, len(vs) - 1):
            tris.append((vs[0], vs[i], vs[i + 1]))
    faces = np.asarray(tris, dtype=np.int64)
    vg_index = {g.index: g.name for g in human.vertex_groups}
    torso_vert = np.ones(len(xyz), dtype=bool)
    for v in mesh.vertices:
        best_name = None
        best_w = -1.0
        for g in v.groups:
            nm = vg_index.get(g.group, "")
            if nm in bone_names and g.weight > best_w:
                best_w = g.weight
                best_name = nm
        if best_name is None:
            continue
        if any(s in best_name.lower() for s in ARM_SUBSTRINGS):
            torso_vert[v.index] = False
    tmask = torso_vert[faces[:, 0]] & torso_vert[faces[:, 1]] & torso_vert[faces[:, 2]]
    zmin = float(xyz[:, 2].min())
    zmax = float(xyz[:, 2].max())
    stature = zmax - zmin
    yup = np.column_stack([xyz[:, 0], xyz[:, 2], xyz[:, 1]])

    def gfrac(f):
        return girth_at_height(yup, faces, tmask, zmin + f * stature)

    fracs = np.arange(0.70, 0.78001, 0.005)
    prof = {round(float(f), 4): gfrac(float(f)) for f in fracs}
    bust_f = max(prof, key=prof.get)
    ufracs = np.arange(WAIST_FRAC, bust_f + 1e-9, 0.005)
    uprof = {round(float(f), 4): gfrac(float(f)) for f in ufracs}
    ub_f = min(uprof, key=uprof.get)
    return {
        "cup": float(cupsize),
        "volume_m3": vol,
        "volume_ml": vol * 1e6,
        "nonmanifold_edges": nonman,
        "boundary_edges": bnd,
        "verts": len(xyz),
        "faces": int(len(faces)),
        "torso_face_frac": float(tmask.mean()),
        "stature_m": stature,
        "bust_cm": prof[bust_f] * 100.0,
        "bust_frac": bust_f,
        "underbust_cm": uprof[ub_f] * 100.0,
        "underbust_frac": ub_f,
        "bust_profile": prof,
        "underbust_profile": uprof,
        "_xyz": xyz,
        "_faces": faces,
        "_tmask": tmask,
    }


def main():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", required=True)
    ap.add_argument("--height", type=float, default=0.5706)
    ap.add_argument("--belly", type=float, default=1.0)
    args = ap.parse_args(argv)

    transfer, rec = MAT.anny_solved_phenotype_transfer("ob_patient_aisha_v1", control=False)
    c0 = float(rec["cupsizeC0"])
    anny_solved = float(rec["cupsizeSolved"])
    print(f"PHENOTYPE_TRANSFER {json.dumps(rec)}")

    states = {}
    for c in (0.0, c0, anny_solved):
        s = build_state(c, args.height, args.belly)
        states[c] = s
        print(
            f"CUP {c:.6f} vol_ml={s['volume_ml']:.3f} "
            f"nonman={s['nonmanifold_edges']} bnd={s['boundary_edges']} "
            f"bust={s['bust_cm']:.3f} ub={s['underbust_cm']:.3f} ubf={s['underbust_frac']}"
        )
    v0 = states[0.0]["volume_ml"]
    vc0 = states[c0]["volume_ml"]
    vs = states[anny_solved]["volume_ml"]

    def ratio(v):
        return (v - v0) / (vc0 - v0)

    r_solved = ratio(vs)
    print(f"V0={v0:.3f} Vc0={vc0:.3f} Vs={vs:.3f} R_anny={r_solved:.6f}")

    # Underbust plane fixed at the c0 body (Anny cross-check discipline).
    x_c0 = states[c0]["_xyz"]
    ubf_c0 = states[c0]["underbust_frac"]
    zmin_c0 = float(x_c0[:, 2].min())
    st_c0 = float(x_c0[:, 2].max() - x_c0[:, 2].min())
    plane = zmin_c0 + ubf_c0 * st_c0
    print(f"UNDERBUST_PLANE {plane:.6f} m (c0 frac {ubf_c0})")

    def regional_ml(s):
        return volume_above_plane_zup(s["_xyz"], s["_faces"], plane) * 1e6

    regs = {c: regional_ml(states[c]) for c in (0.0, c0, anny_solved)}
    # Self-check: below the feet the plane volume must equal the bmesh volume.
    _s = states[c0]
    _full = volume_above_plane_zup(_s["_xyz"], _s["_faces"], float(_s["_xyz"][:, 2].min()) - 0.01) * 1e6
    print(f"REGIONAL_SELFCHECK full={_full:.3f} mL bmesh={_s['volume_ml']:.3f} mL")
    # bmesh triangulates non-planar quads on its own diagonal; 0.02 % covers that.
    if abs(_full - _s["volume_ml"]) > 2e-4 * _s["volume_ml"]:
        raise SystemExit("regional volume disagrees with bmesh volume")
    for c in (0.0, c0, anny_solved):
        print(f"REGION {c:.6f} ml={regs[c]:.3f}")
    r_reg = (regs[anny_solved] - regs[0.0]) / (regs[c0] - regs[0.0])
    ub_change_pct = (
        (states[anny_solved]["underbust_cm"] - states[c0]["underbust_cm"])
        / states[c0]["underbust_cm"]
        * 100.0
    )
    print(f"REGIONAL_R_anny={r_reg:.6f} UB_CHANGE_PCT={ub_change_pct:.6f}")

    mpfb_cup = float(anny_solved)
    achieved = float(r_solved)
    solved_by_bisect = False
    if abs(r_solved - 1.187) > TOL:
        lo, hi = float(c0), 1.0
        r_hi = ratio(build_state(hi, args.height, args.belly)["volume_ml"])
        if r_hi < TARGET_SOLVE:
            mpfb_cup, achieved = hi, r_hi
            states[hi] = build_state(hi, args.height, args.belly)
            regs[hi] = regional_ml(states[hi])
        else:
            for _ in range(25):
                mid = (lo + hi) / 2.0
                s_mid = build_state(mid, args.height, args.belly)
                states[mid] = s_mid
                if ratio(s_mid["volume_ml"]) < TARGET_SOLVE:
                    lo = mid
                else:
                    hi = mid
            mpfb_cup = (lo + hi) / 2.0
            s_star = build_state(mpfb_cup, args.height, args.belly)
            states[mpfb_cup] = s_star
            regs[mpfb_cup] = regional_ml(s_star)
            achieved = ratio(s_star["volume_ml"])
        solved_by_bisect = True
        r_reg = (regs[mpfb_cup] - regs[0.0]) / (regs[c0] - regs[0.0])
        ub_change_pct = (
            (states[mpfb_cup]["underbust_cm"] - states[c0]["underbust_cm"])
            / states[c0]["underbust_cm"]
            * 100.0
        )
    print(f"MPFB_CUP {mpfb_cup:.6f} ACHIEVED {achieved:.6f} BISECT {solved_by_bisect}")

    out = {
        "reference": "ob_patient_aisha_v1",
        "height_macro": float(args.height),
        "belly_weight": float(args.belly),
        "citation": CITATION,
        "target_wunderle": TARGET_WUNDERLE,
        "target_solve": TARGET_SOLVE,
        "tol": TOL,
        "c0": float(c0),
        "anny_cupsize": float(anny_solved),
        "mpfb_cupsize": float(mpfb_cup),
        "solved_by_bisect": bool(solved_by_bisect),
        "achieved_ratio": float(achieved),
        "residual_vs_solve": float(TARGET_SOLVE - achieved),
        "residual_vs_wunderle": float(TARGET_WUNDERLE - achieved),
        "R_anny": float(r_solved),
        "regional_ratio_anny": float(r_reg) if not solved_by_bisect else None,
        "regional_ratio_mpfb": float(r_reg),
        "regional_ml": {str(k): float(v) for k, v in regs.items()},
        "underbust_plane_m": float(plane),
        "underbust_change_pct": float(ub_change_pct),
        "manifold": all(
            states[c]["nonmanifold_edges"] == 0 and states[c]["boundary_edges"] == 0
            for c in (0.0, c0, anny_solved)
        ),
        "closure": "none needed: stripped base body is closed manifold (0 nonmanifold, 0 boundary edges)",
        "method": {
            "construction": "HumanService.create_human + TargetService.bake_targets + stock stomach-pregnant-incr at fixed belly + add_standard_rig + ExportService.bake_modifiers_remove_helpers (materializer path); macro setup via anny_solved_phenotype_transfer, height fixed, firmness 0.55",
            "volume": "bmesh calc_volume on the evaluated closed base body (local == world, feet on ground)",
            "regional": "closed whole-body volume above the fixed c0 underbust plane by the divergence theorem with F=(0,0,z-h) (no cap; arms/head cancel in cup differences)",
            "girths": "convex-hull torso contours, bust = max 0.70-0.78 stature, underbust = min 0.6062-bust",
        },
        "cups": {},
    }
    for c in sorted(states.keys()):
        s = states[c]
        out["cups"][str(c)] = {
            "cup": float(s["cup"]),
            "volume_m3": float(s["volume_m3"]),
            "volume_ml": float(s["volume_ml"]),
            "nonmanifold_edges": int(s["nonmanifold_edges"]),
            "boundary_edges": int(s["boundary_edges"]),
            "verts": int(s["verts"]),
            "faces": int(s["faces"]),
            "torso_face_frac": float(s["torso_face_frac"]),
            "stature_m": float(s["stature_m"]),
            "bust_cm": float(s["bust_cm"]),
            "bust_frac": float(s["bust_frac"]),
            "underbust_cm": float(s["underbust_cm"]),
            "underbust_frac": float(s["underbust_frac"]),
        }
    pathlib.Path(args.output).write_text(json.dumps(out, indent=1))
    print("WROTE " + args.output)


if __name__ == "__main__":
    main()
