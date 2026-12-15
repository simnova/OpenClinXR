"""MPFB belly-weight solve for the MINT 34-wk waist (aisha-anny-w8 T2 solve script).

Reuses the materializer's own human-construction path (same as
mpfb_breast_cup_isolation.py: HumanService.create_human +
TargetService.bake_targets + stock stomach-pregnant-incr at a belly weight +
bake, + add_standard_rig + ExportService.bake_modifiers_remove_helpers) with
P's exact macros (height 0.5706, cupsize = w7 MPFB solve, firmness 0.55) and
varies ONLY the belly weight. Measures the waist at the same equivalent site
as w5/measure.py (guide waistHeightStatureFraction 0.6062) via the convex-hull
torso contour (arm-excluded, no x cut) and computes z against the MINT 34-wk
mean 101.86 cm, SD 7.1 (Ramirez 2026, PMC13493314).

Run (foreground, one at a time):
  blender --background --python <this file> -- --output /Volumes/files/openclinxr-assets/store/aisha-anny-2026-12-14/w8/mpfb_belly_weight_solve.json

Only writes the given --output JSON. Commit beside the materializer so a
hard-coded belly weight reproduces from this file.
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
MINT_WAIST_CM = 101.86
MINT_SD_CM = 7.1
HEIGHT_MACRO = 0.5706  # W5 P solved height macro (bake-P.log MACRO_SOLVED)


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


def build_belly(belly_weight):
    """Build P base body at one belly weight via the materializer path."""
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    transfer, _ = MAT.anny_solved_phenotype_transfer("ob_patient_aisha_v1", control=False)
    macro = dict(transfer)
    macro["height"] = float(HEIGHT_MACRO)
    macro["cupsize"] = float(MAT.MPFB_BREAST_MPFB_SOLVED)
    human = HumanService.create_human(feet_on_ground=True, macro_detail_dict=macro)
    TargetService.bake_targets(human)
    bpy.context.view_layer.update()
    stock = (
        REPO_ROOT
        / ".openclinxr-local/provider-cache/mpfb/extracted/data/targets/stomach/stomach-pregnant-incr.target.gz"
    )
    key = TargetService.load_target(human, str(stock), weight=float(belly_weight))
    # w8: weights above 1.0 need the slider raised first (fresh key
    # slider_max is 1.0 and the load's value assignment clamps there;
    # measured 1.25 == 1.0 waist). Same stock deltas, linear extrapolation.
    if key is not None and float(belly_weight) > 1.0:
        key.slider_max = float(belly_weight)
        key.value = float(belly_weight)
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
    waist_m = girth_at_height(yup, faces, tmask, zmin + WAIST_FRAC * stature)
    waist_cm = waist_m * 100.0
    return {
        "belly": float(belly_weight),
        "waist_cm": float(waist_cm),
        "z": float((waist_cm - MINT_WAIST_CM) / MINT_SD_CM),
        "stature_m": float(stature),
        "verts": int(len(xyz)),
        "torso_face_frac": float(tmask.mean()),
    }


def main():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", required=True)
    ap.add_argument("--target", type=float, default=MINT_WAIST_CM)
    ap.add_argument("--lo", type=float, default=1.0)
    ap.add_argument("--hi", type=float, default=2.5)
    ap.add_argument("--step", type=float, default=0.25)
    ap.add_argument("--bisect-iters", type=int, default=25)
    args = ap.parse_args(argv)

    transfer, rec = MAT.anny_solved_phenotype_transfer("ob_patient_aisha_v1", control=False)
    print(f"PHENOTYPE_TRANSFER {json.dumps(rec)}")
    print(f"HEIGHT_MACRO {HEIGHT_MACRO} cupsize={MAT.MPFB_BREAST_MPFB_SOLVED}")

    grid = []
    w = float(args.lo)
    while w <= float(args.hi) + 1e-9:
        s = build_belly(round(w, 6))
        grid.append(s)
        print(f"BELLY {s['belly']:.4f} waist_cm={s['waist_cm']:.3f} z={s['z']:+.3f} stature={s['stature_m']:.4f}")
        w += float(args.step)

    target = float(args.target)
    below = [s for s in grid if s["waist_cm"] < target]
    above = [s for s in grid if s["waist_cm"] >= target]
    if not below or not above:
        raise SystemExit(f"target {target} not bracketed by grid [{args.lo},{args.hi}]")
    lo_w, hi_w = below[-1]["belly"], above[0]["belly"]
    for _ in range(int(args.bisect_iters)):
        mid = (lo_w + hi_w) / 2.0
        s_mid = build_belly(mid)
        print(f"BISECT mid={mid:.6f} waist_cm={s_mid['waist_cm']:.3f}")
        if s_mid["waist_cm"] < target:
            lo_w = mid
        else:
            hi_w = mid
    w_star = (lo_w + hi_w) / 2.0
    s_star = build_belly(w_star)
    print(f"W_STAR {w_star:.6f} waist_cm={s_star['waist_cm']:.3f} z={s_star['z']:+.4f}")

    out = {
        "reference": "ob_patient_aisha_v1",
        "height_macro": HEIGHT_MACRO,
        "cupsize": float(MAT.MPFB_BREAST_MPFB_SOLVED),
        "site": f"Anthropometry-equivalent stature fraction {WAIST_FRAC}",
        "mint_target_cm": MINT_WAIST_CM,
        "mint_sd_cm": MINT_SD_CM,
        "citation": "Ramirez et al. 2026, PMC13493314 (MINT 34-wk mean 101.86 cm, SD 7.1)",
        "grid": grid,
        "bracket": {"lo": below[-1], "hi": above[0]},
        "w_star": w_star,
        "w_star_state": s_star,
        "construction": "HumanService.create_human + TargetService.bake_targets + stock stomach-pregnant-incr at belly + add_standard_rig + ExportService.bake_modifiers_remove_helpers (materializer path); macro via anny_solved_phenotype_transfer, height fixed, cupsize w7 solve, firmness 0.55",
        "method": "convex-hull torso contour at 0.6062 stature, arm-excluded by dominant bone, no x cut",
    }
    pathlib.Path(args.output).write_text(json.dumps(out, indent=1))
    print("WROTE " + args.output)


if __name__ == "__main__":
    main()
