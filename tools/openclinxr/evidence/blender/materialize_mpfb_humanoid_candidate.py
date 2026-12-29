import argparse
import json
import math
import os
import pathlib
import re
import struct
import sys
import tempfile
import zlib

import bpy
import numpy as np
from numpy.typing import NDArray


def stamp_inner_mouth_cavity_on_albedo_pixels(
    albedo_rgba: NDArray[np.float32],
    mask_rgba: NDArray[np.float32],
    rgb: tuple[float, float, float] = (0.72, 0.28, 0.32),
) -> NDArray[np.float32]:
    """Stamp the inner mouth cavity color onto albedo where mask is present.

    Pure numpy helper — no bpy dependency. Albedo and mask may differ in H×W;
    bilinear resize mask to albedo shape. Where mask R (or luminance) > 0.5,
    set albedo RGB to rgb, keep alpha. Returns a copy. Counterweight: all-zero
    mask leaves albedo unchanged.
    """
    if albedo_rgba.ndim != 3 or albedo_rgba.shape[2] != 4:
        raise ValueError("albedo_rgba must be HxWx4")
    if mask_rgba.ndim != 3 or mask_rgba.shape[2] != 4:
        raise ValueError("mask_rgba must be HxWx4")

    h_a, w_a = albedo_rgba.shape[:2]
    h_m, w_m = mask_rgba.shape[:2]

    # Resize mask to albedo shape using nearest-neighbor (simple, fast)
    if h_m != h_a or w_m != w_a:
        # Build sampling indices
        y_idx = np.clip((np.arange(h_a) + 0.5) * h_m / h_a, 0, h_m - 1).astype(int)
        x_idx = np.clip((np.arange(w_a) + 0.5) * w_m / w_a, 0, w_m - 1).astype(int)
        mask_resized = mask_rgba[y_idx[:, None], x_idx[None, :]]
    else:
        mask_resized = mask_rgba

    # Use mask R channel (or luminance) as coverage
    mask_cov = mask_resized[..., 0]
    # Also accept luminance if R is zero but other channels have data
    if not np.any(mask_cov > 0.5):
        lum = mask_resized[..., :3].mean(axis=-1)
        mask_cov = np.maximum(mask_cov, lum)

    out = albedo_rgba.copy()
    hit = mask_cov > 0.5
    if np.any(hit):
        out[hit, 0] = rgb[0]
        out[hit, 1] = rgb[1]
        out[hit, 2] = rgb[2]
        # alpha unchanged
        n = int(hit.sum())
        print(f"INNER_MOUTH_STAMP texels={n}")
    else:
        print("INNER_MOUTH_STAMP texels=0")
    return out

REPO_ROOT = pathlib.Path(__file__).resolve().parents[4]
_BLENDER_EVIDENCE_DIR = pathlib.Path(__file__).resolve().parent
if str(_BLENDER_EVIDENCE_DIR) not in sys.path:
    sys.path.insert(0, str(_BLENDER_EVIDENCE_DIR))
from inner_mouth_uv_mask import restrict_inner_mouth_mask_from_obj  # noqa: E402


def _provider_cache_roots():
    """Return ordered provider-cache roots plus diagnostic context (bpy-free)."""
    import subprocess

    env = os.environ.get("OPENCLINXR_PROVIDER_CACHE_ROOT")
    roots = []
    if env:
        env_root = pathlib.Path(env)
        if not env_root.is_absolute():
            raise RuntimeError(
                "OPENCLINXR_PROVIDER_CACHE_ROOT must be absolute, "
                f"got {env!r}"
            )
        roots.append(env_root)
    roots.append(REPO_ROOT / ".openclinxr-local/provider-cache")
    common_root = None
    git_out = None
    try:
        git_out = subprocess.check_output(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=str(REPO_ROOT),
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
    except Exception:
        git_out = None
    if git_out:
        common_dir = pathlib.Path(git_out)
        if not common_dir.is_absolute():
            # normpath collapses ../ without resolving symlinks (/tmp, /var)
            common_dir = pathlib.Path(os.path.normpath(REPO_ROOT / git_out))
        common_root = common_dir.parent / ".openclinxr-local/provider-cache"
        if common_root not in roots:
            roots.append(common_root)
    return roots, git_out, env


def provider_cache_path(rel_file):
    """Resolve an exact provider-cache file across partial cache roots."""
    rel_file = pathlib.Path(rel_file)
    if rel_file.is_absolute() or ".." in rel_file.parts:
        raise RuntimeError(
            f"provider cache file path must be relative, got {str(rel_file)!r}"
        )
    roots, git_out, env = _provider_cache_roots()
    candidates = [root / rel_file for root in roots]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise RuntimeError(
        f"provider cache file {str(rel_file)!r} not found; tried "
        + ", ".join(str(candidate) for candidate in candidates)
        + f" (git-common-dir={git_out!r}, OPENCLINXR_PROVIDER_CACHE_ROOT={env!r})"
    )


def provider_cache_glob(rel_dir, pattern):
    """Glob roots in order and return the first root's non-empty matches."""
    rel_dir = pathlib.Path(rel_dir)
    pattern_path = pathlib.Path(pattern)
    if rel_dir.is_absolute() or ".." in rel_dir.parts:
        raise RuntimeError(
            f"provider cache directory path must be relative, got {str(rel_dir)!r}"
        )
    if pattern_path.is_absolute() or ".." in pattern_path.parts:
        raise RuntimeError(f"provider cache glob must be relative, got {pattern!r}")
    roots, git_out, env = _provider_cache_roots()
    searched = []
    for root in roots:
        directory = root / rel_dir
        searched.append(directory)
        matches = sorted(path for path in directory.glob(pattern) if path.exists())
        if matches:
            return matches
    raise RuntimeError(
        f"provider cache glob {pattern!r} under {str(rel_dir)!r} matched nothing; tried "
        + ", ".join(str(directory) for directory in searched)
        + f" (git-common-dir={git_out!r}, OPENCLINXR_PROVIDER_CACHE_ROOT={env!r})"
    )


def _provider_cache_relpath(path):
    """Return a cache-relative path for an already resolved cache file."""
    absolute = pathlib.Path(path).resolve()
    roots, _git_out, _env = _provider_cache_roots()
    for root in roots:
        try:
            return absolute.relative_to(root.resolve())
        except ValueError:
            continue
    return None


def _provider_cache_related_path(path, rel_file):
    """Resolve a cache sibling per file; preserve explicit non-cache paths."""
    path = pathlib.Path(path)
    rel_file = pathlib.Path(rel_file)
    cache_rel = _provider_cache_relpath(path)
    if cache_rel is None:
        return (path.parent / rel_file).resolve()
    related = pathlib.Path(os.path.normpath(cache_rel.parent / rel_file))
    return provider_cache_path(related)

# The mask machinery's proven pure-numpy ray intersector + winding orientation
# (garment_coverage.py imports only stdlib + numpy — safe at module load). The
# round-7 render-truth helpers use them; the in-main imports below keep the
# existing convention for the rest of the pipeline.
_MAKECLOTHES_DIR = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
if str(_MAKECLOTHES_DIR) not in sys.path:
    sys.path.insert(0, str(_MAKECLOTHES_DIR))
# Factory-stations split the baker: helpers live in sibling modules, not in the
# stage entrypoint. Import those modules directly (D1) — the makeclothes
# body_param_stage.py file is now a shim that loads the entrypoint only.
_BODY_PARAM_DIR = REPO_ROOT / "packages/openclinxr/factory-stations/src/body_param"
if str(_BODY_PARAM_DIR) not in sys.path:
    sys.path.insert(0, str(_BODY_PARAM_DIR))
from garment_coverage import _orient_outward, _ray_tri_hits  # noqa: E402
from garment_topology_weld import apply_garment_topology_weld  # noqa: E402
from licence_precedence import resolve_licence_precedence  # noqa: E402

# #333: footwear mapped by reference id. All three are the CC0/CC-0 zero-helper-ref
# subset of makehuman-shoes01 (ledger: toigo_flats CC0, toigo_mj_cloth_shoes CC0,
# culturalibre_male_boots CC-0; every .mhclo references only basemesh verts < 13,380),
# so each fits the #318 helper-stripped 13,380-vert basemesh like the t-shirt/pants.
# HB-07: the child shipped `makeclothes_library_cargo_pants` (2,628 tris — the
# LOWER GATE cover shell over cortu_cargo_pants). Default non-clinician lower is
# Elvaerwyn straight-leg jeans (5,708 tris). Attempt 2 rebaked this body in jeans
# and landed 80,404 = 77,324 + 3,080. Override only keyed references; street
# (`adult_male_street_casual`) keeps the default straight-leg jeans.
# Family-partner (`ed_chest_pain_spouse_adult`) currently ships a 2,789-tri
# body-derived cover shell named cargo_pants; pants02 Elvaerwyn bootcut jeans
# (mens_elv_jeans1f.obj 2,854 faces / 5,708 tris expected, max mhclo ref 13351,
# `# license CC_by`) are the covering unconsumed sibling of the street lower.
LOWER_GARMENT_BY_REFERENCE = {
    "peds_patient_child": "cortu_cargo_pants",
    "ed_chest_pain_spouse_adult": "elvs_jeans_bootcut",
    # aisha-anny-w2: the OB patient wears the bootcut (CC-BY) in place of the
    # low-rise punkduck tight jeans, which dip at the front under the belly.
    "ob_patient_aisha_v1": "elvs_jeans_bootcut",
}

# Adult-female default-macro stems (aisha / peds parent / viseme inspect) cannot
# key LOWER_GARMENT_BY_REFERENCE: their bakes omit --reference. Unkeyed falls
# through to menswear straight-leg jeans. pants02 `punkduck_female_tight_jeans`
# (`# license CC BY 3.0`, pack page CC-BY, tag Female/Pants/Jeans, max mhclo
# ref 13351 < 13380, 2108 obj faces) is the covering civilian female lower.
# MISSING_FEMALE_COVERING_LOWER remains the fail-closed token if a stem is
# un-keyed. See female-covering-lower-acquisition-2026-09-12.md.
MISSING_FEMALE_COVERING_LOWER = "missing_female_covering_lower"
FEMALE_COVERING_LOWER = "punkduck_female_tight_jeans"
# Mesh-name identity per eye-colour manifest id. The default-macro path bakes
# with --eye-colour-reference (a case manifest id such as peds_anxious_parent),
# but shipped bytes and every evidence/runtime consumer key the body mesh off
# the CASE ACTOR id (mpfb_parent_tara_johnson_v1_body, matching /_body$/).
# Naming the body off the manifest id breaks the teeth-behind-face instrument
# (returns null) and the brows-lashes-teeth body clause. This table maps the
# manifest id to the shipped mesh prefix; unmapped subjects keep mpfb_<id>.
MESH_PREFIX_BY_EYE_COLOUR_REFERENCE = {
    "peds_anxious_parent": "mpfb_parent_tara_johnson_v1",
}


def mesh_prefix_for_subject(subject_id, eye_colour_reference):
    """Resolve the mesh-name prefix for a baked subject (D1: factory Python)."""
    if eye_colour_reference:
        mapped = MESH_PREFIX_BY_EYE_COLOUR_REFERENCE.get(eye_colour_reference)
        if mapped:
            return mapped
    return f"mpfb_{subject_id}"


# Lid-conform case identity: the conform config lives keyed by
# reference-set case id (lid_conform.case_config), not by output stem.
# The bake identity is subject_id (--reference or --eye-colour-reference);
# this maps it to the case the reference-set manifest and
# any-subject-targets.json know. Unmapped subjects never conform.
LID_CONFORM_CASE_BY_SUBJECT_ID = {
    "ob_patient_aisha": "aisha",
    "adult_male_street_casual": "body2",
    # childlid tsk_083b92e9c7ca5d7b: the pediatric patient of the asthma case
    # (peds_patient_child, phenotype age 8) conforms against its own base
    # bake in its own store; the case id is the reference-set case id so the
    # config row and the ring-source path agree.
    "peds_patient_child": "peds_asthma_parent_anxiety_v1",
}


def lid_conform_case_for_subject(subject_id):
    """Case id driving lid-conform for a baked subject, or None (no-op)."""
    return LID_CONFORM_CASE_BY_SUBJECT_ID.get(subject_id)


def claim_mesh_data_name(obj, name):
    """Assign obj.data.name, purging orphan mesh datablocks that would force a `.001`.

    `bpy.ops.object.delete()` leaves orphan mesh data behind; assigning a data
    name that still exists auto-suffixes `.001`, which breaks the /_body$/
    convention. Remove zero-user meshes holding the target name first.
    """
    for mesh in list(bpy.data.meshes):
        if mesh.name == name and mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    obj.data.name = name
    return obj.data.name


def _triangles_from_polygons(mesh):
    """Read mesh polygons as triangles without changing Blender topology."""
    triangles = []
    for polygon in mesh.polygons:
        vertices = list(polygon.vertices)
        for i in range(1, len(vertices) - 1):
            triangles.append((vertices[0], vertices[i], vertices[i + 1]))
    return np.asarray(triangles, dtype=np.int64)


def _object_vertices_world(obj, coordinates=None):
    """Return mesh coordinates in a common world frame as float64."""
    local = (
        np.asarray(coordinates, dtype=float)
        if coordinates is not None
        else np.asarray([tuple(v.co) for v in obj.data.vertices], dtype=float)
    )
    matrix = np.asarray(obj.matrix_world, dtype=float)
    homogeneous = np.concatenate([local, np.ones((len(local), 1))], axis=1)
    return (homogeneous @ matrix.T)[:, :3]


def _world_vertices_to_object_local(obj, coordinates):
    matrix_inverse = np.linalg.inv(np.asarray(obj.matrix_world, dtype=float))
    homogeneous = np.concatenate(
        [np.asarray(coordinates, dtype=float), np.ones((len(coordinates), 1))], axis=1
    )
    return (homogeneous @ matrix_inverse.T)[:, :3]


def _seat_and_bind_eyelashes(lash, body, eyeball, actor):
    """Rigidly re-seat lash cards and author exact closure morph targets.

    The pure NumPy implementation owns the geometry policy and is unit tested
    outside Blender.  This adapter only extracts/writes Blender mesh data.
    ``LID_MOVE_EPS_M`` is exactly 1e-6 m. A card over 4.55 mm is never forced:
    it stays at its original position with zero closure delta and is flagged.
    """
    import sys as _sys_lash_follow

    _lash_core_dir = (
        REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes/eye-lash"
    )
    if str(_lash_core_dir) not in _sys_lash_follow.path:
        _sys_lash_follow.path.insert(0, str(_lash_core_dir))
    from lash_follow_core import (  # noqa: E402
        LID_MOVE_EPS_M,
        MAX_SNAP_M,
        bind_lash_cards,
        build_lid_regions,
        close_mesh_boundary_loops,
        count_inside_mesh,
    )

    if not body.data.shape_keys:
        raise RuntimeError(f"CW3 {actor}: body has no shape keys for lash bind")
    closure_names = ("eye-left-closure", "eye-right-closure")
    missing = [
        name for name in closure_names if name not in body.data.shape_keys.key_blocks
    ]
    if missing:
        raise RuntimeError(f"CW3 {actor}: body closure keys missing {missing}")
    if lash.data.shape_keys:
        raise RuntimeError(f"CW3 {actor}: fitted lash unexpectedly has shape keys")

    body_basis_local = np.asarray([tuple(v.co) for v in body.data.vertices], dtype=float)
    body_world = _object_vertices_world(body, body_basis_local)
    body_triangles = _triangles_from_polygons(body.data)
    linear = np.asarray(body.matrix_world, dtype=float)[:3, :3]
    closure_deltas = {}
    for side, name in (("left", closure_names[0]), ("right", closure_names[1])):
        key = body.data.shape_keys.key_blocks[name]
        key_local = np.asarray([tuple(point.co) for point in key.data], dtype=float)
        # Row-vector equivalent of matrix_world's linear vector transform.
        closure_deltas[side] = (key_local - body_basis_local) @ linear.T

    eye_world = _object_vertices_world(eyeball)
    eye_centres = {}
    eye_proof_aabbs = {}
    for side in ("left", "right"):
        moving = np.linalg.norm(closure_deltas[side], axis=1) > LID_MOVE_EPS_M
        side_sign = 1.0 if body_world[moving, 0].mean() > 0 else -1.0
        own_eye = eye_world[eye_world[:, 0] * side_sign > 0]
        eye_centres[side] = own_eye.mean(axis=0)
        eye_proof_aabbs[side] = (own_eye.min(axis=0), own_eye.max(axis=0))
    regions = build_lid_regions(
        body_world,
        body_triangles,
        closure_deltas,
        eye_centres,
        eye_proof_aabbs,
        up_axis=2,  # Blender world coordinates are z-up.
        epsilon_m=LID_MOVE_EPS_M,
    )
    lash_world = _object_vertices_world(lash)
    lash_triangles = _triangles_from_polygons(lash.data)
    snapped_world, morphs_world, bindings = bind_lash_cards(
        lash_world,
        lash_triangles,
        regions,
        actor=actor,
        max_snap_m=MAX_SNAP_M,
    )
    snapped_local = _world_vertices_to_object_local(lash, snapped_world)
    for vertex, coordinate in zip(lash.data.vertices, snapped_local):
        vertex.co = coordinate

    lash.shape_key_add(name="Basis", from_mix=False)
    lash_linear_inverse = np.linalg.inv(
        np.asarray(lash.matrix_world, dtype=float)[:3, :3]
    )
    for name in closure_names:
        delta_local = morphs_world[name] @ lash_linear_inverse.T
        key = lash.shape_key_add(name=name, from_mix=False)
        key.value = 0.0
        for point, base, delta in zip(key.data, snapped_local, delta_local):
            point.co = base + delta

    eye_triangles = _triangles_from_polygons(eyeball.data)
    # The shipped low-poly source is one Blender mesh object but is not a
    # closed volume: its tracked OBJ has 16 boundary edges (two 48-vertex eye
    # components).  Winding against that open surface would be undefined.
    # Cap every manifold boundary loop in a measurement-only NumPy copy; do
    # not add or move any Blender eyeball/cornea vertex.
    closed_eye_world, closed_eye_triangles, eye_closure = close_mesh_boundary_loops(
        eye_world, eye_triangles
    )
    intrusion = {}
    for side in ("left", "right"):
        own_bindings = [binding for binding in bindings if binding.side == side]
        if not own_bindings:
            raise RuntimeError(f"CW3 {actor} {side}: no lash cards bound")
        indices = np.concatenate([binding.vertex_indices for binding in own_bindings])
        rest = count_inside_mesh(
            snapped_world[indices], closed_eye_world, closed_eye_triangles
        )
        closed_coordinates = snapped_world[indices] + morphs_world[
            f"eye-{side}-closure"
        ][indices]
        closed = count_inside_mesh(
            closed_coordinates, closed_eye_world, closed_eye_triangles
        )
        intrusion[side] = {"rest": rest, "closed": closed}
        if rest or closed:
            raise RuntimeError(
                f"CW3 {actor} {side}: lash vertices inside eyeball/cornea "
                f"rest={rest} closed={closed} (generalized winding number)"
            )

    side_rows = {}
    for side in ("left", "right"):
        own = [binding for binding in bindings if binding.side == side]
        side_rows[side] = {
            "cards": len(own),
            "snapMaxMm": round(
                max(binding.snap_distance_m for binding in own) * 1000.0, 6
            ),
            "followBindMaxMm": round(
                max(binding.follow_bind_distance_m for binding in own) * 1000.0, 6
            ),
            "flaggedOver4_55mmCardIds": [
                binding.card_index
                for binding in own
                if binding.flagged_over_max_snap
            ],
            "eyeballInsideRest": intrusion[side]["rest"],
            "eyeballInsideClosed": intrusion[side]["closed"],
        }
    record = {
        "actor": actor,
        "lashVertices": len(lash_world),
        "connectedCards": len(bindings),
        "epsilonM": LID_MOVE_EPS_M,
        "maxSnapMm": MAX_SNAP_M * 1000.0,
        "seatFollowPolicy": "same own-region triangle; followBind is 0 by definition",
        "regionSplit": (
            "Blender z-up: triangle centroid axis 2 >= lidCentreUp_side; "
            "lidCentreUp_side = mean axis 2 of unique moving region vertices"
        ),
        "insideMethod": (
            "generalized winding per closed connected shell; manifold boundary "
            "loops fan-capped in measurement copy only"
        ),
        "eyeballMeasurementClosure": eye_closure,
        "sides": side_rows,
    }
    print("EYELASH_RESEAT_FOLLOW " + json.dumps(record))
    return record


LOWER_GARMENT_BY_OUTPUT_STEM = {
    "mpfb-ob-patient-aisha": FEMALE_COVERING_LOWER,
    "mpfb-peds-parent-aisha": FEMALE_COVERING_LOWER,
    "mpfb-viseme-inspect": FEMALE_COVERING_LOWER,
    # realism-95 reference regen: same adult-female civilian lower as Aisha.
    "aisha-ref-control": FEMALE_COVERING_LOWER,
    "aisha-ref-lipsC": FEMALE_COVERING_LOWER,
    "aisha-ref-inert": FEMALE_COVERING_LOWER,
    "aisha-ref2": FEMALE_COVERING_LOWER,
    "aisha-ref3": FEMALE_COVERING_LOWER,
    # eyegeo: same adult-female values as ref3 (identical bake, new output name).
    "eyegeo-final": FEMALE_COVERING_LOWER,
    # compat-mouth (tsk_667587349a455eec): same adult-female civilian lower as Aisha.
    "aisha-realism": FEMALE_COVERING_LOWER,
    # eyeglobe (tsk_55d4f55390439822): same adult-female civilian lower as Aisha.
    "aisha-eyeglobe-base": FEMALE_COVERING_LOWER,
    "aisha-eyeglobe-fit": FEMALE_COVERING_LOWER,
    # eyeglobe h1 grid (orchestrator counterweight search): same body.
    "eg-100-2": FEMALE_COVERING_LOWER,
    "eg-100-4": FEMALE_COVERING_LOWER,
    "eg-102-0": FEMALE_COVERING_LOWER,
    "eg-102-2": FEMALE_COVERING_LOWER,
    "eg-102-4": FEMALE_COVERING_LOWER,
    "eg-104-0": FEMALE_COVERING_LOWER,
    "eg-104-2": FEMALE_COVERING_LOWER,
    "eg-104-4": FEMALE_COVERING_LOWER,
    # eyeglobe h2 recess arm: same body.
    "eg-100-m1": FEMALE_COVERING_LOWER,
    "eg-100-m2": FEMALE_COVERING_LOWER,
    "eg-100-m3": FEMALE_COVERING_LOWER,
    "eg-102-m1": FEMALE_COVERING_LOWER,
    "eg-102-m2": FEMALE_COVERING_LOWER,
    "eg-102-m3": FEMALE_COVERING_LOWER,
    "eg-104-m1": FEMALE_COVERING_LOWER,
    "eg-104-m2": FEMALE_COVERING_LOWER,
    "eg-104-m3": FEMALE_COVERING_LOWER,
    # lidconform (tsk_83147b9cfdf9ab03): same adult-female civilian lower.
    "aisha-lidconform": FEMALE_COVERING_LOWER,
}

SHOE_BY_REFERENCE = {
    # #598 — default + clinician rows leave the leopard toigo_flats party shoe.
    # Plain CC0 toigo_mj_cloth_shoes already bakes on spouse/child; both .mhclo
    # headers are CC0/MRT; author-side 502 faces vs flats' 28,800. The #502/#553
    # toigo_flats strip branch below becomes dead code once no row maps here.
    None: "toigo_mj_cloth_shoes",
    "peds_nurse_kevin": "culturalibre_male_boots",
    "peds_patient_child": "toigo_mj_cloth_shoes",
    # #403 — ED adult females keep distinct wardrobe beyond footwear; #598 moves
    # the nurse onto the same plain cloth shoe the spouse already wears (the
    # leopard flat was never a clinical distinguisher — it was a patch subject).
    "ed_chest_pain_nurse_adult": "toigo_mj_cloth_shoes",
    "ed_chest_pain_spouse_adult": "toigo_mj_cloth_shoes",
    # #441 — the street-casual adult male patient wears the male known-good row
    # kevin proved (culturalibre_male_boots, CC-0, same zero-helper-ref subset).
    "adult_male_street_casual": "culturalibre_male_boots",
    # aisha-anny-w2: the OB patient's measured-reference bake wears the same
    # plain CC0 flats the spouse/child rows proved (table has no None fallback
    # on the measured path — .get(missing) refuses at #333).
    "ob_patient_aisha_v1": "toigo_mj_cloth_shoes",
}

# #381 — slice 1 of the human-realism campaign: the cast actor wears the fitted hair
# the library rail already proves. Keyed by reference id like SHOE_BY_REFERENCE
# (None = the default-macro aisha path). #399: the child joins under the MADR 0052
# P3 advancement hour with her OWN licence-clean style
# (toigo_curled_under_bob_with_bangs, CC0) — visually distinct from her parent's blunt
# bob because the two stand together in peds_asthma_parent_anxiety_v1. The default
# style is the SAME toigo_blunt_bob_with_bangs the library rail proved (SS9h — same
# fitter, same pack, same style, on a shipped file).
# 2026-08-14: kevin is no longer a mapping skip. HAIR_STYLE_BY_REFERENCE points him
# at `mhair02` (community-page CC0 / header AGPL3, uuid allowlisted below). hair01's
# usable subset is still mostly toigo bobs plus culturalibre_hair_06 — that is a
# pack-inventory fact, not the reason kevin stayed painted.
HAIR_STYLE_BY_REFERENCE = {
    None: "toigo_blunt_bob_with_bangs",
    "peds_nurse_kevin": "mhair02",
    "peds_patient_child": "toigo_curled_under_bob_with_bangs",
    # #403 — the two ED adult females join the fitted-hair cast (both CC0, MRT;
    # distinct styles so the nurse and spouse do not read as the same person in the
    # co-present ED/OB stations). Blunt bob for the nurse, curled-under bob for the
    # spouse — neither collides with the shipped aisha (blunt bob WITH bangs) or the
    # child (curled-under WITH bangs) styles.
    "ed_chest_pain_nurse_adult": "toigo_blunt_bob",
    "ed_chest_pain_spouse_adult": "toigo_curled_under_bob",
    # #441 — the street-casual adult male patient wears the same male style kevin
    # proved (mhair02; named page-CC0/header-AGPL3 uuid allowlist, no new permit).
    "adult_male_street_casual": "mhair02",
    # aisha-anny-w2: the OB patient's measured-reference bake wears the shipped
    # aisha style (blunt bob WITH bangs, same as the None default row).
    "ob_patient_aisha_v1": "toigo_blunt_bob_with_bangs",
}

# #665 — per-output-stem hair override for actors the reference tables cannot key.
# The no-reference authored-identity path (--eye-colour-reference, #576) has no
# reference id to key HAIR_STYLE_BY_REFERENCE on, so the default female bob would
# apply. The physician is a case-authored male senior resident (ward-delirium.ts);
# the male style is the same mhair02 kevin/street-casual already prove. Keyed by
# output GLB stem, the same convention as EYE_DIAMETER_TARGET_MM.
HAIR_STYLE_BY_OUTPUT_STEM = {
    "mpfb-clinical-physician-adult": "mhair02",
    # hair-groom-2 Phase 0a (2026-11-07): the ED male patient is baked on the default-macro
    # path (--eye-colour-reference robert_reference, no --reference), so the reference
    # table sees None and he wore the female blunt bob with bangs; gown-ed-robert-hayes is
    # derived from this GLB and inherited it. cortu_short_messy_hair: hair01, catalogue
    # CC0, 0 helper-vertex refs (issue-330 classification), ships its own diffuse texture.
    # Placeholder until Phase 0c grades the full library.
    "mpfb-gown-adult-patient": "cortu_short_messy_hair",
}

# Patrick 2026-08-14 pointed at http://www.makehumancommunity.org/clothes/mhair02.html
# as CC0. The downloaded `.mhclo` header still says `# license AGPL3` (uuid
# f81a4e9a-e3d7-4ecb-bdf0-16d7fd9070a4). Same class as visemes02: assume the page
# grant, record the header contradiction, allow THIS uuid/basename only.
# Catalogue packs are governed by the 2026-09-17 catalogue-over-file ruling via
# read_hair_mhclo_licence; this allowlist covers only the community-page mhair02.
# Sibling `male_short_hair` (same page/header lie, not named) stays refused.
HAIR_PAGE_CC0_OVERRIDE = {
    "f81a4e9a-e3d7-4ecb-bdf0-16d7fd9070a4": "mhair02",
}

# Named style dirs only — never glob. hair01 pack first; community-male for the
# operator-named mhair02. Do not walk sibling folders (male_short_hair stays refused).
HAIR_STYLE_SEARCH_ROOTS = (
    pathlib.Path("hair/sources/makehuman-hair01/extracted/hair"),
    pathlib.Path("hair/sources/makehuman-community-male"),
)

# #542 — eyebrows mirror the fitted-hair rail (D1). Pack is CC0 on every .mhclo header
# (Mindfront); no uuid override. Named dirs only — never glob. A single default is
# acceptable (order = all 11); co-present actors get distinct styles where two
# stand together. The spouse must not use style 05 (Robert) or style 06 (nurse).
# st-vitbrowdense grade selected spouse style 07 at 9,400 tris: denser visible
# coverage without the blocky render caused by 0f1d0b9c6's source-style brow.
DEFAULT_EYEBROW_BUDGET_TRIS = 9000
# Brow base colour as a fraction of an authored scalp hair colour (linear), from the
# cast's graded brows (0.05, 0.03, 0.02) against the brown token (0.12, 0.07, 0.035).
BROW_TO_SCALP_LINEAR = 0.45
EYEBROW_STYLE_AND_BUDGET_BY_REFERENCE = {
    None: ("mindfront_eyebrows_05", DEFAULT_EYEBROW_BUDGET_TRIS),
    "peds_nurse_kevin": ("mindfront_eyebrows_08", DEFAULT_EYEBROW_BUDGET_TRIS),
    "peds_patient_child": ("mindfront_eyebrows_03", DEFAULT_EYEBROW_BUDGET_TRIS),
    "ed_chest_pain_nurse_adult": ("mindfront_eyebrows_06", DEFAULT_EYEBROW_BUDGET_TRIS),
    "ed_chest_pain_spouse_adult": ("mindfront_eyebrows_07", 9400),
    "adult_male_street_casual": ("mindfront_eyebrows_08", DEFAULT_EYEBROW_BUDGET_TRIS),
    # aisha-anny-w2: the OB patient's measured-reference bake keeps the shipped
    # aisha brow (style 05, default budget).
    "ob_patient_aisha_v1": ("mindfront_eyebrows_05", DEFAULT_EYEBROW_BUDGET_TRIS),
}
EYEBROW_STYLE_SEARCH_ROOTS = (
    pathlib.Path("facial/sources/makehuman-eyebrows01/extracted/eyebrows"),
)

# #683 — fitted eyelashes mirror the eyebrow rail (D1). Pack is CC0 on every .mhclo header
# (Mindfront); named dirs only — never glob. The default is the SMALLEST variant the pack
# offers (8,316 quads = 16,632 tris): clause (5) bounds a fitted lash at this cost and any
# larger variant needs a rendered comparison against it before it may be chosen. The hm08
# helper lashes are NOT also retained ("do not do both").
EYELASH_STYLE_BY_REFERENCE = {
    None: "mindfront_eyelashes_01",
}
EYELASH_STYLE_SEARCH_ROOTS = (
    pathlib.Path("facial/sources/makehuman-eyelashes01/extracted/eyelashes"),
)

# Teeth + tongue mirror the eye rail (D1): CC0 system assets from
# makehuman_system_assets_cc0.zip, fitted with HumanService.add_mhclo_asset BEFORE the
# #318 helper strip. Both .mhclo files reference ONLY helper verts >= 13,380 (teeth_base:
# barycentric triples 15006-15111; tongue01: plain refs 13380-13605), the same class as
# the eyes (helper-l-eye / helper-r-eye 14598-14741), so the fit MUST run while those
# verts exist. Headers carry the CC0 release stamp, same as the shipped eyes; they carry
# no `# license` line, so read_hair_mhclo_licence would refuse them — the bake reads the
# release stamp directly (teeth_tongue_licence_stamp, below) instead of routing them
# through the hair gate. The .mhmat-declared textures are staged beside the .mhclo
# (teeth.png 1,799,930 bytes; tongue01_diffuse.png 625,419 bytes from the same zip) and
# consumed via the generic make_material_from_mhmat path — the same #340/#356 shape as
# the eyes. FACSHuman teeth/tongue are AGPL3 — never stage or fit those here.
TEETH_MHCLO = pathlib.Path("facial/teeth_base/teeth_base.mhclo")
TONGUE_MHCLO = pathlib.Path("facial/tongue01/tongue01.mhclo")
TEETH_TONGUE_CC0_STAMP = "This asset was explicitly released as CC0 in september 2020"

# #542 — hm08 feature helpers that must survive as SEPARATE meshes. Fitting cages
# (helper-tights / skirt / hair / genital) stay stripped by remove_helpers=True.
# Do NOT set remove_helpers=False wholesale — that re-targets every garment fit.
# #683 — eyelashes are NO LONGER helper-retained: they are fitted from the CC0
# eyelashes01 pack before the strip ("do not do both"). Teeth/tongue are NO LONGER
# helper-retained either: they are fitted from the CC0 system-asset teeth_base +
# tongue01 before the strip (below); extracting them here as well would give the
# actor two sets of teeth, the same "do not do both" refusal as the lashes.
HM08_FEATURE_HELPER_GROUPS = {
    "teeth": (),
    "tongue": (),
}

# #199: the LONG-SLEEVE upper slot. #197/#199 measured that body-surface-derived garments
# saturate at the elbow on the Anny rail — the Anny body has 0 forearm verts (inverse-bind
# measurement), so no offset shell can follow the arm below mid-forearm, bounding EVERY
# garment built that way. The MPFB rail has real forearm verts (122 on kevin), so a long
# sleeve is achievable there: `toigo_fisherman_sweater` (shirts01 pack) is the ONLY
# long-sleeve garment in the cache, CC0 by its OWN .mhclo header (`# author MRT`,
# `# license CC0`), max basemesh ref 11,018 < 13,380 — the same ref shape as the shipping
# t-shirt (11,016), so it fits the #318 stripped basemesh exactly like the t-shirt. The
# pack also contains an AGPL3 garment (`skalldyrssuppe_tube_top_funky_colors`) inside the
# `_cc0` archive — extract by name only (ledger row). Staging (SS8y): a nurse in long
# sleeves is plausible; a patient in a gown is not. Keyed by reference id like
# SHOE_BY_REFERENCE (None = the default-macro aisha path). One actor is enough for #199's
# contract; aisha (patient) and the child keep their existing upper slot.
# 2026-08-14 medical wardrobe: kevin is None so the clinician branch selects the
# WojackOWL CC-BY scrub shirt (not the fisherman sweater). The ED clinical nurse
# joins on the same kit (her file's rebake); the physician keeps the sweater until
# the separate mpfb-clinical-physician-adult.glb exists.
LONG_SLEEVE_UPPER_BY_REFERENCE = {
    None: None,
    "peds_nurse_kevin": None,
    "peds_patient_child": None,
    # #403 — the ED clinical nurse now wears the scrub shirt via the clinician
    # branch (WojackOWL, Medical Scrubs Kit, CC-BY). No lab coat on this file:
    # it still dresses nurse + RT + MA + (until the physician GLB) physician.
    "ed_chest_pain_nurse_adult": None,
}

# #343 — phenotype skin-tone token -> MpfbSkinMasterColor SkinColor (RGB).
# Authored DATA table (the same pattern as SHOE_BY_REFERENCE, and the hair_color ->
# base_color table in automate_blender.py apply_mesh_native_scalp_hair_material_region):
# the anny manifest carries the token (`input_params.phenotype.skin_tone`), the SHIPPED
# enhanced_skin shader's master color node consumes the RGB. This is NOT the refused
# "three hand-picked flat literals" treatment — the material is the shipped procedural
# skin shader baked to a texture; only the TONE parameter comes from this table, and it
# is keyed by the case definition's phenotype token, not by actor id. "default" applies
# when the reference has no manifest (aisha path) and keeps the pre-#343 shipped value
# so the default body's tone is continuous.
SKIN_TONE_RGB = {
    "warm_light_child": (0.84, 0.70, 0.60),
    "warm_light": (0.78, 0.62, 0.52),
    # #441 — the street-casual adult male patient's manifest declares
    # `warm_medium` (input_params.phenotype.skin_tone); distinct from every other
    # shipped tone so the baked atlas is not another actor's.
    "warm_medium": (0.66, 0.50, 0.40),
    "medium_warm": (0.58, 0.44, 0.36),
    # st-vitdark r2: encoded sRGB of the African-map cheek mean from
    # E/chroma-table.json (linear RGB 0.064117, 0.023956, 0.014209). The
    # post-export CIELAB stage supplies the non-multiplicative regional chroma.
    "deep_warm": (0.280860, 0.167848, 0.124262),
    "default": (0.68, 0.53, 0.44),
}

# skins01 catalogue CC0 (2026-09-17 more-permissive ruling). Photographic albedo
# for the adult clinical nurse; unkeyed bakes keep enhanced_skin tone-only.
SKINS01_ROOT = pathlib.Path("skins/sources/makehuman-skins01/extracted/skins")
SKIN_MHMAT_BY_REFERENCE = {
    "ed_chest_pain_nurse_adult": "toigo_light_skin_with_natural_makeup",
}

# F3b-3/J1-1 — ONE garment table: choice-list .mhclo basename -> (library
# mesh-name prefix, slot, waist class, plain name, offer status). The mesh
# name a bake gives a garment comes from the row for the file REALLY used,
# never from the slot default: garment_refit (ORDER/tuck/loose) and
# cast_bind_check (LIBRARY) classify by that name, so a wrong name fits the
# wrong asset as someone else's garment.
# Waist class: tucked = top refit tucks under the waistband; loose = worn over
# the waistband or free-hanging (lowers/shoes carry no tuck); dress = covers
# torso-to-hem, worn with NO trousers under it. Rows cover every token in the
# recipe page choice globs (factory-recipe mpfb-bake.ts). The hospital gown
# has no .mhclo: its row keys the token "hospital_gown"; its geometry is one
# closed surface stitched from two library garments (hospital_gown.py, K1-1),
# inflated roomy and cloth-draped lying by drape_garment.py (DR1).
# F3c-2/4/J1-1,3: plain names say what the garment looks like (native shots +
# measured colours) and are unique per slot; the fifth field is the ONLY
# offer status (the G1 GARMENT_FIT_OK side table is deleted): "pass: ..."
# (production-bake/refit measure after the join: bind a-e ok and refit bind
# pose 0.0% inside), "fail: <reason>", or -- lab coats only -- "worn over a
# scrub top: ..." (they refuse as the only upper garment and are never
# offered as a top choice; the physician route wears one over scrubs).
# garment-table.ts, compile, the draft and (via compiled choiceLabels) the
# recipe page all read this fifth field.
GARMENTS_BY_FILE = {
    "toigo_basic_tucked_t-shirt.mhclo": ("makeclothes_library_toigo_t_shirt", "upper", "tucked", "Tucked T-shirt", "pass: production refits after the join (F41+M67) bind a-e ok, refit bind 0.0% inside (J1-3)"),
    "elvs_crude_t-shirt_male.mhclo": ("makeclothes_library_crude_t_shirt_male", "upper", "tucked", "Men's T-shirt", "pass: production M67 refits after the join bind a-e ok, refit bind 0.0% inside (J1-3)"),
    "namuhekam_male_polo_shirt.mhclo": ("makeclothes_library_male_polo_shirt", "upper", "loose", "Polo shirt", "fail: production bake cannot fit the polo (its mhclo refs helper verts beyond the stripped basemesh; materializer crashes in _measure_shirt_mhclo_refs) and the swap+refit tile shows broken hem corners with a front slit (J1-3)"),
    "toigo_fisherman_sweater.mhclo": ("makeclothes_library_fisherman_sweater", "upper", "loose", "Sweater", "pass: production F41 bake + refit after the join bind a-e ok, refit bind 0.0% inside (J1-3)"),
    "scrub_shirt.mhclo": ("makeclothes_library_scrub_shirt", "upper", "loose", "Scrub top", "pass: physician production refits (F41+M67) after the join bind a-e ok, refit bind 0.0% inside (J1-3)"),
    "crudegown.mhclo": ("makeclothes_library_gown", "upper", "dress", "Long dress", "pass: production F41 bake + refit after the join bind a-e ok, refit bind 0.0% inside (K1 dress bake; J1 rested on F24 only)"),
    "crudelabcoatopen.mhclo": ("makeclothes_library_lab_coat_female", "upper", "loose", "Women's lab coat", "worn over a scrub top: physician role only; as the only upper garment it refuses (F3c-5)"),
    "male_crude_labcoatop.mhclo": ("makeclothes_library_lab_coat", "upper", "loose", "Men's lab coat", "worn over a scrub top: physician role only; as the only upper garment it refuses (F3c-5)"),
    "hospital_gown": ("openclinxr_real_garment_hospital_gown", "upper", "dress", "Hospital gown", "pass (lying only): Poses tested: lying (supine) only. DR1 replaces the K6 lying hull with a real cloth drape (drape_garment.py: Blender 5.3 cloth in the product lying pose read from supine-pose.ts, posed-body collider plus a flat plane at the hospital-bed mattress height, cotton_gown fabric, neckline and sleeve-shoulder openings pinned, weights transferred from the body and moved back through the inverse pose; hospital_gown.py still builds the one-surface pattern from the Scrub_Shirt top outer shell + crudegown skirt, front hem at mid-shin and back hem at the hip, inflated roomy instead of hull-projected). Measured in the recipe on F41/M67 lying: drape sim 310/278 s (total 421/395 s, limit 10 min), stretch p99 1.22/1.21x (limit 1.25x), settled p99 0.0 mm over the last 40 frames, cloth-body crossings 0 in visible zones. Browser foot views of both: whole legs, thighs covered, no loose cloth. Remaining: the waist seam shows and is slightly ragged, the front hem has small ripples, and the hem slopes up at the side. Seated and walking still fail (K4: leg through the skirt seated, torn hem walking) and standing is not claimed, so compile and the draft offer the gown only when the patient lies on a bed, stretcher or exam table (the case placement supportSurface, supine) and refuse it otherwise with a plain sentence. One closed surface (scrub top outer shell + crudegown skirt cut at the hem plane, inflated, loops stitched with the band smoothed within each piece only, then draped)"),
    "cargo_pants.mhclo": ("makeclothes_library_cargo_pants", "lower", "loose", "Cargo trousers", "fail: supplied production bake refuses -- sparse 392-tri fit, median facet edge 103.8mm cannot cover the legs (F3c-4/6)"),
    "toigo_wool_pants.mhclo": ("makeclothes_library_wool_pants", "lower", "loose", "Wool trousers", "fail: bind check (e) spike on the M67 production refit after the join -- torso vertex 69.6 mm off the body vs segment p95 19.7 mm, 16 verts past p95+25 mm (J1-3)"),
    "elvs_jeans_bootcut.mhclo": ("makeclothes_library_bootcut_jeans_pants", "lower", "loose", "Bootcut jeans", "fail: production M67 bake + refit after the join bind a-e ok but refit bind pose 0.6% inside (J1-3)"),
    "elvs_jeans_straight_leg.mhclo": ("makeclothes_library_straight_leg_jeans_pants", "lower", "loose", "Straight-leg jeans", "pass: production M67 refit after the join bind a-e ok, refit bind 0.0% inside (J1-3; the polo-swap refit's e=False was a double-refit artifact on a finished person, not this production measure -- K1 review fix)"),
    "elvs_male_trouser.mhclo": ("makeclothes_library_male_trouser", "lower", "loose", "Black belted trousers", "fail: production refit bind pose 1.0% inside on M67 (library mesh kept, 3540 tris) (F3c-6)"),
    "mindfront_male_trousers_1.mhclo": ("makeclothes_library_male_trousers_1", "lower", "loose", "Grey faded jeans", "pass: production M67 bake keeps library mesh (3236 tris, texture), refit after the join bind a-e ok, 0.0% inside (J1-3)"),
    "mindfront_male_trousers_2.mhclo": ("makeclothes_library_male_trousers_2", "lower", "loose", "Black slim trousers", "fail: production refit bind pose 0.5% inside on M67 (library mesh kept, 14584 tris) (F3c-6)"),
    "punkduck_female_tight_jeans.mhclo": ("makeclothes_library_female_tight_jeans_pants", "lower", "loose", "Tight jeans", "pass: production refits after the join (F41+F24) bind a-e ok, refit bind 0.0% inside (J1-3)"),
    "punkduck_male_classic_jeans.mhclo": ("makeclothes_library_classic_jeans_pants", "lower", "loose", "Classic jeans", "pass: production M67 bake keeps library mesh (4590 tris, texture), refit after the join bind a-e ok, 0.0% inside (J1-3)"),
    "scrub_pants.mhclo": ("makeclothes_library_scrub_pants", "lower", "loose", "Scrub trousers", "pass: physician production refits (F41+M67) after the join bind a-e ok, refit bind 0.0% inside (J1-3)"),
    "culturalibre_male_boots.mhclo": ("makeclothes_library_footwear_culturalibre_male_boots", "shoe", "loose", "Boots", "fail: shoe clearance on shipped kevin production GLB 14.8% of verts inside the body at bind (F3c-4)"),
    "toigo_flats.mhclo": ("makeclothes_library_footwear_toigo_flats", "shoe", "loose", "Flats", "fail: owner grade K4 (native tiles, all three people) -- the red lining shows through the upper as patches, the upper shows through the sole (F41), and the vamp crumples in the walk step. Poses tested: standing (bind) and walking. Withheld from every choice list from K4; K3 geometry measures alone ((a) proximity 0, (b) insole share <=0.001) did not cover lining/sole show-through or vamp crumple, so they no longer mark this row pass"),
    "toigo_mj_cloth_shoes.mhclo": ("makeclothes_library_footwear_toigo_mj_cloth_shoes", "shoe", "loose", "Cloth shoes", "pass: owner grade K4 PASS on all three people (feet in the shoes). Poses tested: standing (bind) and walking. K4 low-shoe decision (cone-covered unless seen from above through the opening: down-ray clear, mostly up-facing, inside the shoe footprint; sole-band skin signed-outside the shell hidden) -- (b) top-down insole share: F24 0.000/0.002, F41 0.000/0.001, M67 0.004/0.011 (K1 output 0.78/0.88/1.00 before); (a2) drawn foot tris outside the shell by proximity (cone miss + shoe behind within 10mm along -normal): F24 0, F41 32, M67 12 -- in plain words these residuals are triangles pressed on the sole at the heel/toe edge that no front/side/top/sole view shows (K4 tiles clean), so (a2) is not 0 and is not claimed as 0. Coarse 556-vert shell subdivided once + expanded off the foot in refit (verts inside body 4.0/5.0/23.4% before -> 0.0% after, F24/F41/M67); toe silhouette stays faceted -- inherent to the 556-vert library mesh"),
}

def garment_row_for_file(name):
    """Table row (library, slot, class, plain name, offer) for a garment file/token, or None."""
    if not name:
        return None
    return GARMENTS_BY_FILE.get(pathlib.Path(str(name)).name.lower())


def supplied_style_value(argv_value, phenotype, key):
    """F3c-7: a supplied-route style (brow/lash) is the argv value, else the
    phenotype's own field, else None -- never a shipped person's row (the
    None-keyed tables refuse upstream in supplied_route_refusals)."""
    return argv_value or (phenotype.get(key) if phenotype else None)


def is_lab_coat_row(row):
    """True when a garment-table row is a lab coat (either body's coat)."""
    return bool(row) and "lab_coat" in row[0]


def physician_coat_asset(gender_presentation):
    """F3c-3/5: coat asset for the physician production route, by THIS body's
    presentation. The route fits it over the clinician scrub shirt (never a
    bare chest) in the locked white lab-coat colour. Legacy (no supplied
    phenotype) keeps the shipped female coat byte-for-byte."""
    g = str(gender_presentation or "").lower()
    if "male" in g and "female" not in g:
        return ("garments/sources/makehuman-community-crude-labcoat-male",
                "male_crude_labcoatop.obj", "male_crude_labcoatop.mhclo")
    return ("garments/sources/makehuman-community-crude-labcoat-female",
            "crudelabcoatopen.obj", "crudelabcoatopen.mhclo")


def figure_id_for_bake(output_stem, reference, supplied):
    """Figure id for the scalp-placeholder rule (logging identity only there).

    F3b-1: on the supplied-phenotype route the id is the person's OWN output
    stem -- no shipped person's id is ever named for an invented adult. The
    aisha id remains only on the legacy no-reference default-macro path,
    which IS her bake."""
    if supplied:
        return output_stem
    return "mpfb-ob-patient-aisha" if not reference else f"mpfb-{reference.replace('_', '-')}"


def bake_scalp_decision(*, output_stem, reference, supplied, fitted_hair_present, retired_for):
    """(figure_id, scalp-placeholder retired?) for this bake (J1-4d/K1).

    The materializer's own composition: the figure id comes from
    figure_id_for_bake (never a shipped person's id on the supplied route)
    and the retirement decision from the garment_ops rule passed in as
    `retired_for`. Keyword-only (K1, reviews/J1 FIX 3): main and the
    supplied-route test bind every argument by name, so a swapped
    supplied/fitted-hair position cannot silently change the decision --
    the test passes distinguishable values per route through this same
    signature main calls."""
    figure_id = figure_id_for_bake(output_stem, reference, supplied)
    return figure_id, bool(retired_for(
        figure_id, fitted_hair_present=fitted_hair_present, supplied_route=supplied))


def explicit_garment_refusal(slot, path):
    """Plain refusal for an explicit garment override with no table row, else None."""
    if not path:
        return None
    if garment_row_for_file(path) is None:
        return (
            f"refusing: {slot} garment {pathlib.Path(str(path)).name!r} has no garment row; "
            "pass a garment from the choice list (see GARMENTS_BY_FILE) -- the bake will not "
            "name it after some other garment"
        )
    return None


def supplied_route_refusals(*, upper_name, lower_name, shoe_name, hair_style,
                            eyebrow_style, lash_style, clinician):
    """Plain refusals for a supplied-phenotype bake missing a sourced value.

    F3b-1: values with no source in the supplied person/argv refuse instead of
    falling back to a shipped person's row (None-keyed hair/brow/lash/shoe
    tables, the default t-shirt/jeans slot defaults). A clinician role
    sources the scrub upper+lower by role, so those two are not required
    there. A dress upper sources the legs itself: no lower is required and
    trousers under it refuse."""
    refusals = []
    for slot, name in (("upper", upper_name), ("lower", lower_name), ("shoe", shoe_name)):
        refusal = explicit_garment_refusal(slot, name)
        if refusal:
            refusals.append(refusal)
    upper_row = garment_row_for_file(upper_name)
    is_dress = bool(upper_row and upper_row[2] == "dress")
    if not hair_style:
        refusals.append(
            "refusing: supplied-phenotype bake carries no hair style; pass --hair-style "
            "from the person, or --hair-style none when the strand-hair station "
            "owns the hair -- no shipped person's hair will be substituted")
    if not eyebrow_style:
        refusals.append(
            "refusing: supplied-phenotype bake carries no eyebrow style; pass "
            "--eyebrow-style or phenotype eyebrow_style -- no shipped person's brow "
            "will be substituted")
    if not lash_style:
        refusals.append(
            "refusing: supplied-phenotype bake carries no lash style; pass "
            "--lash-style or phenotype lash_style -- no shipped person's lashes "
            "will be substituted")
    if not shoe_name:
        refusals.append(
            "refusing: supplied-phenotype bake carries no shoe garment; pass "
            "--shoe-mhclo from the person -- no default footwear will be substituted")
    if not clinician and not upper_name:
        refusals.append(
            "refusing: supplied-phenotype bake carries no upper garment; pass "
            "--upper-mhclo from the person -- no default top will be substituted")
    if is_dress and lower_name:
        refusals.append(
            f"refusing: {upper_row[3]} is worn without trousers; omit --lower-mhclo "
            "(no trousers under a dress or gown)")
    if not clinician and not is_dress and not lower_name:
        refusals.append(
            "refusing: supplied-phenotype bake carries no lower garment; pass "
            "--lower-mhclo from the person -- no default trousers will be substituted")
    if is_lab_coat_row(upper_row):
        # F3c-5: a lab coat is an open-front coat over a scrub top, never over
        # a bare chest. The physician route already brings the scrub shirt
        # below the coat (and picks the coat for this body); a lab coat as
        # the only upper garment refuses plainly on every role.
        refusals.append(
            "refusing: a lab coat is worn over a scrub top, never over a bare chest; "
            "bake with the physician role -- the coat is added over the clinician "
            "scrub shirt (a lab coat as the only upper garment refuses)")
    return refusals


def resolve_skins01_mhmat(stem):
    if not stem:
        return None
    try:
        return provider_cache_path(SKINS01_ROOT / stem / f"{stem}.mhmat")
    except RuntimeError:
        return None


# st-vitphys — skin_tone-keyed photographic albedo. deep_warm resolves to the
# deep family PNG via the single bpy-free resolver module
# tools/openclinxr/asset-pipeline/skin/families/family_albedo.py (path + sha
# pinned from the families manifest row, family "deep"): consumed on the same
# path skins01 maps use (wired into MpfbSkinMasterColor.DiffuseTexture with
# strength 1.0, so the photographic albedo replaces the tint). The CASE
# actor's tone selects it; unmapped tones keep the tint-only bake.
# SKIN_TONE_RGB["deep_warm"] stays as the fallback tint and is NOT removed.
_FAMILY_ALBEDO_DIR = pathlib.Path(__file__).resolve().parent
while not (_FAMILY_ALBEDO_DIR / "tools").is_dir():
    _FAMILY_ALBEDO_DIR = _FAMILY_ALBEDO_DIR.parent
_FAMILY_ALBEDO_DIR = (
    _FAMILY_ALBEDO_DIR
    / "tools/openclinxr/asset-pipeline/skin/families"
)
if str(_FAMILY_ALBEDO_DIR) not in sys.path:
    sys.path.insert(0, str(_FAMILY_ALBEDO_DIR))
from family_albedo import (  # noqa: E402
    resolve_family_albedo,
)


def ensure_body_subsurf(human, render_levels=1):
    """Add an unapplied Catmull-Clark SUBSURF so clothes still bind to 13,380 verts.

    viewport levels=0: ClothesService / mhclo see the helper-stripped basemesh.
    render_levels=1 is baked later via ExportService.bake_modifiers_remove_helpers
    (bake_subdiv=True, remove_helpers=False) after every mhclo fit.
    """
    existing = next((m for m in human.modifiers if m.type == "SUBSURF"), None)
    if existing is None:
        existing = human.modifiers.new("OpenClinXR_BodySubsurf", "SUBSURF")
    existing.levels = 0
    existing.render_levels = int(render_levels)
    if hasattr(existing, "subdivision_type"):
        existing.subdivision_type = "CATMULL_CLARK"
    print(
        "BODY_SUBSURF "
        + json.dumps({"viewportLevels": existing.levels, "renderLevels": existing.render_levels})
    )
    return existing


def _anny_manifest_for(manifest_id):
    """#651 — locate the tracked anny manifest for a reference id.

    Shipped references live beside their .anny_base.obj under generated-humanoids.
    A case-authored EVIDENCE staged reference (generated by generate_mesh.py for
    exactly one actor's phenotype, tracked beside the issue's artifacts) carries
    the same schema and is found in .openclinxr/evidence/issue-651/. None when no
    manifest exists — callers keep their documented defaults.
    """
    shipped = REPO_ROOT / "apps/ui-xr/public/generated-humanoids" / f"{manifest_id}.anny_manifest.json"
    if shipped.is_file():
        return shipped
    staged = REPO_ROOT / ".openclinxr/evidence/issue-651" / f"{manifest_id}.anny_manifest.json"
    return staged if staged.is_file() else None


# F3a (factory-person): a supplied phenotype (--phenotype-json) for a person in
# no manifest. When set, the phenotype_* helpers below read it instead of a
# tracked .anny_manifest.json. None on every legacy path (byte-stable).
_SUPPLIED_PHENOTYPE = None


def _supplied_phenotype_value(key):
    if _SUPPLIED_PHENOTYPE is None:
        return None
    value = _SUPPLIED_PHENOTYPE.get(key)
    return value if value else None


def phenotype_skin_tone(reference_id):
    """Read the reference's declared skin_tone from its tracked anny manifest.

    The manifest lives beside the .anny_base.obj the macro solve already reads
    (`input_params.phenotype.skin_tone`). None/absent -> the "default" tone (aisha
    has no manifest and no declared phenotype in the ob-preeclampsia fixture).
    A supplied phenotype (--phenotype-json) wins over the manifest.
    """
    supplied = _supplied_phenotype_value("skin_tone")
    if supplied:
        return supplied
    if not reference_id:
        return "default"
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        return "default"
    try:
        m = json.loads(manifest.read_text(encoding="utf-8"))
        tone = m.get("input_params", {}).get("phenotype", {}).get("skin_tone")
        return tone if tone else "default"
    except Exception:
        return "default"


def phenotype_hair_color(reference_id):
    """Read an authored input_params.phenotype.hair_color token, else None."""
    supplied = _supplied_phenotype_value("hair_color")
    if supplied:
        return str(supplied)
    if not reference_id:
        return None
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        return None
    try:
        m = json.loads(manifest.read_text(encoding="utf-8"))
        colour = m.get("input_params", {}).get("phenotype", {}).get("hair_color")
        return str(colour) if colour else None
    except Exception:
        return None

def phenotype_fabric_palette(reference_id):
    """Read the reference's declared fabricPalette from its tracked anny manifest.

    Same manifest + field the skin-tone helper reads (above): the case definition's
    `input_params.phenotype.fabricPalette` token. None/absent -> "" so the #400
    thread-through is a no-op for the default-macro body (aisha path) and the
    pre-#400 role fallback keeps the shipped bytes.
    """
    supplied = _supplied_phenotype_value("fabricPalette")
    if supplied:
        return supplied
    if not reference_id:
        return ""
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        return ""
    try:
        m = json.loads(manifest.read_text(encoding="utf-8"))
        palette = m.get("input_params", {}).get("phenotype", {}).get("fabricPalette")
        return palette if palette else ""
    except Exception:
        return ""

def phenotype_eye_colour(reference_id):
    """Read the reference's declared eye_color from its tracked anny manifest (#518).

    Same manifest + field shape as the skin-tone / fabricPalette helpers above: the case
    definition's `input_params.phenotype.eye_color` (snake_case — the blueprint field).
    None/absent -> "" so `eye_iris_colour` keeps its role fallback. An unbuildable value
    (e.g. the bank's "hazel") is passed through verbatim so the selector REFUSES it loudly
    rather than this materializer silently swallowing it into the role default.
    """
    supplied = _supplied_phenotype_value("eye_color")
    if supplied:
        return supplied
    if not reference_id:
        return ""
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        return ""
    try:
        m = json.loads(manifest.read_text(encoding="utf-8"))
        colour = m.get("input_params", {}).get("phenotype", {}).get("eye_color")
        return colour if colour else ""
    except Exception:
        return ""


def phenotype_numeric_block(manifest_id):
    """Read the case's NUMERIC body identity from the tracked anny manifest (#576).

    Same manifest + `input_params.phenotype` dict the skin-tone / fabricPalette /
    eye_color helpers above already read one cosmetic string out of; this returns
    the numeric block (`height_cm`, `bmi`, `build`, `gender_presentation`, authored
    floats) that previously reached no macro at all. None/absent -> {} so a manifest
    with no declared identity keeps the exact default-macro path (aisha must stay
    byte-stable). Unbuildable values are passed through verbatim: the #329 mapping
    and MPFB's own macro application refuse loudly rather than this materializer
    silently clamping (the iris_palette.py posture).
    """
    if _SUPPLIED_PHENOTYPE is not None:
        return {
            k: _SUPPLIED_PHENOTYPE[k]
            for k in ("height_cm", "weight_kg", "bmi", "build", "gender_presentation", "gender", "age", "muscle", "weight", "proportions", "cupsize", "firmness")
            if k in _SUPPLIED_PHENOTYPE
        }
    if not manifest_id:
        return {}
    manifest = _anny_manifest_for(manifest_id)
    if manifest is None:
        return {}
    try:
        m = json.loads(manifest.read_text(encoding="utf-8"))
        input_params = m.get("input_params", {})
        block = input_params.get("phenotype", {})
        numeric = {
            k: block[k]
            for k in ("height_cm", "weight_kg", "bmi", "build", "gender_presentation", "gender", "age", "muscle", "weight", "proportions", "cupsize", "firmness")
            if k in block
        }
        # The manifest authors age at input_params.age (top level), OUTSIDE the
        # phenotype dict the cosmetic tokens read. It is part of the authored
        # numeric identity and belongs in the macro derivation (#329 years map).
        if "age" not in numeric and isinstance(input_params.get("age"), (int, float)):
            numeric["age"] = input_params["age"]
        return numeric
    except Exception:
        return {}


def _case_gender_macro_for_reference(reference_id):
    """#670 — read SEX from the CASE and translate it with body_param_stage's proven
    map (D1 — wire, never hand-author a second translation). Returns the MPFB gender
    macro (0.0 female / 1.0 male / 0.5 no-signal).

    The mesh has no sex; pinning gender at the silent 0.5 here is what baked duplicate
    bodies across differently-sexed presentations. Two loud refusals replace guessing:
      - the phenotype block declares NO gender_presentation -> refuse (a silent 0.5
        would be the duplicate-body path);
      - phenotype_summary disagrees with the phenotype block on the MAPPED MACRO
        -> refuse naming both strings and both macros (measured live:
        ed_chest_pain_nurse_adult authors adult_female_nurse vs adult_male_nurse).
        String variants mapping to the SAME macro ("adult_female" vs
        "adult_female_parent") are not a disagreement and bake.
    """
    from phenotype_macros import _gender_presentation_to_macro  # noqa: E402

    numeric = phenotype_numeric_block(reference_id)
    if "gender_presentation" not in numeric:
        raise RuntimeError(
            f"#670: {reference_id}.anny_manifest.json declares no gender_presentation "
            "— refusing to bake a silent-neutral body"
        )
    gp = str(numeric["gender_presentation"])
    gp_macro = _gender_presentation_to_macro(gp)
    summary_gp = ""
    manifest = _anny_manifest_for(reference_id)
    if manifest is not None:
        try:
            summary_gp = str(
                (json.loads(manifest.read_text(encoding="utf-8")).get("phenotype_summary") or {}).get(
                    "gender_presentation", ""
                )
            )
        except Exception:
            summary_gp = ""  # unreadable summary cannot contradict the phenotype block
    if summary_gp and summary_gp != gp:
        summary_macro = _gender_presentation_to_macro(summary_gp)
        if gp_macro is not None and summary_macro is not None and summary_macro != gp_macro:
            raise RuntimeError(
                f"#670: {reference_id} case disagrees with itself on sex: "
                f"phenotype.gender_presentation={gp!r} -> {gp_macro} vs "
                f"phenotype_summary.gender_presentation={summary_gp!r} -> {summary_macro}"
            )
    return 0.5 if gp_macro is None else gp_macro


# #335/#332 — the anatomical neck band (MADR 0051 §4, anny-mpfb-landmark-compare.ts
# BAND_WINDOWS.neck): the narrowest torso slice below the head, as a fraction of
# the body's own stature. A fitted upper garment whose COLLAR (top vertex) sits
# below this band is misplaced — measured 2026-08-11: the child's t-shirt collar
# at 0.545 H (its hip) while every adult on both rails sits at 0.852-0.920.
NECK_BAND_H = (0.78, 0.92)


def _joint_world_z(armature: bpy.types.Object, name: str) -> float:
    """World Z of a rest-pose bone head — the same frame world_bounds reports.

    Walks pose -> rest matrix -> world, NOT inverse-bind inversion (#334's failed
    instrument: `-R^T·t` assumes no scale and MPFB's IBMs carry it). The scene is
    at rest when the masks/align run (the ClinicalIdle action is created later),
    so `pose_bone.matrix` is the rest matrix.
    """
    pose_bone = armature.pose.bones.get(name)
    if pose_bone is None:
        raise RuntimeError(f"#335: {name} bone missing from the MPFB standard rig")
    return (armature.matrix_world @ pose_bone.matrix).translation.z


def align_upper_garment_to_neck(garment, human, armature):
    """#332 — a fitted upper garment whose collar sits BELOW the neck band is
    translated so its collar lands at the body's OWN neck01 joint.

    `ClothesService.fit_clothes_to_human` maps the .mhclo body-vertex refs onto the
    armature-deformed body, so the SAME t-shirt lands differently on each body
    (measured 2026-08-11: aisha collar 0.852 H, nurse 0.920 H, child 0.545 H — the
    child's at its hip). Anchoring the collar to the body's own neck01 reproduces
    the aisha working fit (collar 0.852 vs neck01 0.848 — the collar sits at the
    base of the neck) on every body, per-body and anatomy-derived, no fitted
    constant. Only the TOO-LOW case is aligned: a collar ABOVE the band is the
    #334 hide-mask's territory (the mask clips to the head joint), not a translate.

    FRAMES, measured (the materializer's rig is added on the FULL base before the
    #318 helper strip, so the depsgraph armature-modifier evaluation does NOT match
    the glTF export): the body's stature is read from the RAW mesh
    (`matrix_world @ v.co` on `human.data.vertices`, the same frame
    `_triangulate_numpy` and the export use), NOT from `world_bounds` (which reads
    the armature-deformed evaluated mesh — measured 0.824 m against the shipped
    1.241 m body). The garment's top is `v.co.z` (local == world; the exported
    bytes confirm local == exported world). The neck01 joint is read at rest via
    `_joint_world_z` (the armature aligns with the full base; measured 1.036 m for
    the child, matching the exported GLB).

    The translate runs BEFORE the weight projection so the k-NN binds the shirt to
    the torso/neck bones at its final height, and before the hide-mask computation
    so the mask follows the shirt.
    """
    top_z = max(v.co.z for v in garment.data.vertices)
    mw_h = human.matrix_world
    zmin = min((mw_h @ v.co).z for v in human.data.vertices)
    zmax = max((mw_h @ v.co).z for v in human.data.vertices)
    stature = zmax - zmin
    if stature <= 0:
        raise RuntimeError("#332: non-positive body stature for the neck-band fraction")
    frac = (top_z - zmin) / stature
    if frac >= NECK_BAND_H[0]:
        print(f"GARMENT_NECK_ALIGN keep collarFrac {frac:.4f} (at or above the neck band)")
        return {"aligned": False, "collarFrac": frac, "deltaZ": 0.0}
    neck_z = _joint_world_z(armature, "neck01")
    delta = neck_z - top_z
    for v in garment.data.vertices:
        v.co.z += delta
    bpy.context.view_layer.update()
    new_top = max(v.co.z for v in garment.data.vertices)
    print(
        f"GARMENT_NECK_ALIGN collarFrac {frac:.4f} -> topZ {new_top:.4f} "
        f"(neck01 {neck_z:.4f}, deltaZ {delta:.4f})"
    )
    return {"aligned": True, "collarFrac": frac, "deltaZ": delta}


def make_material(name, color):
    # Accept RGB or RGBA (the footwear flat fallback passes RGB; every other
    # caller passes RGBA). Blender's diffuse_color and Principled Base Color
    # both require 4 channels.
    rgba = tuple(color) + (1.0,) if len(color) == 3 else tuple(color)
    material = bpy.data.materials.new(name)
    material.diffuse_color = rgba
    material.use_nodes = True
    material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = rgba
    material.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.78
    return material


def _body_world_z_bounds(human):
    """World Z min/max + stature of the RAW body mesh (the frame the neck align uses)."""
    mw = human.matrix_world
    zs = [(mw @ v.co).z for v in human.data.vertices]
    zmin, zmax = min(zs), max(zs)
    return zmin, zmax, zmax - zmin


def _measure_shirt_stage(label, garment, human):
    """issue-341 round 15: report the shirt's vertical extent at a fit stage in the
    SAME body-relative fractions the shipped GLB bands are read in (glTF Y = Blender Z).
    Cheap one-liners; the orchestrator's span table (round 15) is the consumer."""
    zmin, _, stature = _body_world_z_bounds(human)
    gz = [v.co.z for v in garment.data.vertices]
    lo, hi = min(gz), max(gz)
    print(
        f"SHIRT_FIT_STAGE {label} zLo {lo:.4f} zHi {hi:.4f} span {hi - lo:.4f} "
        f"fracBot {(lo - zmin) / stature:.4f} fracTop {(hi - zmin) / stature:.4f} "
        f"stature {stature:.4f}"
    )


def _measure_shirt_mhclo_refs(mhclo, human):
    """issue-341 round 15: the span of the INTERPOLATED BODY-REFERENCE positions the
    fit writes (offsets zeroed) — i.e. what the shirt would span if the .mhclo offsets
    contributed nothing. Recreates the fit's own from_mix shape key (the same key
    ClothesService.fit_clothes_to_human reads) so the refs are read in the SAME
    macro-deformed frame the fit saw; the key is removed afterwards."""
    key_name = "measure_fit_refs_tmp"
    human.shape_key_add(name=key_name, from_mix=True)
    try:
        sk = human.data.shape_keys.key_blocks[key_name]
        hv = sk.data
        zmin, _, stature = _body_world_z_bounds(human)
        zs = []
        for vert_index, info in (mhclo.verts or {}).items():
            (h1, h2, h3) = info["verts"]
            (w1, w2, w3) = info["weights"]
            zs.append(w1 * hv[h1].co.z + w2 * hv[h2].co.z + w3 * hv[h3].co.z)
        if not zs:
            print("SHIRT_MHCLO_REFS no refs")
            return
        lo, hi = min(zs), max(zs)
        y_scale = getattr(mhclo, "y_scale", None)
        y_size = 0.0
        if y_scale and len(y_scale) == 3:
            y_size = abs(hv[int(y_scale[0])].co.z - hv[int(y_scale[1])].co.z) / float(y_scale[2])
        # BASIS positions of the same refs (the mesh verts, no shape-key mix) — if the
        # from_mix frame diverges from the basis, the fit is reading a deformed phantom.
        bzs = [human.data.vertices[h].co.z for info in (mhclo.verts or {}).values() for h in info["verts"]]
        keys = []
        if human.data.shape_keys:
            for kb in human.data.shape_keys.key_blocks:
                keys.append(f"{kb.name}={kb.value:.3f}")
        print(
            f"SHIRT_MHCLO_REFS interpSpan {hi - lo:.4f} "
            f"fracBot {(lo - zmin) / stature:.4f} fracTop {(hi - zmin) / stature:.4f} "
            f"ySize {y_size:.4f} basisRefsZ [{min(bzs):.4f},{max(bzs):.4f}] "
            f"keys {len(keys)} {','.join(keys[:8])}"
        )
    finally:
        human.shape_key_remove(human.data.shape_keys.key_blocks[key_name])


def parse_mhmat(path):
    """Parse a MakeHuman .mhmat key-value material file.

    The format is `key value1 value2 ...` per line with '#' comments (the
    brown.mhmat the low-poly eye .mhclo declares is a representative example).
    Returns the raw multi-value lists; each consumer decides which keys it uses
    (diffuseTexture, diffuseColor, ...) — no invented interpretation of keys
    this repo does not consume.

    #740: `diffuseTexture` is a FILE PATH and MakeHuman authors paths with
    spaces (`Scrubs_Main_BaseColor_Utility - sRGB - Texture.png` — the
    WojackOWL Medical Scrubs Kit). Token-splitting truncates the path to its
    first word, so the value for this key is the WHOLE remainder of the line
    (stripped), exactly as MakeHuman's own loader reads it. All other keys
    keep the token-split lists their consumers index.
    """
    props = {}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        t = line.strip()
        if not t or t.startswith("#"):
            continue
        parts = re.split(r"\s+", t, maxsplit=1)
        if len(parts) < 2:
            continue
        if parts[0] == "diffuseTexture":
            props[parts[0]] = [parts[1].strip()]
        else:
            props[parts[0]] = parts[1].split()
    return props


def mhmat_for_mhclo(mhclo_path):
    """Resolve a .mhclo's declared `material <rel>` line to a real .mhmat path.

    Upstream, the material lives one directory up (`data/eyes/hm08/low-poly/
    low-poly.mhclo` declares `material ../materials/brown.mhmat`), but the
    provider cache stages the asset files FLAT in one directory (#337), so the
    declared path resolves beside the .mhclo instead. The declared path is tried
    first; the flat-cache layout is the measured fallback. Either way the
    material is the ASSET'S OWN declaration, not one authored here (D1).
    """
    declared = None
    declared_token = None
    for line in mhclo_path.read_text(encoding="utf-8", errors="replace").splitlines():
        t = line.strip()
        if t.startswith("material "):
            declared_token = t.split(None, 1)[1].strip()
            declared = (mhclo_path.parent / declared_token).resolve()
            break
    cache_rel = _provider_cache_relpath(mhclo_path)
    if declared is not None and cache_rel is not None:
        declared_rel = pathlib.Path(
            os.path.normpath(cache_rel.parent / declared_token)
        )
        try:
            return provider_cache_path(declared_rel)
        except RuntimeError:
            try:
                return provider_cache_glob(cache_rel.parent, declared.name)[0]
            except RuntimeError:
                pass
    elif declared is not None and declared.is_file():
        return declared
    if declared is not None and cache_rel is None:
        flat = mhclo_path.parent / declared.name
        if flat.is_file():
            return flat
    raise RuntimeError(f"#340: no .mhmat found for {mhclo_path} (declared {declared})")


def hair_mhclo_uuid(mhclo_path):
    """Read the `uuid` line from a hair `.mhclo` header, or None."""
    try:
        header = mhclo_path.read_text(encoding="utf-8", errors="replace")[:4000]
    except OSError:
        return None
    for line in header.splitlines():
        t = line.strip()
        if t.lower().startswith("uuid "):
            return t.split(None, 1)[1].strip()
    return None


def hair_page_cc0_override_permits(mhclo_path, style):
    """Named page-CC0 / header-AGPL3 exception. Not a general AGPL permit.

    Returns True only when BOTH the style basename and the file's own uuid are
    on HAIR_PAGE_CC0_OVERRIDE. AGPL still refuses every other style.
    """
    if style not in HAIR_PAGE_CC0_OVERRIDE.values():
        return False
    uid = hair_mhclo_uuid(mhclo_path)
    return uid is not None and HAIR_PAGE_CC0_OVERRIDE.get(uid) == style


def resolve_hair_style_dir(style):
    """Find `<style>/<style>.mhclo` under the named search roots. Never globs.

    hair01 pack first; then makehuman-community-male (mhair02). Sibling folders
    such as `male_short_hair` are not searched unless `style` is that exact name
    (it is not — that asset stays refused).
    """
    missing = []
    for rel_root in HAIR_STYLE_SEARCH_ROOTS:
        cand = rel_root / style
        try:
            provider_cache_path(cand / f"{style}.mhclo")
            return cand
        except RuntimeError as error:
            missing.append(str(error))
    raise RuntimeError(
        f"#381: hair style {style!r} not found as a named dir under the hair "
        f"search roots (never globbed): {missing}"
    )


def resolve_eyebrow_style_dir(style):
    """Find `<style>/<style>.mhclo` under EYEBROW_STYLE_SEARCH_ROOTS. Never globs."""
    missing = []
    for rel_root in EYEBROW_STYLE_SEARCH_ROOTS:
        cand = rel_root / style
        try:
            provider_cache_path(cand / f"{style}.mhclo")
            return cand
        except RuntimeError as error:
            missing.append(str(error))
    raise RuntimeError(
        f"#542: eyebrow style {style!r} not found as a named dir under the "
        f"eyebrow search roots (never globbed): {missing}"
    )


def resolve_eyelash_style_dir(style):
    """Find `<style>/<style>.mhclo` under EYELASH_STYLE_SEARCH_ROOTS. Never globs."""
    missing = []
    for rel_root in EYELASH_STYLE_SEARCH_ROOTS:
        cand = rel_root / style
        try:
            provider_cache_path(cand / f"{style}.mhclo")
            return cand
        except RuntimeError as error:
            missing.append(str(error))
    raise RuntimeError(
        f"#683: eyelash style {style!r} not found as a named dir under the "
        f"eyelash search roots (never globbed): {missing}"
    )


def teeth_tongue_licence_stamp(mhclo_path):
    """CC0 release-stamp check for the system-asset teeth/tongue .mhclo files.

    These headers carry the prose release stamp, not a `# license CC0` line, so
    the hair licence gate (read_hair_mhclo_licence) would refuse them as
    unspecified. The stamp is the grant: the same sentence the shipped eyes
    cleared on (#337, recorded in third-party-asset-licence-ledger.md), with the
    same copyright holders (Data Collection AB, Joel Palmius, Jonas Hauquier).
    AGPL/copyleft text anywhere in the header still refuses.
    Returns (permitted, token).
    """
    try:
        header = mhclo_path.read_text(encoding="utf-8", errors="replace")[:4000]
    except OSError:
        return False, None
    if re.search(r"agpl|gpl", header, re.I):
        return False, "copyleft text in the .mhclo header — refused"
    if TEETH_TONGUE_CC0_STAMP in header:
        return True, "CC0 release stamp (system assets, same as shipped eyes)"
    return False, "no CC0 release stamp in the .mhclo header — unspecified is a refusal"


def _vertex_indices_in_groups(basemesh, group_names):
    """Return sorted unique vertex indices that belong to any named vertex group."""
    name_to_idx = {g.name: g.index for g in basemesh.vertex_groups}
    wanted = {name_to_idx[n] for n in group_names if n in name_to_idx}
    if not wanted:
        return []
    out = []
    for v in basemesh.data.vertices:
        for ge in v.groups:
            if ge.group in wanted:
                out.append(v.index)
                break
    return out


def extract_hm08_feature_helpers(basemesh, armature, ref_tag):
    """#542 — copy hm08 feature helper verts to SEPARATE meshes, then leave
    the basemesh alone for remove_helpers=True (cages still strip; body stays 26,756 tris).

    MakeHuman stores feature geometry inside HelperGeometry alongside fitting cages.
    Wholesale remove_helpers=False would retain cages and re-target every garment fit
    (contract clause 3). Extracting feature verts onto their own objects is the
    selective retention the brief requires. #683 — eyelashes are NOT retained here:
    they are fitted from the CC0 eyelashes01 pack before the strip ("do not do both").
    Teeth/tongue are NOT retained here either: they are fitted from the CC0
    system-asset teeth_base + tongue01 before the strip ("do not do both").
    Features with an empty group tuple are skipped (retired rails leave no mesh).
    """
    import bmesh

    extracted = {}
    missing_groups: list = []
    for feature, group_names in HM08_FEATURE_HELPER_GROUPS.items():
        if not group_names:
            print(f"HM08_FEATURE_RETIRED {feature} (fitted from CC0 pack, not helper-held)")
            continue
        present = [n for n in group_names if n in basemesh.vertex_groups]
        absent = [n for n in group_names if n not in basemesh.vertex_groups]
        missing_groups.extend(absent)
        idxs = _vertex_indices_in_groups(basemesh, present)
        if len(idxs) < 3:
            raise RuntimeError(
                f"#542: feature {feature!r} has too few helper verts ({len(idxs)}); "
                f"present_groups={present} absent={absent}"
            )

        mesh_name = f"openclinxr_hm08_{feature}_mpfb_{ref_tag}_mesh"
        new_mesh = bpy.data.meshes.new(mesh_name)
        new_obj = bpy.data.objects.new(mesh_name, new_mesh)
        bpy.context.collection.objects.link(new_obj)

        src_bm = bmesh.new()
        src_bm.from_mesh(basemesh.data)
        src_bm.verts.ensure_lookup_table()
        keep = set(idxs)
        # Tag BEFORE any delete — bmesh compacts indices on delete, so index
        # membership against the original `keep` set would wipe the feature.
        for v in src_bm.verts:
            v.tag = v.index in keep
        faces_del = [f for f in src_bm.faces if not all(v.tag for v in f.verts)]
        bmesh.ops.delete(src_bm, geom=faces_del, context="FACES")
        verts_del = [v for v in src_bm.verts if not v.tag]
        bmesh.ops.delete(src_bm, geom=verts_del, context="VERTS")
        bmesh.ops.recalc_face_normals(src_bm, faces=src_bm.faces)
        src_bm.to_mesh(new_mesh)
        src_bm.free()
        new_mesh.update()

        # Simple opaque material so the part is a distinct mesh (pixel grade is
        # the orchestrator's). Teeth/tongue read pale.
        mat = bpy.data.materials.new(name=f"mat_{mesh_name}")
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if feature == "teeth":
            color = (0.92, 0.90, 0.86, 1.0)
        else:
            color = (0.85, 0.45, 0.45, 1.0)
        if bsdf:
            bsdf.inputs["Base Color"].default_value = color
        new_obj.data.materials.append(mat)
        for poly in new_obj.data.polygons:
            poly.use_smooth = True

        if armature is not None:
            bone_names = [b.name for b in armature.data.bones]
            candidates = ["head", "Head", "mixamorig:Head", "spine.006", "neck"]
            bone = next((b for b in candidates if b in bone_names), None)
            if bone is None:
                # MPFB standard rig uses lowercase head.
                bone = next((b for b in bone_names if b.lower() == "head" or b.lower().endswith("head")), None)
            if bone is None:
                raise RuntimeError(f"#542: no head bone for {feature} weighting (have {bone_names[:16]})")
            vg = new_obj.vertex_groups.new(name=bone)
            vg.add(list(range(len(new_obj.data.vertices))), 1.0, "REPLACE")
            mod = new_obj.modifiers.new(f"openclinxr_{feature}_armature", "ARMATURE")
            mod.object = armature
            mod.use_vertex_groups = True
            mod.use_bone_envelopes = False
            new_obj.parent = armature

        tris = sum(max(len(p.vertices) - 2, 0) for p in new_obj.data.polygons)
        extracted[feature] = {
            "mesh": mesh_name,
            "tris": tris,
            "verts": len(new_obj.data.vertices),
            "groups": list(present),
        }
        print(f"HM08_FEATURE_EXTRACT {feature} {json.dumps(extracted[feature])}")

    if missing_groups:
        print(f"HM08_FEATURE_MISSING_GROUPS {missing_groups}")
    return extracted


# 2026-09-17 — OPERATOR RULING: catalogue-over-file precedence lives in
# licence_precedence.py; this module only classifies the file side.


def pack_slug_from_mhclo_path(mhclo_path):
    """Pack slug from a provider-cache path. `makehuman-shoes01` -> `shoes01`."""
    m = re.search(r"makehuman-([a-z0-9]+)", str(mhclo_path), re.I)
    return m.group(1).lower() if m else None


def read_hair_mhclo_licence(mhclo_path, pack_slug=None):
    """#381 — licence decision for a hair `.mhclo`: catalogue first, file second.

    Mirrors `hair-licence-classify.ts` `readHairLicenceLine` + `classifyHairLicence`
    (the machine gate the evidence RED reads live): `# license CC0` / `# license CC-0`
    / `CC_by` / `CC BY 4.0` are permitted on the file side; AGPL is refused on the
    file side; no licence line or an unrecognised line is refused on the file side
    (unspecified is a refusal). The DECISION is `resolve_licence_precedence`:
    2026-09-17 OPERATOR RULING, refined the same day — "Review the assets with their
    listing page - is the listing page more permissive? If so record that as the license
    instead of the license embedded into the asset as many just leave the default license"
    ("go with what site links say (CC0 over AGPLv3)"): the MORE PERMISSIVE of the
    catalogue listing and the file line governs (catalogue rank > file rank -> catalogue;
    else the file's own verdict).
    Returns (permitted, token); when the catalogue governs the token is
    `catalogue:<slug>=<licence>` plus ` overrides file: <declared>` when the file
    declared something. A catalogue conflict refuses regardless of the file.

    This function is NOT the page-CC0 override. The named uuid allowlist is
    hair_page_cc0_override_permits, checked by the caller after this returns.

    #651 — mhair02 keeps its recorded page-CC0/header-AGPL3 exception for the ED
    patient's male cut: the same uuid allowlist (HAIR_PAGE_CC0_OVERRIDE) now ALSO
    permits this exact basename when read_hair_mhclo_licence refuses, mirroring
    how the kevin/street-male bakes already consume it.
    """
    try:
        header = mhclo_path.read_text(encoding="utf-8", errors="replace")[:4000]
    except OSError:
        return False, None
    raw = None
    for line in header.splitlines():
        m = re.match(r"^#\s*license:?\s*(.+)$", line.strip(), re.I)
        if m:
            raw = m.group(1).strip()
            break
    if raw is not None and re.search(r"agpl", raw, re.I):
        file_permitted, file_refusal = False, f"AGPL3 (copyleft) in the .mhclo header — refused: {raw}"
    elif raw is not None and re.search(r"cc\s*[-_ ]?0", raw, re.I):
        file_permitted, file_refusal = True, None
    elif raw is not None and re.search(r"cc[\s_-]*by", raw, re.I):
        file_permitted, file_refusal = True, None
    elif raw is not None:
        file_permitted, file_refusal = False, f"unrecognised licence line in the .mhclo header — refused: {raw}"
    else:
        file_permitted, file_refusal = False, "no licence line in the .mhclo header — unspecified is a refusal"
    slug = pack_slug if pack_slug is not None else pack_slug_from_mhclo_path(mhclo_path)
    file_attribution_required = raw is not None and re.search(r"cc[\s_-]*by", raw, re.I) is not None
    verdict = resolve_licence_precedence(slug, raw, file_permitted, file_refusal_reason=file_refusal, file_attribution_required=file_attribution_required)
    if verdict["via"] == "catalogue":
        token = f"catalogue:{slug}={verdict['licence']}"
        if raw:
            token += f" overrides file: {raw}"
        return True, token
    if verdict["via"] == "file":
        return bool(file_permitted), raw
    return False, raw


def hair_licence_permits(mhclo_path, style):
    """#651 — the single licence decision for a hair fit.

    Header-first (read_hair_mhclo_licence), then the named uuid allowlist for the
    one page-CC0 / header-AGPL3 exception. Returns (permitted, raw_token).
    """
    permitted, raw_token = read_hair_mhclo_licence(mhclo_path)
    if not permitted and hair_page_cc0_override_permits(mhclo_path, style):
        return True, f"page_cc0_override ({raw_token})"
    return permitted, raw_token


def declared_hair_obj_file(mhclo_path):
    """Read the `obj_file` line from a hair `.mhclo`'s OWN header.

    The mesh file name is a per-style declaration (bob_blunt_bangs.obj vs
    bob_curled_under_bangs.obj) — the same self-declaration pattern as
    read_hair_mhclo_licence. Hardcoding one style's obj would break every
    other style in the pack (#399 wires a second style).
    """
    header = mhclo_path.read_text(encoding="utf-8", errors="replace")[:4000]
    for line in header.splitlines():
        m = re.match(r"^obj_file\s+(.+)$", line.strip(), re.I)
        if m:
            return m.group(1).strip()
    raise RuntimeError(f"#399: no obj_file declared in {mhclo_path}")


def make_material_from_mhmat(mhmat_path, name):
    """Build a glTF-exportable Principled BSDF material from a MakeHuman .mhmat.

    MakeHuman's material model is a litsphere shader with a diffuse map; the
    litsphere has no glTF equivalent, but the diffuse map IS the glTF
    baseColorTexture — the binding the #340 evidence RED reads. The pipeline
    previously emitted a FLAT baseColor for every channel (two slices adjusted
    the eye colour and produced no eye), because nothing ever consumed a
    .mhmat. This is the generic path: `diffuseTexture` is resolved relative to
    the .mhmat and wired to Principled Base Color; `diffuseColor` (RGB; the
    .mhmat format has no alpha key) becomes the baseColorFactor with alpha 1.
    The blend stays OPAQUE so the glTF exporter emits alphaMode=OPAQUE and an
    RGBA texture's alpha channel (a MakeHuman shader input, not a cutout mask)
    is not misread as a discard mask. Skin and garments take the same path when
    their .mhmat files are staged — this is not eye-special-cased.
    """
    props = parse_mhmat(mhmat_path)
    diffuse = props.get("diffuseTexture")
    color = props.get("diffuseColor") or ["1.0", "1.0", "1.0"]
    try:
        factor = [float(color[0]), float(color[1]), float(color[2]), 1.0]
    except (IndexError, ValueError):
        factor = [1.0, 1.0, 1.0, 1.0]
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    bsdf = material.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = factor
    if diffuse:
        tex_rel = pathlib.Path(diffuse[0])
        try:
            tex_path = _provider_cache_related_path(mhmat_path, tex_rel)
        except RuntimeError as error:
            raise RuntimeError(
                f"#340: {mhmat_path.name} declares diffuseTexture {tex_rel} "
                f"but it is not staged in any provider cache root: {error}"
            ) from error
        # Texture override: --texture-overrides maps material name → replacement path
        name_lower = name.lower()
        name_nounderscores = name_lower.replace("_", "")
        for override_key, override_path in TEXTURE_OVERRIDES.items():
            key_lower = override_key.lower()
            key_nounderscores = key_lower.replace("_", "")
            if key_lower in name_lower or key_nounderscores in name_nounderscores:
                override_p = pathlib.Path(override_path).resolve()
                if override_p.is_file():
                    print(f"TEXTURE_OVERRIDE {name}: {tex_path.name} -> {override_p.name}")
                    tex_path = override_p
                    break
        if not tex_path.is_file():
            raise RuntimeError(
                f"#340: {mhmat_path.name} declares diffuseTexture {tex_rel} "
                f"but {tex_path} is not staged in the provider cache"
            )
        img = bpy.data.images.load(str(tex_path), check_existing=True)
        tex_node = material.node_tree.nodes.new("ShaderNodeTexImage")
        tex_node.image = img
        material.node_tree.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
    return material


def make_eye_material(mhmat_path, name):
    """make_material_from_mhmat with the eye roughness (item 18z78).

    The glTF exporter writes Principled Roughness as roughnessFactor; the default 0.5 greyed the
    pupil under an environment map (18z76). iris_palette.EYE_ROUGHNESS is the value the post-export
    swap tool (eyes/apply_vitruvian_eye_texture.py) also sets.
    """
    anny_dir = str(REPO_ROOT / "tools/openclinxr/asset-pipeline/anny")
    if anny_dir not in sys.path:
        sys.path.insert(0, anny_dir)
    from iris_palette import EYE_ROUGHNESS  # noqa: E402

    material = make_material_from_mhmat(mhmat_path, name)
    material.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = EYE_ROUGHNESS
    return material


# #360: material name -> [r,g,b,a] written into the exported GLB as baseColorFactor. The glTF
# exporter OMITS baseColorFactor whenever a texture is connected to Base Color (measured on this
# issue: a textured Principled material with a non-white socket value exports baseColorTexture
# only, and the shipped #356 eye material is the same shape). The #180 role-colour contract reads
# baseColorFactor from the shipped bytes, so the role colour is written back post-export
# (patch_glb_base_color_factors) — factor x texture per the glTF spec, not a colour invented here.
# Texture override: maps material name (e.g. "tightjeans") to a replacement
# diffuse texture path.  Populated by --texture-overrides CLI arg so the bake
# path can produce JPEG diffuse textures without post-processing the GLB.
TEXTURE_OVERRIDES: dict[str, str] = {}

GARMENT_FACTOR_PATCH: dict = {}

# #372: garment material names that CONSUMED their declared .mhmat diffuse texture at materialize
# time (consumed=True in garment_material_from_declared). The #371 rebake dropped the t-shirt
# texture SILENTLY — the bake ran without the declared .mhmat staged, the slot skipped with a
# recorded reason, and only a human pixel grade caught the resulting onesie. After export,
# verify_garment_textures_in_glb asserts every consumed slot still carries baseColorTexture in
# the shipped bytes, so a silent drop fails the bake instead of the next pixel grade.
CONSUMED_GARMENT_TEXTURES: set = set()

# #386: image names already luminance-normalised in THIS bake. `make_material_from_mhmat`
# loads with check_existing=True, so a texture path shared by two role-coloured slots would
# hand both materials the same image object; normalising it twice would compound the scale
# (the second pass divides by the already-raised mean, brightening again). A fresh Blender
# process bakes each actor, so this is per-actor insurance, not a cross-actor state.
LUMINANCE_NORMALISED_IMAGES: set = set()


# 50% floor in a-locked-clinical-colour-survives-its-garment-texture.test.ts for a
# dark, high-contrast texture (shirt-knit mean 0.206), accepting clipping there.
MIN_NORMALISED_MEAN = 0.6


def normalise_garment_texture_luminance(mat, label):
    """#386 — a locked clinical colour and an authored garment texture must not multiply.

    glTF multiplies baseColorFactor x baseColorTexture. The locked clinical colour IS the
    factor; the .mhmat's diffuse texture must be a WEAVE channel, not a second albedo.
    Measured 2026-08-14 on the shipped bytes: the sweater's shirt-knit.png has mean
    luminance 0.206, so the locked scrub teal renders at ~10% brightness (0.48 x 0.206)
    while the untextured cargo pants beside it render at the full factor — the control was
    already inside the file. Dividing the texture by its own mean luminance re-centres it:
    the factor sets the hue and brightness, and the weave survives as relative contrast.

    Called only for patch_factor=True slots (role-coloured garments). patch_factor=False
    (footwear) is untouched — there the texture IS the author's look and no clinical colour
    is locked onto it.

    The mean is the simple (r+g+b)/3 average over opaque texels — the SAME metric the
    evidence RED reads from the exported PNG, so the shipped bytes are checked in the same
    frame they are produced in. Values clamp to [0,1] (the PNG format cannot carry a >1.0
    re-centre; the dark authored map clips at the bright end, which the contract's weave-SD
    floor absorbs).

    Returns the authored mean (for the bake census), or None when the material has no
    texture image or the image was already normalised.

    FIXED 2026-09-17: the old rule divided ALL channels by the mean LUMINANCE and clipped
    to [0,1]. Measured on `Scrubs_Main_BaseColor_Utility - sRGB - Texture.png`:

    | stage | shirt R,G,B mean | shirt R,G,B std |
    |---|---|---|
    | source PNG | 96.9, 151.6, 179.5 | 3.9, 4.7, 5.2 |
    | raw materialize GLB texture (after normalise) | 173.3, 254.8, 255.0 | 6.6, 1.97, 0.0 |
    | after bake-humanoid-albedo (factor folded) | 8.8, 121.9, 133.0 | 0.45, 0.89, 0.0 |

    Log line: `GARMENT_TEXTURE_NORMALISE ... authoredMean 0.5595 ... scale 1.787`. The
    texture's G (0.595) and B (0.70) channels sit above the luminance (0.56), so G and B
    scaled to 1.06x and 1.26x and clipped to 255: the weave was gone before export.
    The rule is now per-channel over opaque texels (alpha >= 0.5; all texels if none
    opaque): mean_c = channel mean, hi_c = channel 99.5th percentile, scale_c =
    min(1/mean_c, max(1/hi_c, MIN_NORMALISED_MEAN/mean_c)), rgb_c clipped to [0,1].
    1/hi_c puts the channel's 99.5th-percentile texel at 1.0, so roughly the top 0.5% of texels clip, more
    where 8-bit values tie at the percentile (measured on the scrub shirt: 0.75%, 0.86%, 0.70%)
    (isolated highlights such as the white pocket label: shirt R p99 105, max 188)
    and std/mean is preserved for the rest. 1/mean_c caps the channel mean at 1.0 — the
    old #386 target — so no channel is brightened past it. MIN_NORMALISED_MEAN = 0.6
    keeps effective brightness above the 50% floor in
    tools/openclinxr/evidence/a-locked-clinical-colour-survives-its-garment-texture.test.ts
    for a dark, high-contrast texture (shirt-knit mean 0.206), accepting clipping there.
    Per-channel scaling neutralises the texture's own hue, so the locked baseColorFactor
    sets the hue and the texture supplies relative weave, which is what the #386
    docstring already says it intends.
    """
    tex_node = None
    img = None
    for node in mat.node_tree.nodes:
        if node.bl_idname == "ShaderNodeTexImage":
            tex_node = node
            img = node.image
            break
    if img is None or tex_node is None:
        return None
    if img.name in LUMINANCE_NORMALISED_IMAGES:
        return None
    w, h = img.size
    if w <= 0 or h <= 0:
        return None
    px = np.array(img.pixels[:]).reshape(h, w, 4).astype(np.float32)
    rgb = px[..., :3]
    opaque = px[..., 3] >= 0.5
    sel = rgb[opaque] if opaque.any() else rgb.reshape(-1, 3)
    lum = rgb.mean(axis=-1)
    mean = float(lum[opaque].mean()) if opaque.any() else float(lum.mean())
    if not np.isfinite(mean) or mean <= 0.0:
        return mean
    scales = []
    means_after = []
    clipped = []
    n_texels = sel.shape[0]
    for c in range(3):
        ch = sel[:, c]
        mean_c = float(ch.mean())
        if not np.isfinite(mean_c) or mean_c <= 0.0:
            scales.append(1.0)
            means_after.append(0.0)
            clipped.append(0.0)
            continue
        hi_c = float(np.percentile(ch, 99.5))
        scale_c = min(1.0 / mean_c, max(1.0 / hi_c if hi_c > 0 else 1.0 / mean_c, MIN_NORMALISED_MEAN / mean_c))
        scaled = np.clip(ch * scale_c, 0.0, 1.0)
        scales.append(scale_c)
        means_after.append(float(scaled.mean()))
        clipped.append(float((scaled >= 1.0).mean()) if n_texels else 0.0)
        px[..., c] = np.clip(rgb[..., c] * scale_c, 0.0, 1.0)
    img.pixels[:] = px.ravel()
    # The glTF exporter reads a FILE-sourced, non-dirty image straight from its path on
    # disk, and something between materialise and export clears the in-memory dirty flag
    # in the full bake (measured 2026-08-14: the first bake shipped the AUTHORED texture
    # byte-identically — 2,316,765 B — while the same edit survives a minimal repro).
    # Persist the re-centred bytes to a per-bake temp PNG and rebind the node to a fresh
    # image object from that file, so the exported bytes are the normalised ones no matter
    # which path the exporter takes. Same persist-then-export shape as the skin bakes.
    _tex_tmp_dir = pathlib.Path(tempfile.mkdtemp(prefix="ocx-garment-texture-"))
    _tmp_png = _tex_tmp_dir / f"{img.name}.png"
    img.filepath_raw = str(_tmp_png)
    img.file_format = "PNG"
    img.save()
    tex_node.image = bpy.data.images.load(str(_tmp_png), check_existing=False)
    LUMINANCE_NORMALISED_IMAGES.add(img.name)
    print(
        f"GARMENT_TEXTURE_NORMALISE {label} {img.name} authoredMean {mean:.4f} "
        f"size {w}x{h} scale {scales[0]:.3f},{scales[1]:.3f},{scales[2]:.3f} "
        f"meanAfter {means_after[0]:.4f},{means_after[1]:.4f},{means_after[2]:.4f} "
        f"clippedFraction {clipped[0]:.4f},{clipped[1]:.4f},{clipped[2]:.4f} "
        f"saved {_tmp_png} bytes={_tmp_png.stat().st_size}"
    )
    return mean


def garment_material_from_declared(
    mhclo_path, role_colour, name, mesh=None, patch_factor=True, require_texture=False
):
    """#360: consume a garment's OWN declared .mhmat diffuse texture when staged + resolvable.

    The same generic path the #340/#356 eyes use (`make_material_from_mhmat` — the .mhclo's
    `material <rel>` line resolves the .mhmat, whose `diffuseTexture` is wired to Principled
    Base Color). Wiring, not authoring (D1): nothing is generated, copied or recoloured.

    A slot whose declared material cannot be consumed is SKIPPED with a recorded reason — no
    .mhmat staged, no diffuseTexture declared, declared texture missing on disk, or (the
    issue's "say so and stop" guard) a mesh with no UV layer, where a texture would render as
    garbage. The flat role colour is kept for the skipped slot.

    #740: when `require_texture=True` (the footwear/shirt slots the shipped-garment evidence
    contract asserts on), every skip reason is a HARD FAILURE instead of a recorded skip. The
    #371/#683 failure class shipped flat role colours twice because a bake that ran without
    the declared .mhmat staged skipped silently — the export verify (#372) only checks slots
    consumed in THIS bake. A slot the contract requires textured either consumes its declared
    material or fails the bake; it never ships a flat colour.

    When the texture IS consumed and patch_factor, the role colour is registered in
    GARMENT_FACTOR_PATCH so the exported GLB carries baseColorFactor (the #180 contract's
    pinned quantity) beside the texture, and the texture is luminance-normalised by its own
    mean (#386) so the factor sets the hue and the texture supplies only the weave.
    patch_factor is False for the footwear slot: the #180 contract pins footwear by ASSET,
    and the #337/#338 ban on tinting via baseColorFactor applies where the declared texture
    IS the author's look (no clinical colour is locked onto it, so nothing to normalise).
    """
    record = {
        "name": name,
        "roleColour": [round(float(c), 4) for c in role_colour],
        "declaredMhmat": None,
        "mhmatStaged": False,
        "declaredDiffuseTexture": None,
        "textureResolves": False,
        "textureBytes": 0,
        "meshUvLayer": bool(mesh is not None and mesh.data.uv_layers),
        "consumed": False,
        "luminanceNormalised": False,
        "textureMeanLuminance": None,
        "reason": None,
    }
    try:
        mhmat_path = mhmat_for_mhclo(mhclo_path)
    except RuntimeError as e:
        reason = f"declared .mhmat not staged: {e}"
        if require_texture:
            raise RuntimeError(
                f"#740: garment slot {name!r} {reason} — the shipped-garment contract requires "
                f"this material to carry its baseColorTexture. Stage the declared .mhmat beside "
                f"the .mhclo (third-party-asset-licence-ledger.md) and re-bake."
            ) from e
        record["reason"] = reason
        print(f"GARMENT_MATERIAL_SKIP {json.dumps(record)}")
        return make_material(name, role_colour), record
    record["mhmatStaged"] = True
    record["declaredMhmat"] = mhmat_path.name
    props = parse_mhmat(mhmat_path)
    diffuse = props.get("diffuseTexture")
    if not diffuse:
        record["reason"] = f"{mhmat_path.name} declares no diffuseTexture"
        if require_texture:
            raise RuntimeError(
                f"#740: garment slot {name!r} declares no diffuseTexture in "
                f"{mhmat_path.name} — the shipped-garment contract requires a baseColorTexture "
                f"on this material; resolve the authored state before baking."
            )
        print(f"GARMENT_MATERIAL_SKIP {json.dumps(record)}")
        return make_material(name, role_colour), record
    tex_rel = pathlib.Path(diffuse[0])
    try:
        tex_path = _provider_cache_related_path(mhmat_path, tex_rel)
        tex_error = None
    except RuntimeError as error:
        tex_path = (mhmat_path.parent / tex_rel).resolve()
        tex_error = error
    record["declaredDiffuseTexture"] = tex_rel.name
    if tex_error is not None or not tex_path.is_file():
        reason = f"declared diffuseTexture {tex_rel} missing on disk at {tex_path}"
        if tex_error is not None:
            reason += f" ({tex_error})"
        if require_texture:
            raise RuntimeError(
                f"#740: garment slot {name!r} {reason} — the shipped-garment contract requires "
                f"this material to carry its baseColorTexture. Stage the declared texture beside "
                f"the .mhmat and re-bake."
            )
        record["reason"] = reason
        print(f"GARMENT_MATERIAL_SKIP {json.dumps(record)}")
        return make_material(name, role_colour), record
    record["textureResolves"] = True
    record["textureBytes"] = tex_path.stat().st_size
    if mesh is not None and not mesh.data.uv_layers:
        reason = "mesh has no UV layer — a texture would render as garbage"
        if require_texture:
            raise RuntimeError(
                f"#740: garment slot {name!r} {reason} — the shipped-garment contract requires "
                f"this material to carry its baseColorTexture; a UV-less garment mesh is a "
                f"pipeline defect, not an authored state."
            )
        record["reason"] = reason
        print(f"GARMENT_MATERIAL_SKIP {json.dumps(record)}")
        return make_material(name, role_colour), record
    mat = make_material_from_mhmat(mhmat_path, name)
    # Keep the shipped garment roughness (make_material_from_mhmat leaves the Principled
    # default 0.5; the flat garment materials ship 0.78).
    mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.78
    if patch_factor:
        # #386: the locked clinical colour is the exported baseColorFactor; re-centre the
        # authored texture by its own mean so the factor sets the brightness and the weave
        # survives as contrast (glTF multiplies factor x texture — measured: shirt-knit mean
        # 0.206 renders the locked teal at ~10% brightness).
        _authored_mean = normalise_garment_texture_luminance(mat, name)
        if _authored_mean is not None:
            record["luminanceNormalised"] = True
            record["textureMeanLuminance"] = round(_authored_mean, 4)
    record["consumed"] = True
    CONSUMED_GARMENT_TEXTURES.add(name)  # #372: this slot must ship its texture (verified post-export)
    if patch_factor:
        GARMENT_FACTOR_PATCH[name] = [
            float(role_colour[0]),
            float(role_colour[1]),
            float(role_colour[2]),
            1.0,
        ]
    print(f"GARMENT_MATERIAL {json.dumps(record)}")
    return mat, record


def patch_glb_base_color_factors(path, factors):
    """#360: write the #180 role colours as baseColorFactor beside the exported textures.

    The glTF exporter omitted them (see GARMENT_FACTOR_PATCH); glTF's spec multiplies
    baseColorFactor x baseColorTexture, so the factor is written back into the exported JSON
    chunk. Mechanical: the JSON chunk is re-serialized and the GLB re-assembled; geometry and
    BIN bytes are copied verbatim.
    """
    with open(path, "rb") as f:
        data = bytearray(f.read())
    if data[:4] != b"glTF":
        raise RuntimeError(f"#360: not a GLB: {path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    json_end = 20 + json_len
    gltf = json.loads(data[20:json_end])
    patched = []
    for mat in gltf.get("materials", []):
        base = re.sub(r"\.\d{3}$", "", mat.get("name", ""))
        if base in factors:
            mat.setdefault("pbrMetallicRoughness", {})["baseColorFactor"] = list(factors[base])
            patched.append(mat.get("name"))
    if not patched:
        raise RuntimeError(f"#360: no exported material matched {sorted(factors)} in {path}")
    new_json = json.dumps(gltf, separators=(",", ":"))
    new_json += " " * ((4 - len(new_json) % 4) % 4)
    bin_chunk = data[json_end:]
    out = bytearray()
    out += b"glTF"
    out += struct.pack("<II", 2, 12 + 8 + len(new_json) + len(bin_chunk))
    out += struct.pack("<I", len(new_json)) + b"JSON"
    out += new_json.encode("utf-8")
    out += bin_chunk
    with open(path, "wb") as f:
        f.write(out)
    print(f"GLB_FACTOR_PATCH {path} materials {','.join(patched)}")


def _weld_key_5(pos):
    """Position weld key identical to the contract's JS `(x).toFixed(5)` string.

    Measured on this issue: `Decimal(str(x)).quantize(0.00001, ROUND_HALF_UP)` matches
    Number.prototype.toFixed(5) on all 232,298 exported garment positions across the three
    shipped actors (0 divergences), so a rewrite welded by these keys merges exactly the
    positions the contract test merges.
    """
    from decimal import ROUND_HALF_UP, Decimal

    return ",".join(
        format(Decimal(str(c)).quantize(Decimal("0.00001"), rounding=ROUND_HALF_UP), "f")
        for c in pos
    )


def _auto_smooth_matching_prims(glb_path, angle_deg, keep, log_name, missing_error):
    """Shared post-export 60-deg weld engine behind the #371 garment pass and the body pass.

    `keep(mat_name)` decides which primitives are smoothed; everything else (weld keys,
    face-normal math, threshold rule, byte rewrite) is identical for both callers, so the
    body result is exact by the same construction as the garment result.

    Per weld position the widest angle between incident face normals decides: below `angle_deg`
    every corner gets one shared normal (the average of the incident face normals); at or above
    it the original per-face split normals are left untouched. Geometry, indices, materials
    and the JSON chunk are copied verbatim.
    """
    with open(glb_path, "rb") as f:
        data = bytearray(f.read())
    if data[:4] != b"glTF":
        raise RuntimeError(f"#371: not a GLB: {glb_path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    json_end = 20 + json_len
    gltf = json.loads(data[20:json_end])
    # The GLB's BIN chunk carries an 8-byte header (4-byte length + b"BIN\\0"); bufferView
    # byteOffsets are relative to the buffer data that follows it.
    bin_header = bytes(data[json_end : json_end + 8])
    bin_chunk = bytearray(data[json_end + 8 :])
    bvs = gltf.get("bufferViews", [])
    accs = gltf.get("accessors", [])
    materials = gltf.get("materials", [])

    def read_accessor(acc_idx, fmt, elem_size):
        acc = accs[acc_idx]
        bv = bvs[acc["bufferView"]]
        stride = bv.get("byteStride", elem_size)
        off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        out = []
        for i in range(acc["count"]):
            out.append(struct.unpack_from(fmt, bin_chunk, off + i * stride))
        return out

    def sub(a, b):
        return (a[0] - b[0], a[1] - b[1], a[2] - b[2])

    def cross(a, b):
        return (
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        )

    def norm(v):
        length = math.sqrt(sum(c * c for c in v)) or 1.0
        return (v[0] / length, v[1] / length, v[2] / length)

    def dot(a, b):
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

    patched = []
    processed = set()
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mat_name = ""
            if prim.get("material") is not None and prim["material"] < len(materials):
                mat_name = materials[prim["material"]].get("name", "")
            if not keep(mat_name):
                continue
            nor_acc_idx = prim["attributes"]["NORMAL"]
            if nor_acc_idx in processed:
                continue
            processed.add(nor_acc_idx)
            pos_acc = accs[prim["attributes"]["POSITION"]]
            idx_acc = accs[prim["indices"]]
            nor_acc = accs[nor_acc_idx]
            if pos_acc["componentType"] != 5126 or nor_acc["componentType"] != 5126:
                raise RuntimeError(f"#371: {mat_name} POSITION/NORMAL not float32")
            P = read_accessor(prim["attributes"]["POSITION"], "<fff", 12)
            N = read_accessor(nor_acc_idx, "<fff", 12)
            if idx_acc["componentType"] == 5123:
                idx = [i[0] for i in read_accessor(prim["indices"], "<H", 2)]
            elif idx_acc["componentType"] == 5125:
                idx = [i[0] for i in read_accessor(prim["indices"], "<I", 4)]
            else:
                raise RuntimeError(f"#371: {mat_name} unsupported index componentType")

            face_normals = []
            for t in range(0, len(idx), 3):
                a, b, c = idx[t], idx[t + 1], idx[t + 2]
                face_normals.append(norm(cross(sub(P[b], P[a]), sub(P[c], P[a]))))
            weld = {}
            incident = {}
            for t in range(0, len(idx), 3):
                for i in (idx[t], idx[t + 1], idx[t + 2]):
                    k = _weld_key_5(P[i])
                    weld.setdefault(k, []).append(i)
                    incident.setdefault(k, []).append(t // 3)

            new_normals = [list(n) for n in N]
            smoothed = 0
            for k, ids in weld.items():
                if len(ids) < 2:
                    continue
                fs = incident[k]
                widest = 0.0
                for i in range(len(fs)):
                    for j in range(i + 1, len(fs)):
                        d = max(-1.0, min(1.0, dot(face_normals[fs[i]], face_normals[fs[j]])))
                        widest = max(widest, math.degrees(math.acos(d)))
                if widest < angle_deg:
                    avg = [0.0, 0.0, 0.0]
                    for fi in fs:
                        for axis in range(3):
                            avg[axis] += face_normals[fi][axis]
                    shared = norm(tuple(avg))
                    for vi in ids:
                        new_normals[vi] = list(shared)
                    smoothed += 1

            nor_bv = bvs[nor_acc["bufferView"]]
            nor_stride = nor_bv.get("byteStride", 12)
            nor_off = nor_bv.get("byteOffset", 0) + nor_acc.get("byteOffset", 0)
            for i, n in enumerate(new_normals):
                struct.pack_into("<fff", bin_chunk, nor_off + i * nor_stride, *n)
            patched.append(f"{mat_name}:{smoothed}")

    if not patched:
        raise RuntimeError(f"#371: {missing_error} in {glb_path}")
    out = bytearray()
    out += b"glTF"
    out += struct.pack("<II", 2, 12 + 8 + json_len + len(bin_header) + len(bin_chunk))
    out += struct.pack("<I", json_len) + b"JSON"
    out += data[20:json_end]
    out += bin_header
    out += bin_chunk
    with open(glb_path, "wb") as f:
        f.write(out)
    print(f"{log_name} {glb_path} angle={angle_deg} prims [{','.join(patched)}]")


def _is_garment_prim(mat_name):
    return bool(re.search(r"makeclothes_library", mat_name, re.I)) and not re.search(
        r"eyes", mat_name, re.I
    )


def apply_garment_auto_smooth_normals(glb_path, angle_deg=60.0):
    """#371: angle-thresholded smooth shading for every fitted MakeClothes garment, written to
    the EXPORTED bytes.

    The Anny rail auto-smoothes at 60 deg (automate_blender.py:4453-4458). The MPFB materializer
    had no smoothing call at all, so every MakeClothes garment shipped 100% flat-shaded while the
    body beside it shipped smooth. The contract measures the shipped GLB (garments-are-flat-
    shaded-and-the-body-is-not.test.ts), so the smoothing runs where the contract measures —
    after export, on the garment NORMAL accessors — with the contract's own weld keys and
    face-normal math, so the result is exact by construction rather than by a Blender-version
    lottery.

    WHY POST-EXPORT AND NOT IN-BLENDER (measured 2026-08-13 on Blender 5.1.1): the exporter
    reads `mesh.corner_normals`, and every in-Blender control for them fails to land on the
    exported bytes — `shade_auto_smooth()` creates a "Smooth by Angle" NODES modifier the
    exporter ignores; `normals_split_custom_set()` leaves ~1% of corners at their old values
    (82/7884 on kevin's cargo pants); per-face `use_smooth`, `EDGE_SPLIT` and clearing custom
    normals all export the original flat normals unchanged. The contract's own NOT TESTED line
    and the grader's pixel read are the only arbiters, so this operates on the shipped bytes.

    Per weld position the widest angle between incident face normals decides: below `angle_deg`
    every corner gets one shared normal (the average of the incident face normals); at or above
    it the original per-face split normals are left untouched (this is what refuses
    threshold-free smoothing — the shoe soles, hem rings and collars stay split). 60 deg is the
    Anny rail's proven value and sits inside the contract's band: clause (1) demands smoothing
    below 30 deg, clause (2) preservation above 60 deg, and this threshold satisfies both with
    margin. Geometry, indices, materials and the JSON chunk are copied verbatim.
    """
    return _auto_smooth_matching_prims(
        glb_path,
        angle_deg,
        _is_garment_prim,
        "GLB_AUTO_SMOOTH",
        "no garment primitive found",
    )


def apply_body_auto_smooth_normals(glb_path, angle_deg=60.0):
    """Post-export 60-deg auto-smooth for the body/skin primitives, sharing the #371 weld math.

    MEASURED 2026-09-18: the native face crop still shows large polygonal shading facets at
    428k tris after the Catmull-Clark subdiv + in-Blender shade_smooth() — measured on Blender
    5.1.1, no in-Blender API lands on the bytes the glTF exporter writes (see the #371 docstring
    above), so shade_smooth() leaves the exported GLB bytes unchanged. The garment pass SKIPS
    every primitive whose material name does not match makeclothes_library, so the body/skin
    primitives never got the proven post-export 60-deg weld; this pass applies the same weld
    (same keys, same face-normal math, same threshold rule) to the mpfb_skin_ primitives.

    SCOPE: mpfb_skin_ only (the #343 skin slice, created via MaterialService.create_v2_skin_
    material). The scalp/hair region material (openclinxr_mesh_native_scalp_hair_surface) is a
    separate second primitive on the body and is deliberately NOT smoothed here — like the eyes,
    it is a distinct surface whose own edges must stay put. Hide-mask (openclinxr_hidden_upper)
    and eye (mat_makeclothes_library_eyes) primitives are likewise excluded.
    """
    return _auto_smooth_matching_prims(
        glb_path,
        angle_deg,
        lambda name: bool(re.search(r"^mpfb_skin_", name, re.I)),
        "BODY_SMOOTH",
        "no body primitive found",
    )


def verify_garment_textures_in_glb(glb_path):
    """#372: fail the bake if a garment that consumed an authored texture at materialize time
    does not carry it in the EXPORTED bytes.

    The #371 rebake dropped the toigo t-shirt's baseColorTexture SILENTLY: the bake ran without
    the declared .mhmat in the provider cache, garment_material_from_declared skipped the slot
    with a recorded reason, and the exported GLB shipped the flat role colour alone. Nothing in
    the bake or its contracts noticed — the detector was a human pixel grade. This runs on the
    FINAL bytes (after the #371 normal smoothing, which copies the JSON chunk verbatim and only
    rewrites NORMAL accessor data) and asserts every consumed slot still binds its
    baseColorTexture, so a pipeline drop fails the bake loudly instead of shipping a onesie.
    Slots that never consumed a texture (flat by authored state) are not asserted here.
    """
    if not CONSUMED_GARMENT_TEXTURES:
        print("GARMENT_TEXTURE_VERIFY none-consumed (all garment slots flat by authored state)")
        return
    with open(glb_path, "rb") as f:
        data = bytearray(f.read())
    if data[:4] != b"glTF":
        raise RuntimeError(f"#372: not a GLB: {glb_path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    json_end = 20 + json_len
    gltf = json.loads(data[20:json_end])
    missing = []
    for mat in gltf.get("materials", []):
        base = re.sub(r"\.\d{3}$", "", mat.get("name", ""))
        if base not in CONSUMED_GARMENT_TEXTURES:
            continue
        if not mat.get("pbrMetallicRoughness", {}).get("baseColorTexture"):
            missing.append(mat.get("name"))
    if missing:
        raise RuntimeError(
            f"#372: garment material(s) consumed an authored texture at materialize time but "
            f"the exported GLB carries none: {sorted(missing)}. The .mhmat/diffuseTexture was "
            f"staged when the material was built, so this is a pipeline drop, not an "
            f"authored-state skip."
        )
    print(
        f"GARMENT_TEXTURE_VERIFY {glb_path} ok [{','.join(sorted(CONSUMED_GARMENT_TEXTURES))}]"
    )


_BAKE_DEVICE = "cpu"


def _resolve_cycles_bake_device():
    """Return the Cycles bake device; default CPU keeps shipped textures byte-stable.

    GPU vs CPU rendering can shift baked pixels, so `--bake-device metal` is
    opt-in only (--cycles-device is a Blender-native flag and cannot be reused
    here: Blender 5.1 intercepts it after `--` and hard-fails before Python
    runs). On metal, enable the METAL preference devices and return "GPU";
    on any Metal failure (no device, exception) log and return "CPU" — never
    hard-fail a bake for the accelerator.
    """
    if _BAKE_DEVICE != "metal":
        return "CPU"
    try:
        prefs = bpy.context.preferences.addons.get("cycles")
        if prefs is not None:
            cprefs = prefs.preferences
            try:
                cprefs.compute_device_type = "METAL"
            except Exception:
                pass
            cprefs.get_devices()
            metal = [d for d in cprefs.devices if getattr(d, "type", "") == "METAL"]
            if not metal:
                print("CYCLES_DEVICE metal requested but no METAL device found; falling back to CPU")
                return "CPU"
            for d in metal:
                d.use = True
            return "GPU"
        print("CYCLES_DEVICE cycles addon preferences missing; falling back to CPU")
    except Exception as exc:
        print(f"CYCLES_DEVICE metal setup failed ({exc}); falling back to CPU")
    return "CPU"


def bake_skin_material_to_texture(human, skin_material_name, out_png_path, resolution=1024):
    """#343 — bake the SHIPPED enhanced_skin node tree to a glTF baseColorTexture.

    glTF carries no procedural shaders and Blender 5.1's glTF exporter has no
    material-bake step (measured on this issue: the exporter emits flat
    [1,1,1,1] for the enhanced_skin tree). Cycles CAN bake the tree's surface
    output to an image (measured: DIFFUSE pass, 1,042,362-byte PNG, survives
    export as baseColorTexture when wired into Principled Base Color). This
    function bakes ONLY the faces assigned to the skin material — faces whose
    material has no active image node (scalp, hidden-mask) are skipped by the
    bake, so the texture carries the skin shader output and nothing else.

    Returns the baked image (bpy.types.Image) already saved to out_png_path.
    """
    skin_idx = next(
        (i for i, m in enumerate(human.data.materials) if skin_material_name in (m.name or "")),
        None,
    )
    if skin_idx is None:
        raise RuntimeError(f"#343: skin material {skin_material_name} not found for bake")
    skin_mat = human.data.materials[skin_idx]

    scene = bpy.context.scene
    prev_engine = scene.render.engine
    prev_device = getattr(scene.cycles, "device", "CPU")
    scene.render.engine = "CYCLES"
    scene.cycles.device = _resolve_cycles_bake_device()
    scene.render.bake.use_pass_direct = False
    scene.render.bake.use_pass_indirect = False
    scene.render.bake.use_pass_color = True

    img = bpy.data.images.new(f"mpfb_skin_bake_{skin_material_name}", resolution, resolution)
    tex_node = skin_mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex_node.image = img
    tex_node.select = True
    skin_mat.node_tree.nodes.active = tex_node

    # Select ONLY the human so the bake does not touch the eyes/garments/shoes.
    bpy.ops.object.select_all(action="DESELECT")
    human.select_set(True)
    bpy.context.view_layer.objects.active = human
    # issue-341 round 14 — the skin bake must cover the SCALP polys too, or their
    # UV areas stay black (the bake skips non-skin materials) and those black
    # texels render as dark holes at the hairline and skew the crown coverage
    # (measured ARRAY_TRUTH on the raster-only composite: aisha dark 460 vs hair
    # 336 on the left — the forehead-top skin texels lose to the crown scalp polys
    # in the UV-overlapped bake). The scalp polys are temporarily reassigned to the
    # skin material for the bake and restored afterwards — the region still needs
    # to exist as a material assignment for export (#359).
    # ## FOLLOW-ON (T-hole) 2026-09-18 — the COLOR bake writes (0,0,0) for
    # hide-mask polys (their alpha-0 cover material is skipped, use_clear fills
    # black): hide-mask faces live on the same body mesh and share basemesh UVs,
    # so those black texels render as a T-shaped hole. Swap them to skin for the
    # bake like the scalp, restore in the same finally.
    _scalp_bake_idx = next(
        (i for i, m in enumerate(human.data.materials) if "scalp" in (m.name or "").lower()),
        None,
    )
    _scalp_swapped: list[int] = []
    _hidden_swapped: dict[int, int] = {}
    for _pi, _p in enumerate(human.data.polygons):
        _mi = _p.material_index
        if _mi == skin_idx:
            continue
        if _mi == _scalp_bake_idx and _scalp_bake_idx != skin_idx:
            _p.material_index = skin_idx
            _scalp_swapped.append(_pi)
        elif _mi < len(human.data.materials) and "openclinxr_hidden_" in (human.data.materials[_mi].name or ""):
            _hidden_swapped[_pi] = _mi
            _p.material_index = skin_idx
    if _scalp_swapped:
        print(f"SKIN_BAKE scalp-cover swap {len(_scalp_swapped)} polys to skin for the bake")
    if _hidden_swapped:
        print(f"SKIN_BAKE hide-mask swap {len(_hidden_swapped)} polys to skin for the bake")
    try:
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, margin=2, use_clear=True)
    finally:
        for _pi in _scalp_swapped:
            human.data.polygons[_pi].material_index = _scalp_bake_idx
        for _pi, _mi in _hidden_swapped.items():
            human.data.polygons[_pi].material_index = _mi
        scene.render.engine = prev_engine
        scene.cycles.device = prev_device

    # #343 — apply the shipped subsurface weight map before saving. The DIFFUSE COLOR
    # bake above captures only the flat per-actor tone; the region shaders' SSS is a
    # render-time light-transport effect that never reaches a texture (measured on this
    # issue: the exporter emits flat [1,1,1,1] for the enhanced_skin tree). MPFB2 ships
    # its subsurface map at data/textures/sss.png (CC0, recorded in
    # third-party-asset-licence-ledger.md), authored in the basemesh UV space; combining
    # it with the baked albedo is the #343 RETRY approach 2 (bake the subsurface input,
    # combine with the albedo) — no light transport, no hand-authored node graph.
    apply_subsurface_tint(img, resolution)

    # #343 FOLLOW-ON — stamp the dilated inner-mouth cavity mask onto the baked albedo.
    # The InnerMouthMix node uses ShaderNodeEmission (0.72,0.28,0.32) so the cavity
    # never reaches albedo via the DIFFUSE COLOR bake; use_clear=True leaves the
    # island black. Export then deletes the emission graph. The dilated CC0 mask
    # already exists as InnerMouthDilateTex / mpfb_inside-mouth-dilate128.png.
    # If the skin material node tree still has that node with an image, read its
    # pixels and stamp onto img.pixels, write back.
    try:
        skin_mat = human.data.materials[skin_idx]
        dilate_node = next(
            (n for n in skin_mat.node_tree.nodes if n.name == "InnerMouthDilateTex"),
            None,
        )
        if dilate_node is not None and dilate_node.image is not None:
            dilate_img = dilate_node.image
            dw, dh = dilate_img.size
            if dw > 0 and dh > 0:
                dilate_px = np.array(dilate_img.pixels[:], dtype=np.float32).reshape(dh, dw, 4)
                w, h = img.size
                albedo_px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
                stamped = stamp_inner_mouth_cavity_on_albedo_pixels(albedo_px, dilate_px)
                img.pixels[:] = stamped.ravel()
        else:
            print("INNER_MOUTH_STAMP skipped=no-dilate-tex")
    except Exception as _e:
        print(f"INNER_MOUTH_STAMP error: {_e}")

    out_png = pathlib.Path(out_png_path)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    img.filepath_raw = str(out_png)
    img.file_format = "PNG"
    img.save()
    print(f"SKIN_BAKE {out_png} bytes={out_png.stat().st_size}")
    return img


# #369 — the dermal pore channel's effective Voronoi scale. MPFB's own design
# drives it as DermalScaleMultiplier / MPFB_GEN_scale_factor, where
# MPFB_GEN_scale_factor is a mesh attribute the ShaderNodeAttribute reads. Measured
# 2026-08-14: `HumanService.create_human` NEVER emits that attribute on this install
# (probed: absent from the created mesh), the attribute node returns 0, the shipped
# Math DIVIDE safe-divides to 0, and the dermal channel contributes NOTHING to the
# bake. The blank maps we shipped were the aliased unevenness noise alone (sd 2.1 =
# 1.3 deg of slope, flat to within rounding). The fix repairs the dermal scale
# input directly at bake time — the channel's own mechanism, fed the value the
# missing attribute was supposed to supply.
#
# The tuned values are derived from the encoding band, not fitted to an observation:
# a tangent-space normal deviates 127*sin(theta) from 128, so the contract's 5 deg
# perceptibility floor is sd(R) >= 8. Measured on the real body (contract-equivalent
# stats, 2026-08-14): dermal Voronoi cells spanning ~47 texels at 1024^2 (scale 14
# on the 1.559 m adult), ramp 0.0-0.5 (gradient across the full distance range, so
# coverage is not ramp-saturated), bump strength 6.0 -> sd 8-10, flat 0.36-0.37,
# adjacent-MAD/sd 0.45-0.52. The per-body scale compensates for the UV texel density
# (smaller bodies map the same atlas to smaller texels -> scale must rise to keep
# both sd and coherence constant), which is exactly the compensation the missing
# MPFB_GEN_scale_factor was designed to supply.
#
# MEASURED 2026-09-17 (orchestrator, isolated create_human + configure_skin_normal_detail +
# bake_skin_normal_to_texture harness, no garments/hair/eyes): the shipped ramp (valley 0.0/peak 0.5)
# concentrates the Voronoi DISTANCE_TO_EDGE height signal into a ridge at each cell boundary with a
# flat floor across the cell interior, producing a mosaic of large flat facets rather than pore
# texture (measured: 58.78% of texels deviate >6/255 from flat, R-channel std 9.01, a
# spatial-correlation-ratio of 4.58 versus ~1.7-3.3 for genuinely fine independent grain). Widening
# the ramp to the full range (peak 0.5->1.0), with cell size 47->20 texels and bump strength 6.0->7.0
# to compensate, measured 60.35% texels >6/255, std 12.12, correlation ratio 3.57 — real but partial
# improvement; the ramp's linear-then-flat SHAPE (not just its stop positions) is still the residual
# cause of some facet character and is not addressed here.
#
# ## FOLLOW-ON (F1) 2026-09-18 — DISTANCE_TO_EDGE tessellates into straight-edged
# polygonal cells (the residual mosaic); F1 with Randomness 0.85 gives organic
# cells. Constants honour DERMAL_* env overrides so bake variants need no edit.
DERMAL_CELL_TEXELS = float(os.environ.get("DERMAL_CELL_TEXELS", "6.0"))
# CEO grade 2026-09-19 native collar bump 1.0 cobblestone vs 0.4 smooth; mosaic already gone at both.
# st-vitfacet r3: default 0.8 — the F1 dermal recipe (6tex/randomness0.85/ramp0-1) needs 0.8
# to reproduce the shipped hp detail (0.4 gives hp 1.22, FAIL vs G2 bar 1.68).
DERMAL_BUMP_STRENGTH = float(os.environ.get("DERMAL_BUMP_STRENGTH", "0.8"))
DERMAL_VORONOI_FEATURE = os.environ.get("DERMAL_VORONOI_FEATURE", "F1")
DERMAL_VORONOI_RANDOMNESS = float(os.environ.get("DERMAL_VORONOI_RANDOMNESS", "0.85"))
DERMAL_RAMP_VALLEY = 0.0
DERMAL_RAMP_PEAK = 1.0

# st-vitfacet r7: per-actor dermal seed. D1: the r3 F1 recipe is fully
# deterministic with no per-actor term, so actors sharing a body/UV baked
# byte-identical normal maps (nurse == physician 4ed93dad; gown-inspect ==
# viseme-inspect 74cf1419), failing cast-readiness clause (2).
# st-vitfacet r7b: the stem seed is the TRACKED default. Seed precedence:
# explicit override (--dermal-seed CLI, else DERMAL_SEED env at import) wins;
# otherwise _dermal_seed_for_stem(output stem) — never the reference id (nurse
# and physician share reference ed_chest_pain_nurse_adult). 0.0 survives ONLY
# when no stem is available and no override is given (legacy field position,
# byte-preserving for non-seeded runs); that case is visible as seed0-nostem
# in the rebake recipe string.
DERMAL_SEED = os.environ.get("DERMAL_SEED")


def _dermal_seed_for_stem(stem):
    """Deterministic per-actor dermal seed in [0, 100) from the OUTPUT stem."""
    import hashlib
    return (int(hashlib.sha256(stem.encode("utf-8")).hexdigest()[:8], 16) / 4294967295.0) * 100.0


def _resolve_dermal_seed(stem=None):
    """Effective dermal seed: explicit override (--dermal-seed CLI, else
    DERMAL_SEED env at import) else the stem default
    _dermal_seed_for_stem(stem) else 0.0 legacy no-offset (stem unavailable)."""
    if DERMAL_SEED not in (None, ""):
        return float(DERMAL_SEED)
    if stem not in (None, ""):
        return _dermal_seed_for_stem(stem)
    return 0.0


def _walk_group_instances(nt, out=None):
    """All ShaderNodeGroup instances in a node tree, recursively."""
    if out is None:
        out = []
    for n in nt.nodes:
        if n.bl_idname == "ShaderNodeGroup" and n.node_tree:
            out.append(n)
            _walk_group_instances(n.node_tree, out)
    return out


def configure_skin_normal_detail(skin_mat, human, resolution=1024, stem=None):
    """#369 — make the SHIPPED enhanced_skin dermal pore channel bake real detail.

    The dermal channel's Voronoi scale chain is dead on this install (its
    MPFB_GEN_scale_factor mesh attribute is never created, measured 2026-08-14), so
    the NORMAL bake captured nothing but the aliased unevenness noise. This repairs
    the scale input directly and sets the channel's OWN shipped knobs (the pore
    mechanism enhanced_skin ships) to the levels the encoding band requires:

      - Voronoi scale: fixed so cells span DERMAL_CELL_TEXELS texels at the bake
        resolution (geometry-derived from the body's own stature, so every actor
        bakes the same texture-space frequency);
      - ColorRamp: valley 0.0 / peak 0.5 — gradient across the full distance
        range, so the map is not ramp-saturated (measured: the shipped 0.05/0.1
        stops leave ~83% of texels flat regardless of strength);
      - bump strength: 6.0 — the shipped 0.15 bakes to ~1.3 deg of slope, below
        perceptibility; 6.0 lands at the encoding's 5 deg floor with margin.

    All other bump channels (unevenness/navel/veins/spot/lips crease) are LEFT at
    their shipped strengths: they carry the region detail (lips creases, navel)
    and their aliased energy is small enough not to break coherence (measured:
    adjacent-MAD/sd 0.52 with them on vs 0.46 without, both under the 0.6 net).
    The base-colour bake runs BEFORE this, so the albedo is untouched.

    Returns a report dict for the bake census.
    """
    zmin, _, stature = _body_world_z_bounds(human)
    if stature <= 0:
        raise RuntimeError("#369: non-positive body stature for the dermal scale")
    scale = round(resolution / (DERMAL_CELL_TEXELS * stature), 4)

    dermal_instances = 0
    other_inputs = 0
    voronoi_forced = 0
    voronoi_seeded = 0
    seed = _resolve_dermal_seed(stem)
    for g in _walk_group_instances(skin_mat.node_tree):
        tree_name = g.node_tree.name if g.node_tree else "?"
        for inp in g.inputs:
            name = inp.name
            try:
                if name == "DermalBumpStrength":
                    inp.default_value = DERMAL_BUMP_STRENGTH
                    dermal_instances += 1
                elif name == "DermalValley":
                    inp.default_value = DERMAL_RAMP_VALLEY
                elif name == "DermalPeak":
                    inp.default_value = DERMAL_RAMP_PEAK
                elif "BumpStrength" in name or name in ("LipsCreaseStrength", "WartStrength", "UnevennessStrength"):
                    other_inputs += 1  # left at shipped strength — recorded, not hidden
            except Exception:
                pass

    def _force_dermal_scale(nt):
        nonlocal voronoi_forced, voronoi_seeded
        for n in nt.nodes:
            if n.bl_idname == "ShaderNodeGroup" and n.node_tree:
                _force_dermal_scale(n.node_tree)
            if n.bl_idname == "ShaderNodeTexVoronoi" and n.feature == "DISTANCE_TO_EDGE":
                for link in list(n.inputs["Scale"].links):
                    nt.links.remove(link)
                n.inputs["Scale"].default_value = scale
                # FOLLOW-ON (F1): DISTANCE_TO_EDGE is the mosaic source.
                n.feature = DERMAL_VORONOI_FEATURE
                if "Randomness" in n.inputs:
                    n.inputs["Randomness"].default_value = DERMAL_VORONOI_RANDOMNESS
                voronoi_forced += 1
                # st-vitfacet r7: per-actor seed as a Vector offset (translation of
                # the sampling position), NOT 4D+W. Measured (E/probe_voronoi.json):
                # the dermal Voronoi is 3D, Vector fed by Texture Coordinate.Object,
                # W unlinked at 0.0. A translation preserves the exact r3 F1 field
                # (cell size/density/randomness/ramp response untouched — the r3 look:
                # facets gone, tilt in band) and only rephases it, which is exactly
                # what D1 needs. 4D+W rejected: it changes the distance metric itself
                # and W magnitude vs feature density is a second-order look change.
                vec_links = list(n.inputs["Vector"].links)
                if vec_links:
                    src_sock = vec_links[0].from_socket
                    for vlink in vec_links:
                        nt.links.remove(vlink)
                    add = nt.nodes.new("ShaderNodeVectorMath")
                    add.operation = "ADD"
                    add.inputs[1].default_value = (
                        seed, (seed * 1.618033988749895) % 100.0,
                        (seed * 2.618033988749895) % 100.0)
                    nt.links.new(src_sock, add.inputs[0])
                    nt.links.new(add.outputs["Vector"], n.inputs["Vector"])
                    voronoi_seeded += 1

    _force_dermal_scale(skin_mat.node_tree)
    if voronoi_forced == 0:
        raise RuntimeError("#369: no dermal Voronoi found to repair in the enhanced_skin tree")
    report = {
        "statureMeters": round(stature, 4),
        "dermalScale": scale,
        "dermalBumpStrength": DERMAL_BUMP_STRENGTH,
        "dermalRamp": [DERMAL_RAMP_VALLEY, DERMAL_RAMP_PEAK],
        "dermalVoronoiFeature": DERMAL_VORONOI_FEATURE,
        "dermalVoronoiRandomness": DERMAL_VORONOI_RANDOMNESS,
        "dermalCellTexels": DERMAL_CELL_TEXELS,
        "dermalSeed": seed,
        "voronoiSeeded": voronoi_seeded,
        "dermalInstancesConfigured": dermal_instances,
        "otherBumpInputsLeftAtShipped": other_inputs,
        "voronoiScaleForced": voronoi_forced,
    }
    print(f"SKIN_NORMAL_DETAIL {json.dumps(report)}")
    return report


def bake_skin_normal_to_texture(human, skin_material_name, out_png_path, resolution=1024, stem=None):
    """#370 — bake the SHIPPED enhanced_skin shader's perturbed surface normal
    (procedural pores + any normal-map texture) to a glTF normalTexture.

    The enhanced_skin node tree carries its pore relief as a shader-side bump
    (Noise Texture -> ColorRamp -> Bump feeding the Principled Normal). glTF
    carries no procedural shaders, so that relief never reaches the exported GLB
    (measured 2026-08-13: every MPFB skin material ships normalTexture NONE).
    Cycles' NORMAL bake reads the SHADING normal (geometry + bump), which is
    exactly the surface detail a normalTexture must carry — geometry, not light
    transport. Tangent space is the glTF normalTexture convention.

    #369 — the shipped dermal channel bakes nothing as shipped (its scale chain is
    broken on this install; see configure_skin_normal_detail). The bake therefore
    runs AFTER that function repairs and tunes the channel, so the map carries real,
    perceptible, spatially-coherent surface detail.

    Only skin-material faces are baked (same as the base-colour bake); the scalp
    polys are swapped in and restored so the atlas has no black holes under the
    hairline region (the same swap issue-341 round 14 established for base colour).

    Returns the baked image (bpy.types.Image) already saved to out_png_path.
    """
    skin_idx = next(
        (i for i, m in enumerate(human.data.materials) if skin_material_name in (m.name or "")),
        None,
    )
    if skin_idx is None:
        raise RuntimeError(f"#370: skin material {skin_material_name} not found for normal bake")
    skin_mat = human.data.materials[skin_idx]
    configure_skin_normal_detail(skin_mat, human, resolution=resolution, stem=stem)

    scene = bpy.context.scene
    prev_engine = scene.render.engine
    prev_device = getattr(scene.cycles, "device", "CPU")
    prev_normal_space = getattr(scene.render.bake, "normal_space", None)
    scene.render.engine = "CYCLES"
    scene.cycles.device = _resolve_cycles_bake_device()
    try:
        scene.render.bake.normal_space = "TANGENT"
    except Exception:
        pass

    img = bpy.data.images.new(f"mpfb_skin_normal_{skin_material_name}", resolution, resolution)
    img.colorspace_settings.name = "Non-Color"
    tex_node = skin_mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex_node.image = img
    for node in skin_mat.node_tree.nodes:
        node.select = False
    tex_node.select = True
    skin_mat.node_tree.nodes.active = tex_node

    bpy.ops.object.select_all(action="DESELECT")
    human.select_set(True)
    bpy.context.view_layer.objects.active = human

    # Same scalp-cover swap as the base-colour bake (issue-341 round 14), EXTENDED
    # to every non-skin material on the body (#369). The base-colour bake writes
    # (0,0,0) for the hidden-material polys (their alpha-0 base color) and the
    # contract excludes black texels, so the base atlas is unaffected. The NORMAL
    # bake writes the hidden material's FLAT shading normal (128,128,255) instead —
    # measured 2026-08-14: the hide-mask polys (torso under the shirt, legs under
    # the trousers, feet under the shoes: 1,360+204+1,795 polys on aisha) baked a
    # large flat region that pushed flat-texel % to 0.56, failing the 0.40 net.
    # Swapping them to the skin material for the bake gives their (invisible)
    # atlas area the same dermal detail as the visible skin, so the map reads
    # uniformly; the polys are restored afterwards.
    _cover_swapped: dict[int, int] = {}
    for _pi, _p in enumerate(human.data.polygons):
        _mi = _p.material_index
        if _mi == skin_idx:
            continue
        if _mi < len(human.data.materials):
            _mat_name = human.data.materials[_mi].name or ""
            if "scalp" in _mat_name.lower() or "openclinxr_hidden_" in _mat_name:
                _cover_swapped[_pi] = _mi
                _p.material_index = skin_idx
    if _cover_swapped:
        print(
            f"SKIN_NORMAL_BAKE non-skin cover swap {len(_cover_swapped)} polys "
            f"(scalp + hide-mask) to skin for the bake"
        )
    try:
        bpy.ops.object.bake(type="NORMAL", margin=2, use_clear=True)
    finally:
        for _pi, _mi in _cover_swapped.items():
            human.data.polygons[_pi].material_index = _mi
        scene.render.engine = prev_engine
        scene.cycles.device = prev_device
        if prev_normal_space is not None:
            try:
                scene.render.bake.normal_space = prev_normal_space
            except Exception:
                pass

    out_png = pathlib.Path(out_png_path)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    img.filepath_raw = str(out_png)
    img.file_format = "PNG"
    img.save()
    print(f"SKIN_NORMAL_BAKE {out_png} bytes={out_png.stat().st_size}")
    return img


# #343 — warm subsurface tint strength. The shipped sss.png is grayscale 0.27..0.48
# (thin skin brighter = more subsurface transmission); it is applied as a RELATIVE
# warm brightening so the thick/thin ratio is the map's own, not an invented curve.
SUBSURFACE_TINT_STRENGTH = 1.0


def apply_subsurface_tint(img, resolution):
    """Warm subsurface tint over the baked skin albedo, driven by MPFB2's sss.png.

    glTF carries no procedural shaders and the DIFFUSE COLOR bake captures only the
    flat base colour, so the enhanced_skin region shaders' subsurface scattering (a
    light-transport effect) never reaches a GLB. The shipped sss.png IS the subsurface
    map in the basemesh UV space; tinting the albedo where it is bright reproduces the
    subsurface transmission without light transport. Only baked (non-black) texels are
    tinted; the cleared background stays black so skin/background separation survives.
    """
    from bl_ext.user_default.mpfb.services.locationservice import LocationService

    sss_path = pathlib.Path(LocationService.get_mpfb_data("textures/sss.png"))
    if not sss_path.is_file():
        print(f"SKIN_BAKE_SSS missing {sss_path}")
        return
    sss_img = bpy.data.images.load(str(sss_path))
    sw, sh = sss_img.size
    sss = np.array(sss_img.pixels[:]).reshape(sh, sw, 4).astype(np.float32)
    gray = sss[..., 0]  # grayscale (R==G==B, measured); the SSS weight channel
    # Box-downsample the map to the atlas resolution (2048 -> 1024, factor 2).
    if (sw != resolution or sh != resolution) and sw % resolution == 0 and sh % resolution == 0:
        sy = sh // resolution
        sx = sw // resolution
        gray = gray.reshape(resolution, sy, resolution, sx).mean(axis=(1, 3))
    mean = float(gray.mean())
    if mean <= 1e-6:
        return
    # Relative subsurface weight, zero-centred at the map mean: thick skin keeps the
    # albedo, thin skin is warmed+brightened. Multiplication (not addition) preserves
    # the shipped map's own thin/thick ratio.
    rel = (gray - mean) / mean
    px = np.array(img.pixels[:]).reshape(resolution, resolution, 4).astype(np.float32)
    rgb = px[..., :3]
    baked = rgb.sum(axis=-1) > 0.01
    warm = np.array([0.85, 0.5, 0.4], dtype=np.float32)  # warm subsurface boost
    tinted = rgb * (1.0 + SUBSURFACE_TINT_STRENGTH * rel[..., None] * warm)
    px[..., :3] = np.where(baked[..., None], np.clip(tinted, 0.0, 1.0), rgb)
    img.pixels[:] = px.ravel()
    print(
        f"SKIN_BAKE_SSS {sss_path.name} range=[{float(gray.min()):.3f},{float(gray.max()):.3f}] "
        f"strength={SUBSURFACE_TINT_STRENGTH}"
    )


def _median_uv_edge_px(obj, resolution):
    """Median UV edge length of a mesh in texture pixels.

    The natural scale for an image-space smoothing radius: a property of the
    mesh's own unwrap (how many texels one polygon edge spans), not a fitted
    constant. Used by the round-11 child Z-channel fallback to size its
    majority-vote window.
    """
    uv = obj.data.uv_layers.active
    if uv is None or resolution <= 0:
        return None
    lens = []
    for poly in obj.data.polygons:
        start = poly.loop_start
        total = poly.loop_total
        for k in range(total):
            a = uv.data[start + k].uv
            b = uv.data[start + (k + 1) % total].uv
            lens.append(float(np.hypot(a[0] - b[0], a[1] - b[1])) * resolution)
    return float(np.median(lens)) if lens else None


def _box_majority_vote(mask_bool, radius):
    """Binary-image median filter via an integral image.

    For a binary mask the median over a box window IS the majority vote (box
    sum >= half the window area), exact and O(1) per pixel after the prefix-sum
    table. Removes isolated single-texel excursions along a boundary — the
    image-space counterpart of the per-polygon smoothing the mesh topology
    cannot provide.
    """
    h, w = mask_bool.shape
    acc = np.zeros((h + 1, w + 1), dtype=np.int64)
    acc[1:, 1:] = np.cumsum(np.cumsum(mask_bool, axis=0), axis=1)
    rows = np.arange(h)[:, None]
    cols = np.arange(w)[None, :]
    y0 = np.clip(rows - radius, 0, h)
    y1 = np.clip(rows + radius + 1, 0, h)
    x0 = np.clip(cols - radius, 0, w)
    x1 = np.clip(cols + radius + 1, 0, w)
    s = acc[y1, x1] - acc[y0, x1] - acc[y1, x0] + acc[y0, x0]
    area = (y1 - y0) * (x1 - x0)
    return s * 2 >= area


def mesh_from_numpy(name, verts, faces):
    """Build a Blender mesh object from numpy arrays (mirrors body_param_stage._mesh_from_numpy)."""
    mesh = bpy.data.meshes.new(f"{name}_mesh")
    mesh.from_pydata(
        [tuple(float(x) for x in v) for v in verts],
        [],
        [tuple(int(x) for x in f) for f in faces],
    )
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


# Garment delete groups: MPFB creates Delete.<slot> without a modifier; the
# existing alpha-0 hide material applies it. Post-strip indices remain hm08 ids.
_DG_SLOTS = ("upper", "lower", "shoe")
_DG = {"mode": "off", "mesh": None, "paths": {}, "parsed": {}, "verts": {}, "g": {}, "hon": {}}


def _skip_slot_mask(slot):
    """M1 replace: discard the measured geometric mask iff its group is non-empty."""
    return _DG["mode"] == "replace" and len(_DG["verts"].get(slot) or ()) > 0


def _garment_delete_group(op, slot=None, faces=None, hoff=None, mhclo_path=None, mhclo_paths=None, masks=None):
    """Delete-group stage (S2/M2): create (one update_delete_group per slot,
    pre-strip hm08 indexing), read (post-strip group verts), finalize (hon +
    per-slot S3 line), obj (.obj beside an override .mhclo, as MPFB does).
    Off mode: create prints DELETE_GROUP off; finalize returns (hoff,None,None)."""
    if op == "obj":
        try:
            return mhclo_path.parent / declared_hair_obj_file(mhclo_path)
        except RuntimeError:
            return mhclo_path.parent / (mhclo_path.stem + ".obj")
    if _DG["mode"] == "off":
        if op == "create":
            print("DELETE_GROUP off")
        return (hoff, None, None) if op == "finalize" else hoff
    if op == "create":
        from bl_ext.user_default.mpfb.entities.clothes.mhclo import Mhclo as _MH  # noqa: E402
        from bl_ext.user_default.mpfb.services.clothesservice import ClothesService as _CS  # noqa: E402
        for _s, _p in mhclo_paths.items():
            _p = pathlib.Path(_p)
            _DG["paths"][_s] = _p
            _m = _MH()
            _m.load(str(_p))
            _DG["parsed"][_s] = len(_m.delverts) if _m.delete else 0
            _CS.update_delete_group(_m, _DG["mesh"], replace_delete_group=False, delete_group_name=f"Delete.{_s}", add_modifier=False)
        return None
    if op == "read":
        for _s in _DG_SLOTS:
            _DG["verts"][_s] = _vertex_indices_in_groups(_DG["mesh"], [f"Delete.{_s}"])
        return None
    if op == "union":
        _gs, _hos, _hons = [_DG["g"][s] for s in _DG_SLOTS], [hoff[s] for s in _DG_SLOTS], list(masks)
        _gu, _hu = np.logical_or.reduce(_gs), np.logical_or.reduce(_hons)
        if any(_h is None for _h in _hos):
            _hs = _ix = "SKIP"
        else:
            _ho = np.logical_or.reduce(_hos)
            _hs, _ix = str(int(_ho.sum())), str(int((_ho & _gu).sum()))
        print(f"DELETE_GROUP_UNION slots=upper+lower+shoe mode={_DG['mode']} g={int(_gu.sum())} hoff={_hs} inter={_ix} hon={int(_hu.sum())}")
        return _hu
    if op == "final":
        for _s in (*_DG_SLOTS, "orphan"):
            _token = "foot" if _s == "shoe" else _s
            _cur, _ti = np.zeros(len(faces), dtype=bool), 0
            for _poly in _DG["mesh"].data.polygons:
                _n = max(len(_poly.vertices) - 2, 1)
                _mat = _DG["mesh"].data.materials[int(_poly.material_index)]
                if f"openclinxr_hidden_{_token}_" in (_mat.name or ""):
                    _cur[_ti:_ti + _n] = True
                _ti += _n
            _before = _DG["hon"].get(_s, np.zeros(len(faces), dtype=bool))
            _g = _DG["g"].get(_s, np.zeros(len(faces), dtype=bool))
            _later = _cur & ~_before
            print(f"DELETE_GROUP_FINAL slot={_s} h_final={int(_cur.sum())} later_added={int(_later.sum())} later_added_in_G_complement={int((_later & ~_g).sum())}")
        return None
    _mem = set(map(int, _DG["verts"].get(slot) or ()))
    _gf = np.array([len(_r) > 0 and all(int(_v) in _mem for _v in _r) for _r in np.asarray(faces)], dtype=bool)
    _ho = np.asarray(hoff, dtype=bool)
    _hon = _gf if _skip_slot_mask(slot) else _ho | _gf
    _DG["g"][slot], _DG["hon"][slot] = _gf, _hon
    print(f"DELETE_GROUP slot={slot} mhclo={_DG['paths'].get(slot)} mode={_DG['mode']} parsed={_DG['parsed'].get(slot, 0)} group={len(_mem)} g={int(_gf.sum())} hoff={int(_ho.sum())} inter={int((_ho & _gf).sum())} hon={int(_hon.sum())}")
    return _hon, _gf, _ho


def parse_args():
    argv = []
    if "--" in sys.argv:
        argv = sys.argv[sys.argv.index("--") + 1 :]
    parser = argparse.ArgumentParser(description="Materialize a local MPFB humanoid GLB comparator.")
    parser.add_argument("--output", required=True)
    parser.add_argument(
        "--reference",
        default=None,
        help=(
            "Tracked Anny reference mesh id (e.g. peds_nurse_kevin) whose .anny_base.obj "
            "drives the MPFB macro dict (#328). #687: this is the naming identity for the "
            "measured-reference path. Omit for the default-macro body — which then REQUIRES "
            "--eye-colour-reference to declare the subject (a bake never substitutes "
            "'ob_patient_aisha' silently)."
        ),
    )
    parser.add_argument(
        "--actor-role",
        default="patient",
        help=(
            "Cast role for #180 palette wiring (patient|parent|nurse|...). Feeds "
            "automate_blender.garment_shell_color so co-present actors do not share a primary "
            "garment colour; the nurse/clinician role also selects the scrub-shirt asset."
        ),
    )
    parser.add_argument(
        "--emit-hm08-mouth",
        action="store_true",
        help=(
            "P2a opt-in: name the S1 CC0 fitted teeth/tongue meshes "
            "openclinxr_hm08_teeth_<prefix>_mesh / openclinxr_hm08_tongue_<prefix>_mesh "
            "instead of openclinxr_fitted_teeth/tongue, so the unmodified shipped "
            "mouth chain (swap_teeth -> teeth-rest-clearance -> "
            "couple-fitted-teeth-to-lip-viseme -> decimate_teeth) transplants the "
            "donor mouth. Geometry, material contents, fit and every other mesh "
            "are identical; only the teeth/tongue mesh, object and material "
            "names differ. Default off keeps every "
            "other bake byte-stable."
        ),
    )
    parser.add_argument(
        "--eye-colour-reference",
        default=None,
        help=(
            "#519 — manifest id to read the case's eye_color from when the body has no "
            "--reference (the Aisha default-macro path). Defaults to --reference. The peds "
            "parent shares Aisha's default-macro body, so its eye_color is not reachable "
            "through --reference; its case (peds_anxious_parent) authors brown, not the "
            "family fallback green. #687: this is also the SUBJECT identity on the "
            "default-macro path — a bake with neither --reference nor --eye-colour-reference "
            "refuses loudly instead of naming itself 'ob_patient_aisha'."
        ),
    )
    parser.add_argument(
        "--skin-tone",
        default=None,
        choices=["warm_light_child", "warm_light", "warm_medium", "medium_warm", "deep_warm"],
        help=(
            "st-vitphys: the CASE actor's authored skin_tone token (e.g. the "
            "ward-delirium senior_resident_ward_v1 deep_warm). Wins over "
            "phenotype_skin_tone(args.reference) so the albedo reads the CASE "
            "actor, not the borrowed nurse reference. Omit to keep the "
            "reference-manifest behavior."
        ),
    )
    parser.add_argument(
        "--phenotype-json",
        default=None,
        help=(
            "F3a: supplied phenotype JSON for a person in no manifest (flat phenotype "
            "dict, or {phenotype:{...}}). The phenotype_* helpers read it instead of a "
            "tracked .anny_manifest.json, and the numeric block drives the macros. "
            "Requires --eye-colour-reference as the subject identity; refuses with "
            "--reference (pick one identity source)."
        ),
    )
    parser.add_argument(
        "--eyebrow-style",
        default=None,
        help=(
            "F3b: eyebrow style dir name (e.g. mindfront_eyebrows_05). Required on the "
            "--phenotype-json route unless phenotype eyebrow_style is set; omit on legacy "
            "routes to keep the reference-keyed table."
        ),
    )
    parser.add_argument(
        "--lash-style",
        default=None,
        help=(
            "F3b: eyelash style dir name (e.g. mindfront_eyelashes_01). Required on the "
            "--phenotype-json route unless phenotype lash_style is set; omit on legacy "
            "routes to keep the reference-keyed table."
        ),
    )
    parser.add_argument(
        "--eye-diameter-mm",
        type=float,
        default=None,
        help=(
            "F3a: anatomical eye axial length (mm) for an output stem with no "
            "EYE_DIAMETER_TARGET_MM row (adult 24.0). Omit keeps the table/refusal."
        ),
    )
    parser.add_argument(
        "--pregnancy-weeks",
        type=float,
        default=0.0,
        help=(
            "#509 — declared gestational age driving the localized gravid abdomen morph "
            "(pregnancy_target.derive_localized_gravid_target + TargetService.load_target; "
            "weight = weeks/40). 0 disables the morph — every non-pregnant actor bakes "
            "byte-stable. Source of the OB patient's 34: ob-preeclampsia.ts persona brief."
        ),
    )
    parser.add_argument(
        "--pregnancy-from-reference",
        action="store_true",
        help=(
            "aisha-anny-w2: drive the gravid morph from the reference manifest's "
            "pregnancySolve.localChanges (stock stomach-pregnant-incr at that weight, "
            "baked into the basis like the macros). No pregnancy_target abdomen-band "
            "filter — the fundus sits at 0.62-0.70 stature at 34 wk. Off keeps every "
            "other bake byte-stable."
        ),
    )
    parser.add_argument(
        "--pregnancy-control",
        action="store_true",
        help=(
            "aisha-anny-w5: the non-pregnant control for a --pregnancy-from-reference "
            "bake. Same phenotype transfer, but the belly weight is forced to 0 (no "
            "gravid morph) and cupsize is the guide's c0 (breastSolve.c0, pre-gestation "
            "baseline). Requires --pregnancy-from-reference; never changes a bake "
            "without this flag."
        ),
    )
    parser.add_argument(
        "--pregnancy-weight",
        type=float,
        default=None,
        help=(
            "aisha-anny-w8: belly-weight override for a --pregnancy-from-reference "
            "bake, e.g. --pregnancy-weight 1.65. Replaces the guide manifest's "
            "capped stomach-pregnant-incr weight (operator decision 2026-12-15: "
            "go above 1.0 and grade it). Requires --pregnancy-from-reference; "
            "refuses with --pregnancy-control or --pregnancy-weeks. Omit keeps "
            "the guide weight byte-stable (today's P)."
        ),
    )
    parser.add_argument(
        "--texture-overrides",
        default=None,
        help=(
            'JSON dict mapping material name substrings to replacement diffuse texture '
            'paths.  Example: \'{"tightjeans": "/path/to/tightjeans.jpg"}\' replaces the '
            "tightjeans PNG with a JPEG when baking.  The override key is matched "
            "case-insensitively against the material name.  Allows the bake path to produce "
            "JPEG diffuse textures without post-processing the shipped GLB."
        ),
    )
    parser.add_argument(
        "--bake-device",
        default="cpu",
        choices=["cpu", "metal"],
        help=(
            "Cycles bake device for the two skin-bake stages. Default cpu keeps "
            "shipped textures byte-stable; metal enables the METAL Cycles device "
            "and bakes on GPU (falls back to CPU on any Metal failure). Named "
            "--bake-device because --cycles-device is Blender-native."
        ),
    )
    parser.add_argument(
        "--dermal-seed",
        type=float,
        default=None,
        help=(
            "st-vitfacet r7b: explicit per-actor dermal seed override. "
            "Wins over the tracked stem default "
            "(_dermal_seed_for_stem(output stem)). Omit (and leave DERMAL_SEED "
            "env unset) to bake with the stem default."
        ),
    )
    parser.add_argument(
        "--print-bake-device",
        action="store_true",
        help=(
            "Resolve the bake device via _resolve_cycles_bake_device, print "
            "BAKE_DEVICE=<CPU|GPU>, then exit before any bake work."
        ),
    )
    parser.add_argument(
        "--verify-eye-stem",
        default=None,
        help=(
            "#377 witness: resolve the anatomical eye target for an output "
            "stem through the bake's OWN guard (_eye_target_for_output_stem) "
            "and print EYE_STEM_OK before any bake work. An unregistered stem "
            "raises #377 here exactly as it does mid-bake, so a test can prove "
            "the refusal without running a bake."
        ),
    )
    parser.add_argument(
        "--skin-recipe-id",
        default=None,
        help="Explicit factory skin recipe. Omit to keep the legacy seated-rest replay.",
    )
    parser.add_argument(
        "--skin-job-root",
        default=None,
        help="Job root that must contain the initial body output and the runtime candidate.",
    )
    parser.add_argument(
        "--skin-attempt-dir",
        default=None,
        help="Attempt directory inside the job root for the skin receipt and bake.",
    )
    parser.add_argument(
        "--motion-bind-out-dir",
        default=None,
        help="Dir for the seated-rest motion-bind GLB + report (default: repo candidates dir).",
    )
    parser.add_argument(
        "--no-body-subdiv",
        action="store_true",
        help=(
            "Skip the post-strip Catmull-Clark body subdiv (#388-era topology). "
            "Default bakes render_levels=1 (26,756 -> 107,024 tris); pass this to "
            "match the pre-subdiv shipped 26,756-class body."
        ),
    )
    parser.add_argument(
        "--face-targets",
        default=None,
        help=(
            "Comma-separated face shape-key weights baked into the Basis, e.g. "
            '"mouth-upperlip-volume-incr=0.6,mouth-lowerlip-volume-incr=0.6". '
            "Applied to the loaded face shape keys and folded into the Basis "
            "(from_mix copy, keys preserved) BEFORE the #318 helper strip. Unknown "
            "names refuse loudly with the available key names. Empty/absent "
            "changes nothing."
        ),
    )
    parser.add_argument(
        "--eyebrow-tris-budget",
        type=int,
        default=None,
        help=(
            "Triangle budget for the #597 coverage-greedy eyebrow strand "
            "reduction. By default the actor-keyed selection table supplies "
            "the budget (9000 for unnamed actors); "
            "pass a budget at or above the full fitted count (e.g. 40000 over "
            "the 35,334-tri mindfront_eyebrows_05) to keep every strand and "
            "restore shipped-density brows for one regeneration."
        ),
    )
    parser.add_argument(
        "--brow-form",
        default=None,
        choices=("texture", "mesh"),
        help=(
            "Per-case brow form (CARD tsk_27220fbaeb48dab4): 'texture' skips "
            "the #542 fitted-eyebrow fit so the station ships the painted "
            "albedo brow alone; 'mesh' (or absent) keeps the current "
            "behaviour and fits the brow. Absent keeps every other bake "
            "byte-stable."
        ),
    )
    parser.add_argument(
        "--eye-asset",
        default="low-poly",
        choices=("low-poly", "high-poly"),
        help=(
            "Eyetex: which CC0 MakeHuman eye asset to fit (low-poly default, "
            "48 verts/eye, exact sphere; high-poly 532 verts/eye with a +12%% "
            "cornea bulge at the front pole, same brown.mhmat texture). "
            "Default low-poly keeps every other bake byte-stable."
        ),
    )
    parser.add_argument(
        "--eye-subdivide",
        type=int,
        default=0,
        help=(
            "Eyeshell B1: midpoint-split each eyeball-cap face N times, keeping "
            "the exact fitted-sphere projection and interpolated UVs/weights. "
            "Default 0 keeps every other bake byte-stable."
        ),
    )
    parser.add_argument(
        "--eye-cornea",
        action="store_true",
        help=(
            "Eyemesh: split the fitted high-poly eye into globe + cornea "
            "meshes (port of the S/eyetex split_cornea.py spike). Only valid "
            "with --eye-asset high-poly; the low-poly eye is a single exact "
            "sphere with no shell layer. Default off keeps every other bake "
            "byte-stable."
        ),
    )
    parser.add_argument(
        "--eye-occlusion-shell",
        action="store_true",
        help=(
            "Eyeshell B2: duplicate of the visible globe cap offset 0.3mm "
            "outward, separate unlit alpha-blended material, per-vertex alpha "
            "ramping 0 over the pupil to --eye-shell-margin at the lid margins "
            "and --eye-shell-corner at the canthi."
        ),
    )
    parser.add_argument("--eye-shell-margin", type=float, default=0.5)
    parser.add_argument("--eye-shell-corner", type=float, default=0.8)
    parser.add_argument("--eye-shell-ramp-mm", type=float, default=2.5)
    parser.add_argument("--eye-shell-upper-boost", type=float, default=1.6)
    parser.add_argument("--eye-shell-color", default="120,88,80")
    parser.add_argument(
        "--eye-shell-ring-frac",
        type=float,
        default=0.25,
        help=(
            "Eyeshell B2 margin ring: lid-relative half-width as a fraction "
            "of the subject's own local opening height per side (0.25 covers "
            "half the opening total, mid-band stays clear). Default 0.25."
        ),
    )
    parser.add_argument(
        "--eye-shell-upper-span-mm",
        type=float,
        default=6.0,
        help=(
            "Eyeshell B2 upper-lid band: how far below the subject's own "
            "upper lid margin the lid shadow reaches (mm). Default 6.0."
        ),
    )
    parser.add_argument(
        "--eye-shell-upper-peak",
        type=float,
        default=0.0,
        help=(
            "Eyeshell B2 upper-lid band: peak alpha just under the upper lid "
            "margin. Default 0.0 keeps main-value bakes byte-stable (band off)."
        ),
    )
    parser.add_argument(
        "--eye-shell-iris-spare",
        type=float,
        default=0.0,
        help=(
            "Eyeshell B2 iris spare: UV-space feather over the iris disk in "
            "units of the texture limbus width (1.0 spares the iris plus one "
            "limbus width; 0.0 disables the spare). Default 0.0 keeps "
            "main-value shell bakes byte-stable (spare off at defaults)."
        ),
    )
    parser.add_argument(
        "--eye-shell-occlusion-power",
        type=float,
        default=0.0,
        help=(
            "Eyeshell B2 lid-occlusion scale: per-eye shell strength is the "
            "covered upper-cap fraction raised to this power (1.0 linear). "
            "Default 0.0 disables the scale (O^0 = 1, field untouched) so "
            "main-value shell bakes stay byte-stable."
        ),
    )
    parser.add_argument(
        "--eye-tearline",
        action="store_true",
        help=(
            "Eyeshell B3: thin unlit strip along the upper/lower lid margins "
            "bridging lid to globe (plus snapped canthus fans), closing the "
            "lid stand-off visually."
        ),
    )
    parser.add_argument("--eye-tear-color", default="150,118,106")
    parser.add_argument(
        "--eye-texture",
        default=None,
        help=(
            "Eyetex: replacement diffuse texture for the fitted eye material "
            "(UV-locked iris that stays centred when the eye yaws). Default "
            "None keeps the case-driven brown_eye.png selector path untouched."
        ),
    )
    parser.add_argument("--eye-tear-rough", type=float, default=0.45)
    parser.add_argument("--eye-tear-fan-steps", default="1.5,3.0,4.5")
    parser.add_argument("--eye-tear-snap-mm", type=float, default=2.5)
    parser.add_argument(
        "--eye-sclera-lid-ao",
        action="store_true",
        help=(
            "Sclera lid-shadow bake: ray-cast lid occlusion onto the eye globe "
            "and multiply it into the sclera texels of the eye diffuse "
            "(iris/pupil texels byte-identical). Opt-in; default off."
        ),
    )
    parser.add_argument("--eye-sclera-lid-ao-strength", type=float, default=0.5)
    parser.add_argument("--eye-sclera-lid-ao-feather", type=float, default=1.0)
    parser.add_argument(
        "--eye-sclera-lid-ao-uniform",
        action="store_true",
        help=(
            "Probe-only: replace the baked occlusion field with its "
            "sclera-mean before multiplying (uniform control bake)."
        ),
    )
    parser.add_argument(
        "--no-lid-conform",
        action="store_true",
        help=(
            "Lid-conform: skip the case-keyed lid-ring seating even when the "
            "baked subject maps to a conform case. Pre-conform (eyeglobe "
            "base) bakes pass this so their bodies carry the export-time lid "
            "openings the conform pass derives its rings from."
        ),
    )
    parser.add_argument("--garment-delete-groups", default="off",
        choices=["off", "union", "replace"],
        help=("MPFB-DELETE-GROUP: garment-driven hide via MPFB's own "
            "ClothesService.update_delete_group (add_modifier=False). off "
            "keeps the byte path unchanged. union ORs each fitted garment's "
            "Delete.<slot> faces into that slot's refined mask (hon == "
            "hoff | G). replace uses the group alone for non-empty groups "
            "after measuring (but not applying) that slot's geometric mask."))
    parser.add_argument("--hair-style", default=None,
        help="Fitted hair style dir name under HAIR_STYLE_SEARCH_ROOTS (e.g. toigo_blunt_bob). "
        "Default: HAIR_STYLE_BY_OUTPUT_STEM[output stem], then HAIR_STYLE_BY_REFERENCE[reference]. "
        "Licence checks are unchanged: a style whose .mhclo header refuses is still refused.")
    parser.add_argument("--upper-mhclo", default=None,
        help="MPFB-DELETE-GROUP: .mhclo replacing this slot's hardcoded upper (.obj resolves beside it, as MPFB does).")
    parser.add_argument("--lower-mhclo", default=None,
        help="MPFB-DELETE-GROUP: .mhclo replacing this slot's hardcoded lower (.obj resolves beside it, as MPFB does).")
    parser.add_argument("--shoe-mhclo", default=None,
        help="MPFB-DELETE-GROUP: .mhclo replacing this slot's hardcoded shoe (.obj resolves beside it, as MPFB does).")
    return parser.parse_args(argv)


def parse_face_targets(raw: str | None) -> dict:
    """Parse --face-targets "name=weight,..." into an ordered dict.

    Empty/absent input returns {} (the flag is inert when unused). Malformed
    entries refuse loudly; weights must be finite floats.
    """
    if raw is None:
        return {}
    text = raw.strip()
    if not text:
        return {}
    out: dict = {}
    for part in text.split(","):
        entry = part.strip()
        if not entry:
            continue
        if "=" not in entry:
            raise ValueError(
                f"malformed --face-targets entry {entry!r}: want name=weight"
            )
        name, _, weight_raw = entry.partition("=")
        name = name.strip()
        weight_raw = weight_raw.strip()
        if not name:
            raise ValueError(
                f"malformed --face-targets entry {entry!r}: empty target name"
            )
        try:
            weight = float(weight_raw)
        except ValueError:
            raise ValueError(
                f"malformed --face-targets entry {entry!r}: weight is not a float"
            )
        if not math.isfinite(weight):
            raise ValueError(
                f"malformed --face-targets entry {entry!r}: weight is not finite"
            )
        out[name] = weight
    return out


def install_visemes02_targets():
    """#432 — install the staged visemes02 pack into the MPFB data targets tree.

    FaceService.load_targets resolves each viseme name through
    TargetService.target_full_path, which searches the MPFB extension's
    data/targets tree (AssetService.get_asset_roots("targets") scans *.target
    recursively). The staged pack is copied there byte-exactly and idempotently —
    the standard way a MakeHuman target pack becomes available to MPFB, so the
    PROVEN service call below resolves the names. Never hand-authored (D1).
    Returns the installed file paths.
    """
    from bl_ext.user_default.mpfb.services.faceservice import META_VISEMES  # noqa: E402
    from bl_ext.user_default.mpfb.services.locationservice import LocationService  # noqa: E402

    cache_rel = pathlib.Path("visemes/makehuman-visemes02/targets/visemes")
    dest = pathlib.Path(LocationService.get_mpfb_data("targets/visemes"))
    dest.mkdir(parents=True, exist_ok=True)
    installed = []
    for name in META_VISEMES:
        try:
            src = provider_cache_path(cache_rel / f"{name}.target")
        except RuntimeError as error:
            raise RuntimeError(
                f"#432: viseme target {name} missing from staged cache: {error}"
            ) from error
        out = dest / f"{name}.target"
        if not out.is_file() or out.read_bytes() != src.read_bytes():
            out.write_bytes(src.read_bytes())
        installed.append(str(out))
    print(f"VISEMES02_INSTALLED {len(installed)} -> {dest}")
    return installed


# ---------------------------------------------------------------------------
# #328: derive the MPFB macro dict from a TRACKED Anny reference.
#
# The blocker this slice closes: `bpy.ops.mpfb.create_human()` (the UI operator)
# takes no macros and no phenotype, so every MPFB2 body the materializer produced
# was the same default human. The documented service is
# `HumanService.create_human(feet_on_ground=True, macro_detail_dict=...)`
# (humanservice.py:1377) — MPFB itself drives it from `human_info["phenotype"]`
# (humanservice.py:997-998). The macro dict is derived from the reference by
# MEASUREMENT, not by hand-authored body-class literals (#305's D9 gap):
#
#   age    <- the reference's head-height fraction (a real proportional signal:
#             measured 0.100 for the adult nurse vs 0.160 for the child). The MPFB
#             age macro has a genuine child band (0.0-0.1875, macro.json), so a
#             child is represented by macros, not by a uniform scale (#151/#304).
#   height <- SOLVED so the baked+stripped EXPORTED body reaches the reference
#             stature. The solve probes are actually baked and exported, then
#             measured with the same band probe the contract uses — no fitted
#             constants, and D9 (execution duration is not a constraint) is
#             respected: each probe is a few seconds.
#   gender/muscle/weight/proportions/cupsize/firmness <- MPFB defaults. What this
#             slice does NOT yet match is stated in the report: an exact MADR 0051
#             §5 landmark match (shoulder, girths, limb lengths) is the follow-on.
#
# Order is load-bearing: the macros are BAKED into the basis geometry with
# TargetService.bake_targets immediately after create_human. Without the bake the
# glTF basis is the default human and the macros ride along only as zero-weight
# morph targets (measured #328 probe: five macro sets exported byte-identical
# bases; baking makes the exported stature differ 1.00-2.37 m across the height
# macro). bake_targets changes topology count not at all, so the #317 face keys
# still load on the full base and the #318 strip still lands at 13,380 verts.
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# #377: resize the fitted CC0 eye to anatomical axial length, re-seated forward.
#
# Measured 2026-08-13 on the shipped bytes (least-squares sphere fit per eye):
# every MPFB actor's eyeballs are 25-34% larger than human anatomy (29.9 / 32.1 /
# 29.7 mm against 24.0 / 24.0 / 22.5 mm). The oversize is the .mhclo fit itself:
# `ClothesService.fit_clothes_to_human` scales the CC0 eye asset to the basemesh's
# helper verts, and MPFB has NO eye-size parameter to wire (probed 2026-08-13:
# `Mhclo.set_scalings` is a no-op TODO and there is no `eye_size` proportion), so
# the fix is a post-fit transform here (D1: nothing to wire, said plainly).
#
# The naive shrink (scale about the eye's own centre) recedes the corneal pole
# 3.0-4.0 mm and hollows the eyes. The fix is shrink AND re-seat: scale each eye
# about its own fitted sphere centre, then translate the centre forward so the
# pole keeps its world position. The eye.L / eye.R bones move with their globe so
# the gaze pivot stays at the new centre (the runtime gaze drive rotates about
# the bone's own position, gaze-drives-eyes.ts).
# ---------------------------------------------------------------------------
# tsk_083b92e9c7ca5d7b handback 1: child stems are NOT rows in this table.
# The pediatric globe is case-driven: _eye_target_for_output_stem resolves a
# listed child stem through pediatric_axial_length at the case phenotype's
# own age (actor-phenotype.v1.json entries.<case>.<actor>.phenotype.age,
# Rauscher 2021 doi 10.1111/opo.12814: 4y 22.2 mm .. 17y 23.9 mm). A second
# child case gets its own age's globe, never a copied constant.

EYE_DIAMETER_TARGET_MM = {
    # Ocular axial length, sourced external anatomy (~24 mm adult; Rauscher 2021:
    # 4y = 22.2 mm .. 17y = 23.9 mm).
    "mpfb-ob-patient-aisha": 24.0,
    "mpfb-peds-parent-aisha": 24.0,  # #388: same adult-female body as aisha
    "mpfb-peds-nurse-kevin": 24.0,
    # tsk_083b92e9c7ca5d7b: the face station's stage-4 output stem for a case
    # with no stage4_known_good is derived from the case id
    # (stages-b.ts stage4OutputStem -> '<case>-lidconform'), matching the
    # '<case>-eyeglobe-base' naming of the case's own pre-conform base bake.
    # The shared 'stage4-lidconform' key is deliberately NOT registered: one
    # key sized for every unknown case would size an adult wrong.
    # (Child stems resolve through _child_eye_target_mm_for_stem below, not
    # as rows here, so no age can be copied into a constant.)
    # #403 — the two ED adults are adult-female; adult axial length applies.
    "mpfb-clinical-nurse-adult": 24.0,
    # 2026-08-14 medical wardrobe — the physician is the same adult-female body as
    # the nurse adult (same Anny reference), so adult axial length applies.
    "mpfb-clinical-physician-adult": 24.0,
    "mpfb-family-partner-adult": 24.0,
    # #432 (E6.3) — the viseme inspect asset is a NEW default-macro adult-female body
    # (the aisha path); adult axial length applies. Keyed by output GLB stem, like
    # every other row.
    "mpfb-viseme-inspect": 24.0,
    # #441 — the street-casual adult male patient is an adult; adult axial length
    # applies (the four street_casual slots are all adult patients).
    "mpfb-street-adult-male": 24.0,
    # #651 — the ED patient's own 178 cm adult-male body (case-driven numeric
    # identity bake); adult axial length applies.
    "mpfb-gown-adult-patient": 24.0,
    # realism-95 reference regen: undecimated Aisha re-bakes under scratch stems;
    # same adult-female body as mpfb-ob-patient-aisha, so adult axial length applies.
    "aisha-ref-control": 24.0,
    "aisha-ref-lipsC": 24.0,
    "aisha-ref-inert": 24.0,
    "aisha-ref2": 24.0,
    "aisha-ref3": 24.0,
    # eyegeo: same adult-female values as ref3 (identical bake, new output name).
    "eyegeo-final": 24.0,
    # eyeshell: same adult-female body as eyegeo-final (new output name).
    "eyeshell-final": 24.0,
    # eyetex: same adult-female body as eyegeo-final (new output name).
    "eyetex-final": 24.0,
    # eyetex card bake: same adult-female body (aisha bake under the card stem).
    "aisha-eyetex": 24.0,
    # eyemesh: same adult-female body as eyetex-final (new output name).
    "aisha-hp-cornea": 24.0,
    # shellrebind2 (tsk_fc93bdfcb41dad07): same adult-female body as
    # eyetex-final (B2 occlusion shell + B3 tearline bake, no cornea split).
    "aisha-shell-b2b3": 24.0,
    # compat-mouth (tsk_667587349a455eec): same adult-female body as
    # mpfb-ob-patient-aisha (realism head bake under the card stem).
    "aisha-realism": 24.0,
    # eyeglobe (tsk_55d4f55390439822): same adult-female body as
    # mpfb-ob-patient-aisha (neon baseline + globe-fit bakes under card stems).
    "aisha-eyeglobe-base": 24.0,
    "aisha-eyeglobe-fit": 24.0,
    # eyeglobe h1 grid: same adult-female body (scale x seat search).
    "eg-100-2": 24.0,
    "eg-100-4": 24.0,
    "eg-102-0": 24.0,
    "eg-102-2": 24.0,
    "eg-102-4": 24.0,
    "eg-104-0": 24.0,
    "eg-104-2": 24.0,
    "eg-104-4": 24.0,
    # eyeglobe h2 recess arm: same adult-female body.
    "eg-100-m1": 24.0,
    "eg-100-m2": 24.0,
    "eg-100-m3": 24.0,
    "eg-102-m1": 24.0,
    "eg-102-m2": 24.0,
    "eg-102-m3": 24.0,
    "eg-104-m1": 24.0,
    "eg-104-m2": 24.0,
    "eg-104-m3": 24.0,
    # lidconform (tsk_83147b9cfdf9ab03): same adult-female body as
    # mpfb-ob-patient-aisha (lid-ring seating bake under the card stem).
    "aisha-lidconform": 24.0,
    # any-subject lid-conform (tsk_56c4fed983304ea6): body2 pre-conform
    # base + conformed bakes; same adult male body as
    # mpfb-street-adult-male, so adult axial length applies.
    "body2-eyeglobe-base": 24.0,
    "body2-lidconform": 24.0,
}

# ---------------------------------------------------------------------------
# Eyeglobe (tsk_55d4f55390439822): fit the globe to the socket so lid skin
# never shows past it.
#
# The anatomical resize above leaves a 24.0 mm globe in a socket the lids
# wrap loosely: neon probe on the -base bake (body skin blue, globe magenta,
# lashes cyan, 1280px portraits) counts body-blue texels inside the 2D lid
# aperture (row lash-span x column lash-span intersection): yaw 0 = 432 (the
# lid-margin rim floor, present frontally), yaw +25 = 641, -25 = 779,
# +40 = 667, -40 = 918. The yaw excess (+209..+486 over the frontal floor on
# the SAME bake) is socket skin past the globe silhouette (shell-rebind
# 7a14d7afc proved the owner: body lid/socket skin, not shell/cornea).
#
# The fit is a similarity about each eye's own fitted centre (uniform scale)
# plus a forward seat, applied AFTER the anatomical resize, moving the eye.L
# / eye.R bones with their globe so the gaze pivot follows. Keyed by output
# GLB stem like EYE_DIAMETER_TARGET_MM; absent stem = identity (1.0, 0.0)
# so every other bake stays byte-stable. Only valid with --eye-asset
# high-poly (the low-poly eye is a single exact sphere with no socket-fill
# role); a row on any other asset refuses loudly.
# ---------------------------------------------------------------------------
EYE_GLOBE_FIT_BY_OUTPUT_STEM = {
    # eyeglobe h2 verdict socket_geometry (orchestrator h2): no scale/seat
    # point beats base on the edge while holding CW1+CW3 — the opening is
    # wider than any plausibly-seated globe (lid inner surface sets the edge;
    # separate card, not a bigger globe). Default stays identity: no fit.
    "aisha-eyeglobe-fit": (1.00, 0.0),
    # eyeglobe h1 grid (orchestrator counterweight search): scale x seat,
    # including the seat-only arm (1.00 x 0-4 mm) h0 never tried. Each point
    # is judged by edge (neon aperture, lower wins) subject to CW1
    # (globe-over-lid projection, must not exceed the base bake per view).
    # H2 CORRECTION: forward seat (+mm) moves the globe ANTERIOR, out of the
    # socket — it covers the socket edge from in front (cheapest pass, h2
    # rejected the bulge). The h1 "seat does the work" reading was backwards.
    # H2 recess arm below tests seating the globe DEEPER; scale may still
    # fill the opening laterally without anterior spill.
    "eg-100-2": (1.00, 2.0),
    "eg-100-4": (1.00, 4.0),
    "eg-102-0": (1.02, 0.0),
    "eg-102-2": (1.02, 2.0),
    "eg-102-4": (1.02, 4.0),
    "eg-104-0": (1.04, 0.0),
    "eg-104-2": (1.04, 2.0),
    "eg-104-4": (1.04, 4.0),
    # eyeglobe h2 recess arm: seat backward (into the socket) x scale.
    "eg-100-m1": (1.00, -1.0),
    "eg-100-m2": (1.00, -2.0),
    "eg-100-m3": (1.00, -3.0),
    "eg-102-m1": (1.02, -1.0),
    "eg-102-m2": (1.02, -2.0),
    "eg-102-m3": (1.02, -3.0),
    "eg-104-m1": (1.04, -1.0),
    "eg-104-m2": (1.04, -2.0),
    "eg-104-m3": (1.04, -3.0),
}


def _fit_eye_sphere(pts):
    """Least-squares sphere fit (same linear formulation the contract uses)."""
    m = pts.mean(axis=0)
    d = pts - m
    dd = (d ** 2).sum(axis=1)
    a = 2.0 * (d[:, :, None] * d[:, None, :]).sum(axis=0)
    b = (d * dd[:, None]).sum(axis=0)
    try:
        c_rel = np.linalg.solve(a, b)
    except np.linalg.LinAlgError:
        raise RuntimeError("#377: eye sphere fit is singular — cannot resize the eye")
    c = c_rel + m
    r = float(np.mean(np.linalg.norm(pts - c, axis=1)))
    return c, r


def resize_eyes_to_anatomy(eyes_asset, target_diameter_mm, armature=None,
                           extra_scale=1.0, extra_forward_mm=0.0):
    """Shrink each eye to its anatomical diameter and re-seat it forward.

    Scaling about the eye's own fitted centre keeps the globe spherical; translating
    the centre forward by (1-s)*r keeps the corneal pole where it sits today (the
    load-bearing counterweight that refuses the hollow-eyed naive shrink). Returns
    [(side, before_diameter_mm, scale, seat_shift_forward_mm), ...] for the report.

    Eyeglobe fit (tsk_55d4f55390439822): extra_scale / extra_forward_mm apply a
    similarity about each eye's post-resize centre plus a further forward seat
    (bones follow), so the globe fills the lid aperture laterally. Defaults
    (1.0, 0.0) are identity: every bake without a fit row is byte-stable.
    """
    from mathutils import Vector

    target_r = target_diameter_mm / 2000.0
    iw = eyes_asset.matrix_world.inverted()
    forward_local = (iw.to_3x3() @ Vector((0.0, -1.0, 0.0))).normalized()
    world_verts = np.array(
        [tuple(eyes_asset.matrix_world @ v.co) for v in eyes_asset.data.vertices],
        dtype=float,
    )
    groups = {g.name: g for g in eyes_asset.vertex_groups}

    def members(group_name):
        g = groups.get(group_name)
        if g is None:
            return None
        return [i for i, v in enumerate(eyes_asset.data.vertices) if any(vg.group == g.index and vg.weight > 0.0 for vg in v.groups)]

    left = members("eye.L")
    right = members("eye.R")
    if not left or not right:
        # Fallback: split by world x sign (left = x < 0), matching the evidence regex.
        left = [i for i in range(len(world_verts)) if world_verts[i, 0] < 0.0]
        right = [i for i in range(len(world_verts)) if world_verts[i, 0] >= 0.0]
        if not left or not right:
            raise RuntimeError(f"#377: eye mesh {eyes_asset.name} has no L/R split to resize")

    new_local = [None] * len(eyes_asset.data.vertices)
    rows = []
    # Blender 5.1: `Bone.head_local` is read-only and `Bone.matrix` is the 3x3 rest
    # orientation only — the rest-position move happens in edit mode on the armature.
    _arm_mode = None
    _edit_bones = None
    if armature is not None:
        try:
            _arm_mode = armature.mode
        except Exception:
            _arm_mode = None
        if _arm_mode != "EDIT":
            try:
                bpy.context.view_layer.objects.active = armature
                bpy.ops.object.mode_set(mode="EDIT")
                _arm_mode = "EDIT"
            except Exception:
                _arm_mode = None
        if _arm_mode == "EDIT":
            _edit_bones = armature.data.edit_bones
    for side, idx in (("L", left), ("R", right)):
        pts = world_verts[idx]
        c, r = _fit_eye_sphere(pts)
        if r <= 0.0:
            raise RuntimeError(f"#377: non-positive fitted eye radius {r} on side {side}")
        s = target_r / r
        shift = (1.0 - s) * r
        new_world = c + s * (pts - c) + np.array([0.0, -1.0, 0.0]) * shift
        # Eyeglobe fit: similarity about the post-resize centre + extra seat.
        c2 = c + np.array([0.0, -1.0, 0.0]) * shift
        extra_shift = extra_forward_mm / 1000.0
        new_world = c2 + extra_scale * (new_world - c2) + np.array([0.0, -1.0, 0.0]) * extra_shift
        for k, i in enumerate(idx):
            new_local[i] = iw @ Vector(tuple(new_world[k]))
        rows.append((side, r * 2000.0, s, shift * 1000.0))
        if _edit_bones is not None:
            bone = _edit_bones.get(f"eye.{side}")
            if bone is not None:
                delta_world = Vector((0.0, -1.0, 0.0)) * (shift + extra_shift)
                delta_local = armature.matrix_world.inverted().to_3x3() @ delta_world
                bone.head = bone.head + delta_local
                bone.tail = bone.tail + delta_local

    if _arm_mode == "EDIT":
        bpy.ops.object.mode_set(mode="OBJECT")

    for i, v in enumerate(eyes_asset.data.vertices):
        v.co = new_local[i]
    eyes_asset.data.update()
    return rows


# ---------------------------------------------------------------------------
# Eyeshell (lid shadow on the globe without touching eye albedo): B1 cap
# subdivision, B2 occlusion shell, B3 tearline. All options default OFF so
# every other bake stays byte-stable. Everything derives from the fitted
# eyeball cap (least-squares sphere per eye) and the lid-margin vertex loops
# (skin verts in a radial band off the globe). shr recipe: subdivide 1,
# margin 0.5 / corner 0.8 / ramp 2.5mm / upper-boost 1.6 / shell sRGB
# 160,120,108; tearline wide + straight-tangent fans (1.5,3,4.5mm, snap
# 2.5mm, truncate on miss) sRGB 150,118,106 rough 0.45. Both materials publish
# as constant-output KHR_materials_unlit (baked occlusion: no lighting
# variance) via a post-export JSON patch beside the #360 factor patch,
# because the Blender 5.1 exporter omits both alphaMode and the extension.
# ---------------------------------------------------------------------------
EYESHELL_UNLIT_BLEND = {}

# Shell-rebind (tsk_fc93bdfcb41dad07): the six lid keys the runtime blink
# drive already resolves on the body. The shell/tearline must NOT copy the
# eye's vertex groups (that yaws the lid shadow with gaze); both bind 100%
# to the head bone and carry the six keys with GLB-space deltas (see
# _eyshell_transfer_lid_keys — Blender-side key transfer measured every
# delta as exactly 0.0, so the transfer runs post-export on the GLB bytes,
# the lash_blink_follow.py A3 method: nearest same-side moving body vert,
# |d|>0.05mm, nn cap 2.0mm).
EYESHELL_LID_KEYS = (
    "eye-left-closure",
    "eye-left-slit",
    "eye-left-opened-up",
    "eye-right-closure",
    "eye-right-slit",
    "eye-right-opened-up",
)

# Bake-time bind record consumed by the SHELL_REBIND_RECORD log line (the
# worker composes tools/.../realism-head/shell/shell-manifest.json from it).
EYESHELL_BIND_RECORD = {}


def _eyshell_bind_to_head(obj, arm):
    """Weight every vert 100% to the head bone + single armature modifier +
    parent to the armature, preserving the object's world transform.

    Any non-head group (in particular a copied eye.L/eye.R group) is removed,
    so the lid shadow cannot yaw with the globe. Refuses when the armature
    has no head bone.
    """
    head = next(
        (b.name for b in arm.data.bones if b.name == "head"), None)
    if head is None:
        raise RuntimeError(
            "EYESHELL: armature has no head bone "
            f"(have {[b.name for b in arm.data.bones][:12]})")
    for vg in list(obj.vertex_groups):
        if vg.name != head:
            obj.vertex_groups.remove(vg)
    vg = obj.vertex_groups.get(head)
    if vg is None:
        vg = obj.vertex_groups.new(name=head)
    vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    for mod in [m for m in obj.modifiers if m.type == "ARMATURE"]:
        obj.modifiers.remove(mod)
    mod = obj.modifiers.new("openclinxr_eyshell_armature", "ARMATURE")
    mod.object = arm
    mod.use_vertex_groups = True
    mod.use_bone_envelopes = False
    bpy.context.view_layer.update()
    obj.parent = arm
    obj.matrix_parent_inverse = arm.matrix_world.inverted() @ obj.matrix_world
    return head


def _eyshell_srgb_to_linear(rgb):
    a = np.asarray(rgb, dtype=float)
    return tuple(float(v) for v in np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4))


def _eyshell_smoothstep(e0, e1, x):
    t = np.clip((np.asarray(x, dtype=float) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _eyshell_eye_sides(eyes_asset):
    """Per-eye world vertex indices via eye.L/eye.R groups, x-sign fallback."""
    groups = {g.name: g for g in eyes_asset.vertex_groups}
    MW = eyes_asset.matrix_world
    world = np.array([tuple(MW @ v.co) for v in eyes_asset.data.vertices], dtype=float)

    def members(name):
        g = groups.get(name)
        if g is None:
            return None
        return [i for i, v in enumerate(eyes_asset.data.vertices)
                if any(vg.group == g.index and vg.weight > 0.0 for vg in v.groups)]

    left = members("eye.L")
    right = members("eye.R")
    if not left or not right:
        left = [i for i in range(len(world)) if world[i, 0] < 0.0]
        right = [i for i in range(len(world)) if world[i, 0] >= 0.0]
        if not left or not right:
            raise RuntimeError("EYESHELL: eye mesh has no L/R split to process")
    return {"L": np.array(left), "R": np.array(right)}, world


def _eyshell_subdivide_eye(eyes_asset, rounds):
    """B1: midpoint-split each cap face, exact sphere projection, keep UVs."""
    me = eyes_asset.data
    if me.shape_keys:
        raise RuntimeError("EYESHELL: eye mesh carries shape keys — refusing to rebuild")
    uv_layer = me.uv_layers.active
    if uv_layer is None:
        raise RuntimeError("EYESHELL: eye mesh has no UV layer — refusing (B1 keeps UVs)")
    uv_name = uv_layer.name
    for _ in range(rounds):
        sides, world = _eyshell_eye_sides(eyes_asset)
        spheres = {}
        for side, idx in sides.items():
            c, r = _fit_eye_sphere(world[idx])
            if r <= 0.0:
                raise RuntimeError(f"EYESHELL: non-positive fitted radius on {side}")
            spheres[side] = (c, r)
        side_of = {}
        for side, idx in sides.items():
            for i in idx:
                side_of[int(i)] = side
        MW = eyes_asset.matrix_world
        IW = MW.inverted()
        from mathutils import Vector as _V
        n_old = len(me.vertices)
        old_co = [tuple(v.co) for v in me.vertices]
        old_groups = []
        for v in me.vertices:
            old_groups.append([(eyes_asset.vertex_groups[vg.group].name, float(vg.weight))
                               for vg in v.groups if vg.weight > 0.0])
        old_mats = [p.material_index for p in me.polygons]
        old_smooth = [bool(p.use_smooth) for p in me.polygons]
        old_faces = []
        for p in me.polygons:
            vs = list(p.vertices)
            lus = [uv_layer.data[li].uv for li in range(p.loop_start, p.loop_start + p.loop_total)]
            old_faces.append((vs, [tuple(u) for u in lus]))
        new_co = [tuple(c) for c in old_co]
        new_groups = [list(g) for g in old_groups]
        new_faces = []  # (vert ids, per-corner uv, mat, smooth)

        def proj(i):
            side = side_of.get(int(i))
            if side is None:
                return new_co[int(i)]
            c, r = spheres[side]
            p = np.array(MW @ _V(new_co[int(i)]), dtype=float)
            p = c + (p - c) / float(np.linalg.norm(p - c)) * r
            q = tuple(IW @ _V(tuple(p)))
            new_co[int(i)] = q
            return q

        def merge(gh, hh):
            acc = {}
            for vtx, sc in ((gh, 0.5), (hh, 0.5)):
                for nm, w in new_groups[int(vtx)]:
                    acc[nm] = acc.get(nm, 0.0) + w * sc
            top = sorted(acc.items(), key=lambda kv: -kv[1])[:4]
            tot = sum(w for _, w in top) or 1.0
            return [(nm, w / tot) for nm, w in top]

        edge_mid = {}

        def mid(g, h):
            key = (int(g), int(h)) if g < h else (int(h), int(g))
            m = edge_mid.get(key)
            if m is None:
                m = len(new_co)
                edge_mid[key] = m
                new_co.append((
                    (new_co[int(g)][0] + new_co[int(h)][0]) / 2.0,
                    (new_co[int(g)][1] + new_co[int(h)][1]) / 2.0,
                    (new_co[int(g)][2] + new_co[int(h)][2]) / 2.0,
                ))
                new_groups.append(merge(g, h))
                side_of[m] = side_of.get(int(g), side_of.get(int(h)))
            return m, tuple(
                (a + b) / 2.0 for a, b in
                zip(_pending_uv[int(g)], _pending_uv[int(h)]))

        _pending_uv = {}
        for vs, lus in old_faces:
            for i, vv in enumerate(vs):
                _pending_uv[int(vv)] = lus[i]
        for fi, (vs, lus) in enumerate(old_faces):
            mat_i = old_mats[fi]
            for i, vv in enumerate(vs):
                _pending_uv[int(vv)] = lus[i]
            if len(vs) == 3:
                (a, b, c_) = (int(vs[0]), int(vs[1]), int(vs[2]))
                (ua, ub, uc) = lus
                _pending_uv[a], _pending_uv[b], _pending_uv[c_] = ua, ub, uc
                ab, uab = mid(a, b)
                bc, ubc = mid(b, c_)
                ca, uca = mid(c_, a)
                new_faces.append(([a, ab, ca], [ua, uab, uca], mat_i))
                new_faces.append(([b, bc, ab], [ub, ubc, uab], mat_i))
                new_faces.append(([c_, ca, bc], [uc, uca, ubc], mat_i))
                new_faces.append(([ab, bc, ca], [uab, ubc, uca], mat_i))
            elif len(vs) == 4:
                (a, b, c_, d_) = (int(vs[0]), int(vs[1]), int(vs[2]), int(vs[3]))
                (ua, ub, uc, ud) = lus
                for vtx, u in ((a, ua), (b, ub), (c_, uc), (d_, ud)):
                    _pending_uv[vtx] = u
                ab, uab = mid(a, b)
                bc, ubc = mid(b, c_)
                cd, ucd = mid(c_, d_)
                da, uda = mid(d_, a)
                cen = len(new_co)
                new_co.append((
                    (new_co[a][0] + new_co[b][0] + new_co[c_][0] + new_co[d_][0]) / 4.0,
                    (new_co[a][1] + new_co[b][1] + new_co[c_][1] + new_co[d_][1]) / 4.0,
                    (new_co[a][2] + new_co[b][2] + new_co[c_][2] + new_co[d_][2]) / 4.0,
                ))
                acc = {}
                for vtx, sc in ((a, 0.25), (b, 0.25), (c_, 0.25), (d_, 0.25)):
                    for nm, w in new_groups[vtx]:
                        acc[nm] = acc.get(nm, 0.0) + w * sc
                top = sorted(acc.items(), key=lambda kv: -kv[1])[:4]
                tot = sum(w for _, w in top) or 1.0
                new_groups.append([(nm, w / tot) for nm, w in top])
                side_of[cen] = side_of.get(a)
                uc_ = tuple((ua[k] + ub[k] + uc[k] + ud[k]) / 4.0 for k in (0, 1))
                new_faces.append(([a, ab, cen, da], [ua, uab, uc_, uda], mat_i))
                new_faces.append(([ab, b, bc, cen], [uab, ub, ubc, uc_], mat_i))
                new_faces.append(([cen, bc, c_, cd], [uc_, ubc, uc, ucd], mat_i))
                new_faces.append(([da, cen, cd, d_], [uda, uc_, ucd, ud], mat_i))
            else:
                for k in range(1, len(vs) - 1):
                    (a, b, c_) = (int(vs[0]), int(vs[k]), int(vs[k + 1]))
                    (ua, ub, uc) = (_pending_uv[a], _pending_uv[b], _pending_uv[c_])
                    ab, uab = mid(a, b)
                    bc, ubc = mid(b, c_)
                    ca, uca = mid(c_, a)
                    new_faces.append(([a, ab, ca], [ua, uab, uca], mat_i))
                    new_faces.append(([b, bc, ab], [ub, ubc, uab], mat_i))
                    new_faces.append(([c_, ca, bc], [uc, uca, ubc], mat_i))
                    new_faces.append(([ab, bc, ca], [uab, ubc, uca], mat_i))
        for i in range(len(new_co)):
            proj(i)
        mat_names = [m.name if m else "" for m in me.materials]
        me.clear_geometry()
        me.from_pydata(
            [tuple(c) for c in new_co], [],
            [list(f) for f, _, _ in new_faces],
        )
        me.update()
        while len(me.materials) < len(mat_names):
            nm = mat_names[len(me.materials)]
            me.materials.append(bpy.data.materials.get(nm))
        for p, (_, _, mat_i) in zip(me.polygons, new_faces):
            p.material_index = mat_i % max(len(mat_names), 1)
            p.use_smooth = True
        uvl = me.uv_layers.new(name=uv_name)
        li = 0
        for _, corners, _ in new_faces:
            for u in corners:
                uvl.data[li].uv = u
                li += 1
        # clear_geometry() also drops the object's vertex groups in Blender
        # 5.1 (measured) — recreate every group the rebuilt verts reference,
        # then assign. Refuse loudly if any vert ends weightless (the exporter
        # would silently fall back to neutral_bone and freeze gaze).
        known = {g.name for g in eyes_asset.vertex_groups}
        for groups in new_groups:
            for nm, _ in groups:
                if nm not in known:
                    eyes_asset.vertex_groups.new(name=nm)
                    known.add(nm)
        for i, groups in enumerate(new_groups):
            for nm, w in groups:
                if w > 0.0:
                    eyes_asset.vertex_groups[nm].add([i], float(w), "REPLACE")
        bare = [i for i, v in enumerate(me.vertices) if not list(v.groups)]
        if bare:
            raise RuntimeError(
                f"EYESHELL: {len(bare)} subdivided eye verts weightless — refusing")
        me.update()
    print(f"EYESHELL_SUBDIVIDE rounds={rounds} eye verts={len(eyes_asset.data.vertices)}")


def _eyshell_build(eyes_asset, human, shell_color, shell_margin, shell_corner,
                   shell_ramp_m, shell_upper_boost, tear_color, tear_rough,
                   tear_fan_steps_m, tear_snap_m, build_shell=True,
                   shell_upper_span_m=0.006, shell_upper_peak=0.0,
                   shell_ring_frac=0.25, shell_iris_spare=1.0,
                   shell_occlusion_power=1.0):
    """B2 shell + B3 tearline. Returns (shell_mat_name|None, tear_mat_name|None)."""
    MW = eyes_asset.matrix_world
    IW = MW.inverted()
    from mathutils import Vector as _V
    coll = eyes_asset.users_collection[0] if eyes_asset.users_collection \
        else bpy.context.scene.collection
    sides, world = _eyshell_eye_sides(eyes_asset)
    spheres = {}
    for side, idx in sides.items():
        c, r = _fit_eye_sphere(world[idx])
        spheres[side] = (c, float(r))
        print(f"EYESHELL_SPHERE {side} center "
              f"{[round(float(v), 6) for v in c]} r {float(r) * 1000.0:.3f}mm")
    hW = human.matrix_world
    skin_idx = next(
        (i for i, m in enumerate(human.data.materials) if "skin" in (m.name or "").lower()),
        0,
    )
    skin_world = np.array([tuple(hW @ v.co) for v in human.data.vertices], dtype=float)
    loops, canthi = {}, {}
    for side, idx in sides.items():
        c, r = spheres[side]
        d = np.linalg.norm(skin_world - c, axis=1) - r
        m = (d >= 0.0005) & (d <= 0.004) & (np.abs(skin_world[:, 0] - c[0]) < 0.025)
        cand = skin_world[m]
        res = {}
        for tag, sel in (("up", cand[:, 2] > c[2]), ("lo", cand[:, 2] <= c[2])):
            pts = cand[sel]
            if len(pts) < 4:
                res[tag] = np.empty((0, 3))
                continue
            o = pts[np.argsort(pts[:, 0])]
            xs = np.linspace(float(o[:, 0].min()), float(o[:, 0].max()), 25)
            res[tag] = np.stack([xs, np.interp(xs, o[:, 0], o[:, 1]),
                                 np.interp(xs, o[:, 0], o[:, 2])], axis=1)
        loops[side] = res
        if not len(res["up"]) and not len(res["lo"]):
            raise RuntimeError(f"EYESHELL: no lid-margin loop found for {side} — refusing")
        ends = [res[t][k] for t in ("up", "lo") for k in (0, -1) if len(res[t])]
        ends = np.array(ends) if ends else np.empty((0, 3))
        canthi[side] = np.array([ends[np.argmin(ends[:, 0])],
                                 ends[np.argmax(ends[:, 0])]]) if len(ends) \
            else np.empty((0, 3))
        print(f"EYESHELL_LOOP {side} up {len(res['up'])} lo {len(res['lo'])} "
              f"cand {len(cand)}")

    def arc_min(sp, pts, c, r):
        cosang = np.clip((sp - c) / r @ ((pts - c) / r).T, -1.0, 1.0)
        return r * np.arccos(cosang).min(axis=1)

    # Lid-bind armature shared by the shell (above) and the tearline
    # (below): the eye's own armature, else the eye's armature parent, else
    # the scene armature. Resolved once so a tearline-only bake also binds.
    arm = next(
        (m.object for m in eyes_asset.modifiers
         if m.type == "ARMATURE" and m.object is not None),
        None,
    )
    if arm is None:
        arm = eyes_asset.parent if (
            eyes_asset.parent is not None
            and eyes_asset.parent.type == "ARMATURE") else None
    if arm is None:
        arm = next(
            (o for o in bpy.context.scene.objects if o.type == "ARMATURE"),
            None,
        )
    if arm is None:
        raise RuntimeError("EYESHELL: no armature for the lid bind")

    # ---- B2: duplicate the cap, offset outward, per-vertex alpha ----
    # NOTE frames: Blender is z-up, so height is [:, 2] and the frontal
    # (viewer-facing) plane is [:, [0, 2]] — the GLB prototype used y-up.
    shell_mat_name = None
    if build_shell:
        side_map = {}
        for s, idx in sides.items():
            for i in idx:
                side_map[int(i)] = s
        shell_obj = eyes_asset.copy()
        shell_obj.data = eyes_asset.data.copy()
        shell_obj.name = "openclinxr_eye_occlusion_shell"
        shell_obj.data.name = "openclinxr_eye_occlusion_shell_mesh"
        for i, v in enumerate(shell_obj.data.vertices):
            side = side_map.get(int(i))
            if side is None:
                continue
            w = np.array(tuple(MW @ eyes_asset.data.vertices[i].co), dtype=float)
            c, r = spheres[side]
            n = (w - c) / float(np.linalg.norm(w - c))
            shell_obj.data.vertices[i].co = IW @ _V(tuple(w + n * 0.0003))
        # Lid-bind (tsk_fc93bdfcb41dad07): the shell must NOT copy the eye's
        # vertex groups (eye.L/eye.R would yaw the shadow with gaze). It binds
        # 100% to the head bone on the eye's own armature; lid motion arrives
        # post-export via _eyshell_transfer_lid_keys.
        _eyshell_bind_to_head(shell_obj, arm)
        for _v in ("shell_iris_spare", "shell_occlusion_power"):
            _x = {"shell_iris_spare": shell_iris_spare,
                  "shell_occlusion_power": shell_occlusion_power}[_v]
            if not np.isfinite(_x) or _x < 0.0:
                raise RuntimeError(f"EYESHELL: {_v} must be finite >= 0, got {_x!r}")
        # Iris-spare UV table: the shell duplicates the globe cap, so its UVs
        # locate the iris disk with the eye texture's own centres. Iris-disk
        # numerals come from packages/openclinxr/xr-scene-lib/eye-optics/src/eye-shader/
        # eye-parallax.ts (EYE_IRIS_CENTER_L/R_UV file-UV, three sampling with
        # v=0 at image top; EYE_IRIS_RADIUS_UV 135/1024; EYE_LIMBUS_WIDTH_UV
        # 30/1024). CONVENTION (measured 2026-10-17, CARD tsk_57f4ae74d62739e0):
        # bpy loop UVs below use v=0 at the image BOTTOM (Blender UV space),
        # so the centres compared here are (u, 1-v_file). Verified numerically
        # on the baked r1 GLBs: verts inside the (u,1-v) discs cluster on the
        # iris cap (124-126 verts/eye, mean axis dist 2.8-2.9mm < 6mm) while the
        # unflipped discs catch 7-11 scattered sclera verts (axis dist 7.7mm).
        # (The 5.1 glTF exporter writes glTF_UV=(u,1-v_blender), so exported GLB
        # UVs match the file-UV numerals directly; the bake reads bpy UVs, so
        # the bake flips.) Per-vert UVs are loop-averaged; the spare takes the
        # nearer of the two disks so no chart-to-group side assumption is needed.
        _uv_layer = shell_obj.data.uv_layers.active
        if _uv_layer is None:
            raise RuntimeError("EYESHELL: shell mesh has no UV layer — refusing")
        _nverts = len(shell_obj.data.vertices)
        _uv_sum = np.zeros((_nverts, 2), dtype=float)
        _uv_cnt = np.zeros(_nverts, dtype=float)
        for _poly in shell_obj.data.polygons:
            for _li in _poly.loop_indices:
                _vi = shell_obj.data.loops[_li].vertex_index
                _uv = _uv_layer.data[_li].uv
                _uv_sum[_vi, 0] += float(_uv[0])
                _uv_sum[_vi, 1] += float(_uv[1])
                _uv_cnt[_vi] += 1.0
        _uv_cnt[_uv_cnt == 0.0] = 1.0
        _vert_uv = _uv_sum / _uv_cnt[:, None]
        _IRIS_R = 135.0 / 1024.0
        _LIMBUS_W = 30.0 / 1024.0
        _IRIS_C = ((299.55 / 1024.0, 1.0 - 724.0 / 1024.0),
                   (724.65 / 1024.0, 1.0 - 302.72 / 1024.0))
        alpha = np.zeros(len(shell_obj.data.vertices))
        _band_max, _band_n = 0.0, 0
        for side, idx in sides.items():
            c, r = spheres[side]
            w = np.array([tuple(MW @ shell_obj.data.vertices[i].co) for i in idx], dtype=float)
            loop = np.vstack([loops[side]["up"], loops[side]["lo"]])
            lp = c + (loop - c) / np.linalg.norm(loop - c, axis=1, keepdims=True) * r
            # Asymmetric lid rings: the upper lid casts the shadow (full
            # margin peak, lid-relative width), the lower lid only a weak
            # base (fixed 0.3 of margin — a generic constant, not a knob or
            # a subject value) so the bright lower sclera of the goal photos
            # survives. Both rings are lid-relative (fraction of the
            # subject's OWN local opening height): symmetric absolute ramps
            # flood slit openings uniformly and no placement can recover a
            # vertical gradient from a flat field (measured diag: flat-field
            # M2b near +0.4 under a -36.5 uniform shadow).
            upl0, lol0 = loops[side]["up"], loops[side]["lo"]
            if len(upl0) >= 2 and len(lol0) >= 2:
                oh = (np.interp(w[:, 0], upl0[:, 0], upl0[:, 2])
                      - np.interp(w[:, 0], lol0[:, 0], lol0[:, 2]))
                # --eye-shell-ramp-mm survives as the canthus floor: where the
                # loops meet the opening vanishes and the fraction would
                # degenerate, so the ring never narrows past half the ramp.
                oh = np.clip(oh, shell_ramp_m * 0.5, None)
                lpu = c + (upl0 - c) / np.linalg.norm(
                    upl0 - c, axis=1, keepdims=True) * r
                lpl = c + (lol0 - c) / np.linalg.norm(
                    lol0 - c, axis=1, keepdims=True) * r
                dl_up = arc_min(w, lpu, c, r) / oh
                dl_lo = arc_min(w, lpl, c, r) / oh
            else:
                dl_up = arc_min(w, lp, c, r) / 0.008
                dl_lo = dl_up
            a_up = shell_margin * (
                1.0 - _eyshell_smoothstep(0.0, shell_ring_frac, dl_up))
            a_lo = 0.15 * shell_margin * (
                1.0 - _eyshell_smoothstep(0.0, shell_ring_frac, dl_lo))
            # Limbus-sparing lateral gate: the goal photos show bright
            # limbus-adjacent sclera with the shadow riding laterally toward
            # the canthi. The upper ring is faded over the central column
            # (fixed generic fractions of the globe radius, no subject
            # value) so the iris-adjacent sclera stays bright while the
            # lateral upper band and the corner term carry the shadow.
            lat = _eyshell_smoothstep(
                0.25 * r, 0.55 * r, np.abs(w[:, 0] - c[0]))
            a = np.maximum(a_up * lat, a_lo)
            rho = np.linalg.norm(w[:, [0, 2]] - c[[0, 2]], axis=1)
            low = w[:, 2] <= c[2]
            clamp = np.zeros(len(w), dtype=bool)
            clamp[low] = rho[low] < 0.0035
            a[clamp] = 0.0
            if len(canthi[side]):
                cp = np.vstack([c + (p - c) / float(np.linalg.norm(p - c)) * r
                                for p in canthi[side]])
                dc = arc_min(w, cp, c, r)
                # Lid-relative corner span: the canthal shadow covers the
                # outer third of the subject's OWN eye width (fixed generic
                # fraction), so wide and narrow eyes alike shade the canthal
                # bulk — an absolute 4 mm ramp only ever darkens the tails
                # and can never move the canthal median.
                w_span = float(upl0[:, 0].max() - upl0[:, 0].min()) \
                    if len(upl0) >= 2 else 0.025
                corner = shell_corner * (
                    1.0 - _eyshell_smoothstep(0.0, 0.3 * max(w_span, 0.010), dc))
                corner[rho < 0.0045] = 0.0
                # Upper-weighted canthi: the lid shadow pools at the upper
                # canthus and fades below centre (fixed generic 0.35 floor),
                # so the lower canthal bulk stays bright for the D90 bright
                # tail while the upper canthal bulk carries M2a.
                up_w = _eyshell_smoothstep(
                    c[2] - 0.002, c[2] + 0.002, w[:, 2])
                corner = corner * (0.35 + 0.65 * up_w)
                a = np.maximum(a, corner)
            upm = w[:, 2] > c[2]
            a[upm] = np.minimum(a[upm] * shell_upper_boost, 0.75)
            # Upper-lid shadow band: depth under the subject's OWN upper lid
            # margin at the same x (resampled loop, x-ascending), fading over
            # shell_upper_span_m. The asymmetric rings above already grade
            # top-to-bottom; this band adds top emphasis where the lid
            # overhangs. The pupil guard keeps the iris clear: the band
            # fades in from the limbus (0.5 globe radii, anatomical iris)
            # so only sclera is shadowed.
            upl = loops[side]["up"]
            if shell_upper_peak > 0.0 and len(upl) >= 2:
                xs, zs = upl[:, 0], upl[:, 2]
                inside = (w[:, 0] >= xs[0]) & (w[:, 0] <= xs[-1])
                drop = np.interp(w[:, 0], xs, zs) - w[:, 2]
                pupil_r = 0.5 * r
                guard = _eyshell_smoothstep(
                    pupil_r, pupil_r + 0.001,
                    np.linalg.norm(w[:, [0, 2]] - c[[0, 2]], axis=1))
                band_m = inside & (drop > 0.0) & (w[:, 2] > c[2])
                band = np.zeros(len(w))
                band[band_m] = (shell_upper_peak * guard[band_m]
                                * (1.0 - _eyshell_smoothstep(
                                    0.0, shell_upper_span_m, drop[band_m])))
                _band_max = max(_band_max, float(band.max()))
                _band_n += int((band > 0.01).sum())
                a = np.maximum(a, np.clip(band, 0.0, 1.0))
            # Iris spare: zero the field over the iris disk and cornea,
            # feathering outward over the limbus width. UV-space (the globe's
            # own UVs against the texture iris centres above), so no
            # screen-space or pixel constant enters the bake.
            if shell_iris_spare > 0.0:
                _suv = _vert_uv[np.asarray(idx, dtype=int)]
                _d0 = np.linalg.norm(_suv - np.asarray(_IRIS_C[0]), axis=1)
                _d1 = np.linalg.norm(_suv - np.asarray(_IRIS_C[1]), axis=1)
                _ri = np.minimum(_d0, _d1)
                _feather = float(shell_iris_spare) * _LIMBUS_W
                _spare = _eyshell_smoothstep(_IRIS_R, _IRIS_R + _feather, _ri)
                a = a * _spare
                print(f"EYESHELL_SPARE {side} spared={int((_spare <= 0.001).sum())} "
                      f"feather={int(((_spare > 0.001) & (_spare < 0.999)).sum())}")
                # UV-convention falsifier (bpy loop UVs, v=0 bottom): the same
                # world-space cap test against the UNFLIPPED file-UV centres.
                # Right convention: active set is a tight iris cap (rms ~3mm
                # about its centroid, centroid ~r from the globe centre) and
                # the falsifier catches a handful of scattered sclera verts
                # (rms ~8mm). If the falsifier ever clusters tighter, the flip
                # above is wrong — stop and fix the convention, not the sweep.
                _IRIS_C_NB = ((299.55 / 1024.0, 724.0 / 1024.0),
                              (724.65 / 1024.0, 302.72 / 1024.0))
                _dnb = np.minimum(
                    np.linalg.norm(_suv - np.asarray(_IRIS_C_NB[0]), axis=1),
                    np.linalg.norm(_suv - np.asarray(_IRIS_C_NB[1]), axis=1))
                _in_nb = _dnb <= (_IRIS_R + _feather)
                _wside = w
                _in_ac = _ri <= (_IRIS_R + _feather)
                _rms = lambda _sel: float(np.sqrt(
                    ((_wside[_sel] - _wside[_sel].mean(axis=0)) ** 2).sum(axis=1).mean())) \
                    if int(_sel.sum()) >= 3 else -1.0
                print(f"EYESHELL_SPARE_CHECK {side} active_n={int(_in_ac.sum())} "
                      f"active_rms_mm={_rms(_in_ac) * 1000.0:.2f} "
                      f"noflip_n={int(_in_nb.sum())} noflip_rms_mm={_rms(_in_nb) * 1000.0:.2f}")
            # Lid-occlusion scale: the lid overhang blocks key light over the
            # covered fraction of the upper globe cap, so the whole shell
            # field for this eye scales with that fraction. O = mean over the
            # side's upper-cap shell verts seated under the seated upper lid
            # margin at the same x (lid z above vert z); scale = O^power.
            # Pure seated-bake geometry (lid loops + fitted globe); no photo,
            # no PRE, no goal gap enters the bake.
            if shell_occlusion_power > 0.0 and len(loops[side]["up"]) >= 2:
                _xs, _zs = loops[side]["up"][:, 0], loops[side]["up"][:, 2]
                _cap = w[:, 2] > c[2]
                _inside = _cap & (w[:, 0] >= _xs[0]) & (w[:, 0] <= _xs[-1])
                _lidz = np.interp(w[:, 0], _xs, _zs)
                _covered = np.zeros(len(w), dtype=bool)
                _covered[_inside] = _lidz[_inside] - w[_inside, 2] > 0.0
                _occ = float(_covered[_cap].mean()) if int(_cap.sum()) else 1.0
                _occ = min(max(_occ, 0.0), 1.0)
                _scale = _occ ** float(shell_occlusion_power)
                a = a * _scale
                print(f"EYESHELL_OCCLUSION {side} occ={_occ:.3f} "
                      f"power={float(shell_occlusion_power):.2f} scale={_scale:.3f}")
            alpha[idx] = np.clip(a, 0.0, 1.0)
        if len(shell_obj.data.color_attributes):
            raise RuntimeError("EYESHELL: shell mesh already has color attributes")
        ca = shell_obj.data.color_attributes.new(name="Color", type="FLOAT_COLOR", domain="POINT")
        for i in range(len(shell_obj.data.vertices)):
            ca.data[i].color = (1.0, 1.0, 1.0, float(alpha[i]))
        # The 5.1 exporter emits a dummy white COLOR_0 plus the real attribute
        # as COLOR_1 unless the attribute is both active AND render (measured)
        # — and three.js reads COLOR_0 only. Pin both, then verify.
        shell_obj.data.color_attributes.active_color = ca
        try:
            shell_obj.data.color_attributes.active_color_index = \
                shell_obj.data.color_attributes.find(ca.name)
            shell_obj.data.color_attributes.render_color_index = \
                shell_obj.data.color_attributes.find(ca.name)
        except Exception as e:
            raise RuntimeError(f"EYESHELL: cannot pin shell color attribute: {e}")
        if shell_obj.data.color_attributes.render_color_index != \
                shell_obj.data.color_attributes.find(ca.name):
            raise RuntimeError("EYESHELL: shell render color attribute did not stick")
        shell_mat = bpy.data.materials.new("openclinxr_eye_occlusion_shell")
        shell_mat.use_nodes = True
        bsdf = shell_mat.node_tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            bsdf.inputs["Base Color"].default_value = (*shell_color, 1.0)
            bsdf.inputs["Roughness"].default_value = 1.0
            # The 5.1 exporter emits a dummy white COLOR_0 plus the real
            # attribute as COLOR_1 unless a Vertex Color node consumes the
            # layer (measured): wire Color->Base Color and Alpha->Alpha so the
            # ramp exports as the single COLOR_0. Only the alpha survives the
            # exporter (rgb is forced white); baseColorFactor is restored by
            # the post-export unlit patch, so the rgb here is cosmetic.
            vc = shell_mat.node_tree.nodes.new("ShaderNodeVertexColor")
            vc.layer_name = ca.name
            shell_mat.node_tree.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])
            shell_mat.node_tree.links.new(vc.outputs["Alpha"], bsdf.inputs["Alpha"])
        try:
            shell_mat.blend_method = "BLEND"
        except Exception:
            pass
        try:
            shell_mat.surface_render_method = "BLENDED"
        except Exception:
            pass
        shell_obj.data.materials.clear()
        shell_obj.data.materials.append(shell_mat)
        for p in shell_obj.data.polygons:
            p.use_smooth = True
        # Parent/modifier via the lid bind (head-weighted above preserves the
        # eye transform; the bind sets parent + inverse itself).
        coll.objects.link(shell_obj)
        shell_mat_name = shell_mat.name
        print(f"EYESHELL_SHELL verts={len(shell_obj.data.vertices)} "
              f"alpha_med={float(np.median(alpha)):.3f} alpha_max={float(alpha.max()):.3f} "
              f"peak={shell_upper_peak} span_mm={shell_upper_span_m * 1000.0:.1f} "
              f"band_max={_band_max:.3f} band_n={_band_n} "
              f"spare={shell_iris_spare} occpow={shell_occlusion_power}")

    # ---- B3: lid->globe strips + snapped corner fans ----
    tear_name = None
    if tear_color is not None:
        skin_tris = []
        for p in human.data.polygons:
            if p.material_index == skin_idx:
                vs = list(p.vertices)
                for k in range(1, len(vs) - 1):
                    skin_tris.append((vs[0], vs[k], vs[k + 1]))
        skin_tris = np.array(skin_tris, dtype=np.int64)
        P0 = skin_world[skin_tris[:, 0]]
        P1 = skin_world[skin_tris[:, 1]]
        P2 = skin_world[skin_tris[:, 2]]
        fn = np.cross(P1 - P0, P2 - P0)
        nl = np.linalg.norm(fn, axis=1, keepdims=True)
        nl[nl == 0] = 1.0
        fn /= nl
        svn = np.zeros_like(skin_world)
        for k in range(3):
            np.add.at(svn, skin_tris[:, k], fn)
        nl = np.linalg.norm(svn, axis=1, keepdims=True)
        nl[nl == 0] = 1.0
        svn /= nl
        # tsk_4d922e10e2eb7ff1: the B3 strip used to bridge the FULL lid
        # stand-off (skin margin <-> globe r+0.15mm) as flat quads. Below the
        # lower margin the cheek falls away from the globe, so the quads
        # floated up to ~5mm proud of skin and rendered as an opaque unlit
        # grey wedge (final.glb prim0 tri94 verts 79/110/80, 2.4mm below the
        # lid-margin loop; fan runaways to ~8mm below at the canthi). The
        # fans were NOT built against a pre-widening margin (lid-conform is
        # stem-gated and never ran on the eyeshell-final bake). Deterministic
        # fix, all in this builder: (1) narrow every strip quad to a 1.0mm
        # wet-film band at the margin; (2) clamp canthus fans to the lid band
        # (<= 2.0mm past the loop end, snapped); (3) drop strip tris whose
        # centroid falls outside the lid band (> 2.0mm from the margin loop).
        TEAR_FILM_M = 0.0010
        TEAR_BAND_M = 0.0020
        # tsk_4d922e10e2eb7ff1: the sphere-distance margin (skin 0.5-4mm off
        # the globe) admits socket-hollow skin up to ~9mm below the true lid
        # margin (and past the canthi ends), and the strip followed it down.
        # The tearline rebuilds its margin from the equatorial band only:
        # candidate skin whose direction from the globe centre stays within
        # TEAR_EL_MAX of the horizontal plane (Blender z-up). The lid margins
        # ride at +/-23 deg (7.9mm opening over r=10mm); socket-hollow skin
        # sits at -50 deg or steeper. Shell (B2) keeps the unfiltered loops;
        # only the tearline uses the band margin.
        TEAR_EL_MAX = 0.45
        drop_total, drop_fan, narrow_max = 0, 0, 0.0
        TP, TF = [], []
        for side, idx in sides.items():
            c, r = spheres[side]
            dc = skin_world - c
            dc_n = np.linalg.norm(dc, axis=1)
            dc_n[dc_n == 0] = 1.0
            band = (np.abs(dc_n - r) >= 0.0005) & (np.abs(dc_n - r) <= 0.004) \
                & (np.abs(skin_world[:, 0] - c[0]) < 0.025) \
                & (np.abs(dc[:, 2] / dc_n) <= TEAR_EL_MAX)
            vic_t = skin_world[band]
            vic_t_n = svn[band]

            def snap_proud(p):
                dd = np.linalg.norm(vic_t - p, axis=1)
                k = int(np.argmin(dd))
                if dd[k] > tear_snap_m:
                    return None
                return vic_t[k] + vic_t_n[k] * 0.0002

            def extend(loop):
                # Fans past each loop end, WALKING the skin: each step re-aims
                # along (last grounded - previous) so the fan follows the
                # crease around the corner instead of firing a straight tangent
                # into air. Truncates at the first step with no skin inside the
                # snap radius (never floats). Recipe steps 1.5/3/4.5mm.
                # tsk_4d922e10e2eb7ff1: additionally clamp every fan point to
                # the lid band (<= TEAR_BAND_M past the loop end, post-snap):
                # unclamped fans ran ~8mm down the cheek and rendered grey.
                # Fan points that dive in height (Blender z-up) hang below the
                # margin as rigid verts and peek out at blink closure, so a
                # fan step that leaves loop-end height by > 1.5mm ends the fan.
                out = []
                clamped = 0
                for end, nxt in ((0, 1), (-1, -2)):
                    t = loop[end] - loop[nxt]
                    t /= float(np.linalg.norm(t)) or 1.0
                    ext, prev, cur = [], loop[nxt], loop[end]
                    for s in tear_fan_steps_m:
                        q = snap_proud(cur + t * s)
                        if q is None:
                            break
                        if float(np.linalg.norm(q - loop[end])) > TEAR_BAND_M:
                            clamped += 1
                            break
                        if abs(float(q[2] - loop[end][2])) > 0.0015:
                            clamped += 1
                            break
                        ext.append(q)
                        t = q - prev
                        t /= float(np.linalg.norm(t)) or 1.0
                        prev, cur = cur, q
                    out.append(ext)
                return np.array(out[0][::-1] + [row for row in loop] + out[1]), clamped

            tloops = {}
            for ttag, sel in (("up", vic_t[:, 2] > c[2]),
                              ("lo", vic_t[:, 2] <= c[2])):
                pts = vic_t[sel]
                if len(pts) < 4:
                    tloops[ttag] = np.empty((0, 3))
                    continue
                o = pts[np.argsort(pts[:, 0])]
                xs = np.linspace(float(o[:, 0].min()), float(o[:, 0].max()), 25)
                tloops[ttag] = np.stack(
                    [xs, np.interp(xs, o[:, 0], o[:, 1]),
                     np.interp(xs, o[:, 0], o[:, 2])], axis=1)
            for tag in ("up", "lo"):
                loop = loops[side][tag]
                if len(loop) < 2:
                    continue
                # Band margin for the tearline (gapless by construction: the
                # resample bridges lid-on-globe spans at margin height).
                # Falls back to the shell loop if the band keeps < 2 points.
                tloop = tloops[tag]
                if len(tloop) < 2:
                    tloop = loop
                outer_line, n_clamped = extend(tloop)
                drop_fan += n_clamped
                dd = (outer_line - c) / np.linalg.norm(outer_line - c, axis=1, keepdims=True)
                inner = c + dd * (r + 0.00015)
                # tsk_4d922e10e2eb7ff1: narrow each strip quad to a TEAR_FILM_M
                # wet-film band at the margin (pull inner verts toward their
                # paired outer vert). Untouched where the lid already sits
                # within the film width; only the floating stand-off patch
                # shrinks.
                vec = inner - outer_line
                ln = np.linalg.norm(vec, axis=1, keepdims=True)
                ln[ln == 0] = 1.0
                red = np.minimum(1.0, TEAR_FILM_M / ln)
                narrow_max = max(narrow_max, float((1.0 - red).max()))
                inner = outer_line + vec * red
                n = len(outer_line)
                base = len(TP)
                TP.extend([tuple(p) for p in outer_line])
                TP.extend([tuple(p) for p in inner])
                kept = 0
                # Vertical lid band (true margin height at the same x): canthus
                # fan remnants that hang below the lower margin (or above the
                # upper) survive the radial band test but peek out at blink
                # closure as rigid verts. Margin film rides within ~0.5mm of
                # the margin, so a 1.0mm vertical band keeps the film and
                # drops the dangles. tloop is x-ascending (linspace).
                tlx, tly = tloop[:, 0], tloop[:, 1]
                if tag == "lo":
                    def in_vband(cen):
                        my = float(np.interp(float(cen[0]), tlx, tly))
                        return float(cen[1]) >= my - 0.0010
                else:
                    def in_vband(cen):
                        my = float(np.interp(float(cen[0]), tlx, tly))
                        return float(cen[1]) <= my + 0.0010
                for i in range(n - 1):
                    # tsk_4d922e10e2eb7ff1: drop strip tris whose centroid
                    # falls outside the lid band (> TEAR_BAND_M from the
                    # margin loop) instead of rendering them as grey floaters.
                    # Zero-area tris (lid already on the globe, narrowing
                    # pulled inner onto outer) are never emitted either.
                    c0 = (outer_line[i] + inner[i] + outer_line[i + 1]) / 3.0
                    c1 = (outer_line[i + 1] + inner[i] + inner[i + 1]) / 3.0
                    a0 = float(np.linalg.norm(np.cross(
                        inner[i] - outer_line[i],
                        outer_line[i + 1] - outer_line[i]))) / 2.0
                    a1 = float(np.linalg.norm(np.cross(
                        inner[i] - outer_line[i + 1],
                        inner[i + 1] - outer_line[i + 1]))) / 2.0
                    if a0 > 1e-12 and in_vband(c0) and float(np.linalg.norm(tloop - c0, axis=1).min()) <= TEAR_BAND_M:
                        TF.append((base + i, base + n + i, base + i + 1))
                        kept += 1
                    else:
                        drop_total += 1
                    if a1 > 1e-12 and in_vband(c1) and float(np.linalg.norm(tloop - c1, axis=1).min()) <= TEAR_BAND_M:
                        TF.append((base + i + 1, base + n + i, base + n + i + 1))
                        kept += 1
                    else:
                        drop_total += 1
                print(f"EYESHELL_TEARSTRIP {side}/{tag} n={n} kept={kept} "
                      f"dropped={2 * (n - 1) - kept}")
        tear_mesh = bpy.data.meshes.new("openclinxr_eye_tearline_mesh")
        tear_mesh.from_pydata(TP, [], TF)
        tear_mesh.update()
        tear_mat = bpy.data.materials.new("openclinxr_eye_tearline")
        tear_mat.use_nodes = True
        bsdf = tear_mat.node_tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            bsdf.inputs["Base Color"].default_value = (*tear_color, 1.0)
            bsdf.inputs["Roughness"].default_value = float(tear_rough)
        tear_mesh.materials.append(tear_mat)
        for p in tear_mesh.polygons:
            p.use_smooth = True
            p.material_index = 0
        tear_obj = bpy.data.objects.new("openclinxr_eye_tearline", tear_mesh)
        coll.objects.link(tear_obj)
        # Lid-bind (tsk_fc93bdfcb41dad07): the tearline ships parented to the
        # armature at 100% head (never unparented/weightless); lid motion
        # arrives post-export via _eyshell_transfer_lid_keys.
        _eyshell_bind_to_head(tear_obj, arm)
        tear_name = tear_mat.name
        print(f"EYESHELL_TEARLINE verts={len(TP)} tris={len(TF)} "
              f"film={TEAR_FILM_M * 1000.0:.1f}mm band={TEAR_BAND_M * 1000.0:.1f}mm "
              f"dropped_tris={drop_total} clamped_fans={drop_fan} narrow_max={narrow_max:.2f}")
    if shell_mat_name is not None:
        EYESHELL_UNLIT_BLEND[shell_mat_name] = (True, list(shell_color))
    if tear_name is not None:
        EYESHELL_UNLIT_BLEND[tear_name] = (False, list(tear_color) if tear_color is not None else None)
    return shell_mat_name, tear_name


def patch_glb_eye_occlusion(path, blend):
    """Publish the eyeshell materials as constant-output KHR_materials_unlit.

    The Blender 5.1 exporter omits alphaMode, baseColorFactor (when a Vertex
    Color node drives the base color), and the unlit extension, so all three
    are written back into the exported JSON chunk beside the #360 factor
    patch. `blend` maps material name -> (blend_bool, [r,g,b]|None). The shell
    keeps alphaMode BLEND (per-vertex COLOR_0 alpha); the tearline is opaque.
    Mechanical JSON re-serialization; BIN bytes verbatim.
    """
    with open(path, "rb") as f:
        data = bytearray(f.read())
    if data[:4] != b"glTF":
        raise RuntimeError(f"EYESHELL: not a GLB: {path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    json_end = 20 + json_len
    gltf = json.loads(data[20:json_end])
    patched = []
    for mat in gltf.get("materials", []):
        if mat.get("name") not in blend:
            continue
        do_blend, rgb = blend[mat["name"]]
        if do_blend:
            mat["alphaMode"] = "BLEND"
        if rgb is not None:
            mat.setdefault("pbrMetallicRoughness", {})["baseColorFactor"] = \
                [float(v) for v in rgb] + [1.0]
        mat.setdefault("extensions", {})["KHR_materials_unlit"] = {}
        patched.append(mat.get("name"))
    if sorted(patched) != sorted(blend):
        raise RuntimeError(
            f"EYESHELL: unlit patch matched {patched}, wanted {sorted(blend)} in {path}")
    if "KHR_materials_unlit" not in gltf.get("extensionsUsed", []):
        gltf.setdefault("extensionsUsed", []).append("KHR_materials_unlit")
    new_json = json.dumps(gltf, separators=(",", ":"))
    new_json += " " * ((4 - len(new_json) % 4) % 4)
    bin_chunk = data[json_end:]
    out = bytearray()
    out += b"glTF"
    out += struct.pack("<II", 2, 12 + 8 + len(new_json) + len(bin_chunk))
    out += struct.pack("<I", len(new_json)) + b"JSON"
    out += new_json.encode("utf-8")
    out += bin_chunk
    with open(path, "wb") as f:
        f.write(out)
    print(f"GLB_EYESHELL_UNLIT {path} materials {','.join(sorted(patched))}")


# st-vitskin: skin-shade GLB carrier. The tester and the learner build their
# loaders from the shared factory (xr-scene skin-shade-loader.ts), whose
# OPENCLINXR_skin_shade plugin resolves this material extension's
# textureInfo through parser.getDependency('texture', index) and installs
# applySkinShade with the texture as the curvature(R)+cavity(G) map.
SKIN_SHADE_EXTENSION_NAME = "OPENCLINXR_skin_shade"
SKIN_SHADE_SKIN_MATERIAL = "mpfb_skin_ob_patient_aisha_v1"
SKIN_SHADE_CURVATURE_SRC = (
    "/Volumes/files/openclinxr-assets/store/skin-maps/aisha-curvature-1024.png"
)
SKIN_SHADE_CURVATURE_SHA256 = (
    "803293a9bd9ede025590da827d62b081a55ce6c252ec16c17a1492fb6f35268a"
)
SKIN_SHADE_CAVITY_SRC = (
    "/Volumes/files/openclinxr-assets/store/skin-maps/aisha-cavity-1024.png"
)
SKIN_SHADE_CAVITY_SHA256 = (
    "140345e1001dce61c798565871e8381f534618c1833c7cfca10b8e1e5f580edf"
)
# R=curvature G=cavity B=body-mask, merged deterministically from the two store
# maps plus the GLB-derived mask (no metadata). Byte-exact PNG equality does NOT
# hold across Pillow builds (encoder bytes differ; pixels identical), so the guard
# below verifies decoded pixel content, not the digest. The digest of the
# produced bytes is printed for the provenance sidecar.
# Historical scratch value (specular-report.json inputs.combinedRG):
# 6aa0a0a859444f94545752cd1a0d13f0ce0cfbb11f8e4c41a764efcb29a96c2d
SKIN_SHADE_COMBINED_SHA256 = (
    "6aa0a0a859444f94545752cd1a0d13f0ce0cfbb11f8e4c41a764efcb29a96c2d"
)
# st-vitbody: re-pinned 0d7f18ff (was da9df88c from D4). st-vitpore r2
# regenerated the tile (periodic method) + repacked + updated the station
# manifest/provenance, but never updated this pin — the embedded bytes and
# the manifest output agree on 0d7f18ff, so the pin follows them.
SKIN_SHADE_DETAIL_NORMAL_SRC = (
    "/Volumes/files/openclinxr-assets/store/skin-detail/reference-face-tile-0d7f18ff.png"
)
SKIN_SHADE_DETAIL_NORMAL_SHA256 = (
    "0d7f18ff1c6d8129b1f919e9ee0832fcf15e2d7b2a77df803e67c449d99faa5d"
)
SKIN_SHADE_DETAIL_NORMAL_SCALE = (90, 90)
# Midpoint carrier for the D5 sweep; the orchestrator grades 0.25/0.5/1.0.
SKIN_SHADE_DETAIL_NORMAL_STRENGTH = 0.5
# st-vitbody2 r8: reuse the shipped face tile for the body path.  Hex-canvas
# FFT periods are 10.25 px (forearm) / 9.25 px (neck); the neck 0.35 mm lower
# bound limits the shared scale to 128, yielding 0.388852 / 0.350915 mm.
SKIN_SHADE_BODY_DETAIL_NORMAL_SRC = SKIN_SHADE_DETAIL_NORMAL_SRC
SKIN_SHADE_BODY_DETAIL_NORMAL_SHA256 = SKIN_SHADE_DETAIL_NORMAL_SHA256
SKIN_SHADE_BODY_DETAIL_NORMAL_SCALE = (128, 128)
# r3 PICK per G7 table (largest of {0.25, 0.5, 1.0} passing studio AND runtime):
# s025 runtime +0.053 / s050 runtime +0.051 miss the +0.05 bar by 0.003/0.001
# (strength-independent wash-rig grain), s100 passes both (+0.003/+0.042).
# Shipped body detail strength 1.0.
SKIN_SHADE_BODY_DETAIL_NORMAL_STRENGTH = 1.0
SKIN_SHADE_ACTORS_SRC = (
    REPO_ROOT / "tools/openclinxr/asset-pipeline/skin/maps/skin-shade-actors.json"
)


def _skin_shade_actor_table():
    """Load the tracked per-reference carrier inputs from the repo-relative table."""
    with open(SKIN_SHADE_ACTORS_SRC, encoding="utf-8") as _f:
        _rows = json.load(_f)
    if not isinstance(_rows, dict):
        raise RuntimeError(f"SKINSHADE: actor table is not an object: {SKIN_SHADE_ACTORS_SRC}")
    return _rows


def _skin_shade_actor_row(reference):
    _rows = _skin_shade_actor_table()
    if reference not in _rows:
        raise RuntimeError(f"SKINSHADE: no actor row for reference {reference!r}")
    _row = _rows[reference]
    _required = {
        "skinMaterialName", "bodyMeshName", "curvatureSrc", "curvatureSha256",
        "cavitySrc", "cavitySha256", "faceDetailNormalStrength",
        "bodyDetailNormalStrength",
    }
    _missing = sorted(_required - set(_row))
    if _missing:
        raise RuntimeError(f"SKINSHADE: actor row {reference!r} missing {_missing}")
    return _row
# B-mask: texels whose triangle is dominated by a non-head joint read 255
# (body tile), head-dominated texels read 0 (face tile). Rasterized from the
# GLB's own skin primitive at 1024^2, dilated 4 px across UV seams.
SKIN_SHADE_BODY_MASK_DILATE_PX = 4


# st-vitbody: joints whose dominated texels carry the BODY pore tile (B=255).
# The exact S1 texel-density body groups (E/pre-fix/texel-density.json): neck,
# chest/spine, arms, hands, thighs, shins. Every other joint — head, the MPFB
# facial bones (levator/risorius/oris/...), jaw — defaults to the face tile
# (B=0), which is the shipped face behavior. In particular the facial bones
# dominate cheek/nasolabial tris and must NOT read as body.
SKIN_SHADE_BODY_JOINTS = frozenset(
    [
        "neck01", "neck02", "neck03",
        "spine01", "spine02", "spine03", "spine04", "spine05",
        "breast.L", "breast.R",
        "upperarm01.L", "upperarm02.L", "upperarm01.R", "upperarm02.R",
        "shoulder01.L", "shoulder01.R", "clavicle.L", "clavicle.R",
        "lowerarm01.L", "lowerarm02.L", "lowerarm01.R", "lowerarm02.R",
        "wrist.L", "wrist.R",
        "upperleg01.L", "upperleg02.L", "upperleg01.R", "upperleg02.R",
        "pelvis.L", "pelvis.R",
        "lowerleg01.L", "lowerleg02.L", "lowerleg01.R", "lowerleg02.R",
        "foot.L", "foot.R",
    ]
)
# Prefix-matched like the S1 probe (finger01-1.L style names vary).
SKIN_SHADE_BODY_JOINT_PREFIXES = ("finger", "metacarpal")


def _skin_shade_body_mask(path, material_name, body_mesh_name):
    """Rasterize the B body-mask from the GLB's own skin primitive.

    Per triangle, the dominant joint (max weight-sum) decides: dominated by a
    SKIN_SHADE_BODY_JOINTS joint (or a SKIN_SHADE_BODY_JOINT_PREFIXES prefix)
    -> 255, everything else (head, facial bones, jaw) -> 0. Rasterized at
    1024^2 in the curvature/cavity UV space (px = uv*1024, the S1 probe
    convention), dilated SKIN_SHADE_BODY_MASK_DILATE_PX px across UV seams.
    Deterministic: no blur, no antialiasing. Returns a PIL L image.
    """
    import numpy as _np

    with open(path, "rb") as f:
        _data = f.read()
    if _data[:4] != b"glTF":
        raise RuntimeError(f"SKINSHADE: not a GLB: {path}")
    _jl = struct.unpack("<I", _data[12:16])[0]
    _gltf = json.loads(_data[20:20 + _jl])
    _blob = _data[20 + _jl + 8:]
    _mesh = [m for m in _gltf.get("meshes", []) if m.get("name") == body_mesh_name]
    if len(_mesh) != 1:
        raise RuntimeError(
            f"SKINSHADE: want exactly 1 body mesh {body_mesh_name}, found {len(_mesh)} in {path}"
        )
    _material_ids = {
        _i for _i, _m in enumerate(_gltf.get("materials", []))
        if _m.get("name") == material_name
    }
    _prims = [
        _p for _p in _mesh[0].get("primitives", [])
        if _p.get("material") in _material_ids
    ]
    if not _prims:
        raise RuntimeError(
            f"SKINSHADE: no skin primitive for {material_name} in {path}"
        )
    # A post-optimization material split may leave a small second primitive
    # (street actor: 159 vs 10,910 vertices). The largest skin primitive is
    # the anatomical body surface that carries the armature weights/UV mask.
    _prim = max(
        _prims,
        key=lambda _p: _gltf["accessors"][_p["attributes"]["POSITION"]]["count"],
    )

    def _read(_ai):
        # Accessor-based stride-aware read (same convention as the S1 probe:
        # prim attributes/indices are accessor indices; bufferViews may be
        # interleaved with byteStride).
        import struct as _struct

        _acc = _gltf["accessors"][_ai]
        _bv = _gltf["bufferViews"][_acc["bufferView"]]
        _base = _bv.get("byteOffset", 0) + _acc.get("byteOffset", 0)
        _n = _acc["count"]
        _fmt = {5121: "B", 5123: "H", 5125: "I", 5126: "f"}[_acc["componentType"]]
        _nc = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[_acc["type"]]
        _stride = _bv.get("byteStride", 0)
        if _stride == 0:
            _vals = _struct.unpack_from("<" + str(_n * _nc) + _fmt, _blob, _base)
            return _np.array(_vals).reshape(_n, _nc)
        _out = _np.empty((_n, _nc))
        for _i in range(_n):
            _out[_i] = _struct.unpack_from("<" + str(_nc) + _fmt, _blob, _base + _i * _stride)
        return _out

    _uv = _read(_prim["attributes"]["TEXCOORD_0"])[:, :2]
    _ji = _read(_prim["attributes"]["JOINTS_0"]).astype(int)
    _w = _read(_prim["attributes"]["WEIGHTS_0"])
    _idx = _read(_prim["indices"]).astype(int).reshape(-1, 3)
    _jnames = [_gltf["nodes"][k].get("name", "?") for k in _gltf["skins"][0]["joints"]]
    if "head" not in _jnames:
        raise RuntimeError("SKINSHADE: no head joint in skin — refusing mask")
    _body_ids = {_jnames.index(n) for n in SKIN_SHADE_BODY_JOINTS if n in _jnames}
    _body_ids |= {
        _i
        for _i, _n in enumerate(_jnames)
        if _n.startswith(SKIN_SHADE_BODY_JOINT_PREFIXES)
    }
    if not _body_ids:
        raise RuntimeError("SKINSHADE: no body joints in skin — refusing mask")
    _is_body = _np.array(
        [(_d in _body_ids) for _d in range(len(_jnames))], dtype=bool
    )
    _tdom = _np.empty(len(_idx), dtype=int)
    for _t in range(len(_idx)):
        _acc = _np.bincount(_ji[_idx[_t]].ravel(), weights=_w[_idx[_t]].ravel(), minlength=len(_jnames))
        _tdom[_t] = int(_np.argmax(_acc))
    import cv2 as _cv2

    _mask = _np.zeros((1024, 1024), dtype=_np.uint8)
    _body = [(_uv[t] * 1024).astype(_np.int32) for t in _idx[_is_body[_tdom]]]
    if _body:
        _cv2.fillPoly(_mask, _body, 255)
    _k = 2 * SKIN_SHADE_BODY_MASK_DILATE_PX + 1
    _mask = _cv2.dilate(_mask, _np.ones((_k, _k), _np.uint8))
    from PIL import Image as _PILImage2

    return _PILImage2.fromarray(_mask, mode="L")


def patch_glb_skin_shade(path, reference):
    """Embed an actor row's curvature/cavity/body-mask + detail normals.

    Reads the two store maps (sha-pinned) plus the GLB-derived B body-mask,
    merges R=curvature G=cavity B=body-mask deterministically, appends the PNG
    as a dedicated core image + texture, and stamps the material extension
    with curvatureTexture plus a detailNormalTexture (face tile, scale 90)
    and a bodyDetailNormalTexture that reuses the same texture index with an
    independent hex-compensated scale 128. The extension goes
    in extensionsUsed, NEVER extensionsRequired, so a stock loader still
    loads the bytes (hook absent). Mechanical JSON re-serialization; geometry
    and BIN bytes are copied verbatim. Refuses when the skin material is
    missing. An already-packed GLB is upgraded in place through this same
    producer stage: the previously appended skin-shade images (trailing
    bufferViews, asserted contiguous at the blob end with matching bytes)
    are stripped and the carrier is embedded fresh — the face bytes are
    verified identical, never regenerated.
    """
    import hashlib as _hashlib
    from PIL import Image as _PILImage

    _row = _skin_shade_actor_row(reference)
    material_name = _row["skinMaterialName"]
    _curvature_src = _row["curvatureSrc"]
    _curvature_sha256 = _row["curvatureSha256"]
    _cavity_src = _row["cavitySrc"]
    _cavity_sha256 = _row["cavitySha256"]

    for src, want in (
        (_curvature_src, _curvature_sha256),
        (_cavity_src, _cavity_sha256),
        (SKIN_SHADE_DETAIL_NORMAL_SRC, SKIN_SHADE_DETAIL_NORMAL_SHA256),
        (SKIN_SHADE_BODY_DETAIL_NORMAL_SRC, SKIN_SHADE_BODY_DETAIL_NORMAL_SHA256),
    ):
        if want == "PENDING_BAKE":
            raise RuntimeError(
                f"SKINSHADE: actor row {reference!r} input {src} is PENDING_BAKE — refusing"
            )
        with open(src, "rb") as f:
            got = _hashlib.sha256(f.read()).hexdigest()
        if got != want:
            raise RuntimeError(
                f"SKINSHADE: input {src} sha {got} != pinned {want} — refusing"
            )
    curv = _PILImage.open(_curvature_src).convert("L")
    cav = _PILImage.open(_cavity_src).convert("L")
    if curv.size != (1024, 1024) or cav.size != (1024, 1024):
        raise RuntimeError(
            f"SKINSHADE: map sizes {curv.size} {cav.size}, want 1024x1024 — refusing"
        )
    import io as _io

    buf = _io.BytesIO()
    _PILImage.merge(
        "RGB", (curv, cav, _skin_shade_body_mask(path, material_name, _row["bodyMeshName"]))
    ).save(buf, format="PNG")
    png_bytes = buf.getvalue()
    with open(SKIN_SHADE_DETAIL_NORMAL_SRC, "rb") as f:
        detail_png_bytes = f.read()
    detail_image = _PILImage.open(_io.BytesIO(detail_png_bytes))
    if detail_image.size != (256, 256) or detail_image.mode not in ("RGB", "RGBA"):
        raise RuntimeError(
            f"SKINSHADE: detail normal is {detail_image.size} {detail_image.mode}, want 256x256 RGB/RGBA"
        )
    body_png_bytes = detail_png_bytes
    body_image = _PILImage.open(_io.BytesIO(body_png_bytes))
    if body_image.size != (256, 256) or body_image.mode not in ("RGB", "RGBA"):
        raise RuntimeError(
            f"SKINSHADE: body detail normal is {body_image.size} {body_image.mode}, want 256x256 RGB/RGBA"
        )
    # Content guard (not a digest pin): the merged bytes must decode back to
    # the exact source pixels — R == curvature, G == cavity. PNG encoder
    # bytes drift across Pillow builds, so a digest pin would refuse a
    # correct rebake; pixel identity is what the shader samples.
    from PIL import ImageChops as _ImageChops

    _verify = _PILImage.open(_io.BytesIO(png_bytes))
    _vr, _vg, _vb = _verify.split()
    for _chan, _src, _name in ((_vr, curv, "R=curvature"), (_vg, cav, "G=cavity")):
        if _ImageChops.difference(_chan, _src).getbbox() is not None:
            raise RuntimeError(
                f"SKINSHADE: merged PNG {_name} pixels differ from the store map — refusing"
            )
    if _vb.getbbox() is None:
        raise RuntimeError("SKINSHADE: merged PNG B channel is empty — refusing (mask failed)")

    with open(path, "rb") as f:
        data = bytearray(f.read())
    if data[:4] != b"glTF":
        raise RuntimeError(f"SKINSHADE: not a GLB: {path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    json_end = 20 + json_len
    gltf = json.loads(data[20:json_end])
    targets = [m for m in gltf.get("materials", []) if m.get("name") == material_name]
    if len(targets) != 1:
        raise RuntimeError(
            f"SKINSHADE: want exactly 1 material {material_name}, found {len(targets)} in {path}"
        )
    mat = targets[0]
    existing = (mat.get("extensions") or {}).get(SKIN_SHADE_EXTENSION_NAME)
    blob = bytearray(data[json_end + 8:])
    while len(blob) % 4:
        blob.append(0)
    if existing is not None and "detailNormalTexture" in existing:
        # Upgrade in place: strip the previously appended skin-shade images
        # and re-embed fresh. The skin-shade images/textures/bufferViews must
        # be trailing (they were appended last); everything else keeps its
        # indices, so only the skin material's extension is touched. The
        # embedded face bytes must equal the pinned input (verified
        # identical, never regenerated).
        _strip_names = (
            f"{reference.removeprefix('ob_patient_')}-curv-cav-1024",
            "vitruvian-pore-detail-normal-256",
            "vitruvian-body-pore-detail-normal-256",
        )
        _n_img = len(gltf.get("images", []))
        _n_tex = len(gltf.get("textures", []))
        _n_bv = len(gltf.get("bufferViews", []))
        _strip_imgs = [i for i, im in enumerate(gltf["images"]) if im.get("name") in _strip_names]
        _n_strip_img = len(_strip_imgs)
        if _n_strip_img == 0 or _strip_imgs != list(range(_n_img - _n_strip_img, _n_img)):
            raise RuntimeError("SKINSHADE: skin-shade images are not the trailing images — refusing strip")
        _strip_texs = [t for t, tx in enumerate(gltf.get("textures", [])) if tx.get("source") in _strip_imgs]
        _n_strip_tex = len(_strip_texs)
        if _strip_texs != list(range(_n_tex - _n_strip_tex, _n_tex)):
            raise RuntimeError("SKINSHADE: skin-shade textures are not the trailing textures — refusing strip")
        _strip_bvs = sorted({gltf["images"][i]["bufferView"] for i in _strip_imgs})
        if _strip_bvs != list(range(_n_bv - _n_strip_img, _n_bv)):
            raise RuntimeError("SKINSHADE: skin-shade bufferViews are not the trailing views — refusing strip")
        for _i in _strip_imgs:
            _bv = gltf["bufferViews"][gltf["images"][_i]["bufferView"]]
            if _bv.get("buffer", 0) != 0:
                raise RuntimeError("SKINSHADE: skin-shade bufferView outside buffer 0 — refusing strip")
            _seg = bytes(blob[_bv.get("byteOffset", 0):_bv.get("byteOffset", 0) + _bv["byteLength"]])
            if gltf["images"][_i].get("name") == "vitruvian-pore-detail-normal-256" and _hashlib.sha256(_seg).hexdigest() != _hashlib.sha256(detail_png_bytes).hexdigest():
                raise RuntimeError("SKINSHADE: embedded face bytes differ from the pinned input — refusing strip")
        # No surviving texture index moves (stripped textures were trailing),
        # so only the skin material's extension is deleted; the rest of the
        # JSON is untouched. The blob truncates to the first stripped view.
        blob = blob[:gltf["bufferViews"][_strip_bvs[0]].get("byteOffset", 0)]
        gltf["images"] = gltf["images"][:_n_img - _n_strip_img]
        gltf["textures"] = gltf["textures"][:_n_tex - _n_strip_tex]
        gltf["bufferViews"] = gltf["bufferViews"][:_n_bv - _n_strip_img]
        mat.get("extensions", {}).pop(SKIN_SHADE_EXTENSION_NAME, None)
        existing = None
    if existing is None:
        img_off = len(blob)
        blob.extend(png_bytes)
        while len(blob) % 4:
            blob.append(0)
        gltf.setdefault("bufferViews", []).append(
            {"buffer": 0, "byteOffset": img_off, "byteLength": len(png_bytes)}
        )
        gltf.setdefault("images", []).append(
            {
                "bufferView": len(gltf["bufferViews"]) - 1,
                "mimeType": "image/png",
                "name": f"{reference.removeprefix('ob_patient_')}-curv-cav-1024",
            }
        )
        gltf.setdefault("textures", []).append({"source": len(gltf["images"]) - 1})
        existing = {"curvatureTexture": {"index": len(gltf["textures"]) - 1}}
        mat.setdefault("extensions", {})[SKIN_SHADE_EXTENSION_NAME] = existing
    detail_off = len(blob)
    blob.extend(detail_png_bytes)
    while len(blob) % 4:
        blob.append(0)
    gltf.setdefault("bufferViews", []).append(
        {"buffer": 0, "byteOffset": detail_off, "byteLength": len(detail_png_bytes)}
    )
    gltf.setdefault("images", []).append(
        {
            "bufferView": len(gltf["bufferViews"]) - 1,
            "mimeType": "image/png",
            "name": "vitruvian-pore-detail-normal-256",
        }
    )
    gltf.setdefault("textures", []).append({"source": len(gltf["images"]) - 1})
    detail_texture_index = len(gltf["textures"]) - 1
    existing["detailNormalTexture"] = {
        "index": detail_texture_index,
        "extensions": {
            "KHR_texture_transform": {
                "scale": list(SKIN_SHADE_DETAIL_NORMAL_SCALE)
            }
        },
    }
    existing["detailNormalStrength"] = _row["faceDetailNormalStrength"]
    existing["bodyDetailNormalTexture"] = {
        "index": detail_texture_index,
        "extensions": {
            "KHR_texture_transform": {
                "scale": list(SKIN_SHADE_BODY_DETAIL_NORMAL_SCALE)
            }
        },
    }
    existing["bodyDetailNormalStrength"] = _row["bodyDetailNormalStrength"]
    if SKIN_SHADE_EXTENSION_NAME not in gltf.get("extensionsUsed", []):
        gltf.setdefault("extensionsUsed", []).append(SKIN_SHADE_EXTENSION_NAME)
    if "KHR_texture_transform" not in gltf.get("extensionsUsed", []):
        gltf.setdefault("extensionsUsed", []).append("KHR_texture_transform")
    if SKIN_SHADE_EXTENSION_NAME in (gltf.get("extensionsRequired") or []):
        raise RuntimeError("SKINSHADE: extension must never be required")
    # the appended detail textures grow the BIN chunk; the declared buffer length must follow it
    gltf["buffers"][0]["byteLength"] = len(blob)
    new_json = json.dumps(gltf, separators=(",", ":"))
    new_json += " " * ((4 - len(new_json) % 4) % 4)
    out = bytearray()
    out += b"glTF"
    out += struct.pack("<II", 2, 12 + 8 + len(new_json) + 8 + len(blob))
    out += struct.pack("<I", len(new_json)) + b"JSON"
    out += new_json.encode("utf-8")
    out += struct.pack("<I", len(blob)) + b"BIN\x00"
    out += blob
    with open(path, "wb") as f:
        f.write(out)
    print(
        f"GLB_SKINSHADE {path} material {material_name} "
        f"detailTexture {detail_texture_index} detail {_hashlib.sha256(detail_png_bytes).hexdigest()} "
        f"scale {SKIN_SHADE_DETAIL_NORMAL_SCALE} strength {_row['faceDetailNormalStrength']} "
        f"bodyTexture {detail_texture_index} body {_hashlib.sha256(body_png_bytes).hexdigest()} "
        f"bodyScale {SKIN_SHADE_BODY_DETAIL_NORMAL_SCALE} bodyStrength {_row['bodyDetailNormalStrength']}"
    )


def _eyshell_transfer_lid_keys(path):
    """GLB-space lid bind for the shell/tearline (port of the landed
    lash_blink_follow.py A3 method — NOT a Blender shape-key transfer).

    A Blender-side transfer measured every delta as exactly 0.0 (refused as
    a vacuous slot), so the six EYESHELL_LID_KEYS are written post-export
    into the GLB bytes: per target vert, the delta of the nearest SAME-SIDE
    body vert with union |d| > 0.05 mm over the six keys (eye-band donors:
    |x| < 0.06, y within the shell's own y-span +- 10 mm, GLB meters —
    derived from the target mesh bytes, so tall and short faces share the
    code with no height constant). Side is measured from bytes
    (motion mass per bind-x side), never from target names. A vert whose
    nearest moving donor is beyond 2.0 mm keeps a zero delta (rigid on the
    head bind) and is counted, never invented. Refuses when the body lacks
    a key, when a side's moving pool is < 100, or when a target mesh already
    carries morph targets. Binds openclinxr_eye_occlusion_shell*,
    openclinxr_eye_tearline* and openclinxr_caruncle* if present. Prints
    SHELL_REBIND_RECORD (per-mesh per-key maxDeltaMm + closure travel %).
    """
    import re as _re

    with open(path, "rb") as f:
        raw = f.read()
    if raw[:4] != b"glTF":
        raise RuntimeError(f"EYESHELL: not a GLB: {path}")
    json_len = struct.unpack("<I", raw[12:16])[0]
    json_end = 20 + json_len
    g = json.loads(raw[20:json_end])
    blob = bytearray(raw[json_end + 8:])
    _CT = {5120: "i1", 5121: "u1", 5123: "u2", 5125: "u4", 5126: "f4"}
    _CTINV = {"i1": 5120, "u1": 5121, "u2": 5123, "u4": 5125, "f4": 5126}
    _NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
    _SZ = {"i1": 1, "u1": 1, "u2": 2, "u4": 4, "f4": 4}

    def acc(i):
        ac = g["accessors"][i]
        if "bufferView" not in ac:
            # Sparse morph deltas (body lid keys export sparse): scatter into
            # a dense zero array (lash_blink_follow.py rd port).
            sp = ac.get("sparse")
            if not sp:
                return np.zeros((ac["count"], _NC[ac["type"]]))
            ibv = g["bufferViews"][sp["indices"]["bufferView"]]
            ibase = ibv.get("byteOffset", 0) + sp["indices"].get("byteOffset", 0)
            idx = np.frombuffer(
                blob, dtype=np.dtype(_CT[sp["indices"]["componentType"]]),
                count=sp["count"], offset=ibase).astype(int)
            vbv = g["bufferViews"][sp["values"]["bufferView"]]
            vbase = vbv.get("byteOffset", 0) + sp["values"].get("byteOffset", 0)
            val = np.frombuffer(
                blob, dtype=np.dtype(_CT[ac["componentType"]]),
                count=sp["count"] * _NC[ac["type"]], offset=vbase).reshape(
                    -1, _NC[ac["type"]])
            out = np.zeros((ac["count"], _NC[ac["type"]]))
            out[idx] = val
            return out
        bv = g["bufferViews"][ac["bufferView"]]
        base = bv.get("byteOffset", 0) + ac.get("byteOffset", 0)
        n, nc = ac["count"], _NC[ac["type"]]
        dt = np.dtype(_CT[ac["componentType"]])
        sz = _SZ[_CT[ac["componentType"]]]
        st = bv.get("byteStride")
        if st and st != nc * sz:
            s = np.frombuffer(
                blob, dtype=np.uint8, count=n * st, offset=base).reshape(n, st)
            return np.stack(
                [s[:, k * sz:(k + 1) * sz].reshape(n, -1).view(dt).reshape(n)
                 for k in range(nc)], 1)
        return np.frombuffer(
            blob, dtype=dt, count=n * nc, offset=base).reshape(n, nc)

    def append(arr):
        arr = np.ascontiguousarray(arr, dtype=np.float32)
        while len(blob) % 4:
            blob.append(0)
        off = len(blob)
        blob.extend(arr.tobytes())
        g["bufferViews"].append(
            {"buffer": 0, "byteOffset": off, "byteLength": len(arr.tobytes())})
        g["accessors"].append(
            {"bufferView": len(g["bufferViews"]) - 1,
             "componentType": 5126, "count": len(arr), "type": "VEC3"})
        return len(g["accessors"]) - 1

    # Donor side map measured from body bytes (body prim target order swaps
    # left/right vs extras targetNames — lash-measured).
    remap = {}
    for mi, m in enumerate(g["meshes"]):
        if not _re.search(r"body", m["name"], _re.I):
            continue
        names = (m.get("extras", {}) or {}).get("targetNames", [])
        for pi, p in enumerate(m["primitives"]):
            tg = p.get("targets", [])
            if not tg:
                continue
            Bp = acc(p["attributes"]["POSITION"]).astype(float)
            for kind in ("closure", "slit", "opened-up"):
                cands = [i for i, nm in enumerate(names[:len(tg)])
                         if kind in nm and ("left" in nm or "right" in nm)]
                scored = []
                for i in cands:
                    D = acc(tg[i]["POSITION"]).astype(float)
                    n = np.linalg.norm(D, axis=1)
                    scored.append(
                        (i, n[Bp[:, 0] < 0].sum(), n[Bp[:, 0] >= 0].sum()))
                if not scored:
                    continue
                remap.setdefault((mi, pi), {})[
                    f"eye-left-{kind}"] = max(scored, key=lambda s: s[1])[0]
                remap[(mi, pi)][f"eye-right-{kind}"] = max(
                    scored, key=lambda s: s[2])[0]
    missing = [k for k in EYESHELL_LID_KEYS
               if not any(k in mp for mp in remap.values())]
    if missing:
        raise RuntimeError(
            f"EYESHELL: body GLB morphs miss lid keys {missing} — refusing")
    MOVE_EPS = 0.00005  # 0.05 mm donor moving mask (lash-measured razor edge)
    NN_CAP = 0.002  # 2.0 mm: beyond this a vert stays rigid, counted not faked
    # Donor y-band derived from the target meshes' own span (GLB meters):
    # the shell/tearline ride the eye, so the lids live within their y-span
    # +- lid travel (10 mm covers closure). No fixed height window.
    targets = [(i, m) for i, m in enumerate(g["meshes"]) if _re.search(
        r"openclinxr_eye_occlusion_shell|openclinxr_eye_tearline|openclinxr_caruncle",
        m["name"], _re.I)]
    if not targets:
        raise RuntimeError("EYESHELL: no shell/tearline/caruncle mesh — refusing")
    _ys = [acc(g["meshes"][mi]["primitives"][0]["attributes"]["POSITION"])[:, 1]
           for mi, _ in targets]
    _yall = np.concatenate(_ys).astype(float)
    DONOR_YLO, DONOR_YHI = float(_yall.min()) - 0.010, float(_yall.max()) + 0.010
    print(f"EYESHELL_DONOR_BAND ylo={DONOR_YLO:.4f} yhi={DONOR_YHI:.4f} "
          f"(shell span {float(_yall.min()):.4f}..{float(_yall.max()):.4f} +- 10mm)")
    donors = {}
    for side in ("L", "R"):
        Pside, Dall = [], []
        for (bmi, bpi), mp in remap.items():
            if len(mp) < 6:
                continue
            bp = g["meshes"][bmi]["primitives"][bpi]
            Bp = acc(bp["attributes"]["POSITION"]).astype(float)
            Dp = [acc(bp["targets"][mp[t]]["POSITION"]).astype(float)
                  for t in EYESHELL_LID_KEYS]
            eye = (np.abs(Bp[:, 0]) < 0.06) & (Bp[:, 1] > DONOR_YLO) & (Bp[:, 1] < DONOR_YHI)
            ssel = (Bp[:, 0] < 0) if side == "L" else (Bp[:, 0] >= 0)
            Pside.append(Bp[eye & ssel])
            Dall.append([d[eye & ssel] for d in Dp])
        Pside = np.concatenate(Pside) if Pside else np.zeros((0, 3))
        Dall = [np.concatenate([d[t] for d in Dall]) if Dall
                else np.zeros((0, 3)) for t in range(6)]
        move = np.zeros(len(Pside), bool)
        for D in Dall:
            move |= np.linalg.norm(D, axis=1) > MOVE_EPS
        if int(move.sum()) < 100:
            raise RuntimeError(
                f"EYESHELL: {side} moving donor pool too small "
                f"({int(move.sum())} < 100) — refusing")
        donors[side] = (Pside, Dall, move)

    record = {"shell": None, "tearline": None, "caruncle": {"present": False,
              "reason": "no licensable .mhclo; factory bake creates no caruncle mesh"}}
    for mi, m in targets:
        prim = m["primitives"][0]
        if prim.get("targets"):
            raise RuntimeError(
                f"EYESHELL: {m['name']} already carries morph targets — refusing")
        Sp = acc(prim["attributes"]["POSITION"]).astype(float)
        full = [np.zeros((len(Sp), 3)) for _ in EYESHELL_LID_KEYS]
        nn_max, rigid = 0.0, 0
        for side, sel in (("L", Sp[:, 0] < 0), ("R", Sp[:, 0] >= 0)):
            sidx = np.where(sel)[0]
            if not len(sidx):
                continue
            gi = [EYESHELL_LID_KEYS.index(t) for t in EYESHELL_LID_KEYS
                  if ("left" if side == "L" else "right") in t]
            Pside, Dall, mv = donors[side]
            Pm, Dm = Pside[mv], [Dall[t][mv] for t in gi]
            Sv = Sp[sidx]
            out = [np.zeros_like(Sv) for _ in gi]
            far = np.zeros(len(Sv), bool)
            for c0 in range(0, len(Sv), 256):
                C = Sv[c0:c0 + 256]
                d2 = ((C[:, None, :] - Pm[None, :, :]) ** 2).sum(2)
                bnn = d2.argmin(1)
                best = np.sqrt(d2.min(1))
                nn_max = max(nn_max, float(best.max()))
                ok = best <= NN_CAP
                far[c0:c0 + 256] = ~ok
                for j in range(len(gi)):
                    got = np.zeros_like(C)
                    got[ok] = Dm[j][bnn[ok]]
                    out[j][c0:c0 + 256] = got
            rigid += int(far.sum())
            for j, t in enumerate(gi):
                full[t][sidx] = out[j]
        prim["targets"] = []
        maxd = {}
        for t, name in enumerate(EYESHELL_LID_KEYS):
            maxd[name] = round(float(np.abs(full[t]).max() * 1000), 4)
            prim["targets"].append({"POSITION": append(full[t])})
        m["extras"] = {"targetNames": list(EYESHELL_LID_KEYS)}
        moved = np.linalg.norm(full[0], axis=1) > 0
        travel = None
        if moved.sum():
            dys = []
            for (bmi, bpi), mp in remap.items():
                if len(mp) < 6:
                    continue
                bp = g["meshes"][bmi]["primitives"][bpi]
                Bd = acc(bp["targets"][mp["eye-left-closure"]][
                    "POSITION"]).astype(float)
                dys.append(float(np.abs(Bd).max() * 1000))
            travel = round(
                float(np.abs(full[0][moved]).max() * 1000) / max(dys) * 100, 1
            ) if dys and max(dys) else 0.0
        row = {"mesh": m["name"], "lidKeyMaxDeltaMm": maxd,
               "nnMaxMm": round(nn_max * 1000, 3), "rigidVerts": rigid,
               "closureTravelPct": travel}
        if "occlusion_shell" in m["name"]:
            record["shell"] = row
        elif "tearline" in m["name"]:
            record["tearline"] = row
        else:
            record["caruncle"] = {"present": True,
                                  "reason": f"bound {m['name']} like shell/tearline",
                                  **row}
        print(f"EYESHELL_BOUND {m['name']} maxd={maxd} nnMaxMm={row['nnMaxMm']} "
              f"rigid={rigid} travelPct={travel}")
    g["buffers"][0]["byteLength"] = len(blob)
    new_json = json.dumps(g, separators=(",", ":")).encode()
    total = 12 + 8 + len(new_json) + 8 + len(blob)
    with open(path, "wb") as f:
        f.write(b"glTF" + struct.pack("<II", 2, total)
                + struct.pack("<I", len(new_json)) + b"JSON" + new_json
                + struct.pack("<I", len(blob)) + b"BIN\x00" + bytes(blob))
    EYESHELL_BIND_RECORD.update(record)
    print(f"SHELL_REBIND_RECORD {json.dumps(record)}")


EYEMESH_CORNEA_CTX = {}


def _eye_sclera_lid_ao(eyes_asset, human, strength, feather, uniform_probe,
                       ao_map_path, eye_png_path):
    """Bake seated-lid occlusion into the eye diffuse (sclera texels only).

    Method: numpy ray-cast per eye-vertex. A Blender BVHTree is built from
    the seated body meshes (every scene mesh except the eye itself and any
    occlusion shell / tearline); for each eye vertex outside the iris disks,
    K=64 deterministic fibonacci hemisphere rays are cast (origin on the
    globe surface, max distance 20 mm) and occlusion = fraction blocked.
    Per-vertex occlusion is rasterized into eye-texture UV space by
    barycentric interpolation inside each UV triangle, then multiplied into
    the eye diffuse for sclera texels only.

    Shadow source is geometry only: seated lid/body meshes. No photo value
    is read at bake time. The iris/pupil disks (same numerals as the
    eyeshell spare, with the bpy v-flip) keep factor exactly 1, so those
    texels are byte-identical to the source texture. The modified image is
    a per-subject copy saved beside the export; the source texture file is
    never written.
    """
    import hashlib as _hashlib

    from mathutils import Vector as _BV
    from mathutils.bvhtree import BVHTree as _BVHTree

    if not np.isfinite(strength) or strength < 0.0 or strength > 2.0:
        raise RuntimeError(f"SCLERA_LID_AO: strength must be finite in [0,2], got {strength!r}")
    if not np.isfinite(feather) or feather < 0.0 or feather > 3.0:
        raise RuntimeError(f"SCLERA_LID_AO: feather must be finite in [0,3], got {feather!r}")

    tex_node = None
    for _mat in eyes_asset.data.materials:
        if _mat is None or _mat.node_tree is None:
            continue
        for _node in _mat.node_tree.nodes:
            if _node.bl_idname == "ShaderNodeTexImage" and _node.image is not None:
                tex_node = _node
                break
        if tex_node is not None:
            break
    if tex_node is None:
        raise RuntimeError("SCLERA_LID_AO: no image texture on the eye material -- refusing")
    src_img = tex_node.image
    w, h = int(src_img.size[0]), int(src_img.size[1])
    if w <= 0 or h <= 0:
        raise RuntimeError("SCLERA_LID_AO: eye image has no pixels -- refusing")

    # Iris numerals: eye-parallax.ts file-UV (v=0 at image top), bpy loop UVs
    # use v=0 at image bottom, so the bake compares (u, 1-v). Same numerals
    # and flip as the eyeshell spare above.
    _IRIS_C = ((299.55 / 1024.0, 724.0 / 1024.0),
               (724.65 / 1024.0, 302.72 / 1024.0))
    _IRIS_R = 135.0 / 1024.0
    _LIMBUS_W = 30.0 / 1024.0

    dg = bpy.context.evaluated_depsgraph_get()
    _occ_verts = []
    _occ_polys = []
    _occ_names = []
    for _obj in bpy.context.scene.objects:
        if _obj.type != "MESH" or _obj is eyes_asset:
            continue
        _nm = _obj.name or ""
        if "occlusion_shell" in _nm or "tearline" in _nm:
            continue
        _eobj = _obj.evaluated_get(dg)
        try:
            _mesh = _eobj.to_mesh()
        except RuntimeError:
            continue
        if _mesh is None:
            continue
        _mesh.calc_loop_triangles()
        _MW = _eobj.matrix_world
        _base = len(_occ_verts)
        _occ_verts.extend([_MW @ _v.co for _v in _mesh.vertices])
        _ntri = 0
        for _tri in _mesh.loop_triangles:
            _occ_polys.append((_base + _tri.vertices[0],
                              _base + _tri.vertices[1],
                              _base + _tri.vertices[2]))
            _ntri += 1
        _eobj.to_mesh_clear()
        _occ_names.append(f"{_nm}:{_ntri}")
    if not _occ_polys:
        raise RuntimeError("SCLERA_LID_AO: no occluder triangles -- refusing")
    _tree = _BVHTree.FromPolygons(_occ_verts, _occ_polys)
    print(f"SCLERA_LID_AO_OCCLUDERS tris={len(_occ_polys)} "
          f"objects={json.dumps(_occ_names)}")

    _eeye = eyes_asset.evaluated_get(dg)
    _emesh = _eeye.to_mesh()
    _emesh.calc_loop_triangles()
    _EMW = _eeye.matrix_world
    _EMW3 = _EMW.to_3x3()
    _npos = len(_emesh.vertices)
    _epos = np.array([tuple(_EMW @ _v.co) for _v in _emesh.vertices], dtype=float)
    _enor = np.array([tuple((_EMW3 @ _v.normal).normalized())
                      for _v in _emesh.vertices], dtype=float)
    _uv_layer = _emesh.uv_layers.active
    if _uv_layer is None:
        raise RuntimeError("SCLERA_LID_AO: eye mesh has no UV layer -- refusing")
    _uv_sum = np.zeros((_npos, 2), dtype=float)
    _uv_cnt = np.zeros(_npos, dtype=float)
    for _poly in _emesh.polygons:
        for _li in _poly.loop_indices:
            _vi = _emesh.loops[_li].vertex_index
            _uv = _uv_layer.data[_li].uv
            _uv_sum[_vi, 0] += float(_uv[0])
            _uv_sum[_vi, 1] += float(_uv[1])
            _uv_cnt[_vi] += 1.0
    _uv_cnt[_uv_cnt == 0.0] = 1.0
    _vert_uv = _uv_sum / _uv_cnt[:, None]

    def _disc_min(_uv):
        _d0 = np.linalg.norm(_uv - np.asarray(_IRIS_C[0]), axis=-1)
        _d1 = np.linalg.norm(_uv - np.asarray(_IRIS_C[1]), axis=-1)
        return np.minimum(_d0, _d1)

    _flip = np.stack([_vert_uv[:, 0], 1.0 - _vert_uv[:, 1]], axis=1)
    _d_flip = _disc_min(_flip)
    _d_noflip = _disc_min(_vert_uv)
    _n_flip = int((_d_flip <= _IRIS_R).sum())
    _n_noflip = int((_d_noflip <= _IRIS_R).sum())
    print(f"SCLERA_LID_AO_UVCHECK flipped={_n_flip} unflipped={_n_noflip}")
    if _n_flip < 100 or _n_noflip > 40:
        raise RuntimeError(
            "SCLERA_LID_AO: UV-convention check failed "
            f"(flipped={_n_flip} unflipped={_n_noflip}) -- refusing")

    # Deterministic fibonacci hemisphere about +Z, mapped per-vert.
    _K = 64
    _ga = np.pi * (3.0 - np.sqrt(5.0))
    _dirs = np.zeros((_K, 3), dtype=float)
    for _k in range(_K):
        _z = 1.0 - (_k + 0.5) / _K
        _r = np.sqrt(max(0.0, 1.0 - _z * _z))
        _ph = _ga * _k
        _dirs[_k] = (_r * np.cos(_ph), _r * np.sin(_ph), _z)
    _EPS = 0.0005
    _MAXD = 0.02
    _is_sclera_vert = _d_flip > _IRIS_R
    _occ = np.zeros(_npos, dtype=float)
    _up = np.array([0.0, 0.0, 1.0])
    for _vi in np.nonzero(_is_sclera_vert)[0]:
        _n = _enor[_vi]
        _t = _up - _n * float(np.dot(_up, _n))
        if float(np.dot(_t, _t)) < 1e-8:
            _t = np.array([1.0, 0.0, 0.0])
        _t = _t / float(np.linalg.norm(_t))
        _b = np.cross(_n, _t)
        _hits = 0
        _org = _epos[_vi] + _n * _EPS
        for _kk in range(_K):
            _d = _t * _dirs[_kk, 0] + _b * _dirs[_kk, 1] + _n * _dirs[_kk, 2]
            _res = _tree.ray_cast(_BV(_org), _BV(_d), _MAXD)
            if _res[0] is not None:
                _hits += 1
        _occ[_vi] = _hits / _K
    _eeye.to_mesh_clear()
    print(f"SCLERA_LID_AO_RAYS verts={int(_is_sclera_vert.sum())}/{_npos} "
          f"k={_K} maxDmm={_MAXD * 1000.0:.1f}")

    # Rasterize per-vertex occlusion into texture pixels by UV triangles.
    # _vert_uv above came from the evaluated mesh; the loop below walks the
    # original mesh topology, which shares vertex indices.
    _ao = np.full((h, w), np.nan, dtype=float)
    _skipped_seam = 0
    _omesh = eyes_asset.data
    _tmp = _omesh.copy()
    _tmp.calc_loop_triangles()
    for _tri in _tmp.loop_triangles:
        _vidx = list(_tri.vertices)
        _uvs = np.array([_vert_uv[_vi] for _vi in _vidx])
        if float(_uvs[:, 0].max() - _uvs[:, 0].min()) > 0.5:
            _skipped_seam += 1
            continue
        _xs = _uvs[:, 0] * w
        _ys = _uvs[:, 1] * h
        _x0 = max(0, int(np.floor(_xs.min())))
        _x1 = min(w - 1, int(np.ceil(_xs.max())))
        _y0 = max(0, int(np.floor(_ys.min())))
        _y1 = min(h - 1, int(np.ceil(_ys.max())))
        if _x1 < _x0 or _y1 < _y0:
            continue
        _gx, _gy = np.meshgrid(np.arange(_x0, _x1 + 1), np.arange(_y0, _y1 + 1))
        _px = (_gx.ravel() + 0.5) / w - _uvs[0, 0]
        _py = (_gy.ravel() + 0.5) / h - _uvs[0, 1]
        _e1 = _uvs[1] - _uvs[0]
        _e2 = _uvs[2] - _uvs[0]
        _den = _e1[0] * _e2[1] - _e1[1] * _e2[0]
        if abs(_den) < 1e-12:
            continue
        _l1 = (_px * _e2[1] - _py * _e2[0]) / _den
        _l2 = (_e1[0] * _py - _e1[1] * _px) / _den
        _l0 = 1.0 - _l1 - _l2
        _inside = (_l0 >= -1e-9) & (_l1 >= -1e-9) & (_l2 >= -1e-9)
        if not _inside.any():
            continue
        _vals = (_l0 * _occ[_vidx[0]] + _l1 * _occ[_vidx[1]]
                 + _l2 * _occ[_vidx[2]])
        _rows = _gy.ravel()[_inside]
        _cols = _gx.ravel()[_inside]
        _old = _ao[_rows, _cols]
        _new = _vals[_inside]
        _fill = np.isnan(_old)
        _old[_fill] = _new[_fill]
        _old[~_fill] = 0.5 * (_old[~_fill] + _new[~_fill])
        _ao[_rows, _cols] = _old
    bpy.data.meshes.remove(_tmp)

    _yy, _xx = np.mgrid[0:h, 0:w]
    _u = (_xx + 0.5) / w
    _v_file = 1.0 - (_yy + 0.5) / h
    _dmin = np.minimum(
        np.sqrt((_u - _IRIS_C[0][0]) ** 2 + (_v_file - _IRIS_C[0][1]) ** 2),
        np.sqrt((_u - _IRIS_C[1][0]) ** 2 + (_v_file - _IRIS_C[1][1]) ** 2))
    _iris = _dmin <= _IRIS_R
    _smooth = _eyshell_smoothstep(_IRIS_R, _IRIS_R + _LIMBUS_W * float(feather),
                                  _dmin)
    _smooth = np.where(_dmin <= _IRIS_R, 0.0, _smooth)
    _occ_px = np.where(np.isnan(_ao), 0.0, _ao)
    if bool(uniform_probe):
        _mean = float(_occ_px[~_iris & ~np.isnan(_ao)].mean()) \
            if (~_iris).any() else 0.0
        _occ_px = np.full((h, w), _mean, dtype=float)
        print(f"SCLERA_LID_AO_UNIFORM meanOcc={_mean:.4f}")
    _factor = np.clip(1.0 - float(strength) * _occ_px * _smooth, 0.0, 1.0)
    _factor[_iris] = 1.0

    _old = np.array(src_img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    _new = _old.copy()
    for _c in range(3):
        _new[:, :, _c] = np.clip(_old[:, :, _c] * _factor, 0.0, 1.0)
    _iris_diff = int((np.abs(_new[:, :, :3] - _old[:, :, :3]).max(axis=-1)
                      [_iris] > 0.0).sum())
    if _iris_diff != 0:
        raise RuntimeError(
            f"SCLERA_LID_AO: iris texels changed ({_iris_diff}) -- refusing")
    _sclera_tex = int((~_iris).sum())
    _uncovered = int((~_iris & np.isnan(_ao)).sum())
    _changed = int((np.abs(_new[:, :, :3] - _old[:, :, :3]).max(axis=-1)
                    [~_iris] > 0.0).sum())

    _dst = src_img.copy()
    _dst.pixels[:] = _new.ravel()
    _dst.filepath_raw = str(eye_png_path)
    _dst.file_format = "PNG"
    _dst.save()
    tex_node.image = _dst

    _ao_img = bpy.data.images.new("sclera_lid_ao", width=w, height=h, alpha=False)
    _ao_px = np.zeros((h, w, 4), dtype=np.float32)
    _ao_px[:, :, 0] = _ao_px[:, :, 1] = _ao_px[:, :, 2] = \
        np.where(np.isnan(_ao), 0.0, _ao).astype(np.float32)
    _ao_px[:, :, 3] = 1.0
    _ao_img.pixels[:] = _ao_px.ravel()
    _ao_img.filepath_raw = str(ao_map_path)
    _ao_img.file_format = "PNG"
    _ao_img.save()

    def _sha(_p):
        _hh = _hashlib.sha256()
        with open(_p, "rb") as _f:
            _hh.update(_f.read())
        return _hh.hexdigest()

    print(f"SCLERA_LID_AO_BAKED strength={strength} feather={feather} "
          f"uniform={bool(uniform_probe)} scleraTexels={_sclera_tex} "
          f"uncoveredScleraTexels={_uncovered} changedScleraTexels={_changed} "
          f"irisDiff={_iris_diff} seamSkipped={_skipped_seam}")
    print(f"SCLERA_LID_AO_FILES eye={eye_png_path} ao={ao_map_path}")
    print(f"SCLERA_LID_AO_SHA eye={_sha(str(eye_png_path))} "
          f"ao={_sha(str(ao_map_path))}")


def _eyemesh_split_cornea_glb(path, subject_id):
    """Port of the S/eyetex split_cornea.py spike into the generator.

    The high-poly eye exports as ONE mesh (both eyes x both layers): an inner
    globe (iris/sclera UVs) plus an outer shell 3% larger whose UVs pinch to
    an alpha-0 texel BY DESIGN (brown.mhmat transparent True). Drawn opaque
    the shell renders white, so the split runs POST-EXPORT on the GLB bytes:
    per-eye via bind-x sign, per-vert UV classification in the swatch corner
    box (u>0.8, v>0.85) cross-checked by best-fit sphere radius (shell larger
    than globe), zero bridging faces, weights inherited, 0 weightless. The
    globe keeps the stock material slot; the cornea gets alphaMode BLEND,
    baseColor alpha 0.08, roughness 0.05. Returns (globe_name, cornea_name).
    """
    import collections as _collections

    with open(path, "rb") as f:
        raw = f.read()
    if raw[:4] != b"glTF":
        raise RuntimeError(f"EYEMESH: not a GLB: {path}")
    json_len = struct.unpack("<I", raw[12:16])[0]
    json_end = 20 + json_len
    g = json.loads(raw[20:json_end])
    blob = bytearray(raw[json_end + 8:])
    _CT = {5120: "i1", 5121: "u1", 5123: "u2", 5125: "u4", 5126: "f4"}
    _CTINV = {"i1": 5120, "u1": 5121, "u2": 5123, "u4": 5125, "f4": 5126}
    _NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
    _SZ = {"i1": 1, "u1": 1, "u2": 2, "u4": 4, "f4": 4}

    def acc(i):
        ac = g["accessors"][i]
        bv = g["bufferViews"][ac["bufferView"]]
        base = bv.get("byteOffset", 0) + ac.get("byteOffset", 0)
        n, nc = ac["count"], _NC[ac["type"]]
        dt = np.dtype(_CT[ac["componentType"]])
        sz = _SZ[_CT[ac["componentType"]]]
        st = bv.get("byteStride")
        if st and st != nc * sz:
            s = np.frombuffer(
                blob, dtype=np.uint8, count=n * st, offset=base).reshape(n, st)
            return np.stack(
                [s[:, k * sz:(k + 1) * sz].reshape(n, -1).view(dt).reshape(n)
                 for k in range(nc)], 1)
        return np.frombuffer(
            blob, dtype=dt, count=n * nc, offset=base).reshape(n, nc)

    mi = [i for i, m in enumerate(g["meshes"])
          if m["name"] == EYEMESH_CORNEA_CTX.get("eye_mesh")]
    if not mi:
        mi = [i for i, m in enumerate(g["meshes"]) if "high_poly" in m["name"]]
    assert len(mi) == 1, [g["meshes"][i]["name"] for i in mi]
    mi = mi[0]
    prims = g["meshes"][mi]["primitives"]
    assert len(prims) == 1
    prim = prims[0]
    P = acc(prim["attributes"]["POSITION"]).astype(float)
    UV = acc(prim["attributes"]["TEXCOORD_0"]).astype(float)
    IDX = acc(prim["indices"]).reshape(-1).astype(int)
    TRIS = IDX.reshape(-1, 3)
    ATTR = dict(prim["attributes"])
    report = {}
    side_of = np.where(P[:, 0] < 0.0, "L", "R")
    # Per-vert UV classification in GLB space (the exporter duplicated 12
    # verts vs OBJ space, fragmenting index-space connectivity, so the
    # obj-space probes do not transfer). Shell UVs sit in the swatch corner
    # box (u>0.8, v>0.85); globe UVs never exceed u 0.58 (spike-measured).
    is_shell = (UV[:, 0] > 0.8) & (UV[:, 1] > 0.85)
    globe_idx, shell_idx = [], []
    for side in ("L", "R"):
        vside = set(np.where(side_of == side)[0].tolist())
        gm = sorted(v for v in vside if not is_shell[v])
        sm = sorted(v for v in vside if is_shell[v])
        assert gm and sm, (side, len(gm), len(sm))
        for tag, members in (("globe", gm), ("shell", sm)):
            Q = P[members]
            A = np.c_[2 * Q, np.ones(len(Q))]
            b = (Q ** 2).sum(1)
            sol, _, _, _ = np.linalg.lstsq(A, b, rcond=None)
            r = float(np.sqrt(sol[3] + (sol[:3] ** 2).sum()))
            (globe_idx if tag == "globe" else shell_idx).extend(members)
            report.setdefault(side, {})[tag + "_n"] = len(members)
            report[side][tag + "_r"] = round(r, 4)
        assert report[side]["shell_r"] > report[side]["globe_r"], report[side]
    assert len(globe_idx) + len(shell_idx) == P.shape[0]
    SSET, GSET = set(shell_idx), set(globe_idx)
    nbridge = sum(1 for t in TRIS
                  if not (all(v in SSET for v in t) or all(v in GSET for v in t)))
    assert nbridge == 0, nbridge
    JN = None
    for n in g["nodes"]:
        if n.get("mesh") == mi and "skin" in n:
            JN = [g["nodes"][j].get("name")
                  for j in g["skins"][n["skin"]]["joints"]]
    J = acc(ATTR["JOINTS_0"]).astype(int)
    W = acc(ATTR["WEIGHTS_0"]).astype(float)
    Wm = np.where(J >= len(JN), 0, W)
    wl_tot = 0
    for tag, idx in (("globe", globe_idx), ("shell", shell_idx)):
        dom = _collections.Counter(
            JN[J[i][int(np.argmax(Wm[i]))]] for i in idx if Wm[i].sum() > 0)
        wl = sum(1 for i in idx if Wm[i].sum() == 0)
        wl_tot += wl
        print(tag, "n=%d weightless=%d" % (len(idx), wl),
              dict(dom.most_common(4)))
    assert wl_tot == 0, f"EYEMESH: {wl_tot} weightless eye verts after split"

    def build(idx_list):
        idx = np.array(sorted(idx_list), dtype=np.int64)
        rem = np.full(P.shape[0], -1, dtype=np.int64)
        rem[idx] = np.arange(len(idx))
        inset = set(idx.tolist())
        keep = np.array([all(v in inset for v in t) for t in TRIS])
        assert keep.sum() > 0
        tri = rem[TRIS[keep]].astype(np.uint32)
        new_attrs = {}
        accessors = g["accessors"]
        for name, ai in ATTR.items():
            src = acc(ai)
            arr = src[idx]
            ctype = _CT[accessors[ai]["componentType"]]
            comp = accessors[ai]["type"]
            off = len(blob)
            blob.extend(arr.astype(np.dtype(ctype)).tobytes())
            g["bufferViews"].append(
                {"buffer": 0, "byteOffset": off,
                 "byteLength": len(arr.tobytes())})
            accessors.append(
                {"bufferView": len(g["bufferViews"]) - 1,
                 "componentType": _CTINV[ctype], "count": len(arr),
                 "type": comp})
            new_attrs[name] = len(accessors) - 1
        off = len(blob)
        blob.extend(tri.tobytes())
        g["bufferViews"].append(
            {"buffer": 0, "byteOffset": off, "byteLength": len(tri.tobytes())})
        g["accessors"].append(
            {"bufferView": len(g["bufferViews"]) - 1, "componentType": 5125,
             "count": int(tri.size), "type": "SCALAR"})
        return new_attrs, len(g["accessors"]) - 1

    subj = f"mpfb_{subject_id}"
    g_attrs, g_idx = build(globe_idx)
    # Per-side cornea meshes: card names openclinxr_eye_cornea_high_poly_<side>.
    shell_by_side = {
        "left": [v for v in shell_idx if side_of[v] == "L"],
        "right": [v for v in shell_idx if side_of[v] == "R"],
    }
    assert shell_by_side["left"] and shell_by_side["right"], (
        len(shell_by_side["left"]), len(shell_by_side["right"]))
    globe_name = f"makeclothes_library_eyes_high_poly_globe_{subj}_mesh"
    shell_names = {
        side: f"openclinxr_eye_cornea_high_poly_{side}_{subj}_mesh"
        for side in ("left", "right")
    }
    g["meshes"].append({"name": globe_name, "primitives": [
        {"attributes": g_attrs, "indices": g_idx,
         "material": prim.get("material")}]})
    globe_mi = len(g["meshes"]) - 1
    cornea_mat = {"name": "openclinxr_eye_cornea_mat",
                  "pbrMetallicRoughness": {
                      "baseColorFactor": [0.9, 0.95, 1.0, 0.08],
                      "metallicFactor": 0.0, "roughnessFactor": 0.05},
                  "alphaMode": "BLEND"}
    g["materials"].append(cornea_mat)
    cornea_mi = len(g["materials"]) - 1
    shell_mis = {}
    for side in ("left", "right"):
        s_attrs, s_idx = build(shell_by_side[side])
        g["meshes"].append({"name": shell_names[side], "primitives": [
            {"attributes": s_attrs, "indices": s_idx,
             "material": cornea_mi}]})
        shell_mis[side] = len(g["meshes"]) - 1
    for n in g["nodes"]:
        if n.get("mesh") == mi:
            n["mesh"] = globe_mi
            for side in ("left", "right"):
                clone = {k: (list(v) if isinstance(v, list) else v)
                         for k, v in n.items()}
                clone["name"] = shell_names[side]
                clone["mesh"] = shell_mis[side]
                g["nodes"].append(clone)
            print("node", n.get("name"), "-> globe;",
                  ",".join(shell_names[s] for s in ("left", "right")))
            break
    g["buffers"][0]["byteLength"] = len(blob)
    new_json = json.dumps(g, separators=(",", ":")).encode()
    total = 12 + 8 + len(new_json) + 8 + len(blob)
    hdr = b"glTF" + struct.pack("<II", 2, total)
    with open(path, "wb") as f:
        f.write(hdr + struct.pack("<I", len(new_json)) + b"JSON" + new_json
                + struct.pack("<I", len(blob)) + b"BIN\x00" + bytes(blob))
    print(
        f"EYEMESH_CORNEA_SPLIT {json.dumps(report)} "
        f"globe={globe_name} shells={shell_names['left']},{shell_names['right']}")
    return globe_name, (shell_names["left"], shell_names["right"])


def _parse_obj_vertices(path):
    positions = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            t = line.strip()
            if t.startswith("v "):
                p = t.split()[1:4]
                positions.append((float(p[0]), float(p[1]), float(p[2])))
    return positions


def measure_reference(reference_id):
    """Measure the tracked Anny reference OBJ (stature, head-height fraction, spans).

    Stature is the y-span. The head-height fraction is the proportion of stature above
    the neck (narrowest torso band in [0.78, 0.92] H, widened-past-1.25x chin band) —
    the same landmarks anny-mpfb-landmark-compare.ts extracts (BAND_WINDOWS.neck).
    Chest/waist lateral spans use the contract's band fractions (0.68-0.76 / 0.55-0.62).
    """
    path = (
        REPO_ROOT / "apps/ui-xr/public/generated-humanoids" / f"{reference_id}.anny_base.obj"
    )
    if not path.is_file():
        raise RuntimeError(f"#328: tracked Anny reference missing: {path}")
    positions = _parse_obj_vertices(str(path))
    xs = [p[0] for p in positions]
    ys = [p[1] for p in positions]
    ymin, ymax = min(ys), max(ys)
    stature = ymax - ymin
    if stature <= 0:
        raise RuntimeError(f"#328: {reference_id} has no y-extent — invalid reference OBJ")

    def span(lo, hi):
        band = [x for x, y in zip(xs, ys) if lo <= (y - ymin) / stature <= hi]
        return 2 * max(abs(x) for x in band) if band else 0.0

    step = stature * 0.02
    band_h = stature * 0.04
    bands = []
    y = ymin + band_h
    while y < ymax - band_h / 2:
        frac = (y - ymin) / stature
        bx = [x for x, yy in zip(xs, ys) if y - band_h / 2 <= yy <= y + band_h / 2]
        if len(bx) >= 4:
            bands.append((frac, 2 * max(abs(x) for x in bx)))
        y += step
    neck_bands = [(f, w) for f, w in bands if 0.78 <= f <= 0.92]
    neck_w = min((w for _, w in neck_bands), default=0.0)
    neck_f = min((f for f, w in neck_bands if abs(w - neck_w) < 1e-9), default=0.85)
    chin_f = 1.0
    for f, w in bands:
        if f > neck_f and w > 1.25 * neck_w:
            chin_f = f
            break
    return {
        "referenceId": reference_id,
        "statureMeters": stature,
        "headHeightFraction": 1 - chin_f,
        "chestSpanMeters": span(0.68, 0.76),
        "waistSpanMeters": span(0.55, 0.62),
    }


def phenotype_race_mix(reference_id):
    """aisha-anny-w2: read authored african/asian/caucasian from the reference manifest.

    Returns (race_dict, source) or (None, "default"). Absent/incomplete/unreadable
    keeps the historic 0.33 default so every other actor bakes byte-stable.
    """
    if not reference_id:
        return None, "default"
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        return None, "default"
    try:
        m = json.loads(manifest.read_text(encoding="utf-8"))
        ph = (m.get("input_params") or {}).get("phenotype") or {}
        vals = {}
        for k in ("african", "asian", "caucasian"):
            v = ph.get(k)
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                return None, "default"
            if not math.isfinite(float(v)):
                return None, "default"
            vals[k] = float(v)
        return {"asian": vals["asian"], "caucasian": vals["caucasian"], "african": vals["african"]}, f"manifest:{reference_id}.anny_manifest.json"
    except Exception:
        return None, "default"


def pregnancy_weight_from_reference(reference_id):
    """aisha-anny-w2: read pregnancySolve.localChanges stomach-pregnant-incr weight."""
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        raise RuntimeError(f"pregnancy-from-reference: no anny manifest for {reference_id!r}")
    m = json.loads(manifest.read_text(encoding="utf-8"))
    try:
        w = m["pregnancySolve"]["localChanges"]["stomach-pregnant-incr"]
    except KeyError:
        raise RuntimeError(
            f"pregnancy-from-reference: {reference_id}.anny_manifest.json carries no "
            "pregnancySolve.localChanges['stomach-pregnant-incr']"
        )
    w = float(w)
    if not math.isfinite(w) or w <= 0:
        raise RuntimeError(f"pregnancy-from-reference: unusable weight {w!r}")
    return w, str(manifest)


# aisha-anny-w5 T1: MPFB age anchors through YEARS.
#
# Anny anchors newborn -1/3, baby 0 (1 y), child 1/3 (11 y), young 2/3
# (25 y), old 1 (90 y) (generate_mesh.py T1 comment + AGE_ANCHOR_YEARS).
# The MPFB/MakeHuman age macro is 0 = 1 y, 0.1875 = 11 y, 0.5 = 25 y,
# 1 = 90 y: upstream MakeHuman pins the adult anchors in years
# (makehuman apps/human.py MIN_AGE = 1.0, MID_AGE = 25.0, MAX_AGE = 90.0,
# _setAgeVals diagram baby = 1 y / child = 10 y / young = 25 y / old = 90 y
# at macro 0 / 0.1875 / 0.5 / 1, per the generate_mesh.py comment) and
# macro.json confirms the same baby -> child -> young -> old band order at
# the 0.1875 / 0.5 boundaries. The brief pins child at 11 y (Anny's
# shape_calibration anchor); Aisha at 34 y sits between young and old
# either way, so the 10-vs-11 nuance cannot move her solve.
MPFB_AGE_ANCHOR_YEARS = (1.0, 11.0, 25.0, 90.0)
MPFB_AGE_ANCHOR_MACROS = (0.0, 0.1875, 0.5, 1.0)


def mpfb_age_for_years(age_years):
    """Piecewise-linear years -> MPFB age macro through MPFB_AGE_ANCHOR_*."""
    y = float(age_years)
    if y <= MPFB_AGE_ANCHOR_YEARS[0]:
        return MPFB_AGE_ANCHOR_MACROS[0]
    for (y_lo, y_hi), (m_lo, m_hi) in zip(
        zip(MPFB_AGE_ANCHOR_YEARS, MPFB_AGE_ANCHOR_YEARS[1:]),
        zip(MPFB_AGE_ANCHOR_MACROS, MPFB_AGE_ANCHOR_MACROS[1:]),
    ):
        if y_lo <= y <= y_hi:
            return m_lo + (y - y_lo) / (y_hi - y_lo) * (m_hi - m_lo)
    return MPFB_AGE_ANCHOR_MACROS[-1]


# aisha-anny-w7 T2: MPFB cup-isolated breast-volume mapping.
# mpfb_breast_cup_isolation.py (committed beside this file) reproduces, with
# P's exact macros and belly fixed (height 0.5706, belly 1.0, firmness 0.55):
# V0=62769.319, Vc0=62965.018, Vs=63000.191 mL -> R(anny)=1.179728, inside
# 1.187+-0.01, so the identity mapping holds (MPFB cup = Anny cup, no bisect,
# firmness untouched). Control stays at c0. Bake report carries these as the
# breastSolveMpfb block; other actors never reach this code.
MPFB_BREAST_CITATION = (
    "Wunderle et al., Sci Rep 2020;10:5171, PMC7083828 "
    "(CGATE n=100: 413.1 mL wk12 -> 511.6 mL wk40)."
)
MPFB_BREAST_TARGET = 1.1873
MPFB_BREAST_C0 = 0.35
MPFB_BREAST_MPFB_SOLVED = 0.4151926942169666
MPFB_BREAST_ACHIEVED = 1.179728
MPFB_BREAST_REGIONAL = 1.179466
MPFB_BREAST_UB_CHANGE_PCT = -0.005768


def anny_solved_phenotype_transfer(reference_id, control=False):
    """aisha-anny-w5 T1: build MPFB macro overrides from the guide's SOLVED Anny phenotype.

    Called ONLY under --pregnancy-from-reference (every other actor keeps the
    derive_macro_dict defaults byte-stable). Anny and MPFB share MakeHuman
    macro data but the axes differ:
      - gender: Anny 1 = female (generate_mesh.py:1538 "#299" comment:
        "Anny's gender axis runs 0 = MALE, 1 = FEMALE"), MPFB 0 = female
        (macro.json gender low=female high=male over 0..1). Female maps to 0.0.
      - age: Anny anchors newborn -1/3 .. old 1 vs MPFB 0 = 1 y / 0.1875 =
        11 y / 0.5 = 25 y / 1 = 90 y, converted through years
        (mpfb_age_for_years above).
      - weight, muscle, proportions, cupsize, firmness, race share the same
        0..1 min..max semantics (macro.json: every one of these bands runs
        low->high monotonically over 0..1), so they transfer by identity.
    Height is NOT transferred: the existing stature solve owns it.
    Control (--pregnancy-control): belly weight 0 and cupsize at the guide's
    c0; every other transferred macro is identical to P.
    Returns (overrides, record). Refuses loudly on missing/unusable solve blocks.
    """
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        raise RuntimeError(f"phenotype-transfer: no anny manifest for {reference_id!r}")
    m = json.loads(manifest.read_text(encoding="utf-8"))
    input_params = m.get("input_params") or {}
    phenotype = input_params.get("phenotype") or {}
    try:
        age_years = float(input_params["age"])
    except (KeyError, TypeError, ValueError):
        raise RuntimeError(
            f"phenotype-transfer: {reference_id}.anny_manifest.json carries no "
            "usable input_params.age (years) for the MPFB age map"
        )
    try:
        weight_macro = float(m["weightSolve"]["weightMacro"])
    except (KeyError, TypeError, ValueError):
        raise RuntimeError(
            f"phenotype-transfer: {reference_id}.anny_manifest.json carries no "
            "usable weightSolve.weightMacro"
        )
    try:
        breast = m["breastSolve"]
        solved_cup = float(breast["solvedCupsize"])
        c0 = float(breast["c0"])
    except (KeyError, TypeError, ValueError):
        raise RuntimeError(
            f"phenotype-transfer: {reference_id}.anny_manifest.json carries no "
            "usable breastSolve.solvedCupsize/c0"
        )
    try:
        belly_w = float(m["pregnancySolve"]["localChanges"]["stomach-pregnant-incr"])
    except (KeyError, TypeError, ValueError):
        raise RuntimeError(
            f"phenotype-transfer: {reference_id}.anny_manifest.json carries no "
            "usable pregnancySolve.localChanges['stomach-pregnant-incr']"
        )
    try:
        anny_age_macro = float(m["ageSolve"]["ageMacro"])
    except (KeyError, TypeError, ValueError):
        anny_age_macro = None
    # Anny-side resolved defaults for this phenotype (generate_mesh.py
    # normalized_anny_phenotype:1557-1601 — unconditional firmness 0.55,
    # muscle 0.5 for a non-slender non-parent build, proportions 0.5 at
    # age >= 12). The manifest records no solve for these, so the record
    # says so plainly instead of inventing a solve.
    build = str(phenotype.get("build", "")).lower()
    if any(k in build for k in ("slender", "lean", "thin", "slim", "asthma", "frail")):
        anny_muscle = 0.32
    else:
        anny_muscle = 0.5
    anny_proportions = 0.42 if age_years < 12 else 0.5
    anny_firmness = 0.55
    mpfb_age = round(mpfb_age_for_years(age_years), 4)
    # aisha-anny-w7 T2: MPFB cup is the w7 solve (identity holds), not the Anny
    # cup by accident of naming. Same float today, independent wire going
    # forward. Control stays at the guide c0.
    cupsize = c0 if control else MPFB_BREAST_MPFB_SOLVED
    overrides = {
        "gender": 0.0,  # adult_female per _case_gender_macro_for_reference; Anny 1 = female
        "age": mpfb_age,
        "weight": weight_macro,
        "muscle": anny_muscle,
        "proportions": anny_proportions,
        "cupsize": cupsize,
        "firmness": anny_firmness,
    }
    _race, _race_source = phenotype_race_mix(reference_id)
    if _race is not None:
        overrides["race"] = _race
    record = {
        "manifest": str(manifest),
        "control": bool(control),
        "ageYears": age_years,
        "annyAgeMacro": anny_age_macro,
        "mpfbAge": mpfb_age,
        "mpfbAgeMap": "piecewise-linear years->macro through (1,0)/(11,0.1875)/(25,0.5)/(90,1)",
        "genderMap": "Anny 1=female (generate_mesh.py:1538) -> MPFB 0=female (macro.json gender low=female)",
        "weightAnnyMacro": weight_macro,
        "cupsizeSolved": solved_cup,
        "cupsizeC0": c0,
        "cupsizeMpfb": cupsize,
        "bellyAnnyWeight": belly_w,
        "bellyMpfbWeight": 0.0 if control else belly_w,
        "muscleMpfb": anny_muscle,
        "proportionsMpfb": anny_proportions,
        "firmnessMpfb": anny_firmness,
        "firmnessNote": "Anny normalized default (generate_mesh.py), not a solve",
        "race": overrides.get("race"),
        "raceSource": _LAST_RACE_SOURCE,
        "heightNote": "NOT transferred; solve_height_macro owns height against the reference stature",
    }
    return overrides, record


def derive_macro_dict(reference, reference_id=None):
    """Derive the macro dict from the measured reference (see the module docstring).

    The age value is a FUNCTION of the measured head-height fraction, and the height
    value is solved separately (solve_height_macro) against the measured stature —
    no macro value here is a hand-authored body-class literal.
    """
    macro = {
        "gender": 0.5,
        "age": 0.5,
        "muscle": 0.5,
        "weight": 0.5,
        "proportions": 0.5,
        "height": 0.5,
        "cupsize": 0.5,
        "firmness": 0.5,
        "race": {"asian": 0.33, "caucasian": 0.33, "african": 0.33},
    }
    head_frac = reference["headHeightFraction"]
    if head_frac >= 0.14:
        # Child band (MPFB age 0.0-0.1875 = baby..child): 0.10 toddler .. 0.30 older
        # child across measured head fractions 0.14 .. 0.22.
        macro["age"] = round(0.1 + (head_frac - 0.14) / 0.08 * 0.2, 4)
    else:
        macro["age"] = 0.6
    # cast-age-fix 2026-12-15: the case's authored years win over the head-fraction
    # band. The band pinned every adult at 0.6 (38 y) and, once the guides were
    # re-solved with the anchored Anny age map, read the 8 y peds_patient_child guide
    # (head fraction 0.16 -> 0.12) as an adult. Years go through the same MPFB map the
    # Aisha phenotype transfer uses (mpfb_age_for_years).
    _years = _reference_age_years(reference_id)
    if _years is not None:
        macro["age"] = round(mpfb_age_for_years(_years), 4)
    global _LAST_AGE_SOURCE
    _LAST_AGE_SOURCE = (
        f"years:{_years}" if _years is not None else f"headHeightFraction:{head_frac:.4f}"
    )
    # aisha-anny-w2 (a): authored race mix wins when the manifest carries it;
    # absent keeps the historic 0.33 default (every other actor byte-stable).
    _race, _race_source = phenotype_race_mix(reference_id)
    if _race is not None:
        macro["race"] = _race
    global _LAST_RACE_SOURCE
    _LAST_RACE_SOURCE = _race_source
    return macro


_LAST_RACE_SOURCE = "default"
_LAST_AGE_SOURCE = "default"
_HEIGHT_SOLVE_RECORD: dict = {}
_WEIGHT_SOLVE_RECORD: dict = {}  # CH2b: supplied-child volume weight solve (empty = not run)


def _reference_age_years(reference_id):
    """Authored input_params.age (years) from the reference manifest, else None."""
    if not reference_id:
        return None
    manifest = _anny_manifest_for(reference_id)
    if manifest is None:
        return None
    try:
        age = (json.loads(manifest.read_text(encoding="utf-8")).get("input_params") or {}).get("age")
    except Exception:
        return None
    if isinstance(age, bool) or not isinstance(age, (int, float)) or not math.isfinite(float(age)):
        return None
    return float(age)


def measure_glb_body(path):
    """Measure an exported GLB exactly like the planted contract: largest non-garment /
    non-hidden primitive, y-span stature, lateral spans at the chest/waist band fractions.

    Pure-python (struct) so the solve can measure its own probe exports inside Blender
    without shelling out to node or the gltf-transform package.
    """
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"glTF":
        raise RuntimeError(f"#328: not a GLB: {path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    gltf = json.loads(data[20 : 20 + json_len])
    bin_start = 20 + json_len + 8
    bviews = gltf["bufferViews"]
    accessors = gltf["accessors"]
    exclude = re.compile(r"hidden|makeclothes|garment|toigo|boot|shoe|scalp|hair", re.I)
    best = []
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mat_idx = prim.get("material")
            mat_name = ""
            if mat_idx is not None:
                mat_name = gltf.get("materials", [])[mat_idx].get("name", "")
            if exclude.search(mat_name):
                continue
            acc = accessors[prim["attributes"]["POSITION"]]
            if acc["componentType"] != 5126:
                continue
            bv = bviews[acc["bufferView"]]
            count = acc["count"]
            off = bin_start + bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
            stride = bv.get("byteStride", 12)
            pos = []
            for i in range(count):
                x, y, z = struct.unpack_from("<fff", data, off + i * stride)
                pos.append((x, y, z))
            if len(pos) > len(best):
                best = pos
    if not best:
        raise RuntimeError(f"#328: no body primitive found in {path}")
    ys = [p[1] for p in best]
    min_y, max_y = min(ys), max(ys)
    stature = max_y - min_y

    def span(lo, hi):
        band = [p[0] for p in best if lo <= (p[1] - min_y) / stature <= hi]
        return 2 * max(abs(x) for x in band) if band else 0.0

    return {
        "statureMeters": stature,
        "chestSpanMeters": span(0.68, 0.76),
        "waistSpanMeters": span(0.55, 0.62),
    }


def measure_glb_body_volume(path):
    """CH2b: closed, helper-free body volume in litres from a probe GLB.

    Signed tetrahedra sum over the body primitive(s) — every non-garment,
    non-hidden primitive's faces (the probe export is helper-stripped, so
    this is the whole closed body). Returns |volume| in litres (m³ × 1000).
    Pure-python like measure_glb_body; node transforms are identity on the
    probe export (the same assumption measure_glb_body already makes).
    """
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"glTF":
        raise RuntimeError(f"#328: not a GLB: {path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    gltf = json.loads(data[20 : 20 + json_len])
    bin_start = 20 + json_len + 8
    bviews = gltf["bufferViews"]
    accessors = gltf["accessors"]
    exclude = re.compile(r"hidden|makeclothes|garment|toigo|boot|shoe|scalp|hair", re.I)
    fmt_by_type = {5121: "B", 5123: "H", 5125: "I"}

    def values(acc_idx):
        acc = accessors[acc_idx]
        bv = bviews[acc["bufferView"]]
        off = bin_start + bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        if acc["componentType"] == 5126:
            count = acc["count"]
            stride = bv.get("byteStride", 12)
            return count, [struct.unpack_from("<fff", data, off + i * stride) for i in range(count)]
        fmt = fmt_by_type[acc["componentType"]]
        size = struct.calcsize("<" + fmt)
        stride = bv.get("byteStride", size)
        return acc["count"], [struct.unpack_from("<" + fmt, data, off + i * stride)[0] for i in range(acc["count"])]

    total = 0.0
    found = False
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mat_idx = prim.get("material")
            mat_name = gltf.get("materials", [])[mat_idx].get("name", "") if mat_idx is not None else ""
            if exclude.search(mat_name) or exclude.search(mesh.get("name", "")):
                continue
            if "indices" not in prim:
                continue
            _, pos = values(prim["attributes"]["POSITION"])
            _, idx = values(prim["indices"])
            for i in range(0, len(idx) - 2, 3):
                ax, ay, az = pos[idx[i]]
                bx, by, bz = pos[idx[i + 1]]
                cx, cy, cz = pos[idx[i + 2]]
                total += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6.0
            found = True
    if not found:
        raise RuntimeError(f"CH2b: no body primitive found in probe GLB {path}")
    return abs(total) * 1000.0


def _apply_child_weight_extension(human, fat_scale=0.0, ext_e=0.0):
    """CH2c heavy-child stages B/C on a freshly created human, before
    bake_targets: the stock fat/measure targets at one uniform scale
    (stage B), and linear extrapolation of the weight phenotype past
    maxweight (stage C) by scaling each $wg group's max$wg state-key
    coefficient by (1+2e) and setting its $av$wg coefficient to -2e*group
    total (the av->max segment slope, the same stock shapes extended the
    way pregnancy targets go above 1.0). No-ops at fat 0 / e 0, so every
    other bake is unchanged. Returns the applied record."""
    record = {"fatScale": float(fat_scale or 0.0), "extE": float(ext_e or 0.0)}
    if ext_e:
        blocks = human.data.shape_keys.key_blocks
        groups = {}
        for kb in blocks:
            if "$wg" in kb.name:
                key = tuple("*W*" if "$wg" in part else part for part in kb.name.split("-"))
                groups.setdefault(key, []).append(kb)
        touched = 0
        for members in groups.values():
            total = sum(float(kb.value) for kb in members)
            if total <= 0:
                continue
            for kb in members:
                if "max$wg" in kb.name:
                    kb.slider_max = max(kb.slider_max, float(kb.value) * (1 + 2 * ext_e))
                    kb.value = float(kb.value) * (1 + 2 * ext_e)
                    touched += 1
                elif "$av$wg" in kb.name:
                    kb.slider_min = min(kb.slider_min, -2 * ext_e * total)
                    kb.value = -2 * ext_e * total
                    touched += 1
        record["extKeysTouched"] = touched
    if fat_scale:
        from bl_ext.user_default.mpfb.services.targetservice import TargetService

        for _label, relpath in _child_fat_target_paths():
            stock = provider_cache_path(f"mpfb/extracted/data/targets/{relpath}")
            if not stock.is_file():
                raise RuntimeError(f"CH2c: stock fat target missing: {stock}")
            TargetService.load_target(human, str(stock), weight=float(fat_scale))
    if fat_scale or ext_e:
        bpy.context.view_layer.update()
    return record


def _child_fat_target_paths():
    """(label, provider-cache relpath) for the CH2c fat set — the single
    list lives in phenotype_macros (shared with the Anny guide)."""
    from phenotype_macros import CHILD_FAT_TARGETS

    return CHILD_FAT_TARGETS


def _bake_and_export_probe(macro, out_path, fat_scale=0.0, ext_e=0.0):
    """create_human + bake macros + strip helpers + export a probe GLB, and measure it.

    The probe deliberately skips rig/face/garment: the body's stature and band spans
    (what the contract reads) are unchanged by the post-strip additions, and the probe
    must be fast enough to run several times in the solve. fat_scale/ext_e
    (CH2c child stages) apply the identical extension the final bake carries.
    """
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()

    from bl_ext.user_default.mpfb.services.exportservice import ExportService
    from bl_ext.user_default.mpfb.services.humanservice import HumanService
    from bl_ext.user_default.mpfb.services.targetservice import TargetService

    human = HumanService.create_human(feet_on_ground=True, macro_detail_dict=macro)
    _apply_child_weight_extension(human, fat_scale, ext_e)
    TargetService.bake_targets(human)
    bpy.context.view_layer.update()
    ExportService.bake_modifiers_remove_helpers(
        human, bake_masks=False, bake_subdiv=False, remove_helpers=True, also_proxy=True
    )
    bpy.context.view_layer.update()
    bpy.ops.export_scene.gltf(filepath=str(out_path), export_format="GLB", export_animations=False)
    return measure_glb_body(str(out_path))


def solve_height_macro(base_macro, target_stature, tmp_dir, tol=0.005, fallback_tol=None, fat_scale=0.0, ext_e=0.0):
    """Solve the height macro so the baked+stripped EXPORTED body reaches the reference
    stature. Self-calibrating (probe -> measure -> interpolate); no fitted constants.

    tol is half the planted contract's PIPELINE_LENGTH_TOLERANCE_METERS (0.01 m):
    the solver converges inside the contract's own limit with margin instead of
    exactly at it (derived from the contract's stated limit, not from any actor's
    residual). Every returned height macro has been probed and measured within tol
    — a solver must never return a value it has not measured (the #576 refinement
    branch once returned an interpolated h_f unprobed, shipping a body 12.8 mm
    short of its declared height).
    fallback_tol (aisha-anny-w2, behind --pregnancy-from-reference only): when the
    height macro has a dead band (measured: reachable statures jump 1.6542 ->
    1.6763 m), accept the nearest PROBED reachable stature within fallback_tol
    instead of refusing. Default None keeps every other actor's refusal.
    """
    if target_stature <= 0:
        raise RuntimeError(f"#328: non-positive target stature {target_stature}")

    def probe(height):
        macro = dict(base_macro)
        macro["height"] = round(float(height), 4)
        out = pathlib.Path(tmp_dir) / f"probe_h{macro['height']:.4f}.glb"
        try:
            return _bake_and_export_probe(macro, out, fat_scale=fat_scale, ext_e=ext_e)["statureMeters"]
        finally:
            out.unlink(missing_ok=True)

    s_mid = probe(0.5)
    _probed = [(0.5, s_mid)]
    if abs(s_mid - target_stature) <= tol:
        _HEIGHT_SOLVE_RECORD.update(
            {"target": target_stature, "achieved": s_mid, "residual": abs(s_mid - target_stature), "fallback": False}
        )
        return 0.5
    if target_stature > s_mid:
        _s1 = probe(1.0)
        _probed.append((1.0, _s1))
        bracket = [(0.5, s_mid), (1.0, _s1)]
    else:
        _s0 = probe(0.0)
        _probed.append((0.0, _s0))
        bracket = [(0.0, _s0), (0.5, s_mid)]
    bracket.sort(key=lambda kv: kv[0])
    (h0, s0), (h1, s1) = bracket
    if not (min(s0, s1) <= target_stature <= max(s0, s1)):
        if fallback_tol is not None:
            _best = min(_probed, key=lambda kv: abs(kv[1] - target_stature))
            _res = abs(_best[1] - target_stature)
            if _res <= fallback_tol:
                print(
                    f"HEIGHT_SOLVE_FALLBACK target={target_stature:.4f} "
                    f"achieved={_best[1]:.4f} residual={_res:.4f} "
                    f"height={_best[0]:.4f} tol={fallback_tol:.4f} "
                    "(dead band: nearest reachable stature)"
                )
                _HEIGHT_SOLVE_RECORD.update(
                    {"target": target_stature, "achieved": _best[1], "residual": _res, "fallback": True}
                )
                return _best[0]
        raise RuntimeError(
            f"#328: target stature {target_stature:.3f} m outside the measured height-macro "
            f"range [{min(s0, s1):.3f}, {max(s0, s1):.3f}] m — the macro range is exhausted"
        )
    # Bounded refinement: each candidate is interpolated within the bracketing pair
    # that contains the target, PROBED, and only returned when measured within tol.
    # The new measured point is folded back into the bracket for the next step.
    points = bracket
    last_residual = None
    for step in range(1, 5):
        pair = None
        for i in range(len(points) - 1):
            a, b = points[i], points[i + 1]
            if min(a[1], b[1]) <= target_stature <= max(a[1], b[1]):
                pair = (a, b)
                break
        if pair is None:
            if fallback_tol is not None:
                _best = min(points, key=lambda kv: abs(kv[1] - target_stature))
                _res = abs(_best[1] - target_stature)
                if _res <= fallback_tol:
                    print(
                        f"HEIGHT_SOLVE_FALLBACK target={target_stature:.4f} "
                        f"achieved={_best[1]:.4f} residual={_res:.4f} "
                        f"height={_best[0]:.4f} tol={fallback_tol:.4f} "
                        "(dead band: nearest reachable stature)"
                    )
                    _HEIGHT_SOLVE_RECORD.update(
                        {"target": target_stature, "achieved": _best[1], "residual": _res, "fallback": True}
                    )
                    return _best[0]
            raise RuntimeError(
                f"#576: height-macro refinement lost the target bracket for "
                f"target {target_stature:.4f} m"
            )
        a, b = pair
        h_f = a[0] + (b[0] - a[0]) * (target_stature - a[1]) / (b[1] - a[1])
        h_f = min(max(h_f, 0.0), 1.0)
        s_f = probe(h_f)
        last_residual = abs(s_f - target_stature)
        if last_residual <= tol:
            _HEIGHT_SOLVE_RECORD.update(
                {"target": target_stature, "achieved": s_f, "residual": last_residual, "fallback": False}
            )
            return h_f
        points = sorted(points + [(h_f, s_f)], key=lambda kv: kv[0])
    if fallback_tol is not None:
        _best = min(points, key=lambda kv: abs(kv[1] - target_stature))
        _res = abs(_best[1] - target_stature)
        if _res <= fallback_tol:
            print(
                f"HEIGHT_SOLVE_FALLBACK target={target_stature:.4f} "
                f"achieved={_best[1]:.4f} residual={_res:.4f} "
                f"height={_best[0]:.4f} tol={fallback_tol:.4f} "
                "(dead band: nearest reachable stature)"
            )
            _HEIGHT_SOLVE_RECORD.update(
                {"target": target_stature, "achieved": _best[1], "residual": _res, "fallback": True}
            )
            return _best[0]
    raise RuntimeError(
        f"#576: height-macro refinement did not converge: residual "
        f"{last_residual:.4f} m after {step} steps (target {target_stature:.4f} m)"
    )


def _area_sample_points(tris: np.ndarray) -> np.ndarray:
    """7 points per triangle: 3 vertices + 3 edge midpoints + centroid.

    issue-341 round 7: a hidden body polygon that STRADDLES a garment edge has its
    centroid under the cloth while a corner pokes out past the edge. A centroid-only
    test is blind to that class — it produces the ragged per-polygon black sawtooth
    at every garment/skin seam (measured: the round-6 black-sliver left the seam
    holes hidden because their centroids were covered). Area-level sampling catches
    the straddlers: a polygon is un-hidden when ANY area sample is a hole.
    """
    v0, v1, v2 = tris[:, 0], tris[:, 1], tris[:, 2]
    verts = np.stack([v0, v1, v2], axis=1)
    mids = np.stack([(v0 + v1) * 0.5, (v1 + v2) * 0.5, (v2 + v0) * 0.5], axis=1)
    cent = tris.mean(axis=1, keepdims=True)
    return np.concatenate([verts, mids, cent], axis=1)  # (F, 7, 3)


def _outer_facing_front_tris(garment_verts, garment_faces) -> np.ndarray:
    """Garment triangles whose OUTER winding normal faces the stage front (-Y, the
    create_human forward axis — the glTF export maps this to +Z, the occlusion
    gate's viewer).

    issue-341 round 7: a discarded body polygon reveals a cloth surface only when
    that surface is OUTER-facing toward the viewer (it renders). An inner/back-facing
    surface is backface-culled at render and reads as the dark capture background.
    The round-6 black-sliver's behind test counted ANY cloth surface within reach
    — so the nurse's jaw stayed hidden because the collar's BACK panel is 13-19 cm
    behind it (measured), and the discarded jaw read as a black ragged mass. This
    subset is what the behind test must cast against: the front panel of a shirt,
    the outer side of a boot — surfaces that actually fill a discarded hole.
    Orientation is the same winding-proof _orient_outward (signed volume + the
    centroid-away tiebreak) the mask machinery already uses; _orient_outward
    returns the outward unit normals in face order.
    """
    oriented_normals = _orient_outward(garment_verts, garment_faces)
    tris = garment_verts[garment_faces]
    return tris[oriented_normals[:, 1] < 0.0]


def upper_hem_rim_max_z(garment) -> float:
    """Highest world-Z of the upper garment's bottom rim (hem TEETH, not AABB min).

    The LOWER GATE used `world_bounds(garment)["min"][2]` as `build_cover_shell`
    band_hi. That is the hem VALLEYS. Faces are selected by centroid, so triangles
    whose centroids sit between those valleys and the hem teeth are excluded and
    the cargo shell's top follows the inguinal bikini cut (street, measured
    2026-09-10: pants rim span 27.2 mm on the 3% instrument vs shirt hem 13.4 mm;
    hip skin shows). band_hi = this value includes those triangles.

    The rim is the same 3% bottom band `ringHighFrequency(..., "bottom")` uses on
    the exported GLB; stage frame is Z-up. Floor the window at 20 mm so a short
    shirt still captures the operator-measured 19.1 mm hem-tooth span.
    """
    mw = garment.matrix_world
    zs = [(mw @ v.co).z for v in garment.data.vertices]
    z_lo = min(zs)
    z_hi = max(zs)
    window = max((z_hi - z_lo) * 0.03, 0.020)
    rim = [z for z in zs if z <= z_lo + window]
    return max(rim) if rim else z_lo


def pin_upper_hem_ymin(garment, target_ymin: float, *, height_axis: int = 2) -> dict:
    """Tapered hem pin to a known-good ymin (street shirt column).

    `fit_upper_hem_to_waistband` derives the terminus from the pants waist. After
    raising the cover-shell band_hi that terminus sits ABOVE the fitted hem, so
    the function is a no-op and the shirt AABB min stays at the unpushed 1.0435 m
    (15 mm above the shipped 1.0283 m pin). This uses the same rim-band taper
    (`WAIST_RIM_FRACTION=0.12`) with the pin as terminus: vertices at the hem min
    take the full delta, the shift dies at the top of the band so the shirt body
    stays welded. Does not reshape the hem onto the pants (the forbidden treatment).
    """
    from garment_ops import WAIST_RIM_FRACTION  # noqa: E402

    gv = np.array([tuple(vc.co) for vc in garment.data.vertices], dtype=float)
    h = gv[:, height_axis]
    g_lo, g_hi = float(h.min()), float(h.max())
    delta = float(target_ymin) - g_lo
    if abs(delta) <= 1e-6:
        return {"enabled": True, "pushedVertexCount": 0, "deltaMeters": 0.0, "note": "already at pin"}
    band_hi = g_lo + (g_hi - g_lo) * WAIST_RIM_FRACTION
    sel = h <= band_hi
    if not sel.any():
        return {"enabled": True, "pushedVertexCount": 0, "note": "no hem rim band"}
    span = max(band_hi - g_lo, 1e-9)
    taper = np.clip((band_hi - h[sel]) / span, 0.0, 1.0)
    idx = np.where(sel)[0]
    moved = 0
    for k, t in enumerate(taper):
        push = delta * float(t)
        if abs(push) > 1e-6:
            garment.data.vertices[int(idx[k])].co[height_axis] = float(h[sel][k] + push)
            moved += 1
    bpy.context.view_layer.update()
    return {
        "enabled": True,
        "pushedVertexCount": moved,
        "deltaMeters": round(delta, 5),
        "targetYmin": target_ymin,
        "note": "hem band pinned to known-good ymin; shirt body above the band untouched",
    }


def regularize_rim(pants, env_window_deg, envelope="max", which="top", env_source="rim", row3_blend=0.5, row3_mode="blend"):
    """issue-373/374 — the cover shell's band-cut rims are zigzags, not garment edges.

    The LOWER GATE replaces the sparse library fit with the body-derived cover
    shell (`build_cover_shell`), whose TOP rim is the band cut through body
    triangles: the rim alternates between "tooth" vertices (one triangle's top, up
    to one triangle-height above the cut plane) and "valley" vertices (the next
    triangle's top, below it) at every angle. Measured 2026-08-13 on the shipped
    bytes: the waistband ring's high-frequency residual (7-neighbour circular
    moving average over the angular ordering) is 8.4-23x the SAME body's own shirt
    hem, and the rim spans 18-27 mm of pure alternation. The shirt hem — a fitted
    .mhclo garment ring — is smooth (0.47-2.01 mm), so the pipeline CAN produce a
    smooth ring; the shell rim is a band-cut artifact.

    The treatment (the issue's option (e) — "re-fit or re-tessellate so the ring
    follows"): snap every vertex in the rim's own triangles onto the angular
    ENVELOPE — the local extremum of the source heights within `env_window_deg`,
    interpolated per vertex — and half-blend the triangle ring below so the
    transition into the untouched shell is gradual. Triangle count, vertex count
    and the ring's legitimate contour are unchanged, so the contract's
    counterweights — no decimation, no remesh, no flattening, no hem roughening —
    cannot be satisfied by this edit either.

    issue-374 (2026-08-13): the LOWER rim is the same band cut at the other end.
    The #341 bisect_plane clip at the ankle landmark left the shipped cuffs as the
    ragged first row above the cut (graded "shredded into teeth" on the post-#373
    captures: HF p95 9.13/10.35 mm against the same shell's regularized waistband
    at 1.51/1.63 mm). The clip is KEPT — it is the straight horizontal hem the
    shoe junction needs — and the first row above it is regularized the same way:
    `which="bottom"` selects every boundary loop at the mesh's minimum z (both
    ankles) and snaps the row onto the local MAXIMUM envelope of the row's own
    tops (`env_source="zone"` — the waistband's `rim` source cannot be reused
    here because the cut rim is flat by construction). The sign was verified
    against the shipped bytes (2026-08-13, kevin pre-fix rim dump): the teeth
    (100.3-114.2 mm) carry the ankle's contour, the valleys (93.5-97.5 mm) are
    flat, so a minimum envelope collapses the row to a point. The row above
    (`row3`) blends toward the envelope with a per-actor fraction and the
    envelope window is per-actor too (both derived from each actor's measured
    foot-transition row structure — see the call site for the values and the
    derivation). The child's trousers stop above the ankle (band span ~2 mm) and
    is skipped by the band-span gate below.
    """
    mw = pants.matrix_world
    world = [mw @ v.co for v in pants.data.vertices]
    import bmesh as _rim_bmesh

    bm = _rim_bmesh.new()
    bm.from_mesh(pants.data)
    bm.edges.ensure_lookup_table()
    adj: dict[int, list[int]] = {}
    for e in bm.edges:
        if len(e.link_faces) == 1:
            a, b = e.verts[0].index, e.verts[1].index
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)
    # Walk every boundary loop; for `top` the RIM is the loop whose verts reach the
    # top of the mesh; for `bottom` every loop at the mesh's minimum z (both ankles).
    visited: set[int] = set()
    loops: list[list[int]] = []
    for start in adj:
        if start in visited:
            continue
        loop: list[int] = []
        cur, prev = start, -1
        while True:
            loop.append(cur)
            visited.add(cur)
            nxt = next((x for x in adj.get(cur, []) if x != prev), None)
            if nxt is None:
                break
            prev, cur = cur, nxt
            if cur == start:
                break
            if len(loop) > 20000:
                break
        loops.append(loop)
    if not loops:
        print(f"RIM_WARNING({which}) no boundary loop found — regularization skipped")
        return None
    if which == "top":
        rims = [max(loops, key=lambda l: max(world[i].z for i in l))]
    else:
        z_min = min(world[i].z for l in loops for i in l)
        # issue-374: the ankle rim is the #341 bisect_plane CUT edge — the vertices
        # at the mesh's minimum z. The surviving shell-boundary zigzag parts above
        # the cut are NOT the rim: their triangles reach the second row, so feeding
        # them into the zone would pollute the envelope with the row above the hem.
        rims = [
            [i for i in l if world[i].z < z_min + 0.003]
            for l in loops
            if any(world[i].z < z_min + 0.003 for i in l)
        ]
        rims = [l for l in rims if l]
    if not rims:
        print(f"RIM_WARNING({which}) no rim loops found — regularization skipped")
        return None
    rim = [i for l in rims for i in l]
    rim_z = [world[i].z for i in rim]
    rim_span = max(rim_z) - min(rim_z)

    # Zone: every vertex of every polygon that contains a rim vertex (the rim's own
    # triangle ring — the teeth AND the valleys of the zigzag).
    polygons = [set(p.vertices) for p in pants.data.polygons]
    vert_faces: dict[int, list[int]] = {}
    for fi, vs in enumerate(polygons):
        for v in vs:
            vert_faces.setdefault(v, []).append(fi)
    zone: set[int] = set()
    for r in rim:
        for fi in vert_faces.get(r, []):
            zone.update(polygons[fi])
    zone_span = max(world[i].z for i in zone) - min(world[i].z for i in zone)
    if which == "bottom":
        # issue-374: skip actors whose cuff BAND is already smooth. The child's
        # trousers stop above the ankle — its first-row tops sit ABOVE the band
        # cutoff, so the measured band (bottom 3% of the mesh) is the flat cut ring
        # alone (span ~2 mm, HF p95 0.40 mm) and is not the defect; its first-row
        # triangles are nevertheless ~31 mm tall, so a row-span gate would not
        # separate it. The band span (the same quantity the contract floors) does:
        # the adults' bands span 23-25 mm, the child's 2 mm.
        z_lo = min(world[i].z for i in range(len(world)))
        z_hi = max(world[i].z for i in range(len(world)))
        band_cut = z_lo + (z_hi - z_lo) * 0.03
        band_span = max(world[i].z for i in zone if world[i].z < band_cut) - z_lo
        if band_span < 0.008:
            print(f"RIM(bottom,{envelope}) SKIPPED — band span {band_span * 1000:.1f}mm < 8mm (already smooth)")
            return band_span

    cx = sum(w.x for w in world) / len(world)
    cy = sum(w.y for w in world) / len(world)
    ang = lambda i: math.atan2(world[i].y - cy, world[i].x - cx)  # noqa: E731
    if env_source == "zone":
        env_src = sorted(zone, key=ang)
    else:
        env_src = sorted(rim, key=ang)
    src_angles = [ang(i) for i in env_src]
    w_rad = math.radians(env_window_deg)

    # Envelope: per source vertex, the local extremum of source heights within the window.
    env: list[float] = []
    for i in env_src:
        ai = ang(i)
        if envelope == "max":
            ex = -float("inf")
        else:
            ex = float("inf")
        for j, aj in enumerate(src_angles):
            d = abs(aj - ai)
            if d > math.pi:
                d = 2 * math.pi - d
            if d < w_rad:
                if envelope == "max":
                    ex = max(ex, world[env_src[j]].z)
                else:
                    ex = min(ex, world[env_src[j]].z)
        env.append(ex)

    def env_at(th):
        lo = hi = None
        for k, ak in enumerate(src_angles):
            d = ak - th
            if d > math.pi:
                d -= 2 * math.pi
            if d < -math.pi:
                d += 2 * math.pi
            if d <= 0 and (lo is None or d > lo[1]):
                lo = (k, d)
            if d >= 0 and (hi is None or d < hi[1]):
                hi = (k, d)
        if lo is None:
            lo = hi
        if hi is None:
            hi = lo
        if lo[0] == hi[0]:
            return env[lo[0]]
        w = 0.5 if lo[1] == hi[1] else -lo[1] / (hi[1] - lo[1])
        return env[lo[0]] + (env[hi[0]] - env[lo[0]]) * w

    for i in zone:
        world[i].z = env_at(ang(i))
    row3: set[int] = set()
    for z in zone:
        for fi in vert_faces.get(z, []):
            row3.update(polygons[fi])
    for v in row3:
        if v in zone:
            continue
        if row3_mode == "rigid":
            # issue-374: move the ring above the first row by the SAME vertical
            # delta as the first row's top ring at the same angle, so the riser
            # faces between them keep their original dihedral. The #371 coplanar
            # counterweight enumerates those joins; a blend (which moves the ring
            # by a different amount) turns them sharp and drops the count below
            # the 95% floor — the waistband treatment already used most of the
            # allowance (post-#373: 1127/1128 against floors 1122/1127).
            av = ang(v)
            top_pre = None
            for z in zone:
                if abs(ang(z) - av) < 0.06:
                    if top_pre is None or world_pre[z] > top_pre:
                        top_pre = world_pre[z]
            if top_pre is not None:
                world[v].z = world[v].z + (env_at(av) - top_pre)
        else:
            world[v].z = world[v].z + (env_at(ang(v)) - world[v].z) * row3_blend

    inv = mw.inverted()
    for i, w in enumerate(world):
        pants.data.vertices[i].co = inv @ w
    bpy.context.view_layer.update()
    print(
        f"RIM({which},{envelope}) rim {len(rim)} verts, span {rim_span * 1000:.1f}mm, "
        f"zone {len(zone)} snapped (span {zone_span * 1000:.1f}mm), "
        f"row3 {len(row3) - len(zone)} blended {row3_blend}, "
        f"envWindow {env_window_deg} deg, src {env_source}, loops {len(loops)}, rims {len(rims)}"
    )
    return zone_span


def dip_waistband_back(pants, env_window_deg, rim_band_m=0.008):
    """issue-341 round 19 — the shell top ring's BACK arc must not sit in the visible rim band.

    Measured 2026-08-14 on the shipped bytes (round-19 pre-fix): aisha's cargo-pants top ring
    ends in a straight horizontal line with square corners at both hips — a box-topped tube.
    The ring's BACK arc (vertices behind the ring's own mean depth and inside its mean radius)
    reaches the ring's own maximum height, so it is part of the visible rim (pants vertices
    within 8 mm of the primitive's top Y), and those back vertices sit at radius 64-90 mm from
    the body axis — the rim's 3.0x radius ratio against kevin's known-good 1.24x. kevin's ring
    back dips 22-29 mm below his ring max, so his rim is a smooth front+side arc (the ellipse
    around the torso the brief names as the shape an ellipse actually has).

    The treatment, both halves derived from the ring's OWN geometry (no fitted constant):
    (1) snap the whole rim zone onto the angular max envelope exactly as #373 does — the
        front/sides keep their teeth contour, kevin's known-good look; then
    (2) pull the BACK arc's ring (and its triangle ring) DOWN to the back arc's OWN
        minimum height — the back's teeth to its valleys, so the waistband dips at the
        back the way kevin's known-good ring does. The ring's max..min spread — the
        quantity the waistband-smooth counterweight floors — is unchanged by
        construction, and the back leaves the rim band (rim_band_m, the brief's own rim
        tolerance) so the rim becomes the smooth front+side arc and the flat box top is
        gone. Triangle count and vertex count are unchanged (the #373 counterweights
        cannot be satisfied by this edit).

    Returns False when the ring's back is NOT within rim_band_m of the ring max (kevin's
    case) — the caller then runs the plain #373 max-envelope so the ring still gets its
    regularization. Returns True when the dip was applied.
    """
    mw = pants.matrix_world
    world = [mw @ v.co for v in pants.data.vertices]
    import bmesh as _dip_bmesh

    bm = _dip_bmesh.new()
    bm.from_mesh(pants.data)
    bm.edges.ensure_lookup_table()
    adj: dict[int, list[int]] = {}
    for e in bm.edges:
        if len(e.link_faces) == 1:
            a, b = e.verts[0].index, e.verts[1].index
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)
    visited: set[int] = set()
    loops: list[list[int]] = []
    for start in adj:
        if start in visited:
            continue
        loop: list[int] = []
        cur, prev = start, -1
        while True:
            loop.append(cur)
            visited.add(cur)
            nxt = next((x for x in adj.get(cur, []) if x != prev), None)
            if nxt is None:
                break
            prev, cur = cur, nxt
            if cur == start:
                break
            if len(loop) > 20000:
                break
        loops.append(loop)
    if not loops:
        print("WAISTBAND_DIP WARNING: no boundary loop found — dip skipped")
        return False
    rim = max(loops, key=lambda l: max(world[i].z for i in l))

    cx = sum(w.x for w in world) / len(world)
    cy = sum(w.y for w in world) / len(world)
    rim_max = max(world[i].z for i in rim)
    rim_min = min(world[i].z for i in rim)
    mean_depth = sum(world[i].y for i in rim) / len(rim)
    mean_radius = sum(math.hypot(world[i].x - cx, world[i].y - cy) for i in rim) / len(rim)
    # The stage front axis is -Y (the round-9/17 render-truth convention: front faces'
    # normals point -Y, and the glTF exporter flips the depth so the shipped GLB's +Z is
    # this frame's -Y). The BACK arc is therefore the ring vertices on the POSITIVE depth
    # side inside the ring's mean radius (the central back; the far back-sides at radius
    # beyond the mean are the legitimate ellipse and are left alone).
    back = [
        i
        for i in rim
        if world[i].y > mean_depth
        and math.hypot(world[i].x - cx, world[i].y - cy) < mean_radius
    ]
    _depth_vals = [world[i].y for i in rim]
    print(
        f"WAISTBAND_DIP ring {len(rim)} verts depth[{min(_depth_vals):.3f},{max(_depth_vals):.3f}] "
        f"meanDepth {mean_depth:.3f} meanRadius {mean_radius * 1000:.0f}mm "
        f"candidateBack {len(back)}"
    )
    if not back:
        print("WAISTBAND_DIP skipped — no central-back arc found")
        return False
    # The box is the back arc's TEETH reaching the ring's max (its valleys are always
    # below the rim band). Measure the gap with the back arc's max, not its min.
    back_gap = rim_max - max(world[i].z for i in back)
    if back_gap > rim_band_m:
        print(
            f"WAISTBAND_DIP skipped — back arc {back_gap * 1000:.1f}mm below ring max "
            f"(<= {rim_band_m * 1000:.0f}mm rim band means it is NOT in the visible rim)"
        )
        return False

    ang = lambda i: math.atan2(world[i].y - cy, world[i].x - cx)  # noqa: E731
    env_src = sorted(rim, key=ang)
    src_angles = [ang(i) for i in env_src]
    w_rad = math.radians(env_window_deg)
    env: list[float] = []
    for i in env_src:
        ai = ang(i)
        ex = -float("inf")
        for j, aj in enumerate(src_angles):
            d = abs(aj - ai)
            if d > math.pi:
                d = 2 * math.pi - d
            if d < w_rad:
                ex = max(ex, world[env_src[j]].z)
        env.append(ex)

    def env_at(th):
        lo = hi = None
        for k, ak in enumerate(src_angles):
            d = ak - th
            if d > math.pi:
                d -= 2 * math.pi
            if d < -math.pi:
                d += 2 * math.pi
            if d <= 0 and (lo is None or d > lo[1]):
                lo = (k, d)
            if d >= 0 and (hi is None or d < hi[1]):
                hi = (k, d)
        if lo is None:
            lo = hi
        if hi is None:
            hi = lo
        if lo[0] == hi[0]:
            return env[lo[0]]
        wgt = 0.5 if lo[1] == hi[1] else -lo[1] / (hi[1] - lo[1])
        return env[lo[0]] + (env[hi[0]] - env[lo[0]]) * wgt

    # (1) the #373 max-envelope over the rim's own triangle ring (the front/sides keep
    # their teeth contour — kevin's known-good look; the zone is the rim's triangles).
    polygons = [set(p.vertices) for p in pants.data.polygons]
    vert_faces: dict[int, list[int]] = {}
    for fi, vs in enumerate(polygons):
        for v in vs:
            vert_faces.setdefault(v, []).append(fi)
    zone: set[int] = set()
    for r in rim:
        for fi in vert_faces.get(r, []):
            zone.update(polygons[fi])
    # The back's OWN low contour, captured BEFORE the envelope raises the valleys.
    back_min_z = min(world[i].z for i in back)
    for i in zone:
        world[i].z = env_at(ang(i))
    _dbg_center = math.atan2(
        sum(math.sin(ang(i)) for i in back), sum(math.cos(ang(i)) for i in back)
    )
    _dbg = min(rim, key=lambda k: abs(ang(k) - (-0.98)))
    print(
        f"WAISTBAND_DIP dbg rimVtx z {world[_dbg].z:.4f} ang {math.degrees(ang(_dbg)):.1f} "
        f"inZone {_dbg in zone} inRim {_dbg in set(rim)} "
        f"backCenter {math.degrees(_dbg_center):.1f} cy {cy:.4f}"
    )

    # (2) pull the BACK half's ring down to the back's own minimum with a cosine
    # falloff measured from the back arc's centre: the central back dips fully (the
    # back's teeth to its valleys — the waistband dips at the back like kevin's
    # known-good ring, and the ring's max..min spread, the quantity the
    # waistband-smooth counterweight floors, is preserved by construction), the pull
    # fades smoothly to zero at the sides (cosine over the back half, so a hard step
    # between the dipped back and the kept ellipse — the high-frequency jump the
    # ankle-cuff counterweight measures — cannot form), and the front half is never
    # touched. The triangle ring below follows with the same falloff. Vertices are
    # never raised.
    back_center = math.atan2(
        sum(math.sin(ang(i)) for i in back), sum(math.cos(ang(i)) for i in back)
    )

    def _falloff(th):
        d = abs((th - back_center + math.pi) % (2 * math.pi) - math.pi)
        if d >= math.pi / 2:
            return 0.0
        return math.cos(d)

    back_set = set(back)
    for i in rim:
        f = _falloff(ang(i))
        if f > 0:
            world[i].z = min(world[i].z, back_min_z + (world[i].z - back_min_z) * (1.0 - f))
    for z in back_set:
        for fi in vert_faces.get(z, []):
            for v in polygons[fi]:
                if v in rim:
                    continue
                f = _falloff(ang(v))
                if f > 0:
                    world[v].z = min(world[v].z, back_min_z + (world[v].z - back_min_z) * (1.0 - f))

    inv = mw.inverted()
    for i, w in enumerate(world):
        pants.data.vertices[i].co = inv @ w
    bpy.context.view_layer.update()
    print(
        f"WAISTBAND_DIP rim {len(rim)} verts, max {rim_max:.4f} min {rim_min:.4f}, "
        f"back {len(back)} verts (gap {back_gap * 1000:.1f}mm) pulled to {back_min_z:.4f}, "
        f"envWindow {env_window_deg} deg, meanDepth {mean_depth:.4f} meanRadius {mean_radius * 1000:.0f}mm"
    )
    return True


def _ray_tri_max_hit(origins, dirs, tri_verts, max_t: float) -> np.ndarray:
    """Max (outermost) hit distance per ray against the triangle soup.

    The #378 counterpart to `garment_coverage._ray_tri_hits`, which returns the
    MIN hit. For a trouser-tuck ray cast from inside the boot's tube, the min hit
    is the INNER wall; the trousers must clear the OUTER wall, so the tuck needs
    the max hit within `max_t` (the far-side wall of the tube and the other foot
    are excluded by the reach bound). Returns -inf for rays that miss.
    """
    origins = np.asarray(origins, dtype=float)
    dirs = np.asarray(dirs, dtype=float)
    tri_verts = np.asarray(tri_verts, dtype=float)
    best = np.full(len(origins), -np.inf)
    ray_block = 256
    tri_block = 512
    for r0 in range(0, len(origins), ray_block):
        r1 = min(r0 + ray_block, len(origins))
        o = origins[r0:r1]
        d = dirs[r0:r1]
        local_best = np.full(r1 - r0, -np.inf)
        for t0 in range(0, len(tri_verts), tri_block):
            t1 = min(t0 + tri_block, len(tri_verts))
            tris = tri_verts[t0:t1]  # (T,3,3)
            v0 = tris[:, 0][None, :, :]
            v1 = tris[:, 1][None, :, :]
            v2 = tris[:, 2][None, :, :]
            e1 = v1 - v0
            e2 = v2 - v0
            p = np.cross(d[:, None, :], np.broadcast_to(e2, (r1 - r0, t1 - t0, 3)))
            det = np.sum(e1 * p, axis=2)
            inv = 1.0 / (det + 1e-12)
            s = o[:, None, :] - v0
            u = np.sum(s * p, axis=2) * inv
            q = np.cross(s, e1)
            vv = np.sum(d[:, None, :] * q, axis=2) * inv
            t = np.sum(e2 * q, axis=2) * inv
            # Two-sided test, same as _ray_tri_hits: a coincident surface is hit
            # on its BACK face and still bounds the trousers.
            hit = (
                (np.abs(det) > 1e-10)
                & (u >= 0.0)
                & (vv >= 0.0)
                & (u + vv <= 1.0)
                & (t > 1e-6)
                & (t <= max_t)
            )
            with np.errstate(invalid="ignore"):
                local_best = np.maximum(local_best, np.where(hit, t, -np.inf).max(axis=1))
        best[r0:r1] = local_best
    return best


def tuck_trousers_into_boots(pants, shoe, margin_m=0.007, max_reach_m=0.15):
    """#378 — constrain the trouser cuff inside the boot shaft.

    The trouser cover shell and the footwear are fitted independently (the lower
    garment's radii come from the body-derived shell at CLOTH_STANDOFF_M; the shoe
    is ClothesService-fitted to the foot), so where they overlap vertically the
    layer order flips around the leg. Measured on kevin's shipped bytes: 279.2 mm
    of vertical overlap between the cuff and `culturalibre_male_boots`, with the
    trouser outside the boot in 5 of 31 shared angular buckets (radial delta
    -29.2 .. +14.0 mm) — the graded 'teal teeth against brown leather' at the
    ankle. The contract rule: where two garments overlap vertically, one must be
    CONSISTENTLY outside the other (trouser-over-boot and tucked-in are both fine;
    alternating is not). This picks the tuck: every trouser vertex in the overlap
    band is pulled radially inward to just inside the boot's OUTER surface along
    the ray from the leg axis through the vertex — the max surface hit within
    max_reach_m (the near wall; the tube's far wall and the other foot exceed the
    reach bound). The visible trouser leg above the boot's rim is untouched (its
    rays miss — no boot wall at that height), so the waistband (#373), the ankle
    rim (#374) and the leg silhouette keep their shipped treatments.

    Runs AFTER the shoe fit + sole/lateral alignment so both meshes are at their
    final positions, and BEFORE the render-truth re-hide so the lower-garment poke
    envelope samples the geometry that ships. No-op for actors whose trouser hem
    ends above the footwear top (aisha, the child) — no band, nothing to tuck.
    """
    mw_p = pants.matrix_world
    inv_p = mw_p.inverted()
    pv = np.array([tuple(mw_p @ v.co) for v in pants.data.vertices], dtype=float)
    mw_s = shoe.matrix_world
    sv = np.array([tuple(mw_s @ v.co) for v in shoe.data.vertices], dtype=float)
    shoe_faces: list[tuple[int, ...]] = []
    for poly in shoe.data.polygons:
        iv = list(poly.vertices)
        if len(iv) == 3:
            shoe_faces.append(tuple(iv))
        else:
            for i in range(1, len(iv) - 1):
                shoe_faces.append((iv[0], iv[i], iv[i + 1]))
    shoe_tris = sv[np.array(shoe_faces, dtype=np.int64)]  # (T,3,3)

    total_moved = 0
    for sign in (-1.0, 1.0):
        label = "L" if sign < 0 else "R"
        p_side = pv[pv[:, 0] * sign > 0]
        s_side = sv[sv[:, 0] * sign > 0]
        if len(p_side) < 12 or len(s_side) < 12:
            print(f"PANTS_TUCK {label}: empty trouser leg or footwear band — skip side")
            continue
        cuff_low = float(p_side[:, 2].min())
        shoe_high = float(s_side[:, 2].max())
        if cuff_low >= shoe_high:
            print(
                f"PANTS_TUCK {label}: no vertical overlap "
                f"(hem {cuff_low:.3f} above boot top {shoe_high:.3f}) — no-op"
            )
            continue
        band_idx = np.where(
            (pv[:, 2] >= cuff_low) & (pv[:, 2] <= shoe_high) & (pv[:, 0] * sign > 0)
        )[0]
        if len(band_idx) < 12:
            continue
        band_pts = pv[band_idx]
        # The leg axis at the band: the trouser band's own horizontal centroid —
        # the frame the overlapping-garments contract's radii are meaningful in
        # (the all-trouser centroid is pulled medial by the pelvis/waist mass).
        ax = float(band_pts[:, 0].mean())
        ay = float(band_pts[:, 1].mean())
        tri_cent = shoe_tris.mean(axis=1)
        side_tris = shoe_tris[tri_cent[:, 0] * sign > 0]
        d = band_pts[:, :2] - np.array([ax, ay])
        rad = np.hypot(d[:, 0], d[:, 1])
        nz = rad > 1e-4
        origins = np.zeros((len(band_pts), 3))
        origins[:, 0] = ax
        origins[:, 1] = ay
        origins[:, 2] = band_pts[:, 2]
        dirs = np.zeros((len(band_pts), 3))
        dirs[nz, 0] = d[nz, 0] / rad[nz]
        dirs[nz, 1] = d[nz, 1] / rad[nz]
        t_wall = _ray_tri_max_hit(origins, dirs, side_tris, max_reach_m)
        target = np.where(
            np.isfinite(t_wall) & (t_wall > 0.0),
            np.maximum(0.006, t_wall - margin_m),
            np.inf,
        )
        pull = rad - target
        move = nz & np.isfinite(target) & (pull > 0.0005)
        moved = int(move.sum())
        if moved:
            from mathutils import Vector

            f = target[move] / rad[move]
            world = band_pts[move].copy()
            world[:, 0] = ax + d[move, 0] * f
            world[:, 1] = ay + d[move, 1] * f
            for i, w in zip(band_idx[move], world):
                pants.data.vertices[int(i)].co = inv_p @ Vector(tuple(float(x) for x in w))
        total_moved += moved
        max_pull_mm = float(np.max(pull[move])) * 1000 if moved else 0.0
        print(
            f"PANTS_TUCK {label} band [{cuff_low:.3f},{shoe_high:.3f}] verts {len(band_idx)} "
            f"moved {moved} maxPullMm {max_pull_mm:.1f} "
            f"axis ({ax:.3f},{ay:.3f})"
        )
    if total_moved:
        bpy.context.view_layer.update()
    return {"movedVerts": total_moved}


# #0 — seated-rest replay. The RUNTIME asset for these output stems is the actor GLB
# plus one CC0 clip (Mesh2Motion human-base-animations.glb#Sitting_Talking, licence-ledger
# row; single-clip extraction committed beside seated_clip_bind_stage.py) retargeted by
# seated_clip_bind_stage.py. A plain rebake re-derives the candidate with the CMU walk
# bind instead (motion-bind-cli DEFAULT_CLIP), which silently drops the CC0 seated rest
# and restores the CONDITIONAL-licensed walk into the shipped bytes (the #0 incident:
# f2e7552f had the seated clip, 8d7b3f19's rebake lost it, nothing noticed for eleven
# days). A materialization whose output stem is listed here therefore re-runs the seated
# bind as its LAST step, so every future rebake of this actor replays the clip.
# 2026-09-12: extended to OB patient and family partner (both MPFB rail, same
# mpfb2-default-no-toes rig, seated in their scenario contexts).
SEATED_REST_OUTPUT_STEMS = {
    "mpfb-peds-parent-aisha",
    "mpfb-ob-patient-aisha",
    "mpfb-family-partner-adult",
}
SEATED_REST_CLIP_REL = "tools/openclinxr/asset-pipeline/makeclothes/mesh2motion-sitting-talking-single-clip.bvh"
SEATED_REST_STAGE_REL = "tools/openclinxr/asset-pipeline/makeclothes/seated_clip_bind_stage.py"
SEATED_REST_TARGET_MAP_REL = (
    "tools/openclinxr/asset-pipeline/makeclothes/known-rigs/mpfb2-default-no-toes.json"
)
SEATED_REST_SOURCE_MAP_REL = (
    "tools/openclinxr/asset-pipeline/makeclothes/known-rigs/mesh2motion-human-66.json"
)
MOTION_BIND_OUT_DIR_REL = "apps/ui-xr/public/xr-assets/humanoids/candidates"

# #739 — post-export teeth rest clearance. A rebake that skips the retreat ships
# teeth forward of the lip contour at MOUTH_OPEN_CAP (the fitted teeth carry no
# morph targets to follow the retracting lips). Runs the existing station
# tools/openclinxr/asset-pipeline/makeclothes/teeth-rest-clearance.ts — never
# reimplemented here (D1). Rule: if probe marginAtCap < 0,
# delta = abs(marginAtCap) + 0.0005 (0.5 mm safety); if marginAtCap >= 0, skip.
TEETH_REST_CLEARANCE_REL = (
    "tools/openclinxr/asset-pipeline/makeclothes/teeth-rest-clearance.ts"
)
TEETH_REST_CLEARANCE_SAFETY = 0.0005


def _resolve_blender_binary():
    """Mirror motion-bind-cli.ts resolveBlender — env, brew, then PATH."""
    import os

    env_blender = os.environ.get("OPENCLINXR_BLENDER")
    if env_blender and pathlib.Path(env_blender).is_file():
        return env_blender
    for cand in ("/opt/homebrew/bin/blender", "/usr/local/bin/blender"):
        if pathlib.Path(cand).is_file():
            return cand
    # hair-groom-2 (2026-11-07): this script always runs inside Blender, so the running
    # binary is known; a machine with only /Applications/Blender.app has no PATH blender.
    if bpy.app.binary_path and pathlib.Path(bpy.app.binary_path).is_file():
        return bpy.app.binary_path
    return "blender"


def run_teeth_rest_clearance(actor_glb):
    """#739 — probe the exported GLB, retreat the teeth when the margin is negative.

    Calls tools/openclinxr/asset-pipeline/makeclothes/teeth-rest-clearance.ts
    (probe, then --delta when marginAtCap < 0). Never reimplements z-translate
    in Python (D1). Prints TEETH_REST_CLEARANCE with mesh, marginAtCapBefore,
    delta, marginAtCapAfter, tongueGapAfter, skipped.
    """
    import json as _json
    import shutil as _shutil
    import subprocess as _subprocess

    station = REPO_ROOT / TEETH_REST_CLEARANCE_REL
    glb = str(actor_glb)
    pnpm = _shutil.which("pnpm")
    npx = _shutil.which("npx")
    if pnpm:
        station_cmd = [pnpm, "exec", "tsx", str(station)]
    elif npx:
        station_cmd = [npx, "tsx", str(station)]
    else:
        raise RuntimeError("#739 teeth retreat: no pnpm or npx on PATH to run tsx")
    probe = _subprocess.run(
        [*station_cmd, glb, "--probe"],
        cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=300,
    )
    if probe.returncode != 0:
        raise RuntimeError(
            f"#739 teeth retreat probe failed (exit {probe.returncode}):\n"
            f"{(probe.stdout or '')[-1500:]}{(probe.stderr or '')[-1500:]}"
        )
    rep = _json.loads(probe.stdout)
    margin_before = float(rep["marginAtCap"])
    if margin_before < 0:
        delta = abs(margin_before) + TEETH_REST_CLEARANCE_SAFETY
    else:
        print(
            f"TEETH_REST_CLEARANCE {actor_glb.name} marginAtCapBefore={margin_before:.6f} "
            "delta=0 marginAtCapAfter=0 tongueGapAfter=0 skipped=True"
        )
        return
    apply = _subprocess.run(
        [*station_cmd, glb, "--delta", f"{delta:.6f}"],
        cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=300,
    )
    if apply.returncode != 0:
        raise RuntimeError(
            f"#739 teeth retreat apply failed (exit {apply.returncode}):\n"
            f"{(apply.stdout or '')[-1500:]}{(apply.stderr or '')[-1500:]}"
        )
    after = _subprocess.run(
        [*station_cmd, glb, "--probe"],
        cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=300,
    )
    if after.returncode != 0:
        raise RuntimeError(
            f"#739 teeth retreat re-probe failed (exit {after.returncode}):\n"
            f"{(after.stdout or '')[-1500:]}{(after.stderr or '')[-1500:]}"
        )
    rep_after = _json.loads(after.stdout)
    print(
        f"TEETH_REST_CLEARANCE {rep_after.get('mesh')} "
        f"marginAtCapBefore={margin_before:.6f} delta={delta:.6f} "
        f"marginAtCapAfter={float(rep_after['marginAtCap']):.6f} "
        f"tongueGapAfter={float(rep_after['tongueGap']):.6f} skipped=False"
    )


def _factory_skin_recipe():
    import sys

    path = str(REPO_ROOT / "tools/openclinxr/asset-pipeline/skin/factory-finish")
    if path not in sys.path:
        sys.path.insert(0, path)
    import recipe as skin_recipe

    return skin_recipe


def replay_seated_rest_bind(
    actor_glb, skin_recipe_id=None, skin_job_root=None, skin_attempt_dir=None, motion_bind_out_dir=None
):
    """#0 — re-derive the seated actor's candidate GLB from the bake just written.

    seated_clip_bind_stage.py retargets the committed CC0 sitting clip onto the 137-joint rig
    and writes <stem>.motion-bind.glb plus <stem>.motion-bind-report.json (#572) into
    --motion-bind-out-dir (default: the repo candidates dir). Replaying it here keeps the
    clip through unrelated rebakes.

    A missing input or non-zero stage exit FAILS the bake (#372): the candidate is the
    actor's only consumer.

    An explicit skin recipe is refused before that legacy return when the stem is not a
    seated-rest actor. When the recipe is present, the initial body and the runtime
    candidate stay inside the job root, and the stage receives the same recipe arguments.
    """
    if skin_recipe_id and actor_glb.stem not in SEATED_REST_OUTPUT_STEMS:
        raise RuntimeError(
            f"explicit skin recipe {skin_recipe_id!r} refused for {actor_glb.name}: "
            "stem is not a seated-rest replay target"
        )
    if actor_glb.stem not in SEATED_REST_OUTPUT_STEMS:
        return
    import subprocess

    required = (
        ("actor GLB", actor_glb),
        ("seated clip", REPO_ROOT / SEATED_REST_CLIP_REL),
        ("bind stage", REPO_ROOT / SEATED_REST_STAGE_REL),
        ("target map", REPO_ROOT / SEATED_REST_TARGET_MAP_REL),
        ("source map", REPO_ROOT / SEATED_REST_SOURCE_MAP_REL),
    )
    for label, path in required:
        if not path.is_file():
            raise RuntimeError(
                f"#0 seated-rest replay: missing {label} at {path} — refusing to finish a "
                "bake whose runtime candidate cannot be re-derived"
            )
    if skin_recipe_id:
        if skin_recipe_id != "tara-cc0-final-rest-v1":
            raise RuntimeError(f"unsupported skin recipe {skin_recipe_id!r}")
        if not skin_job_root or not skin_attempt_dir:
            raise RuntimeError("explicit skin recipe requires a job root and an attempt directory")
        job = pathlib.Path(skin_job_root).resolve()
        attempt = pathlib.Path(skin_attempt_dir).resolve()
        actor_out = pathlib.Path(actor_glb).resolve()
        if not actor_out.is_relative_to(job):
            raise RuntimeError(f"initial body output outside job root: {actor_out}")
        if not attempt.is_relative_to(job):
            raise RuntimeError(f"skin attempt dir outside job root: {attempt}")
        _factory_skin_recipe().assert_reserved_attempt(job, attempt)
        output_glb = job / f"{actor_glb.stem}.motion-bind.glb"
    else:
        out_dir = pathlib.Path(motion_bind_out_dir or REPO_ROOT / MOTION_BIND_OUT_DIR_REL)
        out_dir.mkdir(parents=True, exist_ok=True)
        output_glb = out_dir / f"{actor_glb.stem}.motion-bind.glb"
    cmd = [
        _resolve_blender_binary(),
        "--background",
    ]
    if skin_recipe_id:
        cmd.extend(["--python-exit-code", "1"])
    cmd.extend(
        [
        "--python",
        str(REPO_ROOT / SEATED_REST_STAGE_REL),
        "--",
        "--actor",
        str(actor_glb),
        "--clip",
        str(REPO_ROOT / SEATED_REST_CLIP_REL),
        "--map",
        str(REPO_ROOT / SEATED_REST_TARGET_MAP_REL),
        "--source-map",
        str(REPO_ROOT / SEATED_REST_SOURCE_MAP_REL),
        "--output",
        str(output_glb),
        ]
    )
    if skin_recipe_id:
        cmd.extend(
            [
                "--skin-recipe-id",
                str(skin_recipe_id),
                "--skin-job-root",
                str(job),
                "--skin-attempt-dir",
                str(attempt),
            ]
        )
    proc = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=900)
    log_text = (proc.stdout or "") + (proc.stderr or "")
    log_tail = log_text[-3000:]
    output_missing = not output_glb.is_file() or output_glb.stat().st_size == 0
    if proc.returncode != 0 or "Traceback (most recent call last)" in log_text or output_missing:
        raise RuntimeError(
            f"#0 seated-rest replay failed (exit {proc.returncode}); the actor bake is not "
            f"complete without its runtime candidate.\n{log_tail}"
        )
    print(f"SEATED_REST_BIND_OK output={output_glb}")


# tsk_083b92e9c7ca5d7b handback 1: output stems whose globe is pediatric,
# with the subject they bake. A stem not listed here is not a child stem:
# it falls through to the #377 refusal, never to a default.
_CHILD_STEM_TO_SUBJECT_ID = {
    "mpfb-peds-patient-child": "peds_patient_child",
    "peds_asthma_parent_anxiety_v1-eyeglobe-base": "peds_patient_child",
    "peds_asthma_parent_anxiety_v1-lidconform": "peds_patient_child",
}


def _pediatric_axial_length_module():
    """Import the bpy-free axial-length helper (same pattern as lid_conform)."""
    import sys as _sys_pal
    _pal_dir = (
        REPO_ROOT / "tools/openclinxr/asset-pipeline/realism-head/lid-conform"
    )
    if str(_pal_dir) not in _sys_pal.path:
        _sys_pal.path.insert(0, str(_pal_dir))
    import pediatric_axial_length as _pal  # noqa: E402
    return _pal


def _actor_id_for_subject(subject_id):
    """Actor id for a baked subject, from its tracked anny manifest.

    Same manifest + input_params shape the phenotype_* helpers read; the
    manifest's actor_id names the actor-phenotype.v1.json entry the subject
    was authored from. A missing manifest or field refuses with the named
    pediatric error instead of guessing an actor.
    """
    pal = _pediatric_axial_length_module()
    manifest = _anny_manifest_for(subject_id)
    if manifest is None:
        raise pal.PediatricAxialAgeError(
            f"no tracked anny manifest for subject {subject_id!r}; a pediatric "
            "globe needs the manifest's actor_id to reach the case phenotype age"
        )
    try:
        actor_id = json.loads(manifest.read_text(encoding="utf-8")).get(
            "input_params", {}).get("actor_id")
    except Exception:
        actor_id = None
    if not actor_id:
        raise pal.PediatricAxialAgeError(
            f"tracked anny manifest for subject {subject_id!r} names no "
            "actor_id; a pediatric globe needs it to reach the case phenotype age"
        )
    return actor_id


def _child_eye_target_mm_for_stem(stem):
    """Pediatric axial length (mm) for a child output stem, case-driven.

    stem -> subject (table above) -> case (lid_conform_case_for_subject) +
    actor (tracked anny manifest) -> age
    (actor-phenotype.v1.json entries.<case>.<actor>.phenotype.age) ->
    Rauscher 2021 interpolation. Every missing link refuses with the named
    error; nothing falls back to an age or a constant.
    """
    pal = _pediatric_axial_length_module()
    subject_id = _CHILD_STEM_TO_SUBJECT_ID[stem]
    case_id = lid_conform_case_for_subject(subject_id)
    if case_id is None:
        raise pal.PediatricAxialAgeError(
            f"subject {subject_id!r} (stem {stem!r}) maps to no lid-conform "
            "case; a pediatric globe needs a case to read the phenotype age from"
        )
    actor_id = _actor_id_for_subject(subject_id)
    entries_path = (
        REPO_ROOT / "packages/openclinxr/scenario-fixtures/generated/"
        "actor-phenotype.v1.json"
    )
    entries = json.loads(entries_path.read_text(encoding="utf-8")).get(
        "entries", {})
    return pal.axial_length_mm_for_case_actor(case_id, actor_id, entries)


def _eye_target_for_output_stem(stem, override_mm=None):
    """#377 anatomical eye target for an output GLB stem, or a loud refusal.

    Single source of truth for the guard: the bake calls this mid-run and
    --verify-eye-stem calls it standalone, so a test can prove that an
    unregistered stem refuses BEFORE any bake work. Child stems resolve
    through the case phenotype age (handback 1); static adult rows stay in
    EYE_DIAMETER_TARGET_MM. An explicit --eye-diameter-mm (override_mm) wins
    for a stem the table does not know; it never overrides a table row.
    """
    target = EYE_DIAMETER_TARGET_MM.get(stem)
    if target is None and _SUPPLIED_PHENOTYPE is not None:
        # CH2: a supplied child person (any stem) takes its globe size from
        # the case age through the same cited Rauscher 2021 table the shipped
        # child stem uses — never the adult 24 mm constant, never a guess.
        _supplied_age = _SUPPLIED_PHENOTYPE.get("age")
        if (
            isinstance(_supplied_age, (int, float))
            and not isinstance(_supplied_age, bool)
            and _supplied_age < 18
        ):
            pal = _pediatric_axial_length_module()
            return {"stem": stem, "targetDiameterMm": pal.axial_length_mm_for_age(_supplied_age)}
    if target is None and override_mm is not None:
        if not (10.0 <= float(override_mm) <= 40.0):
            raise RuntimeError(
                f"#377: --eye-diameter-mm {override_mm!r} is outside the anatomical "
                "range 10..40 mm; refusing"
            )
        return {"stem": stem, "targetDiameterMm": float(override_mm)}
    if target is None:
        if stem in _CHILD_STEM_TO_SUBJECT_ID:
            target = _child_eye_target_mm_for_stem(stem)
        else:
            raise RuntimeError(
                f"#377: no anatomical eye target for actor stem {stem!r} — "
                f"add it to EYE_DIAMETER_TARGET_MM ({sorted(EYE_DIAMETER_TARGET_MM)}) before baking a new actor"
            )
    return {"stem": stem, "targetDiameterMm": target}


def main():
    args = parse_args()
    global _SUPPLIED_PHENOTYPE
    if getattr(args, "phenotype_json", None):
        if args.reference:
            raise RuntimeError(
                "refusing: --phenotype-json and --reference both set (pick one identity source)"
            )
        _ph_path = pathlib.Path(args.phenotype_json)
        if not _ph_path.is_file():
            raise RuntimeError(f"refusing: --phenotype-json {args.phenotype_json!r} not found")
        _ph_doc = json.loads(_ph_path.read_text(encoding="utf-8"))
        _SUPPLIED_PHENOTYPE = _ph_doc.get("phenotype") if isinstance(_ph_doc, dict) else None
        if not isinstance(_SUPPLIED_PHENOTYPE, dict):
            _SUPPLIED_PHENOTYPE = _ph_doc if isinstance(_ph_doc, dict) else {}
        _required = ("age", "gender_presentation", "skin_tone", "eye_color", "height_cm", "bmi", "build")
        # G1: on the no-hair bake (--hair-style none) the strand station owns
        # hair colour, so the body phenotype carries no hair_color and a
        # hair change never rebakes the body. Every other route keeps it
        # required exactly as before.
        if args.hair_style != "none":
            _required = (*_required[:4], "hair_color", *_required[4:])
        _missing = [k for k in _required if _SUPPLIED_PHENOTYPE.get(k) in (None, "")]
        if _missing:
            raise RuntimeError(
                f"refusing: --phenotype-json {args.phenotype_json!r} carries no value for "
                f"{_missing}; every required phenotype field must be supplied (no invented defaults)"
            )
        # CH2: children under 6 are not built on the supplied route (ages
        # 6-17 build through the same authored-phenotype macros; 18+ is the
        # adult path, unchanged). One home: phenotype_macros.
        from phenotype_macros import child_body_age_refusal  # noqa: E402

        _age_refusal = child_body_age_refusal(_SUPPLIED_PHENOTYPE.get("age"))
        if _age_refusal is not None:
            raise RuntimeError(_age_refusal)
        print("SUPPLIED_PHENOTYPE " + json.dumps(
            {"path": str(_ph_path), "keys": sorted(_SUPPLIED_PHENOTYPE)}))
        # F3b-1: every other sourced value must come from this person/argv --
        # None-keyed shipped tables and slot defaults refuse instead.
        _clinician_role = any(
            token in (args.actor_role or "").lower()
            for token in ("nurse", "clinician", "staff", "physician", "doctor")
        )
        _refusals = supplied_route_refusals(
            upper_name=args.upper_mhclo, lower_name=args.lower_mhclo,
            shoe_name=args.shoe_mhclo, hair_style=args.hair_style,
            eyebrow_style=supplied_style_value(args.eyebrow_style, _SUPPLIED_PHENOTYPE, "eyebrow_style"),
            lash_style=supplied_style_value(args.lash_style, _SUPPLIED_PHENOTYPE, "lash_style"),
            clinician=_clinician_role,
        )
        if _refusals:
            raise RuntimeError("; ".join(_refusals))
    # F3b-3: an explicit garment override on ANY route must have a table row --
    # no garment is named after another garment's library name.
    for _slot, _path in (("upper", args.upper_mhclo), ("lower", args.lower_mhclo), ("shoe", args.shoe_mhclo)):
        _row_refusal = explicit_garment_refusal(_slot, _path)
        if _row_refusal:
            raise RuntimeError(_row_refusal)
    if args.skin_recipe_id or args.skin_job_root or args.skin_attempt_dir:
        if not (args.skin_recipe_id and args.skin_job_root and args.skin_attempt_dir):
            raise RuntimeError("skin recipe, job root, and attempt dir must be passed together")
        _skin_recipe_path = REPO_ROOT / "tools/openclinxr/asset-pipeline/skin/factory-finish/tara-cc0-v1.json"
        if not _skin_recipe_path.is_file():
            raise RuntimeError(f"authored skin recipe missing: {_skin_recipe_path}")
        _skin_authored = json.loads(_skin_recipe_path.read_text(encoding="utf-8"))
        if args.skin_recipe_id != _skin_authored.get("id"):
            raise RuntimeError(f"unsupported skin recipe {args.skin_recipe_id!r}")
        _skin_stem = pathlib.Path(args.output).stem
        if _skin_stem != _skin_authored.get("outputStem"):
            raise RuntimeError(f"unsupported skin actor stem {_skin_stem!r}")
        if args.reference:
            raise RuntimeError("explicit Tara skin recipe refuses a separate measured --reference")
        if args.eye_colour_reference != _skin_authored.get("eyeColourReference"):
            raise RuntimeError(
                f"unsupported skin actor identity eye={args.eye_colour_reference!r}"
            )
        if args.actor_role != _skin_authored.get("actorRole"):
            raise RuntimeError(f"unsupported skin actor role {args.actor_role!r}")
        _skin_job = pathlib.Path(args.skin_job_root).resolve()
        _skin_out = pathlib.Path(args.output).resolve()
        _skin_attempt = pathlib.Path(args.skin_attempt_dir).resolve()
        if not _skin_out.is_relative_to(_skin_job) or not _skin_attempt.is_relative_to(_skin_job):
            raise RuntimeError("skin outputs must stay inside the job root before any bake write")
        if _skin_out.exists():
            raise RuntimeError(f"refusing to overwrite initial body output {_skin_out}")
        _factory_skin_recipe().assert_reserved_attempt(_skin_job, _skin_attempt)
    global _BAKE_DEVICE
    _BAKE_DEVICE = args.bake_device
    # st-vitfacet r7b: explicit CLI override for the dermal seed. Env
    # (DERMAL_SEED at import) already sits in the global; the stem default is
    # resolved per-call from pathlib.Path(args.output).stem at the bake site,
    # never assigned here so the env/CLI-read exception in G1 stays exact.
    global DERMAL_SEED
    if getattr(args, "dermal_seed", None) is not None:
        DERMAL_SEED = str(args.dermal_seed)
    if args.print_bake_device:
        print(f"BAKE_DEVICE={_resolve_cycles_bake_device()}")
        return
    if args.verify_eye_stem is not None:
        print("EYE_STEM_OK " + json.dumps(
            _eye_target_for_output_stem(args.verify_eye_stem, args.eye_diameter_mm)))
        return
    # #687 — D13: a bake must say who it is baking. The naming identity comes from
    # --reference (measured-reference path) or --eye-colour-reference (the manifest-id
    # channel the default-macro path already uses to carry the authored identity,
    # #576/#519). A bake that declares neither REFUSES loudly instead of silently
    # substituting the default body's id — the same rule that makes eye_iris_colour
    # raise on an unbuildable colour rather than picking one. All material/mesh names
    # below key off this one resolved value.
    subject_id = args.reference or args.eye_colour_reference
    if not subject_id:
        raise ValueError(
            "#687: refusing to bake an unnamed subject. Pass --reference <id> "
            "(measured-reference path) or --eye-colour-reference <manifest-id> "
            "(default-macro path) so the bake declares who it is baking; the "
            "materializer no longer substitutes 'ob_patient_aisha' silently."
        )
    GARMENT_FACTOR_PATCH.clear()  # #360: per-actor; a fresh Blender process bakes each actor anyway
    CONSUMED_GARMENT_TEXTURES.clear()  # #372: same per-actor discipline for the texture verify
    LUMINANCE_NORMALISED_IMAGES.clear()  # #386: same per-actor discipline for the luminance re-centre
    TEXTURE_OVERRIDES.clear()
    if args.texture_overrides:
        import json as _json
        TEXTURE_OVERRIDES.update(_json.loads(args.texture_overrides))
        print(f"TEXTURE_OVERRIDES {dict(TEXTURE_OVERRIDES)}")
    # Eyetex: --eye-texture swaps the fitted eye diffuse for a UV-locked iris
    # texture. The selector path still resolves the .mhmat; the override only
    # replaces the image bytes consumed from its declared diffuseTexture.
    if getattr(args, "eye_texture", None):
        TEXTURE_OVERRIDES["mat_makeclothes_library_eyes"] = args.eye_texture
        print(f"EYE_TEXTURE_OVERRIDE {args.eye_texture}")
    bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mpfb")

    reference = None
    macro = None
    _pregnancy_from_ref_weight = None
    _pregnancy_from_ref_source = None
    _phenotype_transfer_record = None
    if getattr(args, "pregnancy_control", False) and not getattr(
        args, "pregnancy_from_reference", False
    ):
        raise RuntimeError(
            "refusing: --pregnancy-control requires --pregnancy-from-reference "
            "(it is the non-pregnant control for that path only)"
        )
    _pregnancy_weight_override = getattr(args, "pregnancy_weight", None)
    _pregnancy_weight_override_record = None
    if _pregnancy_weight_override is not None and not getattr(
        args, "pregnancy_from_reference", False
    ):
        raise RuntimeError(
            "refusing: --pregnancy-weight requires --pregnancy-from-reference "
            "(it overrides the guide's capped belly weight on that path only)"
        )
    if _pregnancy_weight_override is not None and getattr(
        args, "pregnancy_control", False
    ):
        raise RuntimeError(
            "refusing: --pregnancy-weight and --pregnancy-control both set "
            "(control forces belly 0; pick one)"
        )
    if _pregnancy_weight_override is not None and getattr(
        args, "pregnancy_weeks", 0
    ):
        raise RuntimeError(
            "refusing: --pregnancy-weight and --pregnancy-weeks both set "
            "(pick one morph source)"
        )
    if _pregnancy_weight_override is not None and (
        not math.isfinite(float(_pregnancy_weight_override))
        or float(_pregnancy_weight_override) <= 0
    ):
        raise RuntimeError(
            f"refusing: unusable --pregnancy-weight {_pregnancy_weight_override!r}"
        )
    if args.reference:
        reference = measure_reference(args.reference)
        macro = derive_macro_dict(reference, args.reference)
        macro["gender"] = _case_gender_macro_for_reference(args.reference)
        # aisha-anny-w5 T1: build the MPFB macro dict from the guide's solved
        # Anny phenotype. Gated to --pregnancy-from-reference: every other
        # actor keeps the derive_macro_dict values above byte-stable.
        if getattr(args, "pregnancy_from_reference", False):
            _transfer, _phenotype_transfer_record = anny_solved_phenotype_transfer(
                args.reference, control=getattr(args, "pregnancy_control", False)
            )
            macro.update(_transfer)
            print(f"PHENOTYPE_TRANSFER {json.dumps(_phenotype_transfer_record)}")
        print(f"REFERENCE_MEASURED {json.dumps(reference)}")
        print(f"MACRO_BASE {json.dumps(macro)}")
        print(f"RACE_SOURCE {_LAST_RACE_SOURCE} race={json.dumps(macro.get('race'))}")
        print(f"AGE_SOURCE {_LAST_AGE_SOURCE} age={macro.get('age')}")
        tmp_dir = pathlib.Path(args.output).parent / f".{pathlib.Path(args.output).name}.solve"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        try:
            _fb = 0.02 if getattr(args, "pregnancy_from_reference", False) else None
            h_solved = solve_height_macro(macro, reference["statureMeters"], tmp_dir, fallback_tol=_fb)
        finally:
            import shutil

            shutil.rmtree(tmp_dir, ignore_errors=True)
        macro["height"] = round(h_solved, 4)
        print(
            f"MACRO_SOLVED height={macro['height']} "
            f"target_stature={reference['statureMeters']:.4f}"
        )
        if _HEIGHT_SOLVE_RECORD.get("fallback"):
            print(
                f"HEIGHT_RESIDUAL target={_HEIGHT_SOLVE_RECORD['target']:.4f} "
                f"achieved={_HEIGHT_SOLVE_RECORD['achieved']:.4f} "
                f"residual={_HEIGHT_SOLVE_RECORD['residual']:.4f} fallback=True"
            )
        if getattr(args, "pregnancy_from_reference", False):
            if getattr(args, "pregnancy_control", False):
                _pregnancy_from_ref_weight = 0.0
                _manifest_for_source = _anny_manifest_for(args.reference)
                _pregnancy_from_ref_source = (
                    f"control:belly-0 ({_manifest_for_source})"
                )
            else:
                _pregnancy_from_ref_weight, _pregnancy_from_ref_source = pregnancy_weight_from_reference(args.reference)
            if _pregnancy_weight_override is not None:
                _pregnancy_weight_override_record = {
                    "guideWeight": _pregnancy_from_ref_weight,
                    "overrideWeight": float(_pregnancy_weight_override),
                    "source": "operator decision 2026-12-15: go above 1.0 and grade it",
                }
                _pregnancy_from_ref_weight = float(_pregnancy_weight_override)
                if _phenotype_transfer_record is not None:
                    _phenotype_transfer_record["bellyMpfbWeight"] = float(
                        _pregnancy_weight_override
                    )
                    _phenotype_transfer_record["bellyWeightOverride"] = dict(
                        _pregnancy_weight_override_record
                    )
            print(
                f"PREGNANCY_FROM_REFERENCE weight={_pregnancy_from_ref_weight:.6f} "
                f"source={_pregnancy_from_ref_source}"
            )
            if _pregnancy_weight_override_record is not None:
                print(
                    "PREGNANCY_WEIGHT_OVERRIDE "
                    + json.dumps(_pregnancy_weight_override_record)
                )

    # #576 — the no-reference path can still carry a case-authored numeric identity
    # (height_cm/bmi/build/gender_presentation) through --eye-colour-reference, the
    # #519 per-actor seam (the peds parent shares Aisha's default-macro body, so her
    # authored block is not reachable through --reference). The macros come from the
    # PROVEN #329 mapping in body_param_stage (D1 — wire, never hand-author a second
    # translation). The height solve runs HERE, before the scene clear below, so the
    # probe machinery's own scene wipes cannot leave a stripped probe body in the
    # export — the same ordering the reference path uses.
    _numeric = None
    if not args.reference:
        _numeric = phenotype_numeric_block(args.eye_colour_reference)
        if _numeric:
            from phenotype_macros import (  # noqa: E402
                CHILD_FAT_CAP_MPFB,
                CHILD_WEIGHT_CAP_MPFB,
                WeightSolveRefused,
                authored_age_classification,
                derive_macro_dict_from_authored_phenotype,
                solve_child_weight_for_volume,
                target_weight_kg,
            )

            macro, _macro_derivation = derive_macro_dict_from_authored_phenotype(_numeric)
            # CH2: a child body (authored age under 18) never carries the
            # adult female default bust (cupsize/firmness 0.5). An authored
            # float in the phenotype still wins through the derivation above;
            # only the unauthored default is zeroed, and adults are untouched.
            _age_classification = authored_age_classification(_numeric.get("age"))
            if _age_classification == "child":
                if "cupsize" not in _numeric:
                    macro["cupsize"] = 0.0
                if "firmness" not in _numeric:
                    macro["firmness"] = 0.0
            macro["height"] = 0.5  # solved below against the DECLARED stature, #329 discipline
            print(f"MACRO_BASE {json.dumps(macro)}")
            print(f"MACRO_DERIVATION {json.dumps(_macro_derivation)}")
            tmp_dir = pathlib.Path(args.output).parent / f".{pathlib.Path(args.output).name}.height-solve"
            tmp_dir.mkdir(parents=True, exist_ok=True)
            try:
                h_solved = solve_height_macro(macro, float(_numeric["height_cm"]) / 100.0, tmp_dir)
            finally:
                import shutil

                shutil.rmtree(tmp_dir, ignore_errors=True)
            macro["height"] = round(h_solved, 4)
            print(
                f"MACRO_SOLVED height={macro['height']} "
                f"target_stature={float(_numeric['height_cm']) / 100.0:.4f}"
            )
            # CH2b: a supplied child's case weight reaches the MPFB body by
            # VOLUME at the case height (the adult BMI anchor left Leo 30%
            # light). Bounded bisection over the probe GLBs; an explicitly
            # authored weight macro wins (derivation above); adults and the
            # reference route never enter, so their macros are unchanged.
            _weight_target_kg = target_weight_kg(_numeric)
            _authored_weight_macro = _numeric.get("weight")
            if (
                _age_classification == "child"
                and _weight_target_kg is not None
                and not (
                    isinstance(_authored_weight_macro, (int, float))
                    and not isinstance(_authored_weight_macro, bool)
                )
            ):
                _wt_dir = pathlib.Path(args.output).parent / f".{pathlib.Path(args.output).name}.weight-solve"
                _wt_dir.mkdir(parents=True, exist_ok=True)

                def _volume_probe(w, fat):
                    # CH2c: weight>1 cannot go through the MPFB macro dict
                    # (measured: volume collapses to a plateau), so the
                    # macro stays <=1 and the excess rides on the phenotype
                    # state keys, e = (w-1)/2 (av->max segment slope).
                    _m = dict(macro)
                    _m["weight"] = round(min(float(w), 1.0), 4)
                    _ext_e = max(0.0, (float(w) - 1.0) / 2.0)
                    _out = _wt_dir / f"probe_w{float(w):.4f}_f{float(fat):.4f}.glb"
                    try:
                        _bake_and_export_probe(_m, _out, fat_scale=float(fat), ext_e=_ext_e)
                        return measure_glb_body_volume(str(_out))
                    finally:
                        _out.unlink(missing_ok=True)

                # CH2c: iterate (weight solve -> height re-solve -> final
                # measure) until the FINAL body at the case height is
                # within 5%. One pass sufficed when the weight macro stayed
                # in [0,1] (stature coupling weak, CH2b finals ~0%); the
                # fat/ext stages move stature strongly (measured Leo:
                # ext probes at the pre-solve height macro stand 1.50 m,
                # volume 48 kg there but 42.4 kg at the re-solved 1.40 m),
                # so the solve must re-run at the re-solved height. In-range
                # children break after round 1 exactly as CH2b (byte-equal).
                _final_kg = None
                _final_error = None
                _final_litres = None
                _final_meas = None
                for _round in range(6):
                    _wt_dir.mkdir(parents=True, exist_ok=True)
                    try:
                        _w_solved, _fat_solved, _w_info = solve_child_weight_for_volume(
                            _volume_probe, _weight_target_kg,
                            fat_cap=CHILD_FAT_CAP_MPFB, weight_cap=CHILD_WEIGHT_CAP_MPFB,
                        )
                    except WeightSolveRefused as _refused:
                        raise RuntimeError(str(_refused)) from None
                    finally:
                        import shutil

                        shutil.rmtree(_wt_dir, ignore_errors=True)
                    _ext_e_solved = max(0.0, (float(_w_solved) - 1.0) / 2.0)
                    macro["weight"] = round(min(float(_w_solved), 1.0), 4)
                    _w_info = {**_w_info, "extE": _ext_e_solved, "macroWeight": macro["weight"], "solveRound": _round}
                    _tmp2 = pathlib.Path(args.output).parent / f".{pathlib.Path(args.output).name}.height-resolve"
                    _tmp2.mkdir(parents=True, exist_ok=True)
                    try:
                        h_solved = solve_height_macro(
                            macro, float(_numeric["height_cm"]) / 100.0, _tmp2,
                            fat_scale=float(_fat_solved), ext_e=_ext_e_solved,
                        )
                    finally:
                        import shutil

                        shutil.rmtree(_tmp2, ignore_errors=True)
                    macro["height"] = round(h_solved, 4)
                    _final_dir = pathlib.Path(args.output).parent / f".{pathlib.Path(args.output).name}.weight-final"
                    _final_dir.mkdir(parents=True, exist_ok=True)
                    try:
                        _final_out = _final_dir / "final.glb"
                        _final_meas = _bake_and_export_probe(
                            macro, _final_out, fat_scale=float(_fat_solved), ext_e=_ext_e_solved
                        )
                        _final_litres = measure_glb_body_volume(str(_final_out))
                    finally:
                        import shutil

                        shutil.rmtree(_final_dir, ignore_errors=True)
                    _final_kg = _final_litres * _w_info["densityKgPerLitre"]
                    _final_error = abs(_final_kg - _weight_target_kg) / _weight_target_kg
                    if _final_error <= 0.05:
                        break
                if _final_error > 0.15:
                    raise RuntimeError(
                        f"refusing: case weight {_weight_target_kg:g} kg cannot be reached; "
                        f"the solved body measures {_final_kg:.1f} kg "
                        f"({_final_error * 100.0:.1f}% away, beyond 15%); no body is built"
                    )
                _w_info = {
                    **_w_info,
                    "heightMacro": macro["height"],
                    "finalVolumeLitres": _final_litres,
                    "finalKg": _final_kg,
                    "finalErrorPercent": _final_error * 100.0,
                    "finalStatureMeters": round(float(_final_meas["statureMeters"]), 4),
                }
                _WEIGHT_SOLVE_RECORD.update(_w_info)
                print(f"WEIGHT_SOLVE {json.dumps(_w_info)}")
                if _w_info.get("warning"):
                    print(_w_info["warning"])
                elif _final_error > 0.05:
                    print(
                        f"WARNING: case weight {_weight_target_kg:g} kg; the solved body "
                        f"measures {_final_kg:.1f} kg ({_final_error * 100.0:.1f}% away)"
                    )

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()

    from bl_ext.user_default.mpfb.services.humanservice import HumanService

    if reference is not None:
        from bl_ext.user_default.mpfb.services.targetservice import TargetService

        human = HumanService.create_human(feet_on_ground=True, macro_detail_dict=macro)
        # Bake the macro targets into the basis so the EXPORTED body reflects the
        # reference (see the module docstring for the measured reason).
        TargetService.bake_targets(human)
        bpy.context.view_layer.update()
        prefix = f"mpfb_{args.reference}"
        human.name = f"{prefix}_body_mesh"
        claim_mesh_data_name(human, f"{prefix}_body")
    else:
        # No reference: default macros UNLESS the case declares a numeric identity
        # (#576). The manifest id comes through --eye-colour-reference (the #519
        # per-actor seam this file already established for exactly this actor: the
        # peds parent shares Aisha's default-macro body, so her authored block is
        # not reachable through --reference) and the macros come from the PROVEN
        # #329 mapping in body_param_stage (D1 — wire, never hand-author a second
        # translation). A bake with no manifest / no numeric identity keeps the
        # literal default-macro path byte-for-byte (aisha). The macro TARGETS are
        # baked into the basis exactly like the reference path above — without the
        # bake the exported body does not reflect the macro dict (measured, see the
        # module docstring).
        human = HumanService.create_human(feet_on_ground=True, **({"macro_detail_dict": macro} if _numeric else {}))
        if _numeric:
            from bl_ext.user_default.mpfb.services.targetservice import TargetService  # noqa: E402

            # CH2c: carry the child weight solve's fat/extension stages into
            # the real bake (record empty for adults/in-range children).
            _apply_child_weight_extension(
                human,
                float(_WEIGHT_SOLVE_RECORD.get("fatScale", 0.0) or 0.0),
                float(_WEIGHT_SOLVE_RECORD.get("extE", 0.0) or 0.0),
            )
            TargetService.bake_targets(human)
            bpy.context.view_layer.update()
        # Default-macro path: mesh names key off the case actor id, not the
        # manifest id — materialize_mpfb MESH_PREFIX_BY_EYE_COLOUR_REFERENCE.
        _mesh_prefix = mesh_prefix_for_subject(subject_id, args.eye_colour_reference)
        human.name = f"{_mesh_prefix}_body_mesh"
        claim_mesh_data_name(human, f"{_mesh_prefix}_body")

    # #509/#581 — case-declared pregnancy reaches a vertex. The OB fixture declares
    # 34 weeks; before this wiring nothing in the pipeline consumed it (the planted
    # contract measured the shipped body INSIDE the non-pregnant band). The morph is
    # DERIVED, not authored: pregnancy_target keeps only the abdomen-band deltas
    # MakeHuman itself wrote in stock stomach-pregnant-incr (237 of 607 kept; the 238
    # chest-band deltas are dropped — applying them whole produced +72 mm chest and
    # the counterweight-forbidden obese figure). It loads through MPFB's own
    # TargetService and is baked into the basis immediately (same discipline as the
    # macro bake: the exported geometry must carry it, garment fits see the gravid
    # torso). Weight = weeks/40 (34 -> 0.85), chosen by sweep calibration
    # (.openclinxr/evidence/issue-581/calibration.json): the only swept weight whose
    # abdomen/chest clears the contract's derived 1.476 threshold while chest/hip
    # hold. weeks=0 is the no-op path — non-pregnant actors are untouched.
    if getattr(args, "pregnancy_weeks", 0) > 0:
        _makeclothes_dir_preg = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
        if str(_makeclothes_dir_preg) not in sys.path:
            sys.path.insert(0, str(_makeclothes_dir_preg))
        from pregnancy_target import (  # noqa: E402
            apply_case_driven_gravid_morph,
            bake_gravid_morph_into_basis,
            derive_localized_gravid_target,
        )

        _preg_target = (
            REPO_ROOT / ".openclinxr/evidence/issue-581/derived-gravid-abdomen.target"
        )
        _preg_mpfb_target = provider_cache_path(
            "mpfb/extracted/data/targets/stomach/stomach-pregnant-incr.target.gz"
        )
        _preg_mpfb_root = _preg_mpfb_target.parents[3]
        _preg_mpfb_base = provider_cache_path(
            "mpfb/extracted/data/3dobjs/base.obj"
        )
        if _preg_mpfb_base != _preg_mpfb_root / "data/3dobjs/base.obj":
            raise RuntimeError(
                "pregnancy provider inputs resolved across different cache roots: "
                f"target={_preg_mpfb_target}, base={_preg_mpfb_base}"
            )
        _preg_report = derive_localized_gravid_target(
            _preg_mpfb_root,
            _preg_target,
            weight=float(args.pregnancy_weeks) / 40.0,
        )
        _preg_applied = apply_case_driven_gravid_morph(
            human, weeks=float(args.pregnancy_weeks), target_path=_preg_target
        )
        bake_gravid_morph_into_basis(human)
        print(
            f"GRAVID_MORPH {json.dumps({'derivation': _preg_report, 'applied': _preg_applied})}"
        )
    # aisha-anny-w2 (b): stock stomach-pregnant-incr at the manifest's solved
    # weight, baked into the basis like the macros. No abdomen-band filter:
    # the fundus sits at 0.62-0.70 stature at 34 wk. --pregnancy-weeks untouched.
    if getattr(args, "pregnancy_from_reference", False):
        if getattr(args, "pregnancy_weeks", 0):
            raise RuntimeError(
                "refusing: --pregnancy-from-reference and --pregnancy-weeks both set "
                "(pick one morph source)"
            )
        if _pregnancy_from_ref_weight is None:
            raise RuntimeError("pregnancy-from-reference: no weight resolved")
        if _pregnancy_from_ref_weight > 0:
            from bl_ext.user_default.mpfb.services.targetservice import TargetService as _PregTS  # noqa: E402

            _stock = provider_cache_path(
                "mpfb/extracted/data/targets/stomach/stomach-pregnant-incr.target.gz"
            )
            if not _stock.is_file():
                raise RuntimeError(f"pregnancy-from-reference: stock target missing: {_stock}")
            _preg_key = _PregTS.load_target(human, str(_stock), weight=float(_pregnancy_from_ref_weight))
            # aisha-anny-w8: weights above 1.0 (operator decision 2026-12-15)
            # need the slider raised first: a fresh key's slider_max is 1.0
            # and the load's value assignment clamps there (measured: 1.25
            # == 1.0 waist). Same stock deltas, linear extrapolation.
            if _preg_key is not None and float(_pregnancy_from_ref_weight) > 1.0:
                _preg_key.slider_max = float(_pregnancy_from_ref_weight)
                _preg_key.value = float(_pregnancy_from_ref_weight)
            bpy.context.view_layer.update()
            _preg_key_name = _preg_key.name if _preg_key is not None else None
            _restore = []
            for _kb in list(human.data.shape_keys.key_blocks):
                if _preg_key_name is not None and _kb.name == _preg_key_name:
                    continue
                if abs(_kb.value) > 1e-9:
                    _restore.append((_kb, _kb.value))
                    _kb.value = 0.0
            _PregTS.bake_targets(human)
            for _kb, _v in _restore:
                _kb.value = _v
            bpy.context.view_layer.update()
            _preg_applied_report = {
                    "weight": _pregnancy_from_ref_weight,
                    "sourceManifest": _pregnancy_from_ref_source,
                    "stockTarget": str(_stock),
                    "shapeKey": _preg_key_name,
                }
            if _pregnancy_weight_override_record is not None:
                _preg_applied_report["override"] = dict(
                    _pregnancy_weight_override_record
                )
            print(
                "PREGNANCY_FROM_REFERENCE_APPLIED "
                + json.dumps(_preg_applied_report)
            )
        else:
            # aisha-anny-w5 control: belly weight 0 — no gravid morph is
            # loaded or baked; the body carries the transferred phenotype
            # (age/weight/cupsize-c0/race) with a flat abdomen.
            print(
                "PREGNANCY_FROM_REFERENCE_APPLIED "
                + json.dumps(
                    {
                        "weight": 0.0,
                        "mode": "control-belly-0",
                        "sourceManifest": _pregnancy_from_ref_source,
                    }
                )
            )
    human.data.materials.clear()
    skin_material_name = f"mpfb_skin_{subject_id}"

    # #343 — the SKIN material is the slice. Every MPFB material except the eyes was
    # a hand-authored flat colour: all three actors shared the literal (0.68, 0.53,
    # 0.44) at this line, and MPFB's SHIPPED procedural skin shader
    # (data/node_trees/enhanced_skin.json) had never been called. Load it through
    # the shipped MaterialService (D1: wire the proven tool, do not hand-author a
    # node graph), then drive the tone from the reference's phenotype token via the
    # master-color group node (MaterialService's own per-character skin tone
    # mechanism). The glTF exporter does NOT bake the procedural tree (measured:
    # flat [1,1,1,1] on export); a later step bakes the shader output to a
    # baseColorTexture before export.
    from bl_ext.user_default.mpfb.services.materialservice import MaterialService as _MaterialService  # noqa: E402

    # st-vitphys: the tone reads the CASE actor (--skin-tone wins), not the
    # borrowed nurse reference. A tone-keyed family albedo takes precedence
    # over the reference-keyed skins01 mhmat on the same photographic path.
    _skin_tone = args.skin_tone or phenotype_skin_tone(args.reference)
    _family_albedo = resolve_family_albedo(_skin_tone)
    if _family_albedo is not None:
        print(
            "SKIN_ALBEDO_SOURCE "
            + json.dumps(
                {
                    "tone": _skin_tone,
                    "source": "family",
                    "path": str(_family_albedo[0]),
                    "sha256": _family_albedo[1],
                    "mhmat_skipped": True,
                }
            )
        )
    _mhmat_stem = SKIN_MHMAT_BY_REFERENCE.get(args.reference) if args.reference else None
    if _family_albedo is not None:
        _mhmat_stem = None
    _mhmat_path = resolve_skins01_mhmat(_mhmat_stem) if _mhmat_stem else None
    if _family_albedo is None:
        print(
            "SKIN_ALBEDO_SOURCE "
            + json.dumps(
                {
                    "tone": _skin_tone,
                    "source": "skins01_mhmat" if _mhmat_path is not None else "tint_only",
                    "mhmat": str(_mhmat_path) if _mhmat_path is not None else None,
                }
            )
        )
    _skin_mat = _MaterialService.create_v2_skin_material(
        skin_material_name,
        human,
        mhmat_file=str(_mhmat_path) if _mhmat_path is not None else None,
    )
    if _mhmat_path is not None:
        print(
            "SKIN_MHMAT "
            + json.dumps(
                {
                    "stem": _mhmat_stem,
                    "path": str(_mhmat_path),
                    "licence": "CC0",
                    "via": "skins01 catalogue",
                }
            )
        )
    if (args.skin_tone or _SUPPLIED_PHENOTYPE is not None) and _skin_tone not in SKIN_TONE_RGB and _family_albedo is None:
        raise RuntimeError(
            f"refusing: skin tone {_skin_tone!r} has no SKIN_TONE_RGB row and no family "
            f"albedo; known tones are {sorted(SKIN_TONE_RGB)} (no silent default tint)"
        )
    _skin_rgb = SKIN_TONE_RGB.get(_skin_tone, SKIN_TONE_RGB["default"])
    _master_color = next(
        (
            n
            for n in _skin_mat.node_tree.nodes
            if n.bl_idname == "ShaderNodeGroup"
            and (n.node_tree.name if n.node_tree else "") == "MpfbSkinMasterColor"
        ),
        None,
    )
    if _master_color is None:
        raise RuntimeError("#343: MpfbSkinMasterColor group node missing from enhanced_skin material")
    _master_color.inputs["SkinColor"].default_value = (*_skin_rgb, 1.0)
    print(
        f"SKIN_MATERIAL {skin_material_name} tone={_skin_tone} "
        f"rgb={[round(x, 3) for x in _skin_rgb]} shader=enhanced_skin"
    )
    if _family_albedo is not None:
        # st-vitphys: wire the family PNG into DiffuseTexture with strength
        # 1.0 — the same photographic path create_v2_skin_material uses for a
        # skins01 mhmat diffuse (the tint above stays as fallback only).
        from bl_ext.user_default.mpfb.services.nodeservice import NodeService as _NodeService  # noqa: E402

        _fam_texco = _NodeService.create_node(
            _skin_mat.node_tree, "ShaderNodeTexCoord",
            name="FamilyAlbedoTexCoord", label="Texture Coordinates",
            xpos=-901, ypos=425,
        )
        _fam_diffuse = _NodeService.create_image_texture_node(
            _skin_mat.node_tree, name="FamilyAlbedoDiffuse",
            label="Family Albedo", xpos=-556, ypos=602,
            image_path_absolute=str(_family_albedo[0]),
        )
        _skin_mat.node_tree.links.new(
            _fam_diffuse.outputs["Color"], _master_color.inputs["DiffuseTexture"]
        )
        _skin_mat.node_tree.links.new(
            _fam_texco.outputs["UV"], _fam_diffuse.inputs["Vector"]
        )
        _master_color.inputs["DiffuseTextureStrength"].default_value = 1.0
        print(
            "SKIN_FAMILY_ALBEDO "
            + json.dumps(
                {
                    "tone": _skin_tone,
                    "path": str(_family_albedo[0]),
                    "sha256": _family_albedo[1],
                }
            )
        )

    INNER_MOUTH_DILATE_PX = 128
    # Inner mouth (CEO grade 2026-09-19: open aa shows an upper tooth row with a
    # dark-hole lower cavity). MPFB ships the proven region mask
    # data/textures/mpfb_inside-mouth.jpg (CC0 via LICENSE.ASSETS.md, recorded
    # in third-party-asset-licence-ledger.md) with a registered but UNUSED
    # wrapper (nodewrappermpfbsystemvaluetextureinsidemouth.py:
    # NodeWrapperMpfbSystemValueTextureInsideMouth, in COMPOSITE_NODE_WRAPPERS).
    # The v2 skin graph (nodewrapperskin.py) and BodySectionsRouter consume the
    # sibling Lips/Face masks and never InsideMouth, so nothing samples it.
    # D1: instantiate the proven wrapper via its own create_instance (the same
    # AbstractGroupWrapper path the skin graph uses internally) and mix a deep
    # cavity shade over the router output where the mask is 1. The #343 DIFFUSE
    # COLOR bake captures material-output surface, so the shade lands in the
    # albedo PNG at the mouth UVs and ships in glTF baseColorTexture. No new
    # geometry, no new image asset. F1 / ORPHAN_EXTEND_SKIP_THROAT /
    # run_teeth_rest_clearance below are untouched.
    from bl_ext.user_default.mpfb.entities.nodemodel.v2.composites.nodewrappermpfbsystemvaluetextureinsidemouth import (  # noqa: E402
        NodeWrapperMpfbSystemValueTextureInsideMouth as _InsideMouthWrapper,
    )
    from bl_ext.user_default.mpfb.services.locationservice import LocationService as _MouthLoc  # noqa: E402

    _skin_nt = _skin_mat.node_tree
    _is_mouth = _InsideMouthWrapper.create_instance(
        _skin_nt, name="IsInsideMouth", label="Is Inside Mouth"
    )
    _router_link = next(
        (
            _l
            for _l in _skin_nt.links
            if _l.from_node.name == "BodySectionsRouter"
            and _l.to_node.bl_idname == "ShaderNodeOutputMaterial"
        ),
        None,
    )
    if _router_link is None:
        raise RuntimeError(
            "inner-mouth wire: BodySectionsRouter->Material Output link missing"
        )
    _mouth_out_sock = _router_link.to_socket
    _mouth_from_sock = _router_link.from_socket
    _skin_nt.links.remove(_router_link)
    # Principled in the cavity is lit and reads as the same dark hole (aa
    # crops pixel-identical). Emission bakes an unlit shade into albedo.
    _cavity_emit = _skin_nt.nodes.new("ShaderNodeEmission")
    _cavity_emit.name = "InnerMouthCavity"
    _cavity_emit.label = "Inner Mouth Cavity"
    _cavity_emit.inputs["Color"].default_value = (0.72, 0.28, 0.32, 1.0)
    _cavity_emit.inputs["Strength"].default_value = 1.0
    _mouth_mix = _skin_nt.nodes.new("ShaderNodeMixShader")
    _mouth_mix.name = "InnerMouthMix"
    _mouth_mix.label = "Inner Mouth Mix"
    _skin_nt.links.new(_mouth_from_sock, _mouth_mix.inputs[1])
    _skin_nt.links.new(_cavity_emit.outputs["Emission"], _mouth_mix.inputs[2])
    # CC0 island misses 333 inner-lip-wall faces (inside<32). Numpy 3x3 OR
    # dilate=128 covers 332/333. Mix Fac is the dilated image, not IsInsideMouth
    # (wrapper stays in the graph) and not IsLips (outer vermillion).
    _mouth_jpg = pathlib.Path(_MouthLoc.get_mpfb_data("textures")) / "mpfb_inside-mouth.jpg"
    if not _mouth_jpg.is_file():
        raise RuntimeError(f"inner-mouth wire: missing CC0 mask {_mouth_jpg}")
    _src_mouth = bpy.data.images.load(str(_mouth_jpg), check_existing=True)
    _mw, _mh = _src_mouth.size
    _src_px = np.array(_src_mouth.pixels[:]).reshape(_mh, _mw, 4)
    _undilated = (_src_px[..., 0] * 255.0 >= 32.0)
    _dilated = _undilated.copy()
    for _ in range(INNER_MOUTH_DILATE_PX):
        _pad = np.pad(_dilated, 1, mode="constant", constant_values=False)
        _dilated = (
            _pad[:-2, :-2] | _pad[:-2, 1:-1] | _pad[:-2, 2:]
            | _pad[1:-1, :-2] | _pad[1:-1, 1:-1] | _pad[1:-1, 2:]
            | _pad[2:, :-2] | _pad[2:, 1:-1] | _pad[2:, 2:]
        )
    # The 128px square dilation reaches the seam-adjacent lip-wall chart, but
    # also the unrelated left-finger chart beside it in atlas space.  Restrict
    # the applied image to the source mouth island plus its direct OBJ-seam
    # neighbours.  A 2px gutter matches the COLOR bake margin while no texel
    # belonging to another island can reach either the shader or stamp path.
    _mouth_base_obj = pathlib.Path(_MouthLoc.get_mpfb_data("3dobjs/base.obj"))
    if not _mouth_base_obj.is_file():
        raise RuntimeError(f"inner-mouth wire: missing MPFB base OBJ {_mouth_base_obj}")
    _unrestricted_texels = int(_dilated.sum())
    _dilated = restrict_inner_mouth_mask_from_obj(
        _undilated,
        _dilated,
        _mouth_base_obj,
        gutter_px=2,
    )
    print(
        "INNER_MOUTH_ISLAND_RESTRICT "
        f"before={_unrestricted_texels} after={int(_dilated.sum())}"
    )
    _dil_px = np.zeros((_mh, _mw, 4), dtype=np.float32)
    _dil_px[..., :3] = _dilated[..., None]
    _dil_px[..., 3] = 1.0
    _job_tmp = os.environ.get("OPENCLINXR_JOB_TMP")
    _dil_dir = (
        pathlib.Path(_job_tmp)
        if _job_tmp
        else pathlib.Path(tempfile.mkdtemp(prefix="ocx-innermouth-dilate-"))
    )
    _dil_dir.mkdir(parents=True, exist_ok=True)
    _dil_png = _dil_dir / f"mpfb_inside-mouth-dilate{INNER_MOUTH_DILATE_PX}.png"
    _dil_img = bpy.data.images.new("InnerMouthDilate", _mw, _mh, alpha=True)
    _dil_img.pixels[:] = _dil_px.ravel()
    _dil_img.filepath_raw = str(_dil_png)
    _dil_img.file_format = "PNG"
    _dil_img.save()
    _dil_tex = _skin_nt.nodes.new("ShaderNodeTexImage")
    _dil_tex.name = "InnerMouthDilateTex"
    _dil_tex.label = "Inner Mouth Dilate"
    _dil_tex.image = bpy.data.images.load(str(_dil_png), check_existing=False)
    _dil_uv = _skin_nt.nodes.new("ShaderNodeTexCoord")
    _dil_uv.name = "InnerMouthDilateUV"
    _skin_nt.links.new(_dil_uv.outputs["UV"], _dil_tex.inputs["Vector"])
    _skin_nt.links.new(_dil_tex.outputs["Color"], _mouth_mix.inputs["Fac"])
    _skin_nt.links.new(_mouth_mix.outputs["Shader"], _mouth_out_sock)
    print("INNER_MOUTH mask=mpfb_inside-mouth.jpg dilate=128 node=IsInsideMouth mix=InnerMouthMix")

    # #222: wire the proven bounds-derived scalp/hair material region from the Anny rail
    # (tools/openclinxr/asset-pipeline/anny/automate_blender.py:4201) instead of hand-authoring
    # a UV sphere (D1: "do not have workers hand-author bespoke geometry"). The function is not
    # topology-bound: it derives the region from mesh bounds, auto-detects the dominant height
    # axis, and excludes the front mid-face band (#73). MPFB create_human is Blender-local
    # Z-up with the face at -Y (measured 2026-08-11: nose tip at y=-0.168, head positive
    # extreme at +0.054) — exactly what the function's Z-height branch expects, so NO Z-flip is
    # applied. A 180-deg Z flip (the pre-#317 assumption that create_human faces +Y) pushes the
    # face to +Y, the face-band exclusion never fires (skippedFaceFrontFaceCount=0), and the
    # scalp paint covers the eyes/brows — which strands their morph-target deltas on the scalp
    # primitive at export and made #317's face census read them as empty.
    import sys as _sys

    _anny_dir = REPO_ROOT / "tools/openclinxr/asset-pipeline/anny"
    if str(_anny_dir) not in _sys.path:
        _sys.path.insert(0, str(_anny_dir))
    from automate_blender import apply_mesh_native_scalp_hair_material_region  # noqa: E402

    # #387 — the scalp paint is a self-declared PLACEHOLDER (its own docstring,
    # automate_blender.py:4245: "before a real groom/hair-card source stage exists").
    # RULE (2026-08-14 medical wardrobe): do not emit the shell whenever this bake
    # will fit a hair mesh. The decision lives in body_param_stage.scalp_placeholder_retired_for
    # so both producers share one rule; figure id is logging only. The Anny function
    # is untouched (D1); the call is skipped when hair will exist.
    _makeclothes_dir_scalp = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
    if str(_makeclothes_dir_scalp) not in sys.path:
        sys.path.insert(0, str(_makeclothes_dir_scalp))
    from garment_ops import scalp_placeholder_retired_for  # noqa: E402

    # F3b-1/J1-4d: the figure id + scalp decision come from bake_scalp_decision
    # (figure_id_for_bake composed with the garment_ops rule) below, once the
    # fitted-hair fact is known. Supplied route -> own stem; never a shipped id.
    # F3b-1: supplied route takes hair ONLY from --hair-style (validated above);
    # the None-keyed aisha bob row is unreachable there. G1: --hair-style none
    # is the deliberate no-hair bake (the hair_generate station owns hair), so
    # the body carries no second hair mesh.
    _hair_style = (
        (None if args.hair_style == "none" else args.hair_style)
        if _SUPPLIED_PHENOTYPE is not None
        else (
            args.hair_style
            or HAIR_STYLE_BY_OUTPUT_STEM.get(pathlib.Path(args.output).stem)
            or HAIR_STYLE_BY_REFERENCE.get(args.reference)
        )
    )
    _fitted_hair_will_exist = bool(_hair_style)
    # G2: on the supplied route the strand-hair station owns the hair, so the
    # placeholder paint is retired there too -- with --hair-style none there
    # is no fitted mesh, and the old rule left the jagged dark cap in place.
    _figure_id, _scalp_retired = bake_scalp_decision(
        output_stem=pathlib.Path(args.output).stem, reference=args.reference,
        supplied=_SUPPLIED_PHENOTYPE is not None,
        fitted_hair_present=_fitted_hair_will_exist,
        retired_for=scalp_placeholder_retired_for)
    if _scalp_retired:
        scalp_hair_region = {
            "retired": True,
            "figureId": _figure_id,
            "reason": (
                "RULE: placeholder scalp suppressed on the supplied route (hair station owns hair)"
                if _SUPPLIED_PHENOTYPE is not None
                else "RULE: placeholder scalp suppressed wherever a fitted hair mesh exists"
            ),
            "hairStyle": _hair_style,
        }
    else:
        scalp_hair_region = apply_mesh_native_scalp_hair_material_region(
            human, {"hair_color": "black", "hair_density": 0.65}
        )
    print(f"SCALP_HAIR_REGION {scalp_hair_region}")

    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = human
    human.select_set(True)
    bpy.ops.mpfb.add_standard_rig()

    # #317: replace the MPFB UI operator with the proven TargetService path.
    # bpy.ops.mpfb.load_face_shape_keys() reads FACEOPS_PROPERTIES from the panel, finds nothing
    # in a headless run, warns, and returns FINISHED — the bake looked green while Aisha shipped
    # with ZERO face targets (D1: wire the proven tool, do not hand-author morph geometry).
    # body_param_stage.load_mpfb_face_shape_keys walks the MPFB extension target tree and calls
    # TargetService.filename_to_shapekey_name + TargetService.load_target directly — the path
    # that gave the two hm08 library bodies their 27 face targets and 13 working mouth shapes.
    import sys as _sys2

    _makeclothes_dir = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
    if str(_makeclothes_dir) not in _sys2.path:
        _sys2.path.insert(0, str(_makeclothes_dir))
    from mpfb_body import load_mpfb_face_shape_keys  # noqa: E402

    _face_targets = parse_face_targets(args.face_targets)
    face_status = load_mpfb_face_shape_keys(
        human, required_names=list(_face_targets) or None
    )
    print(f"FACE_TARGETS {face_status}")
    if face_status.get("error") or (face_status.get("loaded") or 0) < 8:
        raise RuntimeError(f"face target load failed: {face_status}")
    mouth_named = [n for n in (face_status.get("names") or []) if any(
        k in n for k in ("mouth", "lip", "jaw")
    )]
    print(f"FACE_TARGETS_MOUTH_NAMED {len(mouth_named)} {mouth_named}")
    if len(mouth_named) < 8:
        raise RuntimeError(
            f"fewer than 8 mouth-named face targets loaded ({len(mouth_named)}); "
            f"a bake that ships without usable mouth morphs must fail loudly"
        )
    # AU12 mouth-corner-puller is shipped on factory GLBs and must not regress
    if "mouth-corner-puller" not in (face_status.get("names") or []):
        raise RuntimeError("missing required AU12 face target: mouth-corner-puller")

    # --face-targets: fold requested weights into the Basis BEFORE the #318
    # helper strip (same load-bearing order as the visemes below). Absent/empty
    # is inert: no weight is set and no bake runs, so the output matches a run
    # without the flag. (_face_targets parsed above and passed as required_names
    # so explicitly requested targets are loaded even outside the cap.)
    if _face_targets:
        _key_blocks = (
            human.data.shape_keys.key_blocks if human.data.shape_keys else []
        )
        _available = sorted(kb.name for kb in _key_blocks)
        _unknown = [n for n in _face_targets if n not in _available]
        if _unknown:
            raise RuntimeError(
                f"unknown --face-targets {sorted(_unknown)}; "
                f"available face shape keys: {_available}"
            )
        for _name, _w in _face_targets.items():
            human.data.shape_keys.key_blocks[_name].value = float(_w)
        print(f"FACE_TARGETS_APPLY {json.dumps(_face_targets)}")
        # Fold the weighted mix into the Basis WITHOUT removing keys:
        # TargetService.bake_targets deletes every key block, and the eyebrow
        # FACS transfer downstream requires the eyebrows-* body keys. A temp
        # from_mix key captures the mix; its cos are copied onto the Basis,
        # the temp is dropped, then all non-Basis keys return to 0.
        _mix = human.shape_key_add(name="face_targets_bake_mix", from_mix=True)
        _basis = human.data.shape_keys.key_blocks["Basis"]
        for _i, _pt in enumerate(_mix.data):
            _basis.data[_i].co = _pt.co
        human.shape_key_remove(_mix)
        bpy.context.view_layer.update()
        for _kb in human.data.shape_keys.key_blocks:
            if _kb.name != "Basis":
                _kb.value = 0.0
        print("FACE_TARGETS_BAKED True")

    # #432 (E6.3) — apply the 15 visemes02 targets BEFORE the #318 helper strip, as clothes
    # do. FaceService.load_targets is the proven tool (#428: faceservice.py:154): the flags
    # below load exactly the 15 META_VISEMES names onto the FULL basemesh. Ten of the
    # targets reference helper verts up to 14,991-15,119 (#426), so the load MUST run while
    # the full topology exists — the strip deletes those verts and re-maps shape-key blocks,
    # and a target loaded after the strip would mis-index (the same load-bearing order as
    # the face keys above, body_param_stage.py #221 A2). The staged pack
    # (staged visemes pack under the provider cache, operator assumption
    # 2026-08-11) is installed into the MPFB extension's data targets tree first — the
    # standard way a MakeHuman target pack becomes available to TargetService.target_full_path
    # — then the shipped service is called with the #428 flags. configure_lip_sync
    # (faceservice.py:304) is NOT called: it requires the iocgpoly_lip_sync addon, which is
    # not installed on this machine; the runtime mapping is out of scope for an inspect GLB
    # and is recorded in the provenance artifact.
    install_visemes02_targets()
    from bl_ext.user_default.mpfb.services.faceservice import FaceService as _FaceService  # noqa: E402

    _FaceService.load_targets(
        human,
        load_microsoft_visemes=False,
        load_meta_visemes=True,
        load_arkit_faceunits=False,
    )
    bpy.context.view_layer.update()
    _viseme_keys = [
        kb.name
        for kb in (human.data.shape_keys.key_blocks if human.data.shape_keys else [])
        if kb.name.startswith("viseme_")
    ]
    if len(_viseme_keys) != 15:
        raise RuntimeError(
            f"#432: expected 15 viseme_* shape keys after FaceService.load_targets, "
            f"got {len(_viseme_keys)}: {sorted(_viseme_keys)}"
        )
    for _kb in human.data.shape_keys.key_blocks:
        if _kb.name != "Basis":
            _kb.value = 0.0
    print(f"VISEMES02_LOADED {len(_viseme_keys)} {sorted(_viseme_keys)}")

    # #337: fit MakeHuman's default CC0 eyes on the FULL basemesh BEFORE the #318 helper
    # strip. The eye .mhclo (`data/eyes/hm08/low-poly` in the makehumancommunity/makehuman2
    # repo) references ONLY helper verts 14598-14741 — the helper-l-eye / helper-r-eye
    # volumes the issue measured — so the fit MUST run while those verts exist. The header
    # of the .mhclo is the licence: "This asset was explicitly released as CC0 in september
    # 2020", copyright holders Data Collection AB / Joel Palmius / Jonas Hauquier (recorded
    # in third-party-asset-licence-ledger.md). `HumanService.add_mhclo_asset` is the proven
    # MPFB-native path (mesh load + ClothesService fit + delete group + rigging);
    # material_type="PROCEDURAL_EYES" applies MPFB's OWN shipped shader
    # (data/node_trees/procedural_eyes.json + data/settings/eye_settings.default.json), so
    # no hand-authored geometry and no hand-authored material. `add_mhclo_asset`'s own
    # set_up_rigging/interpolate_weights then weights every eye vert to the standard rig's
    # eye.L/eye.R bones (probe below: dominant groups eye.L: 48 / eye.R: 48) — the eye
    # mesh, not the socket skin, is what the gaze drive must move (#296). The eye is a
    # SEPARATE object, so the #318 helper strip (which deletes the helper verts the fit
    # referenced) does not touch it.
    # Eyetex review 2026-10-13 (measured, baked): the high-poly asset fits,
    # weights (eye.L/eye.R) and exports, but its stock UVs pinch BOTH corneal
    # poles to the texture background corner (obj uv ~0.937,0.069) while
    # low-poly poles sit mid-iris: a high-poly bake renders white eyes with
    # any pupil-centred texture. The high-poly path stays available but is
    # NOT the pick; production eyes stay low-poly (+ --eye-subdivide).
    # Eyetex --eye-asset: "high-poly" fits data/eyes/hm08/high-poly instead
    # (uuid 2c12f43b-1303-432c-b7ce-d78346baf2e6, same CC0 header + holders,
    # 532 verts/eye, +12% cornea bulge at the front pole, declares the same
    # ../materials/brown.mhmat so UVs map onto the same texture). Staged under
    # the provider cache eyes high-poly dir (gitignored).
    # Default "low-poly" keeps every other bake byte-stable.
    _eye_asset = getattr(args, "eye_asset", "low-poly")
    if _eye_asset == "high-poly":
        _eyes_dir = pathlib.Path("eyes/makehuman-highpoly")
        _eye_stem = "high-poly"
    else:
        _eyes_dir = pathlib.Path("eyes/makehuman-default")
        _eye_stem = "low-poly"
    try:
        eye_mhclo = provider_cache_path(_eyes_dir / f"{_eye_stem}.mhclo")
        eye_obj = provider_cache_path(_eyes_dir / f"{_eye_stem}.obj")
    except RuntimeError as error:
        raise RuntimeError(
            f"#337: CC0 MakeHuman {_eye_stem} eye sources missing in provider cache: {error}"
        ) from error

    from bl_ext.user_default.mpfb.services.humanservice import HumanService as _HumanService  # noqa: E402

    eyes_asset = _HumanService.add_mhclo_asset(
        str(eye_mhclo),
        human,
        asset_type="eyes",
        subdiv_levels=0,
        material_type="PROCEDURAL_EYES",
    )
    bpy.context.view_layer.update()
    # #337 resume: name the eye mesh data with the eye channel so the exported glTF mesh
    # name matches the evidence regex (`/eye|cornea|iris|sclera/`) — the OBJ import's
    # `low-poly` data name does not. Same convention as the footwear channel rename.
    # Eyetex: stem tracks --eye-asset so high-poly bytes are distinguishable.
    _eye_slug = _eye_stem.replace("-", "_")
    eyes_asset.data.name = f"makeclothes_library_eyes_{_eye_slug}_mpfb_{subject_id}_mesh"
    eye_tris = sum(max(len(p.vertices) - 2, 0) for p in eyes_asset.data.polygons)
    # Probe: dominant vertex groups on the eye mesh immediately after add_mhclo_asset
    # (before the k-NN transfer below) — tells us whether interpolate_weights gave the
    # eye mesh eye-bone weights from the helper verts.
    from collections import Counter as _Counter

    _dom = _Counter()
    for _v in eyes_asset.data.vertices:
        best = None
        best_w = 0.0
        for _ge in _v.groups:
            _g = eyes_asset.vertex_groups[_ge.group]
            if _ge.weight > best_w:
                best, best_w = _g.name, _ge.weight
        if best:
            _dom[best] += 1
    print(
        f"EYES_FIT {eyes_asset.name} verts {len(eyes_asset.data.vertices)} "
        f"tris {eye_tris} material {[m.name for m in eyes_asset.data.materials]} "
        f"dominantGroups {dict(_dom.most_common(6))}"
    )

    # #377: shrink each eye to its anatomical axial length and re-seat it forward
    # (see resize_eyes_to_anatomy). Runs BEFORE the socket-footprint measurement
    # below so the scalp unpaint, forehead plane and hairline all use the FINAL
    # eye geometry — the eye area is unpainted where the shipped eye actually sits.
    _eye_target_mm = _eye_target_for_output_stem(
        pathlib.Path(args.output).stem, args.eye_diameter_mm)["targetDiameterMm"]
    _eye_armature = next((o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None)
    # Eyeglobe fit (tsk_55d4f55390439822): per-stem globe scale + forward seat
    # behind --eye-asset high-poly; absent stem = identity (byte-stable).
    _fit_scale, _fit_forward_mm = EYE_GLOBE_FIT_BY_OUTPUT_STEM.get(
        pathlib.Path(args.output).stem, (1.0, 0.0))
    if (_fit_scale, _fit_forward_mm) != (1.0, 0.0) and getattr(
            args, "eye_asset", "low-poly") != "high-poly":
        raise RuntimeError(
            "EYEGLOBE: globe fit is only valid with --eye-asset high-poly "
            f"(stem {pathlib.Path(args.output).stem!r} has a fit row)")
    _eye_resize_rows = resize_eyes_to_anatomy(
        eyes_asset, _eye_target_mm, _eye_armature,
        extra_scale=_fit_scale, extra_forward_mm=_fit_forward_mm)
    print(
        "EYEGLOBE_FIT "
        + json.dumps(
            {
                "stem": pathlib.Path(args.output).stem,
                "fitScale": _fit_scale,
                "fitForwardMm": _fit_forward_mm,
            }
        )
    )
    print(
        "EYES_ANATOMICAL "
        + json.dumps(
            {
                "targetDiameterMm": _eye_target_mm,
                "perEye": [
                    {
                        "side": s,
                        "beforeDiameterMm": round(b, 3),
                        "scale": round(sc, 4),
                        "seatShiftForwardMm": round(sh, 3),
                    }
                    for s, b, sc, sh in _eye_resize_rows
                ],
            }
        )
    )

    # #338 — the between-layers defect this issue exists to instrument. The scalp
    # material region is painted ABOVE (line ~439) BEFORE the eyes are fitted here,
    # and its crown band (0.935 H) covers the eye sockets: the scalp-painted brow
    # renders IN FRONT of the eyes (measured on the shipped bytes: nurse eyes 0.50
    # occluded-by-scalp, scalp maxZ 1.1 cm anterior to the eye maxZ; #337 landed the
    # eyes 20 minutes after #282 fixed the face band, and the band [0.82, 0.93] is
    # correct and blind to eyes at 0.93-0.945 H). Keep the band and the crown — the
    # scalp legitimately covers the crown (#6p: no deletion without a replacement).
    # UNPAINT the scalp only inside the fitted eye mesh's own XY footprint, reverting
    # those polygons to the skin material: the eye area then shows skin and the eyes
    # render through the socket opening. The footprint is measured from the fitted
    # eye mesh — no fitted constant. Both frames are world (matrix_world) so the
    # comparison is transform-safe.
    eye_world = np.array([tuple(eyes_asset.matrix_world @ v.co) for v in eyes_asset.data.vertices])
    eye_min_x = float(eye_world[:, 0].min())
    eye_max_x = float(eye_world[:, 0].max())
    eye_min_y = float(eye_world[:, 1].min())
    eye_max_y = float(eye_world[:, 1].max())
    # Expand the footprint by the BODY's own median edge length — the natural scale
    # of the surface. A polygon whose CENTER sits just outside the eye bounds still
    # overhangs the socket (measured: the first bake left 18 scalp polygons whose
    # quad centres sat at the footprint edge, still rendering in front of the eye).
    # The expansion is a property of the mesh resolution, not a fitted constant.
    h_mesh = human.data
    edge_lens: list[float] = []
    for poly in h_mesh.polygons:
        iv = list(poly.vertices)
        for k in range(len(iv)):
            a = h_mesh.vertices[iv[k]].co
            b = h_mesh.vertices[iv[(k + 1) % len(iv)]].co
            edge_lens.append(float((a - b).length))
    edge_pad = float(np.median(edge_lens)) if edge_lens else 0.01
    skin_idx = next(
        (i for i, m in enumerate(human.data.materials) if "skin" in (m.name or "").lower()),
        0,
    )
    scalp_idx = next(
        (
            i
            for i, m in enumerate(human.data.materials)
            if "scalp_hair" in (m.name or "").lower()
        ),
        None,
    )
    if scalp_idx is None:
        # #387 — the placeholder paint is retired for figures with real fitted hair
        # (scalp_placeholder_retired_for above); the bake then has no scalp material by
        # design, and every pass below (eye-socket unpaint, forehead, hairline snap)
        # legitimately no-ops on a missing region. For every other figure the missing
        # region is still the #338 defect and must fail loudly.
        if _scalp_retired:
            print(
                f"SCALP_REGION retired for {_figure_id} "
                f"(rule: fitted hair {_hair_style!r}) — "
                "eye-socket/forehead/hairline passes skipped (no placeholder paint)"
            )
            scalp_idx = -1  # sentinel: no poly matches, passes become no-ops
        else:
            raise RuntimeError("#338: scalp material region missing for the eye-socket unpaint")
    h_world = human.matrix_world
    eye_socket_unpainted = 0
    for poly in human.data.polygons:
        if poly.material_index != scalp_idx:
            continue
        c = h_world @ poly.center
        if (
            eye_min_x - edge_pad <= c.x <= eye_max_x + edge_pad
            and eye_min_y - edge_pad <= c.y <= eye_max_y + edge_pad
        ):
            poly.material_index = skin_idx
            eye_socket_unpainted += 1

    # #341 round 5 — the forehead rectangle. Measured on the shipped bytes: the
    # scalp's crown band (0.935 H, the paint the #338 eye-socket unpaint leaves
    # behind) still covers the FACE FRONT from just above the eye socket to the
    # crown — the "black rectangle on the forehead" pixel grade, on every MPFB
    # body (aisha scalp y=[0.894,1.000]H, zmax 1.4 cm anterior of the eyes).
    # The band's own face-front exclusion never fires because its depth line is
    # computed from the WHOLE-BODY bounds, which the hanging arms dominate
    # (measured: `skippedFaceFrontFaceCount: 0` on every bake — the #282
    # conjunction's "correct on each axis, wrong as a conjunction").
    #
    # There is NO hairline reference in the shipped anatomy — measured: the MPFB
    # basemesh has no hairline vertex group (all joint/head groups are helper
    # verts >= 13,380, stripped), and no MakeHuman target marks the hairline (the
    # forehead targets run to the crown; the brow targets mark the lower face).
    # The hairline is therefore DERIVED from the body's own surface: the
    # forehead is a near-vertical front column whose front depth stays ~constant
    # from the brow to the crown, and the hairline is the top of that column —
    # the highest face-front vertex still at or ahead of the forehead plane. The
    # plane and the column width are measured per-body: the forehead plane is the
    # median depth (y) of the head's midline surface in the EYE mesh's own height
    # band (the fitted eye mesh extent is the sanctioned reference — the eye
    # socket is the lower bound of the forehead), and the midline half-width is
    # the eye mesh's own half-width. No fitted constant: every quantity is the
    # eye mesh's measured extent or the body's own geometry.
    eye_min_z = float(eye_world[:, 2].min())
    eye_max_z = float(eye_world[:, 2].max())
    eye_half_w = float(np.max(np.abs(eye_world[:, 0])))
    # Head region: above the neck band bottom (the materializer's own NECK_BAND_H
    # MADR 0051 §4 band — a documented anatomical landmark, not a fitted number).
    _h_zmin = float(min((h_world @ v.co).z for v in human.data.vertices))
    _h_zmax = float(max((h_world @ v.co).z for v in human.data.vertices))
    _h_stature = _h_zmax - _h_zmin
    head_z0 = _h_zmin + 0.78 * _h_stature
    _midline = [
        tuple(h_world @ v.co) for v in human.data.vertices
        if (h_world @ v.co).z >= head_z0 and abs((h_world @ v.co).x) <= eye_half_w
    ]
    _eye_band = [p for p in _midline if eye_min_z <= p[2] <= eye_max_z]
    forehead_plane = float(np.median([p[1] for p in _eye_band])) if _eye_band else None
    hairline_z = None
    if forehead_plane is not None:
        _at_plane = [p for p in _midline if p[1] <= forehead_plane]
        if _at_plane:
            hairline_z = float(max(p[2] for p in _at_plane))
    if hairline_z is None:
        print(
            "FOREHEAD_HAIRLINE WARNING: could not measure a face-front hairline "
            "(empty midline or eye band) — the forehead rectangle will not be unpainted; report this"
        )
    else:
        forehead_unpainted = 0
        for poly in human.data.polygons:
            if poly.material_index != scalp_idx:
                continue
            c = h_world @ poly.center
            if c.y <= forehead_plane and c.z <= hairline_z:
                poly.material_index = skin_idx
                forehead_unpainted += 1
        print(
            f"FOREHEAD_HAIRLINE planeY {forehead_plane:.4f} hairlineZ {hairline_z:.4f} "
            f"(hairlineFrac {(hairline_z - _h_zmin) / _h_stature:.4f}) "
            f"unpainted {forehead_unpainted} scalp polys in the face front below the hairline"
        )

    # issue-341 round 8 — hairline boundary regularization (the sawtooth). The
    # round-5 unpaint above leaves the scalp/skin boundary meandering: material
    # assignment is per-polygon (each polygon's CENTRE decides), so the hairline
    # follows triangle edges. Measured on the shipped bytes of all three MPFB
    # actors: the central-forehead seam alternates direction 54-67% of steps with
    # median step 6.9-27 mm — the "jagged black sawtooth across the forehead".
    # #359 (the settled direction): the per-polygon region IS the shipped mechanism
    # — the #358 head-framed comparison graded the Anny region's mild sawtooth as
    # reading unambiguously as hair, and the texture-mask alternative is removed
    # (see the export block below). What this pass fixes is the LARGE-AMPLITUDE
    # raggedness: it snaps the face-front strip to the mesh's own edge ring. A
    # scalp polygon in the strip stays scalp only if ALL its vertices sit above the
    # strip's measured hairline — the mean height of the current seam, the same
    # quantity the hairline-is-a-line-not-a-sawtooth contract measures. Per-body,
    # no fitted constant. The ring boundary reads as a clean hairline even though
    # the flip-rate contract cannot see it.
    seam_zs: list[float] = []
    _scalp_vert_used = [False] * len(human.data.vertices)
    for poly in human.data.polygons:
        if poly.material_index == scalp_idx:
            for vi in poly.vertices:
                _scalp_vert_used[vi] = True
    for poly in human.data.polygons:
        if poly.material_index == skin_idx:
            for vi in poly.vertices:
                if _scalp_vert_used[vi]:
                    v = h_world @ human.data.vertices[vi].co
                    if abs(v.x) <= eye_half_w:
                        seam_zs.append(v.z)
    hairline_snap_z = float(np.mean(seam_zs)) if seam_zs else None
    if hairline_snap_z is None:
        print("HAIRLINE_SNAP WARNING: no scalp/skin seam found in the face-front strip — skipping")
    else:
        hairline_snap_frac = (hairline_snap_z - _h_zmin) / _h_stature
        hairline_snapped = 0
        for poly in human.data.polygons:
            if poly.material_index != scalp_idx:
                continue
            c = h_world @ poly.center
            if abs(c.x) > eye_half_w:
                continue
            if all((h_world @ human.data.vertices[vi].co).z > hairline_snap_z for vi in poly.vertices):
                continue
            poly.material_index = skin_idx
            hairline_snapped += 1
        print(
            f"HAIRLINE_SNAP seamZ {hairline_snap_z:.4f} (frac {hairline_snap_frac:.4f}) "
            f"snapped {hairline_snapped} scalp polys in the face-front strip to the mesh ring"
        )
    # The eye material the fitter applied is MPFB's procedural eyes NODE TREE, which
    # the GLB exporter does not bake (measured on the shipped bytes: the exported eye
    # material has NO baseColorFactor — it renders flat WHITE). #337/#338 each then
    # replaced it with a flat baseColor (white, then dark brown) and neither produced
    # an eye: a sclera and an iris cannot be one colour. #340: consume the ASSET'S
    # OWN declared material instead — the .mhclo declares `material ../materials/
    # brown.mhmat` and that .mhmat declares `diffuseTexture brown_eye.png` (the
    # iris/sclera map, CC0 header in the same directory, 610,817 bytes upstream-
    # verified). make_material_from_mhmat is the generic .mhmat path (skin and
    # garments can take it later); it is not eye-special-cased. #356 keeps that path
    # and makes WHICH declared material the actor consumes case-driven.
    eyes_asset.data.materials.clear()
    # #356: the IRIS COLOUR is case-driven like the garment slot (#180). The eye GEOMETRY stays
    # the CC0 hm08 low-poly fit above; only the declared material changes per actor.
    # `eye_iris_colour` is the palette function from the Anny rail (imported lazily, the same
    # pattern as garment_shell_color at :2009-2012): it returns which CC0 MakeHuman
    # system-asset eye colour's declared material this actor uses (brown / green / blue), and the
    # materializer resolves that id to its staged <colour>.mhmat (makehuman_system_assets pack,
    # CC0 header in every file — recorded in third-party-asset-licence-ledger.md). No table
    # copied, no colour invented; the generic make_material_from_mhmat path consumes the asset's
    # OWN declared texture either way.
    import sys as _sys_eye

    _anny_dir_eye = REPO_ROOT / "tools/openclinxr/asset-pipeline/anny"
    if str(_anny_dir_eye) not in _sys_eye.path:
        _sys_eye.path.insert(0, str(_anny_dir_eye))
    from automate_blender import eye_iris_colour  # noqa: E402
    from iris_palette import iris_diffuse_override, declared_iris_override  # noqa: E402

    _iris_key = None
    try:
        _iris_key = eye_iris_colour(
            args.actor_role,
            {"eye_color": phenotype_eye_colour(args.eye_colour_reference or args.reference)},
        )
    except ValueError:
        # st-viteye: hazel has no staged pack .mhmat (the selector refusal is
        # pinned), but it IS buildable via the repo-authored vitruvian
        # hazel.mhmat + CC0 resample. Any other unbuildable name re-raises.
        _declared_hazel = str(
            phenotype_eye_colour(args.eye_colour_reference or args.reference) or ""
        ).strip().lower()
        if _declared_hazel != "hazel":
            raise
        _iris_key = "hazel"
        print("EYE_IRIS_HAZEL_VITRUVIAN resolved via vitruvian hazel.mhmat")
    # Neutral-brown iris (tsk_b1604af3eb881268): with no explicit
    # --eye-texture, a resolved pack id swaps the pack diffuse for the neutral
    # texture through the SAME TEXTURE_OVERRIDES slot --eye-texture uses
    # (consumed by make_material_from_mhmat below). An explicit --eye-texture
    # keeps precedence. No subject or output-stem literal here: f(pack id).
    if getattr(args, "eye_texture", None):
        print(f"EYE_TEXTURE_RESOLVED {_iris_key} {args.eye_texture}")
    else:
        # Eye plan Step 11: a declared shade (dark_brown) keeps its pack .mhmat but takes its
        # own Vitruvian diffuse.
        _iris_override_rel = declared_iris_override(
            phenotype_eye_colour(args.eye_colour_reference or args.reference)
        ) or iris_diffuse_override(_iris_key)
        if _iris_override_rel is not None:
            TEXTURE_OVERRIDES["mat_makeclothes_library_eyes"] = str(
                (REPO_ROOT / _iris_override_rel).resolve()
            )
        print(
            f"EYE_TEXTURE_RESOLVED {_iris_key} "
            f"{_iris_override_rel if _iris_override_rel is not None else 'pack'}"
        )
    _eye_mat_dir = pathlib.Path("eyes/makehuman-system-assets")
    if _iris_key == "hazel":
        # st-viteye: repo-authored descriptor next to the CC0 resample PNGs;
        # the generic make_material_from_mhmat path resolves the sibling
        # diffuseTexture, so no provider-cache staging is needed.
        eye_mhmat = (
            pathlib.Path(__file__).resolve().parents[3]
            / "asset-pipeline/eyes/vitruvian/hazel.mhmat"
        )
    else:
        try:
            eye_mhmat = provider_cache_path(_eye_mat_dir / f"{_iris_key}.mhmat")
        except RuntimeError as error:
            raise RuntimeError(
                f"#356: iris asset {_iris_key} missing in provider cache: {error} "
                f"(staged from makehuman_system_assets_cc0.zip, CC0)"
            ) from error
    if not eye_mhmat.is_file():
        raise RuntimeError(f"#356: iris asset {_iris_key} missing: {eye_mhmat}")
    eye_mat = make_eye_material(
        eye_mhmat,
        f"mat_makeclothes_library_eyes_{subject_id}",
    )
    eyes_asset.data.materials.append(eye_mat)
    eye_tex = eye_mat.node_tree.nodes.get("Image Texture")
    print(
        f"EYE_MATERIAL {eye_mhmat.name} diffuseTexture "
        f"{eye_tex.image.filepath if eye_tex and eye_tex.image else 'NONE'} "
        f"name {eye_mat.name}"
    )
    print(
        f"EYE_SOCKET_UNPAINT {eye_socket_unpainted} polygons reverted to skin "
        f"in the eye footprint x[{eye_min_x:.4f},{eye_max_x:.4f}] y[{eye_min_y:.4f},{eye_max_y:.4f}]"
    )

    # Eyeshell (B1/B2/B3): lid shadow on the globe without touching eye albedo.
    # All three options default OFF. Runs here, on the FINAL eye geometry after
    # the anatomical resize and the eye-material assignment, before hair.
    # Eyemesh --eye-cornea: POST-EXPORT GLB-space split (the exporter must see
    # the unsplit high-poly mesh; OBJ-space probes cannot reproduce the spike's
    # GLB-space UV-box classification). Records the CTX here; the split runs
    # after export beside the eyeshell patch. The shell/tearline build above
    # consumes the unsplit eyes_asset pre-export, and the post-export cornea
    # split touches only the eye mesh (name/UV classified), so --eye-cornea
    # composes with --eye-occlusion-shell/--eye-tearline: transfer binds the
    # shell first, the split repoints the eye node only (the shell survives by
    # name and vertex count, asserted per bake in the shell-placement report).
    # All three options default OFF.
    if getattr(args, "eye_cornea", False):
        if getattr(args, "eye_asset", "low-poly") != "high-poly":
            raise RuntimeError(
                "EYEMESH: --eye-cornea is only valid with --eye-asset high-poly "
                "(the low-poly eye is a single exact sphere with no shell layer)")
        if getattr(args, "eye_subdivide", 0):
            raise RuntimeError(
                "EYEMESH: --eye-cornea refuses --eye-subdivide (subdivide "
                "rebuilds the unsplit mesh; the split keeps the fitted weights)")
        EYEMESH_CORNEA_CTX["eye_mesh"] = eyes_asset.data.name
        EYEMESH_CORNEA_CTX["subject_id"] = subject_id
    if getattr(args, "eye_subdivide", 0):
        _eyshell_subdivide_eye(eyes_asset, int(args.eye_subdivide))
    if getattr(args, "eye_occlusion_shell", False) or getattr(args, "eye_tearline", False):
        _eyshell_shell_color = _eyshell_srgb_to_linear(
            [float(v) / 255.0 for v in str(args.eye_shell_color).split(",")])
        _eyshell_tear_color = _eyshell_srgb_to_linear(
            [float(v) / 255.0 for v in str(args.eye_tear_color).split(",")]) \
            if getattr(args, "eye_tearline", False) else None
        _eyshell_build(
            eyes_asset, human,
            shell_color=_eyshell_shell_color,
            shell_margin=float(args.eye_shell_margin),
            shell_corner=float(args.eye_shell_corner),
            shell_ramp_m=float(args.eye_shell_ramp_mm) / 1000.0,
            shell_upper_boost=float(args.eye_shell_upper_boost),
            tear_color=_eyshell_tear_color,
            tear_rough=float(args.eye_tear_rough),
            tear_fan_steps_m=[float(v) / 1000.0
                              for v in str(args.eye_tear_fan_steps).split(",")],
            tear_snap_m=float(args.eye_tear_snap_mm) / 1000.0,
            build_shell=bool(getattr(args, "eye_occlusion_shell", False)),
            shell_upper_span_m=float(args.eye_shell_upper_span_mm) / 1000.0,
            shell_upper_peak=float(args.eye_shell_upper_peak),
            shell_ring_frac=float(args.eye_shell_ring_frac),
            shell_iris_spare=float(args.eye_shell_iris_spare),
            shell_occlusion_power=float(args.eye_shell_occlusion_power),
        )

    # #381 — the cast actor wears the fitted hair the library rail already proves.
    # The painted scalp region above IS the hair today unless a style is mapped
    # (a flat near-black cap whose boundary is the stair-step hairline). The library
    # rail ships a licence-cleared, weighted fitted mesh through embed_library_hair.py
    # -> ClothesService.fit_clothes_to_human. ORDER IS LOAD-BEARING: the fit runs
    # BEFORE the #318 helper strip, exactly like the eyes — the hair .mhclo
    # references basemesh verts and must see the full topology; the fitted mesh is a
    # SEPARATE object, so the strip (which mutates `human`) does not touch it.
    # 2026-08-14: kevin maps to mhair02 via HAIR_STYLE_BY_REFERENCE; the style lives
    # outside hair01 and is resolved by name only (never glob). AGPL still refuses
    # unless the uuid/basename is on HAIR_PAGE_CC0_OVERRIDE.
    # _hair_style was resolved before the scalp emit so the placeholder RULE can
    # see whether a fitted hair mesh will exist.
    _hair_fitted = None
    # G1: the brow colour below reads these locals; on the no-hair bake
    # (--hair-style none) the fitted-hair block never sets them.
    _hair_target_rgb = None
    _hair_diffuse = None
    if _hair_style:
        _hair_dir = resolve_hair_style_dir(_hair_style)
        _hair_mhclo = provider_cache_path(_hair_dir / f"{_hair_style}.mhclo")
        _hair_obj = provider_cache_path(
            _hair_dir / declared_hair_obj_file(_hair_mhclo)
        )
        _hair_lic_ok, _hair_lic_raw = hair_licence_permits(_hair_mhclo, _hair_style)
        _hair_override = hair_page_cc0_override_permits(_hair_mhclo, _hair_style)
        if not _hair_lic_ok and not _hair_override:
            raise RuntimeError(
                f"#381: hair {_hair_style} licence NOT permitted per its own .mhclo header: "
                f"{_hair_lic_raw!r} — hard refusal (AGPL/copyleft or unspecified)"
            )
        if _hair_override:
            print(
                "HAIR_PAGE_CC0_OVERRIDE "
                f"style={_hair_style} uuid={hair_mhclo_uuid(_hair_mhclo)} "
                f"header={_hair_lic_raw!r} "
                "page=http://www.makehumancommunity.org/clothes/mhair02.html "
                "assumption=page_cc0_header_agpl3_this_uuid_only"
            )
        try:
            _hair_mhmat = provider_cache_path(_hair_dir / f"{_hair_style}.mhmat")
        except RuntimeError:
            _hair_mhmat = None
        try:
            _hair_png = provider_cache_path(_hair_dir / f"{_hair_style}.png")
        except RuntimeError:
            _hair_png = None
        if _hair_mhmat is not None and _hair_png is None:
            _mhmat_text = _hair_mhmat.read_text(encoding="utf-8", errors="replace")
            if re.search(r"^diffuseTexture\s+\S+", _mhmat_text, re.M):
                print(
                    f"HAIR_TEXTURE_SKIP {_hair_style}.png absent "
                    "(page listed no diffuse); using existing create_material / "
                    "role vertex color path — do not invent a texture"
                )

        import sys as _sys_hair

        _mc_dir_hair = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
        if str(_mc_dir_hair) not in _sys_hair.path:
            _sys_hair.path.insert(0, str(_mc_dir_hair))
        from embed_library_hair import (  # noqa: E402
            authored_hair_color_rgba as _authored_hair_color_rgba,
            create_material as _hair_create_material,
            fit_hair as _fit_hair,
            hair_color as _hair_color,
            source_hair_textures as _source_hair_textures,
            weight_hair_to_head as _weight_hair_to_head,
        )

        _hair_ref_tag = subject_id
        _hair_mesh_name = f"makeclothes_library_hair_{_hair_style}_mpfb_{_hair_ref_tag}_mesh"
        # Same proven path as the library rail: import the hair OBJ (bake the importer's
        # axis rotation into mesh data, the #321/#330 handback), fit via the SAME
        # ClothesService.fit_clothes_to_human the t-shirt/pants/shoes use, weight 100% to
        # the head bone + armature modifier (skinned, so the GLB carries JOINTS_0).
        _hair, _hair_fit_s = _fit_hair(
            str(_hair_mhclo), str(_hair_obj), human, _hair_mesh_name
        )
        _hair_textures = _source_hair_textures(str(_hair_mhclo))
        _hair_color_token = phenotype_hair_color(args.reference)
        _hair_diffuse = _hair_textures.get("diffuse")
        _hair_target_rgb = None
        if _hair_color_token:
            _hair_target_rgb = _authored_hair_color_rgba(_hair_color_token)[:3]
            if _hair_diffuse:
                _hair_mat = _hair_create_material(
                    f"openclinxr_fitted_hair_{_hair_style}_mpfb_{_hair_ref_tag}_mat",
                    _hair_color(args.actor_role),
                    _hair_textures,
                    diffuse_target_rgb=_hair_target_rgb,
                )
            else:
                # Textureless authored phenotype: the scalp takes the authored
                # RGBA as its flat base colour. The diffuse-target path only
                # recolours a wired texture, so without one the role fallback
                # would survive on the scalp while the brow moves to the token.
                _hair_mat = _hair_create_material(
                    f"openclinxr_fitted_hair_{_hair_style}_mpfb_{_hair_ref_tag}_mat",
                    _authored_hair_color_rgba(_hair_color_token),
                    _hair_textures,
                )
        else:
            # Unauthored phenotype: retain the r2 material call and source image exactly.
            _hair_mat = _hair_create_material(
                f"openclinxr_fitted_hair_{_hair_style}_mpfb_{_hair_ref_tag}_mat",
                _hair_color(args.actor_role),
                _hair_textures,
            )
        _hair.data.materials.append(_hair_mat)
        _hair_arm = next(
            (o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None
        )
        if _hair_arm is None:
            raise RuntimeError("#381: no armature for hair weighting")
        _hair_bone = _weight_hair_to_head(_hair, _hair_arm)
        for _poly in _hair.data.polygons:
            _poly.use_smooth = True
        _hair_tris = sum(max(len(p.vertices) - 2, 0) for p in _hair.data.polygons)
        _hair_fitted = {
            "style": _hair_style,
            "mesh": _hair_mesh_name,
            "material": _hair_mat.name,
            "tris": _hair_tris,
            "weightedBone": _hair_bone,
            "licence": _hair_lic_raw,
            "pageCc0Override": bool(_hair_override),
            "textureMaps": sorted(_hair_textures.keys()),
            "wiredTextureMaps": _hair_mat.get("openclinxr_wired_texture_maps", ""),
            "fitWallClockS": round(_hair_fit_s, 4),
        }
        print(f"HAIR_FIT {json.dumps(_hair_fitted)}")

    # #542 — fitted eyebrows BEFORE the helper strip (same load-bearing order as hair
    # / eyes). Pack is CC0 on every .mhclo header; ClothesService fits against hm08
    # basemesh refs. The fitted mesh is a SEPARATE object, so the strip does not
    # touch it. Eyelashes are NOT fitted from eyelashes01 here — they are retained
    # from hm08 helper groups just below (do not do both).
    # F3b-1: supplied route takes brow/lash ONLY from argv/phenotype (validated
    # above); the None-keyed shipped rows are unreachable there.
    if _SUPPLIED_PHENOTYPE is not None:
        _eyebrow_style = supplied_style_value(args.eyebrow_style, _SUPPLIED_PHENOTYPE, "eyebrow_style")
        _actor_eyebrow_budget = DEFAULT_EYEBROW_BUDGET_TRIS
    else:
        _eyebrow_style, _actor_eyebrow_budget = EYEBROW_STYLE_AND_BUDGET_BY_REFERENCE.get(
            args.reference, EYEBROW_STYLE_AND_BUDGET_BY_REFERENCE[None]
        )
    _eyebrow_budget = (
        args.eyebrow_tris_budget
        if args.eyebrow_tris_budget is not None
        else _actor_eyebrow_budget
    )
    _eyebrow_fitted = None
    # CARD tsk_27220fbaeb48dab4: per-case brow form. 'texture' skips the
    # fitted-eyebrow fit so the station ships the painted albedo brow alone;
    # 'mesh' (or absent) keeps the current behaviour. Absent = current
    # behaviour, so every other bake stays byte-stable.
    if _eyebrow_style and getattr(args, "brow_form", None) != "texture":
        _brow_dir = resolve_eyebrow_style_dir(_eyebrow_style)
        _brow_mhclo = provider_cache_path(
            _brow_dir / f"{_eyebrow_style}.mhclo"
        )
        _brow_obj = provider_cache_path(
            _brow_dir / declared_hair_obj_file(_brow_mhclo)
        )
        _brow_lic_ok, _brow_lic_raw = read_hair_mhclo_licence(_brow_mhclo)
        if not _brow_lic_ok:
            raise RuntimeError(
                f"#542: eyebrow {_eyebrow_style} licence NOT permitted per its own "
                f".mhclo header: {_brow_lic_raw!r} — hard refusal"
            )
        import sys as _sys_brow

        _mc_dir_brow = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
        if str(_mc_dir_brow) not in _sys_brow.path:
            _sys_brow.path.insert(0, str(_mc_dir_brow))
        from embed_library_hair import (  # noqa: E402
            authored_hair_color_rgba as _authored_hair_color_rgba_brow,
            create_material as _brow_create_material,
            fit_hair as _fit_brow,
            hair_color as _hair_color,
            texture_mean_linear as _texture_mean_linear,
            weight_hair_to_head as _weight_brow_to_head,
        )
        # G1 no-hair bake: no fitted hair set the target above, so the
        # authored phenotype token drives the brow colour the same way.
        if _hair_target_rgb is None:
            _brow_token = phenotype_hair_color(args.reference)
            if _brow_token:
                _hair_target_rgb = _authored_hair_color_rgba_brow(_brow_token)[:3]
        from facs_shape_key_transfer import (  # noqa: E402
            transfer_body_shape_keys_to_fitted_mesh as _transfer_brow_facs,
        )
        # #597 v2 factory station — coverage-greedy eyebrow strand reduction
        # (D1: port the ALREADY-PROVEN algorithm from reduce-shipped-eyebrows-v2.ts)
        from eyebrow_strand_reduction import reduce_eyebrow_mesh  # noqa: E402

        _brow_ref_tag = subject_id
        _brow_mesh_name = (
            f"openclinxr_fitted_eyebrow_{_eyebrow_style}_mpfb_{_brow_ref_tag}_mesh"
        )
        _brow, _brow_fit_s = _fit_brow(
            str(_brow_mhclo), str(_brow_obj), human, _brow_mesh_name
        )
        # Eyebrows are hair: when the scalp wires a diffuse texture, derive the flat
        # strand colour from the pixels that texture actually shows. An authored token
        # wins with or without diffuse; only unauthored hair keeps the role fallback.
        # Thin, lit brow strands over skin render lighter than the scalp mass at the same
        # base colour: Aisha's brows at the brown token rendered pale tan in the app, while
        # the cast's graded brows sit at (0.05, 0.03, 0.02), about 0.45x the brown token.
        _brow_color = (
            (*(c * BROW_TO_SCALP_LINEAR for c in _hair_target_rgb), 1.0)
            if _hair_target_rgb is not None
            else _texture_mean_linear(_hair_diffuse)
            if _hair_diffuse
            else _hair_color(args.actor_role)
        )
        _brow_mat = _brow_create_material(
            f"openclinxr_fitted_eyebrow_{_eyebrow_style}_mpfb_{_brow_ref_tag}_mat",
            _brow_color,
        )
        _brow.data.materials.append(_brow_mat)
        _brow_arm = next(
            (o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None
        )
        if _brow_arm is None:
            raise RuntimeError("#542: no armature for eyebrow weighting")
        _brow_bone = _weight_brow_to_head(_brow, _brow_arm)
        for _poly in _brow.data.polygons:
            _poly.use_smooth = True

        # #597 v2 — coverage-greedy eyebrow strand reduction
        # Runs AFTER weighting (bone weights survive bmesh delete automatically),
        # BEFORE FACS transfer (so the reduced mesh receives correct shape keys via
        # the kept_vertex_indices remap). The eyes_asset (fitted eyes_low_poly) is
        # in scope from earlier in this function (~line 3449) and is identity-transformed
        # like the brow (apply_object_transforms in fit_hair), so local == world for both.
        # The 9000 budget is greedy + phase-2 densest fill (measured 2026-09-18:
        # greedy spends the whole 3600 for 247/2304 band cells on this brow —
        # the 10% ink floor, a dusting). Contrast (above) and the meshopt floor
        # (decimate-produced-humanoid.ts, brow excluded from face-preserving rungs)
        # are the other visibility levers. 9000 stays 3.5x below the 31,968-tri
        # full brow; raising tris to 21k replays the speckle FAILED treatment.
        # --eyebrow-tris-budget (default 9000) restores the full shipped-density
        # brow for a regeneration without touching other humanoids: the shipped
        # aisha brow (21,468 verts / 35,334 tris) predates #597, so a budget at
        # or above the full count keeps every strand (measured 2026-10-12).
        _brow, _brow_reduction_evidence = reduce_eyebrow_mesh(
            _brow, eyes_asset, budget_tris=_eyebrow_budget
        )
        print(f"EYEBROW_REDUCTION {json.dumps(_brow_reduction_evidence)}")

        # Recompute triangle count AFTER reduction for EYEBROW_FIT evidence
        _brow_tris = sum(max(len(p.vertices) - 2, 0) for p in _brow.data.polygons)
        # Meshopt protect: the post-bake face-preserving rung (fp-r0.4) skips
        # brow meshes by name (FACE_RE), but a bare Blender DECIMATE here would
        # still eat the arch before export — so the bake-time floor is enforced
        # where the mesh is still in hand: the reduction budget is the floor.
        if _brow_tris < 9000:
            print(
                "EYEBROW_MESHOPT_FLOOR "
                + json.dumps({"browTris": _brow_tris, "floor": 9000, "breach": True})
            )

        # Authored emotion is invisible on the eyebrow otherwise: the body carries
        # `eyebrows-*` FACS shape keys and the fitted eyebrow mesh (a SEPARATE object,
        # per the #542 rail above) carried none, so a brow action unit deformed the
        # skin under a rigid eyebrow. Transfer BEFORE the #318 helper strip (below) —
        # same load-bearing order as the fit itself, since the transfer re-runs the
        # SAME .mhclo correspondence, which still references helper vertices.
        _brow_facs_names = sorted(
            kb.name
            for kb in (human.data.shape_keys.key_blocks if human.data.shape_keys else [])
            if kb.name.startswith("eyebrows-")
        )
        if len(_brow_facs_names) < 8:
            raise RuntimeError(
                "eyebrow FACS transfer: expected >=8 'eyebrows-*' body shape keys "
                f"(D1 — a body that ships fewer has itself regressed), found "
                f"{len(_brow_facs_names)}: {_brow_facs_names}"
            )
        _brow_facs_displacements_m = _transfer_brow_facs(
            str(_brow_mhclo), _brow, human, _brow_facs_names,
            kept_vertex_indices=_brow_reduction_evidence["keptVertexIndices"]
        )
        print(
            "EYEBROW_FACS_TRANSFER "
            + json.dumps(
                {
                    "unitsTransferred": len(_brow_facs_displacements_m),
                    "maxDisplacementM": {
                        k: round(v, 6) for k, v in _brow_facs_displacements_m.items()
                    },
                }
            )
        )

        _eyebrow_fitted = {
            "style": _eyebrow_style,
            "mesh": _brow_mesh_name,
            "tris": _brow_tris,
            "weightedBone": _brow_bone,
            "licence": _brow_lic_raw,
            "fitWallClockS": round(_brow_fit_s, 4),
            "facsUnitsTransferred": sorted(_brow_facs_displacements_m.keys()),
        }
        print(f"EYEBROW_FIT {json.dumps(_eyebrow_fitted)}")
    elif getattr(args, "brow_form", None) == "texture":
        # CARD tsk_27220fbaeb48dab4: texture form ships the painted albedo
        # brow alone; the fit is skipped by the gate above, never removed.
        print("BROW_FORM_SKIP " + json.dumps({"browForm": "texture"}))

    # #683 — fitted eyelashes BEFORE the helper strip, the same load-bearing order
    # as hair/eyes/brows (the eyelashes01 .mhclo refs basemesh verts and must see the
    # full topology; the fitted mesh is a SEPARATE object, so the strip does not touch
    # it). Pack is CC0 on every .mhclo header (Mindfront). The hm08 helper lashes are
    # NOT also retained — "do not do both": fitting eyelashes01 while keeping the
    # helper lashes gives an actor two sets, which the contract's clause (2) refuses.
    _eyelash_style = (
        supplied_style_value(args.lash_style, _SUPPLIED_PHENOTYPE, "lash_style")
        if _SUPPLIED_PHENOTYPE is not None
        else EYELASH_STYLE_BY_REFERENCE.get(
            args.reference, EYELASH_STYLE_BY_REFERENCE[None]
        )
    )
    _eyelash_fitted = None
    if _eyelash_style:
        _lash_dir = resolve_eyelash_style_dir(_eyelash_style)
        _lash_mhclo = provider_cache_path(
            _lash_dir / f"{_eyelash_style}.mhclo"
        )
        _lash_obj = provider_cache_path(
            _lash_dir / declared_hair_obj_file(_lash_mhclo)
        )
        _lash_lic_ok, _lash_lic_raw = read_hair_mhclo_licence(_lash_mhclo)
        if not _lash_lic_ok:
            raise RuntimeError(
                f"#683: eyelash {_eyelash_style} licence NOT permitted per its own "
                f".mhclo header: {_lash_lic_raw!r} — hard refusal"
            )
        print(f"EYELASH_LICENCE {_eyelash_style} {_lash_lic_raw!r}")

        import sys as _sys_lash

        _mc_dir_lash = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
        if str(_mc_dir_lash) not in _sys_lash.path:
            _sys_lash.path.insert(0, str(_mc_dir_lash))
        from embed_library_hair import (  # noqa: E402
            create_material as _lash_create_material,
            fit_hair as _fit_lash,
            weight_hair_to_head as _weight_lash_to_head,
        )

        _lash_ref_tag = subject_id
        _lash_mesh_name = (
            f"openclinxr_fitted_eyelash_{_eyelash_style}_mpfb_{_lash_ref_tag}_mesh"
        )
        _lash, _lash_fit_s = _fit_lash(
            str(_lash_mhclo), str(_lash_obj), human, _lash_mesh_name
        )
        # Near-black lash colour — same presence rationale as the brow's near-black;
        # the pixel grade is the orchestrator's.
        _lash_mat = _lash_create_material(
            f"openclinxr_fitted_eyelash_{_eyelash_style}_mpfb_{_lash_ref_tag}_mat",
            (0.02, 0.02, 0.02, 1.0),
        )
        _lash.data.materials.append(_lash_mat)
        _lash_arm = next(
            (o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None
        )
        if _lash_arm is None:
            raise RuntimeError("#683: no armature for eyelash weighting")
        _lash_bone = _weight_lash_to_head(_lash, _lash_arm)
        for _poly in _lash.data.polygons:
            _poly.use_smooth = True
        # lash-r2: the fit establishes only coarse placement.  Re-seat each
        # disconnected card onto its own closure-defined lid region, then
        # author rigid barycentric eye-left/right-closure targets.  This runs
        # before helper stripping while the body correspondence is intact.
        _lash_follow_record = _seat_and_bind_eyelashes(
            _lash, human, eyes_asset, subject_id
        )
        _lash_tris = sum(max(len(p.vertices) - 2, 0) for p in _lash.data.polygons)
        _eyelash_fitted = {
            "style": _eyelash_style,
            "mesh": _lash_mesh_name,
            "tris": _lash_tris,
            "weightedBone": _lash_bone,
            "licence": _lash_lic_raw,
            "fitWallClockS": round(_lash_fit_s, 4),
            "reseatFollow": _lash_follow_record,
        }
        print(f"EYELASH_FIT {json.dumps(_eyelash_fitted)}")

    # Clinician scrub pants MUST fit BEFORE the helper strip. Their .mhclo x_scale
    # refs 13868/14308 are helper verts; ClothesService refuses "not inside" on the
    # stripped 13,380-vert body (measured 2026-08-14). Interpolation refs max 13351
    # so the fitted mesh is a separate object and the strip does not touch it.
    # Patients/family cargo pants (scale refs < 13380) still fit AFTER the strip.
    _is_clinician = any(
        token in (args.actor_role or "").lower() or token in (args.reference or "").lower()
        for token in ("nurse", "clinician", "staff", "physician", "doctor")
    )
    print(
        f"CLINICIAN_BRANCH role={args.actor_role} reference={args.reference} "
        f"clinician={_is_clinician}"
    )
    _DG["mode"] = getattr(args, "garment_delete_groups", "off") or "off"
    _long_sleeve_style = LONG_SLEEVE_UPPER_BY_REFERENCE.get(args.reference)
    if _is_clinician and _long_sleeve_style:
        _garment_dir = pathlib.Path(
            f"garments/sources/makehuman-shirts01/{_long_sleeve_style}"
        )
        garment_obj = provider_cache_path(_garment_dir / "sweater_fisherman.obj")
        garment_mhclo = provider_cache_path(
            _garment_dir / "toigo_fisherman_sweater.mhclo"
        )
        _upper_lib_name, _upper_kind = "makeclothes_library_fisherman_sweater", "scrub"
    elif _is_clinician:
        _garment_dir = pathlib.Path(
            "garments/sources/makehuman-community-scrub-shirt"
        )
        garment_obj = provider_cache_path(_garment_dir / "Scrub_Shirt.obj")
        garment_mhclo = provider_cache_path(_garment_dir / "Scrub_Shirt.mhclo")
        _upper_lib_name, _upper_kind = "makeclothes_library_scrub_shirt", "scrub"
    else:
        _garment_dir = pathlib.Path(
            "garments/sources/makehuman-shirts01/toigo_basic_tucked_t-shirt"
        )
        garment_obj = provider_cache_path(_garment_dir / "t_shirt_basic_tucked.obj")
        garment_mhclo = provider_cache_path(
            _garment_dir / "toigo_basic_tucked_t-shirt.mhclo"
        )
        _upper_lib_name, _upper_kind = "makeclothes_library_toigo_t_shirt", "closed_casual"
    garment_mhclo = pathlib.Path(args.upper_mhclo) if args.upper_mhclo else garment_mhclo
    _upper_row = garment_row_for_file(garment_mhclo.name) if args.upper_mhclo else None
    if args.upper_mhclo:
        garment_obj, _garment_dir = _garment_delete_group("obj", mhclo_path=garment_mhclo), garment_mhclo.parent
        # F3b-3: name an override asset from ITS table row (the mesh name is the
        # classifier garment_refit/cast_bind_check key on), for every garment --
        # not only the crude gown. Row presence was validated before any work.
        _upper_lib_name = _upper_row[0]
        if _upper_row[2] == "dress":
            _upper_kind = "gown"
    # F3c-5: a lab coat as the only upper garment refuses on every route --
    # it is worn over a scrub top (the physician route brings one below it).
    if is_lab_coat_row(_upper_row):
        raise RuntimeError(
            "refusing: a lab coat is worn over a scrub top, never over a bare chest; "
            "bake with the physician role -- the coat is added over the clinician "
            "scrub shirt (a lab coat as the only upper garment refuses)")
    # F3b-4/F3c-8: a dress upper carries the legs -- trousers are skipped on
    # EVERY route (the supplied route additionally refuses an explicit lower
    # in supplied_route_refusals). No legacy bake fits a lower under a dress
    # upper, so shipped bytes are unchanged.
    _lower_skipped = bool(_upper_row and _upper_row[2] == "dress")

    pants = None
    _stem_lower = LOWER_GARMENT_BY_OUTPUT_STEM.get(pathlib.Path(args.output).stem)
    _ref_lower = _stem_lower if _stem_lower is not None else LOWER_GARMENT_BY_REFERENCE.get(args.reference or "")
    _lower_lic_raw = None
    if _lower_skipped:
        pants_obj = None
        pants_mhclo = None
        _lower_lib_name = None
    elif _is_clinician:
        import sys as _sys_pants_pre

        _stage_dir_pants = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
        if str(_stage_dir_pants) not in _sys_pants_pre.path:
            _sys_pants_pre.path.insert(0, str(_stage_dir_pants))
        from mesh_io import import_obj, apply_object_transforms  # noqa: E402
        from automate_blender import garment_shell_color as _gsc_pre  # noqa: E402
        from bl_ext.user_default.mpfb.entities.clothes.mhclo import Mhclo as _MhcloPre  # noqa: E402
        from bl_ext.user_default.mpfb.services.clothesservice import ClothesService as _ClothesPre  # noqa: E402

        _pants_dir = pathlib.Path(
            "garments/sources/makehuman-community-scrub-pants"
        )
        pants_obj = provider_cache_path(_pants_dir / "Scrub_Pants.obj")
        pants_mhclo = provider_cache_path(_pants_dir / "Scrub_Pants.mhclo")
        _lower_lib_name = "makeclothes_library_scrub_pants"
    else:
        if _ref_lower == MISSING_FEMALE_COVERING_LOWER:
            raise RuntimeError(
                "missing covering female library lower for "
                f"{pathlib.Path(args.output).stem}: staged covering mhclo assets "
                "are tag male/menswear (elvs jeans/trousers, punkduck, mindfront, "
                "toigo_wool_pants) or clinician unisex Scrub_Pants; do not dress "
                "this actor in menswear or fall back to build_cover_shell. "
                "See remaining-cover-shell-lowers-2026-09-12.md."
            )
        _lower_parts = {
            "cortu_cargo_pants": ("makehuman-pants01/cortu_cargo_pants", "cargo_pants.obj", "cargo_pants.mhclo", "makeclothes_library_cargo_pants"),
            "elvs_jeans_bootcut": ("makehuman-pants02/clothes/elvs_jeans_bootcut", "mens_elv_jeans1f.obj", "elvs_jeans_bootcut.mhclo", "makeclothes_library_bootcut_jeans_pants"),
            FEMALE_COVERING_LOWER: ("makehuman-pants02/clothes/punkduck_female_tight_jeans", "tightjeans.obj", "punkduck_female_tight_jeans.mhclo", "makeclothes_library_female_tight_jeans_pants"),
        }.get(_ref_lower, ("makehuman-pants02/clothes/elvs_jeans_straight_leg", "mens_elv_jeans2slf.obj", "elvs_jeans_straight_leg.mhclo", "makeclothes_library_straight_leg_jeans_pants"))
        _pants_dir = pathlib.Path(f"garments/sources/{_lower_parts[0]}")
        pants_obj = provider_cache_path(_pants_dir / _lower_parts[1])
        pants_mhclo = provider_cache_path(_pants_dir / _lower_parts[2])
        _lower_lib_name = _lower_parts[3]
    pants_mhclo = pathlib.Path(args.lower_mhclo) if args.lower_mhclo else pants_mhclo
    if args.lower_mhclo:
        pants_obj, _pants_dir = _garment_delete_group("obj", mhclo_path=pants_mhclo), pants_mhclo.parent
        # F3b-3: name the override asset from ITS table row (bootcut/tight/cargo
        # keep the names they already had; every other lower now does too).
        _lower_lib_name = garment_row_for_file(pants_mhclo.name)[0]

    shoe_kind = SHOE_BY_REFERENCE.get(args.reference)
    if args.shoe_mhclo:
        # F3b-3: footwear kind (mesh + material names) follows the file used.
        shoe_kind = garment_row_for_file(args.shoe_mhclo)[0].removeprefix(
            "makeclothes_library_footwear_")
    if shoe_kind is None and not args.shoe_mhclo:
        raise RuntimeError(f"#333: no footwear mapped for reference {args.reference!r}")
    _shoes_dir = pathlib.Path(
        f"garments/sources/makehuman-shoes01/{shoe_kind}"
    ) if shoe_kind is not None else pathlib.Path(args.shoe_mhclo).parent
    shoe_mhclo = (
        pathlib.Path(args.shoe_mhclo)
        if args.shoe_mhclo
        else provider_cache_glob(_shoes_dir, "*.mhclo")[0]
    )
    shoe_obj = (
        _garment_delete_group("obj", mhclo_path=shoe_mhclo)
        if args.shoe_mhclo
        else provider_cache_glob(_shoes_dir, "*.obj")[0]
    )
    if args.shoe_mhclo:
        _shoes_dir = shoe_mhclo.parent
    for _slot_source in (garment_obj, garment_mhclo, pants_obj, pants_mhclo, shoe_obj, shoe_mhclo):
        if _lower_skipped and _slot_source is None:
            continue
        if _slot_source is None or not _slot_source.is_file():
            raise RuntimeError(f"garment source missing in provider cache: {_slot_source}")

    if _is_clinician and not _lower_skipped:
        if not pants_obj.is_file() or not pants_mhclo.is_file():
            raise RuntimeError(f"scrub pants sources missing in provider cache: {_pants_dir}")
        _lower_lic_ok, _lower_lic_raw = read_hair_mhclo_licence(pants_mhclo)
        if not _lower_lic_ok:
            raise RuntimeError(
                f"lower garment {_lower_lib_name} licence NOT permitted per its own "
                f".mhclo header: {_lower_lic_raw!r} — hard refusal (AGPL/copyleft or unspecified)"
            )
        print(f"LOWER_GARMENT_LICENCE {_lower_lib_name} {_lower_lic_raw!r}")
        pants = import_obj(str(pants_obj), _lower_lib_name, force_z=False)
        apply_object_transforms(pants)
        pants.data.materials.clear()
        _lower_kind = "scrub"
        _lower_role_colour = _gsc_pre(
            _lower_kind, args.actor_role, {"fabricPalette": phenotype_fabric_palette(args.reference)}
        )
        _pants_mat, _pants_mat_record = garment_material_from_declared(
            pants_mhclo,
            _lower_role_colour,
            f"mat_{_lower_lib_name}",
            mesh=pants,
        )
        pants.data.materials.append(_pants_mat)
        mhclo_pants = _MhcloPre()
        mhclo_pants.load(str(pants_mhclo))
        try:
            mhclo_pants.clothes = pants
        except Exception:
            pass
        pants_verts_before = len(pants.data.vertices)
        _ClothesPre.fit_clothes_to_human(pants, human, mhclo=mhclo_pants, set_parent=True)
        bpy.context.view_layer.update()
        _pre_ref_tag = subject_id
        pants.data.name = f"{_lower_lib_name}_mpfb_{_pre_ref_tag}_mesh"
        print(
            f"PANTS_FIT_PRESTRIP {pants.name} verts {pants_verts_before} -> {len(pants.data.vertices)} "
            f"tris {sum(max(len(p.vertices) - 2, 0) for p in pants.data.polygons)} "
            "(x_scale helper verts require full basemesh)"
        )

    # Fitted CC0 teeth + tongue BEFORE the helper strip (same load-bearing order
    # as eyes/hair/brows/lashes/scrub-pants). HumanService.add_mhclo_asset is the
    # proven MPFB-native path (mesh load + ClothesService fit + delete group +
    # rigging), called here with asset_type="teeth"/"tongue" the same way
    # HumanService._check_add_bodyparts calls it for the ["eyes", "eyelashes",
    # "eyebrows", "tongue", "teeth", "hair"] bodypart slots. The .mhclo files
    # reference ONLY helper verts >= 13,380, so the fit MUST run while those verts
    # exist; the fitted meshes are SEPARATE objects, so the strip below does not
    # touch them. material_type="MAKESKIN" consumes each asset's OWN declared
    # .mhmat via the generic make_material_from_mhmat path (same #340/#356 shape
    # as the eyes). Do NOT also extract helper teeth/tongue below ("do not do
    # both"): HM08_FEATURE_HELPER_GROUPS leaves those rails retired.
    _teeth_mhclo = provider_cache_path(TEETH_MHCLO)
    _tongue_mhclo = provider_cache_path(TONGUE_MHCLO)
    _teeth_obj = provider_cache_path(
        TEETH_MHCLO.parent / declared_hair_obj_file(_teeth_mhclo)
    )
    _tongue_obj = provider_cache_path(
        TONGUE_MHCLO.parent / declared_hair_obj_file(_tongue_mhclo)
    )
    for _p in (_teeth_mhclo, _teeth_obj, _tongue_mhclo, _tongue_obj):
        if not _p.is_file():
            raise RuntimeError(f"CC0 teeth/tongue sources missing: {_p} (stage from makehuman_system_assets_cc0.zip)")
    _teeth_lic_ok, _teeth_lic_raw = teeth_tongue_licence_stamp(_teeth_mhclo)
    _tongue_lic_ok, _tongue_lic_raw = teeth_tongue_licence_stamp(_tongue_mhclo)
    if not _teeth_lic_ok:
        raise RuntimeError(
            f"teeth_base licence NOT permitted: {_teeth_lic_raw!r} — hard refusal"
        )
    if not _tongue_lic_ok:
        raise RuntimeError(
            f"tongue01 licence NOT permitted: {_tongue_lic_raw!r} — hard refusal"
        )
    print(f"TEETH_LICENCE teeth_base {_teeth_lic_raw!r}")
    print(f"TONGUE_LICENCE tongue01 {_tongue_lic_raw!r}")

    _teeth_asset = _HumanService.add_mhclo_asset(
        str(_teeth_mhclo),
        human,
        asset_type="teeth",
        subdiv_levels=0,
        material_type="MAKESKIN",
    )
    _tongue_asset = _HumanService.add_mhclo_asset(
        str(_tongue_mhclo),
        human,
        asset_type="tongue",
        subdiv_levels=0,
        material_type="MAKESKIN",
    )
    bpy.context.view_layer.update()
    _mesh_prefix = (
        f"mpfb_{args.reference}"
        if args.reference
        else mesh_prefix_for_subject(subject_id, args.eye_colour_reference)
    )
    # P2a opt-in: under --emit-hm08-mouth the mouth meshes carry the hm08
    # donor names swap_teeth transplants from, so the unmodified shipped chain
    # (swap -> clearance -> couple -> decimate) runs on a fresh bake. Default
    # path is untouched: only the two names differ, geometry/fit/materials are
    # identical (CW2 pins the POSITION equality). Object names follow the data
    # names under the flag only; the default path sets neither object name.
    _mouth_token = "hm08" if args.emit_hm08_mouth else "fitted"
    _teeth_asset.data.name = f"openclinxr_{_mouth_token}_teeth_{_mesh_prefix}_mesh"
    _tongue_asset.data.name = f"openclinxr_{_mouth_token}_tongue_{_mesh_prefix}_mesh"
    if args.emit_hm08_mouth:
        _teeth_asset.name = _teeth_asset.data.name
        _tongue_asset.name = _tongue_asset.data.name
    for _poly in _teeth_asset.data.polygons:
        _poly.use_smooth = True
    for _poly in _tongue_asset.data.polygons:
        _poly.use_smooth = True
    _teeth_tris = sum(max(len(p.vertices) - 2, 0) for p in _teeth_asset.data.polygons)
    _tongue_tris = sum(max(len(p.vertices) - 2, 0) for p in _tongue_asset.data.polygons)
    _teeth_mat = make_material_from_mhmat(
        _teeth_mhclo.parent / "teeth.mhmat",
        f"mat_openclinxr_{_mouth_token}_teeth_mpfb_{subject_id}_mesh",
    )
    _tongue_mat = make_material_from_mhmat(
        _tongue_mhclo.parent / "tongue01.mhmat",
        f"mat_openclinxr_{_mouth_token}_tongue_mpfb_{subject_id}_mesh",
    )
    _teeth_asset.data.materials.clear()
    _teeth_asset.data.materials.append(_teeth_mat)
    _tongue_asset.data.materials.clear()
    _tongue_asset.data.materials.append(_tongue_mat)
    print(
        f"TEETH_FIT {_teeth_asset.name} verts {len(_teeth_asset.data.vertices)} "
        f"tris {_teeth_tris} material {[_teeth_mat.name]} licence {_teeth_lic_raw!r}"
    )
    print(
        f"TONGUE_FIT {_tongue_asset.name} verts {len(_tongue_asset.data.vertices)} "
        f"tris {_tongue_tris} material {[_tongue_mat.name]} licence {_tongue_lic_raw!r}"
    )

    # Parent mouth realism: re-aimed tongue offset in the POSED frame + cap clamp.
    # The prior blind local forward push crossed the teeth plane (gap -0.00324).
    # Forward is confirmed against the jaw bone as posed-frame -Y; the offset uses
    # a larger forward component, and the cap clamp keeps the tongue top at the
    # shipped-measured height inside the teeth band so the tongue cannot rise
    # into the upper teeth. The earlier floor clamp (top 1mm BELOW the teeth
    # floor) hung the whole tongue under the chin: regen tongue mean 1.4066 vs
    # shipped 1.447 (shipped tongue [1.4470,1.4896] sits 72% up its teeth band
    # [1.4597,1.5011]; measured 2026-10-12). The fractional cap preserves the
    # fitted placement (overshoot ~0 when the fit is right) instead of forcing
    # the tongue below the mouth.
    _tongue_arm = next(
        (o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None
    )
    _jaw_bone = _tongue_arm.pose.bones.get("jaw") if _tongue_arm else None
    if _jaw_bone is not None:
        from mathutils import Vector as _Vec
        _jaw_fwd = (_jaw_bone.matrix @ _Vec((0.0, -1.0, 0.0, 0.0))).xyz.normalized()
        _tongue_mesh = _tongue_asset.data
        _teeth_world_z = [
            (_teeth_asset.matrix_world @ v.co).z for v in _teeth_asset.data.vertices
        ]
        _teeth_floor = min(_teeth_world_z)
        _teeth_ceil = max(_teeth_world_z)
        _TONGUE_FWD_MM = 6.0
        _TONGUE_TOP_FRAC = 0.72
        _iw = _tongue_asset.matrix_world.inverted()
        _fwd_local = (_iw.to_3x3() @ _jaw_fwd) * (_TONGUE_FWD_MM / 1000.0)
        _floor_local_z = None
        for _v in _tongue_mesh.vertices:
            _v.co = _v.co + _fwd_local
        bpy.context.view_layer.update()
        _iw2 = _tongue_asset.matrix_world.inverted()
        # Shape-preserving cap clamp: single rigid translate so the mesh keeps
        # its thickness. The prior per-vertex set-to-plane flattened the tongue
        # to zero Y extent (degenerate sheet).
        _cap = _teeth_floor + _TONGUE_TOP_FRAC * (_teeth_ceil - _teeth_floor)
        _overshoot = max(
            (_tongue_asset.matrix_world @ _v.co).z - _cap
            for _v in _tongue_mesh.vertices
        )
        _clamped = 0
        if _overshoot > 0.0:
            _down_local = _iw2.to_3x3() @ _Vec((0.0, 0.0, -_overshoot))
            for _v in _tongue_mesh.vertices:
                _v.co = _v.co + _down_local
            _clamped = len(_tongue_mesh.vertices)
        bpy.context.view_layer.update()
        _tw = [(_tongue_asset.matrix_world @ _v.co) for _v in _tongue_mesh.vertices]
        _ty = [c.y for c in _tw]
        _tz = [c.z for c in _tw]
        print(
            f"TONGUE_REAIM fwd_mm={_TONGUE_FWD_MM} top_frac={_TONGUE_TOP_FRAC} "
            f"jaw_fwd=({ _jaw_fwd.x:.4f},{_jaw_fwd.y:.4f},{_jaw_fwd.z:.4f}) "
            f"teeth_floor_z={_teeth_floor:.6f} teeth_ceil_z={_teeth_ceil:.6f} "
            f"clamped={_clamped} "
            f"tongue_y=[{min(_ty):.6f},{max(_ty):.6f}] tongue_z=[{min(_tz):.6f},{max(_tz):.6f}]"
        )
    else:
        print("TONGUE_REAIM skipped: jaw bone missing")

    # #542 — SELECTIVE retention of hm08 feature helpers BEFORE the #318 strip.
    # Teeth / tongue / eyelashes live in HelperGeometry alongside fitting cages.
    # Extract them onto separate named meshes first; then remove_helpers=True still
    # strips cages so the body stays at 26,756 tris (clause 3). Do NOT flip
    # remove_helpers to False — that was probed and re-targets every garment fit.
    _feature_ref_tag = subject_id
    _feature_arm = next(
        (o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None
    )
    _hm08_features = extract_hm08_feature_helpers(human, _feature_arm, _feature_ref_tag)
    print(f"HM08_FEATURES {json.dumps(_hm08_features)}")
    _DG["mesh"] = human
    _garment_delete_group("create", mhclo_paths={
        "upper": garment_mhclo, "lower": pants_mhclo, "shoe": shoe_mhclo,
    })

    # #318: strip MakeHuman's clothes and hair FITTING SHELLS with the proven MPFB export
    # service (D1). `bpy.ops.mpfb.create_human()` materialises the FULL base.obj including
    # helper geometry — 36,972 tris, exactly MADR 0052's "with helpers" figure — and Aisha
    # has shipped with those shells since #263 (graded 2026-08-11: a floor-length robe and a
    # hood with flat quads across the face, hiding the correct body beneath). 
    # ExportService.bake_modifiers_remove_helpers (exportservice.py:79, remove_helpers=True)
    # is the MPFB-shipped strip; the documented result is 26,756 tris / 13,380 verts (MADR
    # 0052 cross-check). ORDER IS LOAD-BEARING: the face targets must load on the FULL base
    # topology above — deleting helper verts re-maps shape-key blocks, and a target loaded
    # after the strip would mis-index (body_param_stage.py #221 A2). The FACS keys loaded
    # above survive on body-surface verts; Blender updates their key blocks when the helper
    # verts are deleted. #542 extracted helper features to separate objects above; teeth and
    # tongue are now fitted from the CC0 system-asset pack (TEETH_FIT/TONGUE_FIT) so the
    # strip can still delete HelperGeometry wholesale without losing those features.
    verts_before_strip = len(human.data.vertices)
    tris_before_strip = sum(max(len(p.vertices) - 2, 0) for p in human.data.polygons)
    from bl_ext.user_default.mpfb.services.exportservice import ExportService  # noqa: E402

    ExportService.bake_modifiers_remove_helpers(
        human, bake_masks=False, bake_subdiv=False, remove_helpers=True, also_proxy=True
    )
    bpy.context.view_layer.update()
    verts_after_strip = len(human.data.vertices)
    tris_after_strip = sum(max(len(p.vertices) - 2, 0) for p in human.data.polygons)
    print(
        f"HELPER_STRIP verts {verts_before_strip} -> {verts_after_strip}; "
        f"tris {tris_before_strip} -> {tris_after_strip}"
    )
    _garment_delete_group("read")
    # Subdiv AFTER the strip so mhclo still binds to 13,380 verts; applied at
    # export (bake_subdiv=True, remove_helpers=False) once clothes are fitted.
    ensure_body_subsurf(human, render_levels=1)
    # issue-341 round 15: the strip's `reapply_all_details` re-added the macro target
    # shape keys ($md-*) ON TOP of the basis `bake_targets` already baked (the macro
    # values live in the object's HumanObjectProperties, which bake_targets does not
    # clear). The garment fits below read the body through a from_mix shape key, so
    # they would fit a DOUBLE-DEFORMED phantom body: measured on the child, the same
    # .mhclo refs sit at 0.356-0.543 H in that frame (its waist/hip) while the baked
    # basis puts them at 0.556-0.843 H (its neck). The toigo t-shirt therefore fit a
    # 0.234 m span (0.189 H — the round-15 "bib") and the #332 neck align only
    # translated it up, preserving the short span. Deleting the macro keys restores
    # the true baked body for the fits; the face/expression keys (loaded above at
    # zero weight) stay, and the basis already carries the macros, so no information
    # is lost. The child's child-band age targets are the strong torso deformers
    # (0.25-0.37 m phantom shift); aisha's default young-adult targets shift the refs
    # only ~2 cm, which is why her fit was already correct.
    if human.data.shape_keys:
        _macro_keys_removed = 0
        for _kb in list(human.data.shape_keys.key_blocks):
            if _kb.name.startswith("$md"):
                human.shape_key_remove(_kb)
                _macro_keys_removed += 1
        if _macro_keys_removed:
            print(f"MACRO_KEYS_REMOVED {_macro_keys_removed} (post-strip double-deformation guard)")

    armature = next((obj for obj in bpy.context.scene.objects if obj.type == "ARMATURE"), None)
    if armature is None:
        raise RuntimeError("MPFB standard rig was not created")
    armature.name = f"mpfb_{subject_id}_standard_rig"

    # #337 eye-bone skinning: NOTHING MORE TO DO — `add_mhclo_asset`'s own
    # set_up_rigging/interpolate_weights already weighted every one of the 96 eye verts to
    # the standard rig's eye.L/eye.R bones (probe: dominant groups eye.L: 48 / eye.R: 48),
    # exactly MakeHuman's eye rigging design. Measured attempt at replacing it with the
    # garment k-NN projection (transfer_weights_body_to_garment) was WRONG: k-NN over the
    # 12 nearest body verts diluted the eye-bone weights to ~1/96 verts (the socket body
    # verts carrying eye weights are a 31/30 minority of the local neighbourhood), so the
    # eye would rotate with the head, not with the gaze. The interpolate_weights result is
    # kept and the transfer is NOT run. (The 31/30 eye-weighted BODY verts measured in
    # #337's issue body are the socket skin — the eye MESH is what the gaze drive needs.)

    # #321: fit a real MakeHuman garment on the helper-stripped basemesh via the
    # PROVEN ClothesService path (D1) — the same code body_param_stage.py uses for
    # the hm08 library rail. Do not hand-author garment geometry and do not write a
    # new fitter. ORDER IS LOAD-BEARING: the fit runs AFTER the #318 helper strip
    # because .mhclo vertex refs index the canonical 13,380-vert hm08 basemesh
    # topology — exactly what the strip leaves. The toigo basic tucked t-shirt is
    # CC0 (mhclo header) and references only body verts (max ref 11,017 < 13,380);
    # the polo references 3,648 helper verts and CANNOT fit a stripped basemesh —
    # it is refused loudly, not fitted against absent indices (clause 3).
    # CLINICAL CHOICE: the least-wrong garment for an OB triage patient. A hospital
    # gown is not in the cached library and a scrub shirt is staff wear; a patient
    # presenting in street clothes (a basic t-shirt) is plausible triage staging.
    import sys as _sys3

    _stage_dir = REPO_ROOT / "tools/openclinxr/asset-pipeline/makeclothes"
    if str(_stage_dir) not in _sys3.path:
        _sys3.path.insert(0, str(_stage_dir))
    from mesh_io import import_obj, apply_object_transforms, world_bounds  # noqa: E402
    from garment_ops import transfer_weights_body_to_garment, fit_upper_hem_to_waistband, finish_garment_hem  # noqa: E402

    # #180: the palette function from the Anny rail, imported lazily the same way the
    # scalp-hair region is (above, :1606-1608). Consumed as-is — the locked gown/scrub
    # colours and the closed_casual role fallback are its own, not copied or extended here.
    import sys as _sys_anny

    _anny_dir = REPO_ROOT / "tools/openclinxr/asset-pipeline/anny"
    if str(_anny_dir) not in _sys_anny.path:
        _sys_anny.path.insert(0, str(_anny_dir))
    from automate_blender import garment_shell_color  # noqa: E402

    # #180: the UPPER GARMENT ASSET is role-driven. A nurse is a nurse by wearing an actual
    # scrub — not by recolouring a patient's t-shirt (probed, refused). The CC-BY
    # `Scrub_Shirt.mhclo` (WojackOWL, Medical Scrubs Kit, licence-ledger row) fits the
    # stripped basemesh like the toigo t-shirt (max ref 11,018 < 13,380, measured pre-fix);
    # the CC0 toigo t-shirt stays the patients' closed-casual upper.
    # _is_clinician was resolved before the helper strip so scrub pants can fit
    # against helper-vertex x_scale refs.
    # #199: the LONG-SLEEVE upper slot (see LONG_SLEEVE_UPPER_BY_REFERENCE). The
    # 2026-08-14 medical wardrobe cleared every reference to None, so this branch
    # is dormant and clinicians select the WojackOWL CC-BY Scrub_Shirt below (the
    # long-sleeve rail proof t=0.971 was recorded on 2026-08-14 and is historical).
    # kind stays "scrub" so the locked clinical colour keeps the cast pairwise
    # distinct (#180 contract). The fit is the SAME ClothesService path and fit
    # order as the t-shirt below (after the #318 strip).
    if not garment_obj.is_file() or not garment_mhclo.is_file():
        raise RuntimeError(f"upper garment sources missing in provider cache: {_garment_dir}")

    # Bake-time licence re-read for the selected upper (same reader as hair).
    # CC-BY matches `cc[\s_-]*by` — permitted. AGPL / unspecified refuse.
    _upper_lic_ok, _upper_lic_raw = read_hair_mhclo_licence(garment_mhclo)
    if not _upper_lic_ok:
        raise RuntimeError(
            f"upper garment {_upper_lib_name} licence NOT permitted per its own "
            f".mhclo header: {_upper_lic_raw!r} — hard refusal (AGPL/copyleft or unspecified)"
        )
    print(f"UPPER_GARMENT_LICENCE {_upper_lib_name} {_upper_lic_raw!r}")

    from bl_ext.user_default.mpfb.entities.clothes.mhclo import Mhclo  # noqa: E402
    from bl_ext.user_default.mpfb.services.clothesservice import ClothesService  # noqa: E402

    garment = import_obj(str(garment_obj), _upper_lib_name, force_z=False)
    # #321 handback: bake the OBJ importer's axis rotation into mesh data so the garment object is
    # identity/Z-up — the SAME bake MPFB's body loader performs on the basemesh
    # (`ObjectService.load_wavefront_file`, transform_apply(rotation=True)). The fit writes BODY-LOCAL
    # coordinates into the garment mesh; a garment object carrying the importer's 90-degree X rotation
    # renders those coords rotated (measured: garment on the floor with Y/Z swapped). apply_object_transforms
    # is the proven helper body_param_stage uses; this is a bake, not a hand-written matrix.
    apply_object_transforms(garment)
    _measure_shirt_stage("rest", garment, human)
    garment.data.materials.clear()
    # Name matches the GARMENT_MATERIAL regex the evidence RED reads (makeclothes/shirt).
    # #360: consume the asset's OWN declared .mhmat diffuse texture (the generic #340/#356
    # path) while keeping the #180 role colour as the exported baseColorFactor (patched in
    # after export — the glTF exporter drops the factor when a texture is bound). The nurse's
    # Scrub_Shirt declares Scrub_Shirt.mhmat, which is NOT staged in the provider cache, so
    # that slot skips with a recorded reason and keeps the locked scrub colour.
    _upper_role_colour = garment_shell_color(
        _upper_kind, args.actor_role, {"fabricPalette": phenotype_fabric_palette(args.reference)}
    )
    _upper_mat, _upper_mat_record = garment_material_from_declared(
        garment_mhclo,
        _upper_role_colour,
        f"mat_{_upper_lib_name}",
        mesh=garment,
        # #740: the shipped-garment evidence contract asserts every shirt material carries its
        # baseColorTexture; a skipped slot would ship a flat role colour (the #683 regression).
        require_texture=True,
    )
    garment.data.materials.append(_upper_mat)
    mhclo = Mhclo()
    mhclo.load(str(garment_mhclo))
    try:
        mhclo.clothes = garment
    except Exception:
        pass
    garment_verts_before = len(garment.data.vertices)
    ClothesService.fit_clothes_to_human(garment, human, mhclo=mhclo, set_parent=True)
    bpy.context.view_layer.update()
    _measure_shirt_mhclo_refs(mhclo, human)
    _measure_shirt_stage("fitted", garment, human)
    garment_verts_after = len(garment.data.vertices)
    garment_tris = sum(max(len(p.vertices) - 2, 0) for p in garment.data.polygons)
    # Rename the shirt mesh data to the library convention (the OBJ importer keeps
    # the pack stem `t_shirt_basic_tucked`; the pants/shoes follow the
    # `makeclothes_library_*_mpfb_<ref>` convention) so the garment classifiers on
    # both rails see the upper channel as a real MakeClothes garment.
    _ref_tag = subject_id
    garment.data.name = f"{_upper_lib_name}_mpfb_{_ref_tag}_mesh"
    # #332: anchor the fitted shirt's collar to the body's own neck when the fit
    # lands it below the neck band (the child's shirt fits at its hip). Must run
    # BEFORE the weight projection so the k-NN binds the shirt at its final height.
    neck_align = align_upper_garment_to_neck(garment, human, armature)
    _measure_shirt_stage("neckalign", garment, human)
    # st-hemfin: reusable hem-finish stage — weld-first boundary detection,
    # level hem loop(s) to loop minima + loop-Laplacian, shade smooth so the
    # export merges indices. Post-fit (final geometry), pre-weights (weld
    # preserves vert order/count except the closed-solid hem cut, so the k-NN
    # binds the finished hem). Recorded in provenance as HEM_FINISH.
    hem_finish = finish_garment_hem(garment)
    print(f"HEM_FINISH upper {hem_finish}")
    _measure_shirt_stage("hemfinish", garment, human)
    # Bind the garment to the same armature so it deforms with the body (the proven
    # weight projection body_param_stage runs for the hm08 rail; not a rigid shell).
    weights = transfer_weights_body_to_garment(human, garment, armature)
    print(
        f"GARMENT_FIT {garment.name} verts {garment_verts_before} -> {garment_verts_after} "
        f"tris {garment_tris} weights {weights}"
    )

    # Lower slot: clinician scrub pants were fitted PRE-STRIP (helper x_scale).
    # Patients/family wear Elvaerwyn straight-leg jeans (pants02 pack page CC-BY,
    # mhclo `# license CC_by`; mens_elv_jeans2slf.obj 3109 verts / 2854 quads /
    # 5708 tris, max ref 13351) on the stripped basemesh. Punkduck classic jeans
    # covered but read as balloon/jodhpur thighs with a washed lower leg.
    # cortu_cargo_pants (211/196) still hits the LOWER GATE if selected.
    # The slot name keeps a `pants` token so isPantsName still finds the lower.
    # HB-07: peds_patient_child is keyed to cargo so a rebake keeps the shipped
    # 2,628-tri cover shell (LOWER_GARMENT_BY_REFERENCE).
    if _lower_skipped:
        print("LOWER_SKIPPED dress upper carries the legs; no trousers under a dress")
    elif pants is None:
        if not pants_obj.is_file() or not pants_mhclo.is_file():
            raise RuntimeError(f"lower garment sources missing in provider cache: {_pants_dir}")

        _lower_lic_ok, _lower_lic_raw = read_hair_mhclo_licence(pants_mhclo)
        _lower_lic_matcher = "hair"
        if not _lower_lic_ok and _lower_lic_raw is None:
            # The hair parser (:409) only matches `# license <token>`. GARMENT headers in this
            # cache also use `# <Author> - CC0`, which the factory ALREADY accepts on the library
            # rail: fit-cli.ts:198-200 `authorDashCc`, recorded as accepted for THIS exact file in
            # lower-body-garment-exists.test.ts:107 and shipped-garments-are-reproducible.test.ts:79.
            # Copied verbatim rather than re-invented (D1). This does NOT relax the hair gate, does
            # NOT touch the scrub-pants gate at :3015, and adds NO uuid override: AGPL still hard-
            # refuses above, and an author line carrying no CC0 token still raises below.
            _lower_hdr = pants_mhclo.read_text(encoding="utf-8", errors="replace")[:4000]
            _m_dash = re.search(
                r"#\s*([^\n]*?)\s*[-\u2013\u2014]\s*(CC0|CC-?0|CC-?BY(?:\s*[0-9.]+)?(?:\s*[^#\n]*)?)\s*$",
                _lower_hdr,
                re.I | re.M,
            )
            if _m_dash and re.search(r"cc\s*[-_ ]?0", _m_dash.group(2), re.I):
                _lower_lic_ok = True
                _lower_lic_raw = _m_dash.group(2).strip()
                _lower_lic_matcher = "author_dash_cc"
        if not _lower_lic_ok:
            raise RuntimeError(
                f"lower garment {_lower_lib_name} licence NOT permitted per its own "
                f".mhclo header: {_lower_lic_raw!r} — hard refusal (AGPL/copyleft or unspecified)"
            )
        print(f"LOWER_GARMENT_LICENCE {_lower_lib_name} {_lower_lic_raw!r} matcher={_lower_lic_matcher}")
        if _lower_lib_name == "makeclothes_library_cargo_pants":
            print(
                "LOWER_GARMENT_ATTRIBUTION makeclothes_library_cargo_pants "
                "author=Cortu Johnstone pack=pants01 "
                "page=https://static.makehumancommunity.org/assets/assetpacks/pants01.html "
                "license=CC0"
            )
        elif _lower_lib_name == "makeclothes_library_bootcut_jeans_pants":
            print(
                "LOWER_GARMENT_ATTRIBUTION makeclothes_library_bootcut_jeans_pants "
                "author=Elvaerwyn pack=pants02 "
                "page=https://static.makehumancommunity.org/assets/assetpacks/pants02.html "
                "license=CC-BY"
            )
        elif _lower_lib_name == "makeclothes_library_female_tight_jeans_pants":
            print(
                "LOWER_GARMENT_ATTRIBUTION makeclothes_library_female_tight_jeans_pants "
                "author=punkduck pack=pants02 "
                "page=https://static.makehumancommunity.org/assets/assetpacks/pants02.html "
                "license=CC-BY mhclo='# license CC BY 3.0'"
            )
        elif _lower_lib_name == "makeclothes_library_straight_leg_jeans_pants":
            print(
                "LOWER_GARMENT_ATTRIBUTION makeclothes_library_straight_leg_jeans_pants "
                "author=Elvaerwyn pack=pants02 "
                "page=https://static.makehumancommunity.org/assets/assetpacks/pants02.html "
                "license=CC-BY"
            )
        else:
            # F3b-3: any other lower names its OWN library row; the licence line
            # above (read from its own header) is the attribution source, never
            # another garment's author.
            print(f"LOWER_GARMENT_ATTRIBUTION {_lower_lib_name} licence={_lower_lic_raw!r} file={pants_mhclo.name}")

        pants = import_obj(str(pants_obj), _lower_lib_name, force_z=False)
        apply_object_transforms(pants)
        pants.data.materials.clear()
        _lower_kind = "closed_casual"
        _lower_role_colour = garment_shell_color(
            _lower_kind, args.actor_role, {"fabricPalette": phenotype_fabric_palette(args.reference)}
        )
        # Keep authored denim albedo. patch_factor=True luminance-normalised a 0.17-mean
        # navy map ~5.8x and multiplied the patient olive factor, washing calves to cyan.
        # Footwear already uses patch_factor=False for the author's look.
        _pants_mat, _pants_mat_record = garment_material_from_declared(
            pants_mhclo,
            _lower_role_colour,
            f"mat_{_lower_lib_name}",
            mesh=pants,
            patch_factor=False,
        )
        pants.data.materials.append(_pants_mat)
        # Wool defect was translucency: force OPAQUE on the jeans material.
        _pants_mat.blend_method = "OPAQUE"
        _pants_bsdf = _pants_mat.node_tree.nodes.get("Principled BSDF")
        if _pants_bsdf is not None:
            try:
                _pants_bsdf.inputs["Alpha"].default_value = 1.0
            except Exception:
                pass
        print(f"LOWER_GARMENT_OPAQUE {_lower_lib_name} blend_method=OPAQUE alpha=1.0")
        mhclo_pants = Mhclo()
        mhclo_pants.load(str(pants_mhclo))
        try:
            mhclo_pants.clothes = pants
        except Exception:
            pass
        pants_verts_before = len(pants.data.vertices)
        ClothesService.fit_clothes_to_human(pants, human, mhclo=mhclo_pants, set_parent=True)
        bpy.context.view_layer.update()
        pants.data.name = f"{_lower_lib_name}_mpfb_{_ref_tag}_mesh"
        print(
            f"PANTS_FIT {pants.name} verts {pants_verts_before} -> {len(pants.data.vertices)} "
            f"tris {sum(max(len(p.vertices) - 2, 0) for p in pants.data.polygons)}"
        )
    else:
        _lower_kind = "scrub"
        print(f"PANTS_PRESTRIP_REUSE {pants.name} ({_lower_lib_name})")
    # The raw cargo fit is the sparse 392-triangle trouser (#220: 71% leg coverage,
    # 32 open edges). Street/family now fit toigo_wool_pants (1372 verts, same max-ref
    # band as the covering scrub pants). The LOWER GATE still measures coverage and
    # still replaces a `does_not_cover` / sparse-open cargo fit with the body-derived
    # cover shell. A library name that covers (scrub, wool, jeans) ships as
    # the fitted mesh.

    # #323: body-part hiding under the fitted garment — wire the PROVEN tool from
    # the sibling rail (D1), do not write a second hider. The MPFB2 rail has NO
    # body-part hiding: the fitted t-shirt and the body it is fitted to both
    # render, and the body pokes through the cloth in large skin-coloured patches
    # across chest, abdomen, shoulders and collar (graded on #321's placement
    # fix). The library rail solves exactly this with
    # body_param_stage.apply_body_hide_material_region (body_param_stage.py:651)
    # — the §6s research answer: HIDE the body under the garment (alpha mask)
    # rather than push the cloth out. The mask is per-triangle from
    # garment_coverage.body_hide_mask (signed clearance < HIDE_EPSILON_M against
    # the BODY's outward normal — winding-proof, _orient_outward), and it paints
    # an alpha-0 material so the hidden faces never render; geometry, rig and
    # shape keys are untouched (only polygon material indices change). The glTF
    # exporter maps the constant alpha-0 Principled input to alphaMode=MASK /
    # alphaCutoff=0.5, so the faces are DISCARDED at render (measured on the
    # library rail's shipped bytes).
    #
    # ORDER IS LOAD-BEARING: the mask runs AFTER the fit + weight transfer so it
    # covers the FINAL garment footprint (the fit writes body-local coordinates
    # into the garment mesh, and the export reads material indices at export
    # time). It does NOT push the garment further out — #322 measured the raw
    # MakeClothes fit at median ~0.7 mm (half the surface coincident with the
    # skin) and the 1.5 cm shipping standoff already survives; hiding is the
    # other half of the fix and standoff alone did not stop the poke-through.
    #
    # #295 SCOPE: the mask is scoped away from the hands from the start via
    # body_param_stage.scope_hide_mask_away_from_hands — a body face whose
    # vertices are dominated by a hand/finger joint is a BARE hand (the garment
    # terminates at the wrist), and leaving it under the alpha-MASK would discard
    # it and show a stump where the sleeve was — the mitten defect on a second
    # rail.
    import sys as _sys4

    _stage_dir2 = (
        pathlib.Path(__file__).resolve().parents[4] / "tools/openclinxr/asset-pipeline/makeclothes"
    )
    if str(_stage_dir2) not in _sys4.path:
        _sys4.path.insert(0, str(_stage_dir2))
    from garment_ops import (  # noqa: E402
        apply_body_hide_material_region,
        clip_hide_mask_below_joint,
        clip_hide_mask_to_garment_footprint,
        scope_hide_mask_away_from_hands,
    )
    from mesh_io import world_bounds  # noqa: E402
    from garment_coverage import (  # noqa: E402
        HIDE_EPSILON_M,
        _orient_outward,
        _region_signed_clearance_samples,
        body_hide_mask,
    )

    def _triangulate_numpy(obj: bpy.types.Object):
        # Fan triangulation mirroring body_param_stage._numpy_mesh: the coverage
        # predicate assumes triangle faces, and MPFB bodies / OBJ imports are
        # quad/n-gon meshes (body 13,380 verts / 26,756 tris = 13,378 quads).
        # WORLD coordinates (matrix_world @ v.co) so the body and garment share
        # one frame regardless of object transforms — the same frame world_bounds
        # reports the band in. Feeding raw quads to the predicate garbles the
        # surface (issue-277, measured on the library gate's first run).
        mw = obj.matrix_world
        verts = np.array([tuple(mw @ v.co) for v in obj.data.vertices], dtype=float)
        faces: list[tuple[int, int, int]] = []
        for p in obj.data.polygons:
            iv = list(p.vertices)
            if len(iv) == 3:
                faces.append((int(iv[0]), int(iv[1]), int(iv[2])))
            else:
                # fan triangulation from vertex 0 — the SAME order
                # apply_body_hide_material_region consumes (polygon fan order),
                # so the per-triangle mask maps back to the right polygons.
                for i in range(1, len(iv) - 1):
                    faces.append((int(iv[0]), int(iv[i]), int(iv[i + 1])))
        return verts, np.array(faces, dtype=np.int64)

    body_verts, body_faces = _triangulate_numpy(human)
    garment_verts, garment_faces = _triangulate_numpy(garment)
    gb = world_bounds(garment)

    # #326 — LOWER GATE, mirrored from body_param_stage.build_one_body_class (D1: the
    # same measurement and the same deterministic fallback, no second fitter). The raw
    # cargo-pants fit is the sparse 392-triangle trouser the #220 finding records (71%
    # leg coverage, 32 open edges) — it cannot cover the leg band it claims. A sparse
    # open cargo fit is still replaced by the body-derived cover shell (`build_cover_shell`).
    # Street/family now fit toigo_wool_pants; when that library name covers it ships as
    # the fitted mesh (same exception as makeclothes_library_scrub_pants). A fit that
    # does cover is offset to the shipping standoff (#322). Runs BEFORE the masks so
    # the hide masks measure the geometry that SHIPS.
    from garment_coverage import (  # noqa: E402
        CLOTH_STANDOFF_M,
        build_cover_shell,
        cloth_outward_offset,
        coverage_report,
        median_longest_edge,
    )
    from garment_ops import _LIMB_BONE_RE, _bone_dominant_vertex_indices  # noqa: E402

    # band_hi is the shirt hem TEETH (rim max), not the AABB min (hem valleys).
    # Using min Z cut the cover shell through the inguinal crease and regularize_rim
    # envelope=max at ~10 deg preserved that bikini contour. Do not re-call
    # fit_upper_hem_to_waistband to close the gap — that moves the shirt.
    if pants is not None:
        hem_z = upper_hem_rim_max_z(garment)
        print(
            f"COVER_SHELL_BAND_HI hemRimMax {hem_z:.4f} shirtAabbMin {float(gb['min'][2]):.4f} "
            f"deltaMm {(hem_z - float(gb['min'][2])) * 1000:.1f}"
        )
        ankle_z = float(world_bounds(human)["min"][2]) + 0.10  # bare feet begin below
        pants_v, pants_f = _triangulate_numpy(pants)
        lower_rep = coverage_report(
            body_verts,
            body_faces,
            pants_v,
            pants_f,
            ankle_z,
            hem_z,
            garment_label="lower",
            height_axis=2,
        )
        # F3c-6: the keep/shell decision is a rule on the MESH, never a name
        # list. Keep the fitted library mesh when coverage_report's verdict
        # covers (raycast coverage + adherence on this mesh) AND the facets
        # are fine enough to follow the leg: median longest edge <= 60 mm
        # (chord deviation ~6 mm at a 70 mm thigh radius, inside the 15 mm
        # standoff). The sparse 392-tri cargo fit measures ~104 mm median
        # edge (skin between facets, #220) despite a permissive-tolerance
        # coverage pass; every covering library lower measures <= 44 mm
        # (store f3c diagnostics). The old _COVERING_LIBRARY_LOWER name set
        # lacked male_trouser/trousers_1/2, so those library lowers were
        # deleted and replaced by a body shell keeping the garment's name
        # (proof bake: store f3c/p6proof). J1-4c: boundary_interior_count was
        # dropped -- nothing decided on it (dense covering fits carry many
        # small interior boundary edges from fit deletions).
        _median_edge_mm = median_longest_edge(pants_v, pants_f) * 1000.0
        print(f"LOWER_COVER_MESH verdict={lower_rep['verdict']} "
              f"boundaryEdges={lower_rep['garmentBoundaryEdges']} "
              f"medianEdgeMm={_median_edge_mm:.1f} lib={_lower_lib_name}")
        _sparse_open_shell = (
            lower_rep["verdict"] == "does_not_cover"
            or _median_edge_mm > 60.0
        )
        if _sparse_open_shell:
            if _SUPPLIED_PHENOTYPE is not None:
                # F3c-6: on the supplied route no body-derived shell may carry
                # a library garment's name -- a lower that cannot cover the
                # legs refuses plainly instead of being silently replaced.
                raise RuntimeError(
                    "refusing: lower garment "
                    f"{_lower_lib_name} cannot cover the legs on the supplied route "
                    f"(verdict={lower_rep.get('verdict')!r} "
                    f"medianEdgeMm={_median_edge_mm:.1f} "
                    f"boundaryEdges={lower_rep.get('garmentBoundaryEdges')}); "
                    "no body-derived shell may carry a library garment's name here "
                    "-- choose a covering lower garment")
            if (args.reference or "") == "ed_chest_pain_spouse_adult" or pathlib.Path(
                args.output
            ).stem in LOWER_GARMENT_BY_OUTPUT_STEM:
                raise RuntimeError(
                    "covering library lower did not cover; refusing build_cover_shell "
                    f"(stem={pathlib.Path(args.output).stem} lib={_lower_lib_name} "
                    f"verdict={lower_rep.get('verdict')!r} "
                    f"boundaryEdges={lower_rep.get('garmentBoundaryEdges')})"
                )
            # #295 — the leg shell must not wrap the hanging hands (measured 3,450
            # hand-dominant verts in the heavy-male lower fallback): exclude
            # arm/forearm/hand-dominant body faces from the shell band selection.
            #
            # issue-341 round 15: the `garmentBoundaryEdges` clause. On the TRUE body (the
            # macro-keys guard below) the sparse 392-tri cargo fit hugs the legs and its
            # outward raycast coverage rises to 0.95-0.97, so coverage_ok alone now passes
            # the gate — but the fit is still the documented #220 open-shell trouser (32
            # boundary edges, large facets, skin between them). The gate's own docstring
            # says the sparse trouser fails BOTH closure and coverage; garmentBoundaryEdges
            # is the gate's own reported field, so this is its stated intent, not a new
            # threshold. A dense closed trouser reports 0 boundary edges and still ships on
            # the covers branch. The pre-fix pipeline only produced the shell because the
            # phantom double-deformed body misplaced the fit (coverage 0.07-0.78) — luck.
            limb_verts = _bone_dominant_vertex_indices(human, armature, _LIMB_BONE_RE)
            shell_limb_exclude = np.array(
                [any(int(vi) in limb_verts for vi in f) for f in body_faces], dtype=bool
            )
            shell = build_cover_shell(
                body_verts,
                body_faces,
                ankle_z,
                hem_z,
                standoff=CLOTH_STANDOFF_M,
                label=f"{_lower_lib_name}_fallback_mpfb_{subject_id}",
                height_axis=2,
                exclude_faces=shell_limb_exclude,
            )
            shell_obj = mesh_from_numpy(
                f"{_lower_lib_name}_mpfb_{subject_id}",
                np.asarray(shell["position"]).reshape(-1, 3),
                np.asarray(shell["indices"]).reshape(-1, 3),
            )
            shell_obj.data.materials.clear()
            # Name matches the LOWER_GARMENT regex the evidence RED reads (cargo/pants/scrub).
            # #180: same palette call as the fitted-pants branch so the fallback shell cannot
            # homogenise the lower slot.
            shell_obj.data.materials.append(
                make_material(
                    f"mat_{_lower_lib_name}",
                    garment_shell_color(
                        _lower_kind, args.actor_role, {"fabricPalette": phenotype_fabric_palette(args.reference)}
                    ),
                )
            )
            bpy.data.objects.remove(pants, do_unlink=True)
            pants = shell_obj
            # The sparse mhclo consumed cargo_pants.mhmat before this replacement.
            # The shell ships a flat role colour; #372 must not demand a texture on
            # geometry that never exported (provenance: recorded skip on the cover shell).
            CONSUMED_GARMENT_TEXTURES.discard(f"mat_{_lower_lib_name}")
            # issue-341 round 6 — the cover shell's bottom edge follows the body's
            # triangulation at the ankle-foot junction, not a garment hem. Measured on
            # aisha round-5c: the front hem zigs ~8 cm between the lateral ankle
            # (y 0.105) and the medial ankle (y 0.192), and the bottom ring's depth
            # spans 11 cm ('jagged trouser hems at the ankle'). The shell is the body
            # surface offset by the 1.5 cm standoff; its bottom boundary is the band
            # cut, which slices the body's foot-transition triangles at an angle. Clip
            # the shell at a horizontal plane at the band bottom (ankle_z, the 'bare
            # feet begin below' #326 landmark the band was derived from) so the shipped
            # hem is a straight horizontal line. bisect_plane + clear_inner removes the
            # part below the plane; the cut edge is exactly horizontal. The plane IS an
            # existing anatomical landmark — no new threshold.
            import bmesh as _bmesh

            _bm = _bmesh.new()
            _bm.from_mesh(pants.data)
            _geom = _bm.verts[:] + _bm.edges[:] + _bm.faces[:]
            _bmesh.ops.bisect_plane(
                _bm,
                geom=_geom,
                plane_co=(0.0, 0.0, ankle_z),
                plane_no=(0.0, 0.0, 1.0),
                clear_inner=True,
            )
            _bm.to_mesh(pants.data)
            _bm.free()
            bpy.context.view_layer.update()
            print(f"SHELL_HEM_CLIP planeZ {ankle_z:.4f}")
            lower_rep["note"] = "sparse library fit replaced with body-derived cover shell (#220)"
            pants_mesh_name = shell_obj.name
            pants_verts_after = shell["vertexCount"]
            pants_tris = shell["faceCount"]
        else:
            # Covering-library lower: KEEP the ClothesService standoff distribution.
            # cloth_offset SNAPS every vertex to nearest_body + CLOTH_STANDOFF_M (15 mm),
            # which discards the mhclo drape (measured 2026-09-12 on this path:
            # family-partner bootcut p5 14.464 / med 15.000 / p95 15.027 mm vs the
            # same-body shirt that never takes this snap: p5 1.659 / med 5.527 /
            # p95 11.019). Cover shells still build at CLOTH_STANDOFF_M above.
            # Poke-through is the hide-mask lower channel (#326), same as the shirt.
            pants_mesh_name = pants.name
            pants_verts_after = len(pants.data.vertices)
            pants_tris = sum(max(len(p.vertices) - 2, 0) for p in pants.data.polygons)
            print(
                "LOWER_FIT_STANDOFF kept ClothesService positions "
                f"(no cloth_offset snap; CLOTH_STANDOFF_M={CLOTH_STANDOFF_M})"
            )
        # Bind the trousers to the armature too (same projection as the t-shirt).
        pants_weights = transfer_weights_body_to_garment(human, pants, armature)
        print(
            f"LOWER_GATE {lower_rep} pantsMesh {pants_mesh_name} verts {pants_verts_after} "
            f"tris {pants_tris} weights {pants_weights}"
        )
        # issue-373/374 rim regularizers are the cover-shell band-cut zigzag fix.
        # A covering library mesh (wool / scrub) already has ClothesService topology;
        # snapping its waist/cuff onto a shell envelope collapses unique verts
        # (measured: 1372 obj -> 941 unique after dip+regularize+tuck) and is the
        # shell mechanism the operator refused. Cargo still takes this path because
        # the LOWER GATE replaces it with the shell (`_sparse_open_shell`).
        if _sparse_open_shell:
            if (args.reference or "") == "peds_patient_child":
                _waistband_env_window = 6
            elif (args.reference or "") == "adult_male_street_casual":
                _waistband_env_window = 45
            else:
                _waistband_env_window = 10
            if not dip_waistband_back(pants, _waistband_env_window, rim_band_m=0.008):
                regularize_rim(pants, _waistband_env_window, envelope="max", which="top")
            # F3b-1: window=1/blend=0.65 belong to the legacy no-reference
            # default-macro path only; supplied takes measured-path values.
            _default_macro_path = (args.reference or "") == "" and _SUPPLIED_PHENOTYPE is None
            _ankle_env_window = 1 if _default_macro_path else 10
            _ankle_row3_blend = 0.65 if _default_macro_path else 0.75
            regularize_rim(
                pants, _ankle_env_window, envelope="max", which="bottom", env_source="zone", row3_blend=_ankle_row3_blend
            )
        else:
            print("LOWER_RIM_REGULARIZE skipped — covering library mesh keeps ClothesService topology")
    else:
        lower_rep = {"verdict": "skipped-dress"}
        _sparse_open_shell = False
        pants_mesh_name = None
        pants_verts_after = 0
        pants_tris = 0
        pants_weights = {}
        ankle_z = float(world_bounds(human)["min"][2]) + 0.10  # bare feet begin below
        from garment_coverage import CLOTH_STANDOFF_M  # noqa: E402 (gate import skipped with the gate)
        print("LOWER_GATE skipped -- dress upper carries the legs, no lower garment")

    # issue-320 / leftover 1 — push the upper hem down to the SHIPPED waistband. Runs here,
    # not at the cargo fit, because the LOWER GATE (:3401-3519) replaces the sparse 392-tri
    # library trouser with the body-derived cover shell, and #373's regularize_rim smooths
    # the band-cut zigzag this function measures. Both must precede it or the terminus is
    # derived from geometry that never exports. Wired, not re-authored (D1): the same
    # function the library rail calls at body_param_stage.py:2579. Scrub skip withdrawn
    # 2026-09-12: nurse live bytes gapped 2/36 at -2.6 mm; a garment that already meets
    # (kevin) is a no-op inside the function.
    if pants is not None and garment is not None:
        # Street skip withdrawn 2026-09-12: jeans (covering library mesh, not the
        # cargo cover-shell) sit 16.8 mm below the pinned shirt hem. Raising
        # cover-shell band_hi stays forbidden (measured 43.3 mm). The same
        # fit_upper_hem_to_waistband the nurse uses derives the terminus from the
        # shipped jeans waistband; a garment that already meets is a no-op.
        print("WAIST_MEET_UPPER", fit_upper_hem_to_waistband(garment, pants))

    # 2026-08-14 medical wardrobe — the physician's white lab coat as a THIRD layer
    # over the clinician scrub shirt + scrub pants. The coat is the CC0
    # makehuman-community-crude-labcoat-female asset (ledger row; `# license CC0`
    # in its OWN .mhclo header) and only the EXACT actor-role "physician" wears it
    # (nurse/RT/MA stay in scrubs alone — the nurse file is never touched). Fitted
    # with the SAME ClothesService.fit_clothes_to_human path as the shirt/pants
    # (D1 — no authored geometry). Its x_scale refs (5399/11998) and interpolation
    # refs (max 13,351) are all < 13,380, so it fits the helper-stripped basemesh;
    # the open-front cut leaves the scrub shirt visible beneath.
    if (args.actor_role or "").lower() == "physician":
        # F3c-3/5: the coat asset follows THIS body (male body -> male coat,
        # which declares a .mhmat that is not staged, so its material skips
        # to the locked white lab-coat colour below -- never the green of a
        # replaced shirt). Legacy bakes (no supplied phenotype) keep the
        # shipped female coat byte-for-byte.
        _coat_dir_rel, _coat_obj_name, _coat_mhclo_name = physician_coat_asset(
            (_SUPPLIED_PHENOTYPE or {}).get("gender_presentation"))
        _coat_dir = pathlib.Path(_coat_dir_rel)
        coat_obj = provider_cache_path(_coat_dir / _coat_obj_name)
        coat_mhclo = provider_cache_path(_coat_dir / _coat_mhclo_name)
        print(f"COAT_ASSET {_coat_dir_rel}/{_coat_mhclo_name}")
        _coat_lic_ok, _coat_lic_raw = read_hair_mhclo_licence(coat_mhclo)
        if not _coat_lic_ok:
            raise RuntimeError(
                f"lab coat {_coat_dir.name} licence NOT permitted per its own .mhclo "
                f"header: {_coat_lic_raw!r} — hard refusal (AGPL/copyleft or unspecified)"
            )
        print(f"COAT_LICENCE makeclothes_library_lab_coat {_coat_lic_raw!r}")
        coat = import_obj(str(coat_obj), "makeclothes_library_lab_coat", force_z=False)
        apply_object_transforms(coat)
        coat.data.materials.clear()
        _coat_role_colour = garment_shell_color(
            "lab_coat",
            args.actor_role,
            {"fabricPalette": phenotype_fabric_palette(args.reference)},
        )
        _coat_mat, _coat_mat_record = garment_material_from_declared(
            coat_mhclo,
            _coat_role_colour,
            "mat_makeclothes_library_lab_coat",
            mesh=coat,
        )
        coat.data.materials.append(_coat_mat)
        mhclo_coat = Mhclo()
        mhclo_coat.load(str(coat_mhclo))
        try:
            mhclo_coat.clothes = coat
        except Exception:
            pass
        coat_verts_before = len(coat.data.vertices)
        ClothesService.fit_clothes_to_human(coat, human, mhclo=mhclo_coat, set_parent=True)
        bpy.context.view_layer.update()
        # #504 — the coat and the scrub shirt both land at the raw MakeClothes fit
        # (~0.7 mm from the skin) because they declare the SAME z_depth (50 == 50),
        # so the shirt pokes through the coat in the render. Consuming z_depth
        # faithfully yields no offset between them, and delete_verts removes BODY
        # vertices, not the shirt. Introduce the separation the shipped data does not
        # express: push the OUTER layer out by CLOTH_STANDOFF_M along the body's
        # outward normal (the additive sibling of cloth_offset — a snap-to-standoff
        # would collapse the open coat's own flare). D1 — the proven normal field,
        # not authored geometry; topology is unchanged.
        _coat_v, _coat_f = _triangulate_numpy(coat)
        _coat_v_off = cloth_outward_offset(_coat_v, body_verts, body_faces, CLOTH_STANDOFF_M)
        for _ci, _cv in enumerate(coat.data.vertices):
            _cv.co = tuple(float(_c) for _c in _coat_v_off[_ci])
        bpy.context.view_layer.update()
        coat.data.name = f"makeclothes_library_lab_coat_mpfb_{subject_id}_mesh"
        # st-hemfin: same reusable hem-finish stage on the coat's open hem.
        coat_hem = finish_garment_hem(coat)
        print(f"HEM_FINISH coat {coat_hem}")
        coat_weights = transfer_weights_body_to_garment(human, coat, armature)
        print(
            f"COAT_FIT {coat.name} verts {coat_verts_before} -> {len(coat.data.vertices)} "
            f"tris {sum(max(len(p.vertices) - 2, 0) for p in coat.data.polygons)} "
            f"weights {coat_weights} material {_coat_mat_record['reason'] or 'consumed'}"
        )

    # #334: the head joint is the per-body bound below which a hide mask may stop —
    # the reference is the body's OWN skeleton (it cannot be moved by the garment
    # change being measured), not a stature fraction or a fitted constant. Read it
    # at rest; the ClinicalIdle action is created after the masks.
    head_joint_z = _joint_world_z(armature, "head")
    hide_info = body_hide_mask(
        body_verts,
        body_faces,
        garment_verts,
        garment_faces,
        float(gb["min"][2]),
        float(gb["max"][2]),
        hide_epsilon_m=HIDE_EPSILON_M,
        height_axis=2,
    )
    hide_mask = hide_info.pop("hideMask")
    if hide_info["hiddenFaceCount"] == 0:
        print(
            "BODY_HIDE WARNING: body_hide_mask found no poking body faces under the "
            "fitted garment — the #323 poke-through would not be fixed; report this"
        )
    # #295 — never discard a bare hand: scope the mask to the covered region.
    hide_mask, hand_faces_unhidden = scope_hide_mask_away_from_hands(human, hide_mask, armature)
    # #326 — clip the mask to the garment's footprint (SHARED over-reach fix; the
    # signed-clearance test admits body faces just outside the garment silhouette and
    # the discarded verts render as slivers — measured 23.7 mm below the hem here).
    hide_mask, footprint_clipped = clip_hide_mask_to_garment_footprint(
        hide_mask, human, gb
    )
    # #334 — never discard the head/face: a garment whose collar rides above the
    # body's own head joint puts the jaw under the mask. Clip the mask to the head
    # joint (no-op on bodies whose mask already stops below — the known-good ones).
    hide_mask, head_clipped = clip_hide_mask_below_joint(hide_mask, human, head_joint_z)
    # issue-341: #326's footprint clip tests ALL THREE AABB axes INCLUDING depth, so it
    # un-hides a genuine poke — a poke protrudes PAST the garment's front depth and its
    # vertices sit outside the garment's depth AABB. Measured on aisha's shipped bytes:
    # 443 pokes at breast/sternum/midriff/collar were un-hidden by the clip and render
    # as visible skin through the shirt. Re-hide any region face that genuinely pokes
    # the garment surface (min vertex clearance < 0) AND sits inside the garment's
    # LATERAL (x) + VERTICAL (z) footprint. The depth axis is deliberately excluded: a
    # face in front of the garment is by definition under its silhouette. The clip's
    # over-reach trimming (below the hem, above the collar, outside the x silhouette)
    # is preserved for non-poking faces.
    _poke_cl, _poke_fidx, _poke_fv, _poke_fn = _region_signed_clearance_samples(
        body_verts, body_faces, garment_verts, garment_faces,
        float(gb["min"][2]), float(gb["max"][2]),
        max_search_m=0.08, height_axis=2, lateral_axis=0,
    )
    _poke_per = _poke_cl.reshape(len(_poke_fidx), 3).min(axis=1)
    _poke_fcent = body_verts[body_faces[_poke_fidx]].mean(axis=1)
    _gx_lo = float(garment_verts[:, 0].min()) - 0.002
    _gx_hi = float(garment_verts[:, 0].max()) + 0.002
    _gz_lo = float(garment_verts[:, 2].min()) - 0.002
    _gz_hi = float(garment_verts[:, 2].max()) + 0.002
    _in_xz = (
        (_poke_fcent[:, 0] >= _gx_lo)
        & (_poke_fcent[:, 0] <= _gx_hi)
        & (_poke_fcent[:, 2] >= _gz_lo)
        & (_poke_fcent[:, 2] <= _gz_hi)
    )
    # #334 — VERTEX-based head-joint bound shared by every re-hide below: the clip
    # ran at the head joint and each re-hide (force, coincident, tilted, full-body)
    # runs AFTER it, so a re-hide must not re-add a face whose vertices reach above
    # the joint (a collar that rides above it must not put the jaw/neck back under
    # the mask — measured: nurse collar 0.921H vs joint 0.914H, the shipped mask
    # AABB is max-vertex).
    _below_joint = (
        body_verts[body_faces[_poke_fidx]].max(axis=1)[:, 2] <= head_joint_z
    )
    _rehide = (_poke_per < 0) & _in_xz & _below_joint
    _force_hidden = int(_rehide.sum())
    hide_mask[_poke_fidx[_rehide]] = True
    # issue-341 black-sliver refinement: a hidden face that NEITHER has the garment
    # between it and the front viewer NOR has the garment within the shipping
    # standoff BEHIND it along the viewer axis is NOT under the cloth — hiding it
    # discards the face and the viewer sees the dark body interior through the hole
    # (measured on aisha's round-1 bake: 952 hidden tris with no shirt in front,
    # clustered at the collar/neck, sleeve edges and hem; re-measured round-6d on
    # the shipped bytes: 49 + 86 hidden tris at the shoulder/arm silhouette edges
    # are the FRONT-MOST surface in their column with NOTHING rendering behind them
    # — the "dark slivers at both shoulders and along the elbow line" pixel grade).
    # The BEHIND test replaces the strict-poke exemption: a poke has the cloth
    # behind it along the viewer axis at ANY reach (hiding reveals the cloth), but
    # a silhouette-edge face has NO cloth behind — hiding it reveals the dark
    # interior. The reach is the gate's own MAX_RAY_T (0.5 m), the same as the
    # front test — NOT a standoff bound: the child's loose adult-authored t-shirt
    # hangs 2-5 cm off the body (measured 2026-08-12: round-6b first bake with a
    # 1.5 cm behind-bound left the child's skin pokes un-hidden and the occlusion
    # gate read tshirt occludedByOther 0.1379; the 0.5 m reach keeps them hidden
    # and the shirt renders). Un-hide exactly the no-cloth-anywhere faces; the
    # #326 over-reach class is now surface-truth rather than a 3D AABB guess. The
    # viewer ray runs toward the stage's front (-Y: Blender create_human faces -Y,
    # which the glTF export maps to +Z — the same +Z the occlusion gate shoots
    # from).
    from garment_coverage import _ray_tri_hits as _ray_tri_hits_341  # noqa: E402
    from garment_coverage import grade_front_camera_origin as _grade_front_camera_origin_341  # noqa: E402
    from garment_coverage import render_hole_columns as _render_hole_columns_341  # noqa: E402

    _VIEW_Y = np.array([0.0, -1.0, 0.0])
    _BLACK_BACK_Y = np.array([0.0, 1.0, 0.0])
    _garment_tris_341 = garment_verts[garment_faces]
    _hidden_idx = np.where(hide_mask)[0]
    _black_slivers = 0
    if len(_hidden_idx):
        _hcent = body_verts[body_faces[_hidden_idx]].mean(axis=1)
        _h_origins = _hcent + _VIEW_Y * 1e-4
        _h_dirs = np.tile(_VIEW_Y, (len(_h_origins), 1))
        _h_hits = _ray_tri_hits_341(_h_origins, _h_dirs, _garment_tris_341, 0.5)
        _covered = np.isfinite(_h_hits)
        _h_back_origins = _hcent + _BLACK_BACK_Y * 1e-4
        _h_back_dirs = np.tile(_BLACK_BACK_Y, (len(_h_origins), 1))
        _h_back_hits = _ray_tri_hits_341(
            _h_back_origins, _h_back_dirs, _garment_tris_341, 0.5
        )
        _cloth_behind = np.isfinite(_h_back_hits)
        _unhide = ~_covered & ~_cloth_behind
        _black_slivers = int(_unhide.sum())
        hide_mask[_hidden_idx[_unhide]] = False
    # issue-341 round 6 — the coincident-class re-hide. The force-hide above
    # restores only STRICT pokes (min vertex clearance < 0). body_hide_mask's OWN
    # threshold is HIDE_EPSILON_M (5 mm), which also covers the COINCIDENT class
    # (clearance in [0, 5 mm): the garment surface within 5 mm of the skin along
    # the body normal — sub-mm z-fight). Measured on aisha round-5c: 20 skin faces
    # at x +-0.04..0.08, y 1.09-1.20, z 0.151-0.159 carry clearance 0.07-1.28 mm
    # (all < HIDE_EPSILON_M, none < 0) — they were hidden by body_hide_mask, then
    # UN-hidden by #326's footprint clip (their depth pokes past the garment's
    # depth AABB) and left un-hidden by the black-sliver un-hide (not a strict
    # poke). They render as the "small skin patches at the midriff" pixel grade.
    # Re-hide exactly those, plus the TILTED-SURFACE sibling measured at the same
    # spot (aisha round-5c: 4 faces at x +-0.036..0.042, y 1.088-1.098 whose
    # normal clearance is 19 mm — the cloth is NOT within epsilon along the normal
    # — but whose skin still renders 3-6 mm IN FRONT of the cloth along the viewer
    # ray: the lower-belly surface curves away from the cloth). Both classes are
    # the same render truth: front-facing skin with the cloth within
    # CLOTH_STANDOFF_M BEHIND it along the viewer ray and no cloth in front —
    # hiding reveals the cloth, never the dark interior (the black-sliver un-hide
    # above stays for faces with nothing behind them; the natural bare ankle at
    # frac 0.05 measures 6-9 cm of cloth behind and is excluded by the same bound).
    _coinc = (_poke_per >= 0) & (_poke_per < HIDE_EPSILON_M)
    _rehide_coinc = np.zeros(len(_poke_per), dtype=bool)
    # #334 — the shared VERTEX-based head-joint bound (computed with the force-hide
    # above) applies to every re-hide.
    if _coinc.any():
        _BACK_Y = np.array([0.0, 1.0, 0.0])
        _cc = _poke_fcent[_coinc]
        _origins = _cc + _BACK_Y * 1e-4
        _dirs = np.tile(_BACK_Y, (len(_origins), 1))
        _hits_b = _ray_tri_hits_341(_origins, _dirs, _garment_tris_341, CLOTH_STANDOFF_M)
        _behind = np.isfinite(_hits_b)
        # Restrict to FRONT-FACING faces (normal toward the viewer, stage -Y): a
        # coincident face on the side/back of the body is not a visible patch — it
        # sits behind the body's own front surface and re-hiding it is pointless.
        # `_poke_fn` is per-vertex (3 samples per face); average to the face normal.
        _front_facing = _poke_fn.reshape(len(_poke_fidx), 3, 3).mean(axis=1)[:, 1] < 0.0
        _rehide_coinc[_coinc] = _behind
        _rehide_coinc = _rehide_coinc & _in_xz & _front_facing & _below_joint
    # the tilted-surface sibling: front-facing skin with NO cloth in front along
    # the viewer ray and the cloth within CLOTH_STANDOFF_M behind it.
    _rehide_tilted = np.zeros(len(_poke_per), dtype=bool)
    if True:
        _BACK_Y2 = np.array([0.0, 1.0, 0.0])
        _origins_f = _poke_fcent + _VIEW_Y * 1e-4
        _dirs_f = np.tile(_VIEW_Y, (len(_poke_fcent), 1))
        _hits_f = _ray_tri_hits_341(_origins_f, _dirs_f, _garment_tris_341, CLOTH_STANDOFF_M)
        _no_cloth_front = ~np.isfinite(_hits_f)
        _origins_b = _poke_fcent + _BACK_Y2 * 1e-4
        _dirs_b = np.tile(_BACK_Y2, (len(_poke_fcent), 1))
        _hits_b2 = _ray_tri_hits_341(_origins_b, _dirs_b, _garment_tris_341, CLOTH_STANDOFF_M)
        _cloth_behind = np.isfinite(_hits_b2)
        _front_facing2 = _poke_fn.reshape(len(_poke_fidx), 3, 3).mean(axis=1)[:, 1] < 0.0
        _rehide_tilted = _no_cloth_front & _cloth_behind & _front_facing2 & _in_xz
        # #334 — same VERTEX-based head-joint bound as the coincident re-hide.
        _rehide_tilted = _rehide_tilted & _below_joint
    _rehide_coinc = _rehide_coinc | _rehide_tilted
    _coinc_rehidden = int(_rehide_coinc.sum())
    hide_mask[_poke_fidx[_rehide_coinc]] = True
    print(f"COINCIDENT_REHIDE faces {_coinc_rehidden}")
    # issue-341 round 6 — the full-body viewer-poke scan. The region selection
    # above (and the hide mask's own region) is bounded by the shared per-slice
    # lateral footprint (_lateral_footprint), and that footprint has a
    # mesh-resolution artifact: measured on aisha, slice 6 of the t-shirt reads
    # 3.4 cm while the shirt's real extent at that height is 13.1 cm, so the 4
    # lower-belly faces at x +-0.036..0.042 were NEVER SAMPLED and could not be
    # re-hidden by any region-bounded step. Scan ALL body faces (not region-
    # restricted): front-facing, no cloth in front along the viewer ray, cloth
    # within CLOTH_STANDOFF_M behind along the viewer ray, inside the garment's
    # x/height silhouette. The standoff behind-bound is what keeps the natural
    # bare ankle (6-9 cm of cloth behind, measured) and the bare forearms out of
    # the mask — cloth within the shipping standoff BEHIND a front-facing face is
    # a z-fight poke by definition, and hiding reveals the cloth, never the dark
    # interior.
    _VIEWER_POKE_BACK = np.array([0.0, 1.0, 0.0])
    _bc_all = body_verts[body_faces].mean(axis=1)
    _pre_sel = (
        (_bc_all[:, 0] >= _gx_lo - CLOTH_STANDOFF_M)
        & (_bc_all[:, 0] <= _gx_hi + CLOTH_STANDOFF_M)
        & (_bc_all[:, 2] >= _gz_lo - CLOTH_STANDOFF_M)
        & (_bc_all[:, 2] <= _gz_hi + CLOTH_STANDOFF_M)
    )
    _pre_idx = np.where(_pre_sel)[0]
    _viewer_poke_rehidden = 0
    if len(_pre_idx):
        # #334 — the full-body scan must also respect the head joint (vertex-based,
        # same as the coincident re-hide): the collar can ride above it (measured:
        # nurse collar 0.921H vs joint 0.914H) and the neck above the joint must
        # never be discarded.
        _pre_sel = _pre_sel & (
            body_verts[body_faces].max(axis=1)[:, 2] <= head_joint_z
        )
        _pre_idx = np.where(_pre_sel)[0]
    if len(_pre_idx):
        _bp_tris = body_verts[body_faces[_pre_idx]]
        _bp_fn = np.cross(_bp_tris[:, 1] - _bp_tris[:, 0], _bp_tris[:, 2] - _bp_tris[:, 0])
        _bp_fn = _bp_fn / (np.linalg.norm(_bp_fn, axis=1, keepdims=True) + 1e-12)
        _front = _bp_fn[:, 1] < 0.0
        _f_idx = np.where(_front)[0]
        if len(_f_idx):
            _bc_f = _bc_all[_pre_idx][_f_idx]
            _o_f = _bc_f + _VIEW_Y * 1e-4
            _d_f = np.tile(_VIEW_Y, (len(_f_idx), 1))
            _h_f = _ray_tri_hits_341(_o_f, _d_f, _garment_tris_341, CLOTH_STANDOFF_M)
            _no_cloth_f = ~np.isfinite(_h_f)
            _o_b = _bc_f + _VIEWER_POKE_BACK * 1e-4
            _d_b = np.tile(_VIEWER_POKE_BACK, (len(_f_idx), 1))
            _h_b = _ray_tri_hits_341(_o_b, _d_b, _garment_tris_341, CLOTH_STANDOFF_M)
            _cloth_b = np.isfinite(_h_b)
            _poke_sel = _pre_idx[_f_idx[_no_cloth_f & _cloth_b]]
            if len(_poke_sel):
                _viewer_poke_rehidden = int(len(_poke_sel))
                hide_mask[_poke_sel] = True
    print(f"VIEWER_POKE_REHIDE faces {_viewer_poke_rehidden}")
    # issue-341: re-clip the force-hide on the SILHOUETTE axes (x lateral, z height)
    # only — the depth axis is deliberately excluded, because a poke in front of the
    # garment is under its silhouette by definition. The #326 footprint clip tests all
    # three axes, so it un-hides genuine pokes (they protrude past the garment's front
    # depth); this polygon-level clip mirrors it on the axes that define the silhouette
    # and keeps the hidden AABB inside the garment bounds + the contract's 2 mm slack.
    _tri_i = 0
    _reclip_polygons = 0
    for _poly in human.data.polygons:
        _n_tri = max(len(_poly.vertices) - 2, 1)
        if not hide_mask[_tri_i : _tri_i + _n_tri].any():
            _tri_i += _n_tri
            continue
        _inside = True
        for _vi in _poly.vertices:
            _c = human.data.vertices[_vi].co
            if _c.x < _gx_lo or _c.x > _gx_hi or _c.z < _gz_lo or _c.z > _gz_hi:
                _inside = False
                break
        if not _inside:
            hide_mask[_tri_i : _tri_i + _n_tri] = False
            _reclip_polygons += 1
        _tri_i += _n_tri
    # #334 — re-apply the head-joint clip after every re-hide/refinement step: the
    # black-sliver and re-hides run after the first clip and can leave the mask a
    # sub-mm above the joint (measured 2026-08-12: nurse mask 0.9143H vs joint
    # 0.9139H when the behind-bound kept a collar-region face hidden). Idempotent.
    hide_mask, head_clipped_final = clip_hide_mask_below_joint(hide_mask, human, head_joint_z)
    if head_clipped_final:
        print(f"HEAD_CLIP_FINAL polygons {head_clipped_final}")
    # issue-341 round 7 — the render-truth refinement, run LAST so no later
    # re-hide can undo it. A discarded (alpha-0) body polygon reads as the dark
    # capture background wherever the garment does NOT render in front of it: the
    # per-polygon mask boundary is jagged, so hidden polygons straddling a garment
    # edge (shoulders, sleeve hems, waistband, trouser hems, boot tops) and body
    # above a garment edge (the nurse's jaw/chin — the collar's BACK panel is
    # 13-19 cm behind it and is backface-culled, measured) all render as the
    # round-7 "black sawtooth at every garment/skin seam". The render truth:
    #   hole(sample) = no garment surface in front along the viewer ray AND no
    #   OUTER-facing garment surface behind it
    #   un_hide(polygon) = ANY area sample is a hole
    # The front test uses ANY garment surface (an inner-surface hit still means the
    # shell's outer surface renders in front of the face). The behind test casts
    # against the garment's OUTER-facing subset only (see _outer_facing_front_tris):
    # a back-facing surface cannot fill a discarded hole at render. The reach is the
    # occlusion gate's MAX_RAY_T (0.5 m) — the scene depth, not a fitted seam
    # constant — and the child's loose t-shirt (2-5 cm off the body) stays hidden
    # because its front panel is outer-facing and directly behind the pokes.
    _rt_front_tris = _outer_facing_front_tris(garment_verts, garment_faces)
    _rt_hidden_idx = np.where(hide_mask)[0]
    _rt_unhidden = 0
    _hb07_added = 0
    if len(_rt_hidden_idx):
        _rt_tris = body_verts[body_faces[_rt_hidden_idx]]
        _rt_samples = _area_sample_points(_rt_tris)  # (F,7,3)
        _rt_orig = (_rt_samples + _VIEW_Y * 1e-4).reshape(-1, 3)  # (F*7,3)
        _rt_dir = np.tile(_VIEW_Y, (len(_rt_orig), 1))
        _rt_hits = _ray_tri_hits_341(_rt_orig, _rt_dir, _garment_tris_341, 0.5)
        _rt_hits = _rt_hits.reshape(len(_rt_hidden_idx), 7)
        _rt_covered = np.isfinite(_rt_hits)
        _rt_b_orig = (_rt_samples + _BLACK_BACK_Y * 1e-4).reshape(-1, 3)
        _rt_b_dir = np.tile(_BLACK_BACK_Y, (len(_rt_orig), 1))
        _rt_b_hits = _ray_tri_hits_341(_rt_b_orig, _rt_b_dir, _rt_front_tris, 0.5)
        _rt_b_hits = _rt_b_hits.reshape(len(_rt_hidden_idx), 7)
        _rt_outer_behind = np.isfinite(_rt_b_hits)
        _rt_hole = ~_rt_covered & ~_rt_outer_behind
        # 2026-08-18 — a face whose CENTROID is itself a viewer-poke must not be unhidden.
        # Measured on the shipped parent (c3e6d093), two mirror-image waist-flank triangles at
        # world x=-0.1305/+0.1292, y=0.976: both are 3/7 holes, so any-of-7 unhid them, and both
        # then rendered visible SKIN in an isolated grade (166/211 skin pixels; the known-good
        # partner shows 0). Their centroids are NOT holes — front=miss with the shirt only
        # 0.731 / 0.073 mm behind. That is the opposite class from the round-7 black tooth this
        # pass exists for: there the centroid is UNDER cloth (front hit) so the z-buffer still
        # shows the shirt and unhiding only removes a seam tooth. Here unhiding shows the body.
        # Same any-of-7 rule, opposite product, so the discriminator is the centroid, not the
        # corners. CLOTH_STANDOFF_M (15 mm), not the 0.5 m hole reach: the jaw case sits
        # 13-19 cm behind and is not outer-front, so it still unhides.
        _rt_centroid_poke = (
            ~_rt_covered[:, 6]
            & np.isfinite(_rt_b_hits[:, 6])
            & (_rt_b_hits[:, 6] <= CLOTH_STANDOFF_M)
        )
        _rt_unhide = _rt_hole.any(axis=1) & ~_rt_centroid_poke
        _rt_skipped_poke = int((_rt_hole.any(axis=1) & _rt_centroid_poke).sum())
        # HB-07 — camera-ray hole shrink, run LAST inside round 7. Attempt 1 kept
        # axis-aligned (depth_axis=1) holes hidden; the attempt-2 probe measured
        # those parallel rays 4.8° off the isolated-grade camera at the collar,
        # so the behind-test hit the shirt back panel and the capture camera ray
        # hit only MASK faces (no garment, no visible skin). Shrink the mask:
        # un-hide any still-hidden face whose *camera* ray has no garment in
        # front and no garment behind (render_hole_columns + grade_front_camera_origin).
        # Faces under the shirt have garment in front along the camera ray and
        # stay hidden. Sawtooth faces with garment behind along the camera ray
        # stay on the any-of-7 path above.
        _aabb_pts = [body_verts, garment_verts]
        for _ob in bpy.data.objects:
            if _ob.type != "MESH" or _ob == human or not getattr(_ob.data, "vertices", None):
                continue
            try:
                _mw = np.array(_ob.matrix_world, dtype=float)
                _lv = np.array([tuple(v.co) + (1.0,) for v in _ob.data.vertices], dtype=float)
                if len(_lv):
                    _aabb_pts.append((_lv @ _mw.T)[:, :3])
            except Exception:
                continue
        _cam_origin = _grade_front_camera_origin_341(
            np.concatenate(_aabb_pts, axis=0),
            height_axis=2, depth_axis=1,
        )
        print(
            "HOLE_GUARD_CAMERA origin "
            f"{_cam_origin[0]:.4f} {_cam_origin[1]:.4f} {_cam_origin[2]:.4f}"
        )
        _hb07_hole = _render_hole_columns_341(
            body_verts, body_faces, _rt_hidden_idx,
            garment_verts, garment_faces,
            height_axis=2, depth_axis=1, max_t=0.5,
            camera_origin=_cam_origin,
        )
        _hb07_added = int((_hb07_hole & ~_rt_unhide).sum())
        _rt_unhide = _rt_unhide | _hb07_hole
        _rt_unhidden = int(_rt_unhide.sum())
        hide_mask[_rt_hidden_idx[_rt_unhide]] = False
    print(f"RENDER_TRUTH_UNHIDE upper faces {_rt_unhidden}")
    print(f"RENDER_TRUTH_UNHIDE_SKIP_POKE {_rt_skipped_poke if len(_rt_hidden_idx) else 0}")
    print(f"HOLE_GUARD_UNHIDE camera-hole faces {_hb07_added if len(_rt_hidden_idx) else 0}")
    # HB-07 attempt 3: un-hide hidden faces that are the first hit of a
    # capture-camera *pixel* ray (screen-space). Centroid rays miss the sleeve
    # hem holes; the attempt-3 probe classified those pixels as miss / prim4.
    # Attempt 5: capture-aligned 4096 centres (same predicate); re-run AFTER
    # RENDER_TRUTH_REHIDE because that pass re-painted 222 upper faces on the
    # attempt-4 bake after this mask was applied.
    from garment_coverage import screen_space_hidden_first_hits as _ss_hidden_first  # noqa: E402

    def _hb07_screenspace_unhide(
        tri_hidden: np.ndarray, *, resolution: int = 1024
    ) -> tuple[np.ndarray, int]:
        # Occluder is the garment only. Attempt-5 probe: the leftover sleeve
        # rays first-hit MASK faces; nearby 1024-grid samples first-hit
        # visible skin 1.5 mm closer, so treating skin as an occluder left
        # those faces hidden. Un-hiding a face that skin already covers is
        # a no-op at those pixels; the hole pixels fill with skin.
        _idx = np.where(tri_hidden)[0]
        if len(_idx) == 0:
            return tri_hidden, 0
        _hit = _ss_hidden_first(
            body_verts,
            body_faces,
            _idx,
            garment_verts,
            garment_faces,
            height_axis=2,
            depth_axis=1,
            resolution=resolution,
        )
        _out = np.array(tri_hidden, dtype=bool)
        _out[_idx[_hit]] = False
        return _out, int(_hit.sum())

    hide_mask, _ss_added = _hb07_screenspace_unhide(hide_mask, resolution=1024)
    print(f"HOLE_GUARD_SCREENSPACE_UNHIDE faces {_ss_added}", flush=True)
    # #364 — report the hide-mask boundary smoothness in the bake log, using the same
    # instrument the evidence contract uses (bottom 3% of the mask by height, ordered by
    # angle about the body axis, adjacent-height deltas, p95 in mm). The planted RED is
    # the mask ring p95 vs the garment hem's (measured 8.1 mm vs 1.4 mm on aisha). This
    # is diagnostic only: it does not change the mask, so the next slice can verify a
    # boundary fix from the bake log without a GLB round-trip. The measured blocker for
    # the fix itself (a finer per-face boundary needs more tessellation than the
    # 28,000-tri stripped-body bound allows) is recorded in the #364 report.
    def _mask_ring_p95():
        _idx = np.where(hide_mask)[0]
        if len(_idx) == 0:
            return None
        _verts = body_verts[body_faces[_idx]].reshape(-1, 3)
        _keys = np.round(_verts, 5)
        _, _uniq = np.unique(_keys, axis=0, return_index=True)
        _verts = _verts[_uniq]
        _zs = _verts[:, 2]
        _lo, _hi = float(_zs.min()), float(_zs.max())
        _band = _verts[_zs < _lo + (_hi - _lo) * 0.03]
        _ang = np.arctan2(_band[:, 1], _band[:, 0])
        _band = _band[np.argsort(_ang)]
        _dz = np.sort(np.abs(np.diff(_band[:, 2])) * 1000.0)
        return {
            "verts": int(len(_band)),
            "p95AdjMm": float(_dz[int(len(_dz) * 0.95)] if len(_dz) else 0.0),
        }
    print(f"MASK_RING_364 upper {json.dumps(_mask_ring_p95())}")
    hide_mask, _g_upper, _hoff_upper = _garment_delete_group(
        "finalize", slot="upper", faces=body_faces, hoff=hide_mask)
    applied = apply_body_hide_material_region(human, hide_mask, slot="upper")
    print(
        f"BODY_HIDE {hide_info} "
        f"handFacesUnhidden {hand_faces_unhidden} "
        f"footprintClippedFaces {footprint_clipped} "
        f"pokeRehidden {_force_hidden} "
        f"blackSliversUnhidden {_black_slivers} "
        f"reclipPolygons {_reclip_polygons} "
        f"appliedPolygonCount {applied['appliedPolygonCount']} "
        f"hiddenMaterialName {applied['hiddenMaterialName']} "
        f"bodyBlenderVerts {len(human.data.vertices)} "
        f"garmentBlenderVerts {len(garment.data.vertices)}"
    )

    # #326 — lower channel: hide the body under the cargo pants the same way, with the
    # same shared tools (D1 — no second hider). The mask is the same signed-clearance
    # predicate against the trousers' surface, scoped away from the hands and clipped to
    # the trousers' footprint.
    if pants is not None:
        pants_verts_np, pants_faces_np = _triangulate_numpy(pants)
        pb = world_bounds(pants)
        lower_hide_info = body_hide_mask(
            body_verts,
            body_faces,
            pants_verts_np,
            pants_faces_np,
            float(pb["min"][2]),
            float(pb["max"][2]),
            hide_epsilon_m=HIDE_EPSILON_M,
            height_axis=2,
        )
        lower_hide_mask = lower_hide_info.pop("hideMask")
        if lower_hide_info["hiddenFaceCount"] == 0:
            print(
                "LOWER_BODY_HIDE WARNING: body_hide_mask found no poking body faces under the "
                "fitted cargo pants — the #326 lower channel would not hide; report this"
            )
        lower_hide_mask, lower_hand_faces = scope_hide_mask_away_from_hands(
            human, lower_hide_mask, armature
        )
        lower_hide_mask, lower_footprint_clipped = clip_hide_mask_to_garment_footprint(
            lower_hide_mask, human, pb
        )
        # #334 — same head-joint bound on the lower mask (a no-op today; uniform rule).
        lower_hide_mask, lower_head_clipped = clip_hide_mask_below_joint(
            lower_hide_mask, human, head_joint_z
        )
        # issue-341 — the waistband sawtooth. Measured on the shipped bytes: the body
        # skin in the band between the shirt hem and the pants top is EXPOSED — neither
        # the upper nor the lower poke-mask covers it (diagnostic: 26/26 torso band
        # faces in neither mask; aisha band y [0.969, 0.987]). The poke-mask hides only
        # body faces that POKE the garment surface (signed clearance < 5 mm); the belly
        # faces at the shirt's hem edge sit ~9 mm INSIDE the cloth (clearance > 5 mm,
        # never hidden) while the shirt's hem ring and the pants' sparse waistband ring
        # both leave front-view gaps at the same (x, y) — so the belly renders as the
        # "ragged sawtooth band of skin between shirt hem and trouser top". The body in
        # this band is UNDER the pants (pantsTop 0.987 >= shirtHem 0.969 — the band is
        # the pants' own extent), so hiding ALL body faces in the band inside the pants'
        # x/z footprint is the correct region hide: derived from the two garments' own
        # measured extents, no fitted constant.
        _pants_x_lo = float(pants_verts_np[:, 0].min())
        _pants_x_hi = float(pants_verts_np[:, 0].max())
        _pants_d_lo = float(pants_verts_np[:, 1].min())
        _pants_d_hi = float(pants_verts_np[:, 1].max())
        _waist_band_lo = float(garment_verts[:, 2].min())   # the shirt's hem
        _waist_band_hi = float(pants_verts_np[:, 2].max())  # the pants' top
        if _waist_band_hi >= _waist_band_lo:
            _wb_cent = body_verts[body_faces].mean(axis=1)
            _wb_hide = (
                (_wb_cent[:, 2] >= _waist_band_lo)
                & (_wb_cent[:, 2] <= _waist_band_hi)
                & (_wb_cent[:, 0] >= _pants_x_lo)
                & (_wb_cent[:, 0] <= _pants_x_hi)
                & (_wb_cent[:, 1] >= _pants_d_lo)
                & (_wb_cent[:, 1] <= _pants_d_hi)
            )
            _waist_band_hidden = int(_wb_hide.sum())
            lower_hide_mask = lower_hide_mask | _wb_hide
            print(
                f"WAISTBAND_HIDE band [{_waist_band_lo:.4f},{_waist_band_hi:.4f}] "
                f"faces {_waist_band_hidden}"
            )
        else:
            print("WAISTBAND_HIDE WARNING: pants top below shirt hem — band empty; report this")
        # issue-341 round 6 — the black-sliver refinement for the LOWER mask. The
        # waistband band above hides ALL body faces in the band inside the pants'
        # footprint, including the waist SIDES (measured on aisha round-6e: 15 hidden
        # faces at x +-0.13..0.15, y 0.97-0.99 with NO cloth in front along the viewer
        # ray and nothing rendering behind — the same render-truth the upper mask's
        # black-sliver fixes, and the upper one cannot see them because they live in
        # the lower mask). Un-hide lower-mask faces with no cloth (pants) in front and
        # no cloth within the shipping standoff behind; the belly faces the round-5b
        # band was written for stay hidden (the pants render in front of them).
        _pants_tris_341 = pants_verts_np[pants_faces_np]
        # issue-341 round 7 — same render-truth refinement as the upper mask: the
        # behind test casts against the pants' OUTER-facing subset (see
        # _outer_facing_front_tris) and the front test is area-sampled, so a hidden
        # lower polygon is un-hidden when ANY area sample has no cloth in front and no
        # outer-facing cloth behind it.
        _pants_front_tris_341 = _outer_facing_front_tris(pants_verts_np, pants_faces_np)
        _lower_hidden_idx = np.where(lower_hide_mask)[0]
        _lower_black_slivers = 0
        if len(_lower_hidden_idx):
            _lhf = body_verts[body_faces[_lower_hidden_idx]]
            _l_samples = _area_sample_points(_lhf)  # (F,7,3)
            _l_orig = (_l_samples + _VIEW_Y * 1e-4).reshape(-1, 3)  # (F*7,3)
            _l_dir = np.tile(_VIEW_Y, (len(_l_orig), 1))
            _l_hits = _ray_tri_hits_341(_l_orig, _l_dir, _pants_tris_341, 0.5)
            _l_hits = _l_hits.reshape(len(_lower_hidden_idx), 7)
            _l_covered = np.isfinite(_l_hits)
            _l_b_orig = (_l_samples + _BLACK_BACK_Y * 1e-4).reshape(-1, 3)
            _l_b_dir = np.tile(_BLACK_BACK_Y, (len(_l_orig), 1))
            _l_b_hits = _ray_tri_hits_341(_l_b_orig, _l_b_dir, _pants_front_tris_341, 0.5)
            _l_b_hits = _l_b_hits.reshape(len(_lower_hidden_idx), 7)
            _l_outer_behind = np.isfinite(_l_b_hits)
            _l_hole = ~_l_covered & ~_l_outer_behind
            _l_unhide = _l_hole.any(axis=1)
            _lower_black_slivers = int(_l_unhide.sum())
            lower_hide_mask[_lower_hidden_idx[_l_unhide]] = False
            print(f"LOWER_BLACK_SLIVERS unhidden {_lower_black_slivers}")
        lower_hide_mask, _g_lower, _hoff_lower = _garment_delete_group(
            "finalize", slot="lower", faces=body_faces, hoff=lower_hide_mask)
        lower_applied = apply_body_hide_material_region(human, lower_hide_mask, slot="lower")
        print(
            f"LOWER_BODY_HIDE {lower_hide_info} "
            f"handFacesUnhidden {lower_hand_faces} "
            f"footprintClippedFaces {lower_footprint_clipped} "
            f"appliedPolygonCount {lower_applied['appliedPolygonCount']} "
            f"hiddenMaterialName {lower_applied['hiddenMaterialName']} "
            f"pantsBlenderVerts {len(pants.data.vertices)}"
        )
    else:
        lower_hide_mask = np.zeros(len(body_faces), dtype=bool)
        print("LOWER_BODY_HIDE skipped -- dress upper, no lower garment to hide under")

    # #333: fit a real MakeHuman shoe on the SAME helper-stripped basemesh via the SAME
    # proven ClothesService path (D1) — the footwear channel the MPFB rail lacks. The
    # library rail fits shoes with embed_library_footwear.py against a RECONSTRUCTED
    # base.obj reference because its GLB re-import reindexes vertices; here the fit runs
    # directly on the in-scene basemesh (intact 13,380-vert topology, Z-up) exactly like
    # the t-shirt and cargo pants fits above. The shoes are the cached CC0/CC-0
    # zero-helper-ref subset of makehuman-shoes01 (third-party-asset-licence-ledger.md):
    #   aisha (OB patient)       -> toigo_flats           (CC0, 28,808 verts)
    #   peds_nurse_kevin (nurse) -> culturalibre_male_boots (CC-0, 15,308 verts)
    #   peds_patient_child       -> toigo_mj_cloth_shoes  (CC0, 556 verts)
    # .mhclo body-vertex refs index the canonical 13,380-vert hm08 basemesh (the ledger
    # measured zero refs >= 13,380 for all three), so they fit the stripped topology like
    # the t-shirt and trousers. GROUNDING IS THRESHOLD-FREE: the fitted sole lands a few
    # mm BELOW the body's foot bottom (measured 8-13 mm on probes — real sole depth);
    # the shoe is then lifted by that landmark gap so sole == body bottom, exactly the
    # known-good library measurement (-0.00 cm) and embed_library_footwear's sole-anchor.
    shoe = import_obj(str(shoe_obj), f"makeclothes_library_footwear_{shoe_kind}", force_z=False)
    # Same axis bake as the t-shirt/pants (#321 handback): identity/Z-up before the fit
    # writes body-local coordinates into the mesh.
    apply_object_transforms(shoe)
    shoe.data.materials.clear()
    # Name matches the FOOTWEAR regex the evidence RED reads (footwear/shoe/boot/flat).
    # #360: consume the shoe's OWN declared .mhmat diffuse texture (all three staged kinds are
    # CC0/CC-0 per the licence ledger). patch_factor=False: the #180 contract pins footwear by
    # ASSET, not colour, and the #337/#338 ban on tinting via baseColorFactor when a texture is
    # bound applies — the declared texture IS the author's look.
    # #502/#553: toigo_flats' declared "Shoe.png" is a leopard-print atlas (orchestrator pixel
    # grade 2026-08-21). Not clinically plausible on clinicians (#502) OR on cast patients in
    # clinical stations (#553) — nothing in any case definition authors leopard shoes. Drop the
    # diffuse for EVERY toigo_flats wearer; keep the plain dark factor (gown-patient precedent).
    # kevin's culturalibre_male_boots / mj_cloth_shoes are different shoe_kind and stay textured.
    if shoe_kind == "toigo_flats" and not args.shoe_mhclo:
        _shoe_mat = make_material(
            f"mat_makeclothes_library_footwear_{shoe_kind}", (0.10, 0.09, 0.08)
        )
        _shoe_mat_record = {
            "name": f"mat_makeclothes_library_footwear_{shoe_kind}",
            "consumed": False,
            "reason": "#553: toigo_flats drops leopard Shoe.png for all wearers — plain bcf (gown precedent)",
        }
        print(f"GARMENT_MATERIAL_PLAIN {json.dumps(_shoe_mat_record)}")
    else:
        _shoe_mat, _shoe_mat_record = garment_material_from_declared(
            shoe_mhclo,
            (0.10, 0.09, 0.08),
            f"mat_makeclothes_library_footwear_{shoe_kind}",
            mesh=shoe,
            patch_factor=False,
            # #740: the shipped-garment evidence contract asserts every footwear material carries
            # its baseColorTexture; a skipped slot would ship the flat dark blob (the #683
            # regression — the shoe rendered as two flat dark shapes).
            require_texture=True,
        )
    shoe.data.materials.append(_shoe_mat)
    mhclo_shoe = Mhclo()
    mhclo_shoe.load(str(shoe_mhclo))
    try:
        mhclo_shoe.clothes = shoe
    except Exception:
        pass
    shoe_verts_before = len(shoe.data.vertices)
    ClothesService.fit_clothes_to_human(shoe, human, mhclo=mhclo_shoe, set_parent=True)
    bpy.context.view_layer.update()
    # The glTF mesh name is the MESH DATA name (the OBJ importer keeps its own); rename
    # both so the exported mesh carries the footwear channel name.
    _ref_tag = subject_id
    shoe.data.name = f"makeclothes_library_footwear_{shoe_kind}_mpfb_{_ref_tag}_mesh"
    shoe.name = f"makeclothes_library_footwear_{shoe_kind}_mpfb_{_ref_tag}"

    body_min_z = min(v.co.z for v in human.data.vertices)
    shoe_min_z = min(v.co.z for v in shoe.data.vertices)
    delta_z = body_min_z - shoe_min_z
    if abs(delta_z) > 1e-9:
        for v in shoe.data.vertices:
            v.co.z += delta_z
        bpy.context.view_layer.update()

    # issue-341 round 5c — the fitted shoe sits ~3 cm MEDIAL of the foot. Measured
    # on the shipped bytes: the body's left foot spans x [-0.270, -0.174] (9.6 cm)
    # while the fitted shoe spans x [-0.236, -0.138] (9.8 cm) — the SAME width, but
    # the shoe's x-centre (-0.187) is ~3.4 cm medial of the foot's (-0.222), so the
    # foot's lateral edge renders OUTSIDE the shoe ("toes protrude through both
    # shoe fronts; shoes are flat grey discs"). The ClothesService fit anchors the
    # shoe to the foot's own .mhclo refs (x -0.26..-0.17 on the base mesh), so the
    # fit itself is sound; the shipped shoe drifted medially — the same class of
    # corrective alignment the existing sole grounding (delta_z above) already
    # performs. Align each shoe half's x-centre to the BODY's own foot-band
    # x-centre: measured per-body, no fitted constant. Runs BEFORE the weight
    # transfer and the foot-hide so the shoe binds and hides at its final position.
    shoe_top_z = float(max(v.co.z for v in shoe.data.vertices))
    foot_band = [v for v in human.data.vertices if v.co.z < shoe_top_z]
    shoe_left = [v for v in shoe.data.vertices if v.co.x < 0]
    shoe_right = [v for v in shoe.data.vertices if v.co.x > 0]
    _shoe_lat_deltas: list[float] = []
    for _foot_vs, _shoe_vs, _side in (
        ([v for v in foot_band if v.co.x < -0.1], shoe_left, "L"),
        ([v for v in foot_band if v.co.x > 0.1], shoe_right, "R"),
    ):
        if not _foot_vs or not _shoe_vs:
            print(f"FOOTWEAR_LATERAL WARNING: empty {_side} foot or shoe band — skip side")
            continue
        _foot_cx = sum(v.co.x for v in _foot_vs) / len(_foot_vs)
        _shoe_cx = sum(v.co.x for v in _shoe_vs) / len(_shoe_vs)
        _delta_x = _foot_cx - _shoe_cx
        for v in _shoe_vs:
            v.co.x += _delta_x
        _shoe_lat_deltas.append(_delta_x)
        print(
            f"FOOTWEAR_LATERAL {_side} footCx {_foot_cx:.4f} shoeCx {_shoe_cx:.4f} "
            f"deltaX {_delta_x:.4f}"
        )
    if _shoe_lat_deltas:
        bpy.context.view_layer.update()
    shoe_verts_after = len(shoe.data.vertices)
    shoe_tris = sum(max(len(p.vertices) - 2, 0) for p in shoe.data.polygons)
    # Bind the shoe to the same armature so it is skinned and deforms with the foot
    # (the proven k-NN projection, not a rigid prop).
    shoe_weights = transfer_weights_body_to_garment(human, shoe, armature)
    print(
        f"FOOTWEAR_FIT {shoe.name} verts {shoe_verts_before} -> {shoe_verts_after} "
        f"tris {shoe_tris} soleDeltaZ {delta_z:.6f} weights {shoe_weights}"
    )

    # #338 — toes through boot soles: the fitted footwear leaves the foot body
    # visible where the shoe does not cover it. Measured on the shipped bytes by the
    # #338 occlusion gate: the foot-skin band (y<0.15) reports 0.78 (nurse) / 0.90
    # (aisha) / 1.00 (child) of its front samples EXPOSED — the toes render in front
    # of the boot's side uppers (nurse, y<0.03) or above the shoe's upper (child).
    # The proven body-hide mechanism (#323, body_param_stage.apply_body_hide_material_
    # region) hides body faces that POKE the garment surface (signed clearance <
    # HIDE_EPSILON_M against the BODY's outward normal — winding-proof). Run it
    # against the FOOTWEAR surface over the foot band (body bottom -> the same
    # ankle landmark the lower band uses), so poking toes are hidden and the shoe's
    # silhouette reads as the foot. Faces INSIDE the shoe (positive clearance) are
    # untouched. Deterministic, threshold-free, no geometry authored.
    #
    # issue-341: the band must STOP at the shoe's OWN top, not the ankle landmark.
    # Measured on aisha's shipped bytes: the foot hide (band to ankle_z=0.10) hides
    # 2,266 faces including the upper foot/ankle ABOVE the shoe (shoe top 0.056,
    # hidden primitives run to 0.111) — the discarded upper foot renders as a hollow
    # gap between the shoe and the leg ("shoes flattened to discs, toes through").
    # The shoe does not cover the upper foot; discarding it is a hole. The band is
    # the shoe's own vertical extent (its z-max in the stage frame), the natural
    # limit of what the footwear can hide.
    foot_lo_z = float(world_bounds(human)["min"][2])
    footwear_verts, footwear_faces = _triangulate_numpy(shoe)
    # #378: tuck the trouser cuff inside the boot shaft — the fitted trouser and
    # the fitted boot solve their radii independently, so in the 279.2 mm band
    # where they overlap the layer order flips around the leg (measured: 5 of 31
    # shared buckets with the trouser outside the boot). Pulls the cuff inside the
    # boot's OUTER surface along rays from the leg axis. Runs AFTER the shoe fit
    # (both meshes at their final positions) and BEFORE the render-truth re-hide,
    # so the lower-garment poke envelope below samples the geometry that ships.
    # The trouser hem's z is untouched (radial pull only), so #374's rim and
    # clause (2)'s cuff reach are preserved.
    if pants is not None:
        _tuck_378 = tuck_trousers_into_boots(pants, shoe, margin_m=0.007)
        pants_verts_np, pants_faces_np = _triangulate_numpy(pants)
        print(f"PANTS_TUCK totalMoved {_tuck_378['movedVerts']}")
    else:
        print("PANTS_TUCK skipped -- dress upper, no trousers to tuck")
    shoe_top_z = float(footwear_verts[:, 2].max())
    foot_hi_z = min(shoe_top_z, ankle_z)  # "bare feet begin below" — the #326 landmark
    foot_hide_info = body_hide_mask(
        body_verts,
        body_faces,
        footwear_verts,
        footwear_faces,
        foot_lo_z,
        foot_hi_z,
        hide_epsilon_m=HIDE_EPSILON_M,
        height_axis=2,
    )
    foot_hide_mask = foot_hide_info.pop("hideMask")
    if foot_hide_info["hiddenFaceCount"] == 0:
        print(
            "FOOT_HIDE WARNING: body_hide_mask found no poking body faces under the "
            "fitted footwear — the toes-through-soles class would not hide; report this"
        )
    # issue-341 round 7 — the foot mask had NO render-truth refinement: its
    # boundary at the shoe top is per-polygon jagged and discarded foot polygons
    # past the shoe's upper read as black holes against the capture background
    # (round-7 grade: the child's "shoes are dark specks and the feet read bare").
    # Same predicate as the upper/lower masks: un-hide a hidden foot polygon when
    # ANY area sample has no footwear surface in front along the viewer ray AND no
    # OUTER-facing footwear surface behind it. Toes genuinely under the shoe stay
    # hidden (the shoe's outer surface is in front or directly behind them).
    _foot_tris_341 = footwear_verts[footwear_faces]
    _foot_front_tris_341 = _outer_facing_front_tris(footwear_verts, footwear_faces)
    _foot_hidden_idx = np.where(foot_hide_mask)[0]
    _foot_black_slivers = 0
    if len(_foot_hidden_idx):
        _ff_tris = body_verts[body_faces[_foot_hidden_idx]]
        _fs_samples = _area_sample_points(_ff_tris)  # (F,7,3)
        _f_orig = (_fs_samples + _VIEW_Y * 1e-4).reshape(-1, 3)  # (F*7,3)
        _f_dir = np.tile(_VIEW_Y, (len(_f_orig), 1))
        _f_hits = _ray_tri_hits(_f_orig, _f_dir, _foot_tris_341, 0.5)
        _f_hits = _f_hits.reshape(len(_foot_hidden_idx), 7)
        _f_covered = np.isfinite(_f_hits)
        _f_b_orig = (_fs_samples + _BLACK_BACK_Y * 1e-4).reshape(-1, 3)
        _f_b_dir = np.tile(_BLACK_BACK_Y, (len(_f_orig), 1))
        _f_b_hits = _ray_tri_hits(_f_b_orig, _f_b_dir, _foot_front_tris_341, 0.5)
        _f_b_hits = _f_b_hits.reshape(len(_foot_hidden_idx), 7)
        _f_outer_behind = np.isfinite(_f_b_hits)
        _f_hole = ~_f_covered & ~_f_outer_behind
        _f_unhide = _f_hole.any(axis=1)
        _foot_black_slivers = int(_f_unhide.sum())
        foot_hide_mask[_foot_hidden_idx[_f_unhide]] = False
        print(f"FOOT_BLACK_SLIVERS unhidden {_foot_black_slivers}")
    foot_hide_mask, _g_shoe, _hoff_foot = _garment_delete_group(
        "finalize", slot="shoe", faces=body_faces, hoff=foot_hide_mask)
    foot_applied = apply_body_hide_material_region(human, foot_hide_mask, slot="foot")
    print(
        f"FOOT_HIDE {foot_hide_info} "
        f"appliedPolygonCount {foot_applied['appliedPolygonCount']} "
        f"hiddenMaterialName {foot_applied['hiddenMaterialName']}"
    )
    if _DG["mode"] != "off":
        _garment_delete_group("union", hoff={"upper": _hoff_upper, "lower": _hoff_lower, "shoe": _hoff_foot},
                              masks=(hide_mask, lower_hide_mask, foot_hide_mask))

    # issue-341 round 9 — RENDER_TRUTH_REHIDE: the counterpart to round 7's
    # monotone un-hide. Round 7's render-truth pass ONLY un-hides; a skin polygon
    # the garment covers (or pokes) but the mask missed stays visible forever, and
    # the measured round-9 orange/tan sawtooth at the shoulders, waistband and
    # hems is round 7's own trade in a new colour — the same boundary, now
    # rendering as SKIN where round 7 un-hid the discard. The re-hide follows the
    # garments' own rims per-polygon, bounded by the garments' own measured extents
    # and the factory's own standoff (no fitted seam constant):
    #   (1) seam-band restore — the round-6 waistband band between the shirt hem
    #       and the pants top (a region derived from the two garments' own measured
    #       extents, not a threshold), re-applied AFTER round 7's lower
    #       render-truth un-hide removed it. Round 6 hid exactly this band and the
    #       orchestrator graded it clean; round 7's un-hide (a single-garment hole
    #       test) undid it and the fringe returned.
    #   (2) poke envelope — a visible face whose nearest garment surface lies
    #       within the garment's OWN shipping envelope (CLOTH_STANDOFF_M) of the
    #       skin along the BODY's outward normal (signed clearance in
    #       [-CLOTH_STANDOFF_M, HIDE_EPSILON_M)) is a poke the garment covers from
    #       behind at render — hiding reveals the garment, never the interior. This
    #       is the round-7 first-action instrument (cast along the body's own
    #       normal, not a fixed viewer axis) applied to VISIBLE faces; the
    #       envelope bound is what keeps the child's loose t-shirt (2-5 cm off the
    #       body, measured) and the bare neck above the collar out of the mask.
    _already_hidden = hide_mask | lower_hide_mask | foot_hide_mask
    _rh_upper = np.zeros(len(body_faces), dtype=bool)
    _rh_lower = np.zeros(len(body_faces), dtype=bool)
    _rh_foot = np.zeros(len(body_faces), dtype=bool)
    _rh_bands = 0
    # (1) the round-6 waistband band, recomputed AFTER round 7's lower un-hide.
    if pants is not None:
        _pants_x_lo = float(pants_verts_np[:, 0].min())
        _pants_x_hi = float(pants_verts_np[:, 0].max())
        _pants_d_lo = float(pants_verts_np[:, 1].min())
        _pants_d_hi = float(pants_verts_np[:, 1].max())
        _waist_band_lo = float(garment_verts[:, 2].min())   # the shirt's hem
        _waist_band_hi = float(pants_verts_np[:, 2].max())  # the pants' top
        if _waist_band_hi >= _waist_band_lo:
            _wb_cent = body_verts[body_faces].mean(axis=1)
            _rh_band = (
                (_wb_cent[:, 2] >= _waist_band_lo)
                & (_wb_cent[:, 2] <= _waist_band_hi)
                & (_wb_cent[:, 0] >= _pants_x_lo)
                & (_wb_cent[:, 0] <= _pants_x_hi)
                & (_wb_cent[:, 1] >= _pants_d_lo)
                & (_wb_cent[:, 1] <= _pants_d_hi)
            )
            # only faces NOT already hidden by any slot (round 7 un-hid the band).
            _rh_band = _rh_band & ~_already_hidden
            _rh_bands = int(_rh_band.sum())
            _rh_lower = _rh_lower | _rh_band
            print(f"RENDER_TRUTH_REHIDE band [{_waist_band_lo:.4f},{_waist_band_hi:.4f}] faces {_rh_bands}")
        else:
            print("RENDER_TRUTH_REHIDE WARNING: pants top below shirt hem — band empty; report this")
    else:
        print("RENDER_TRUTH_REHIDE band skipped -- dress upper, no pants waistband")
    # (2) the poke envelope against each garment channel.
    _rh_pokes = 0
    _rh_channels = [
        ("upper", garment_verts, garment_faces),
        ("foot", footwear_verts, footwear_faces),
    ]
    if pants is not None:
        _rh_channels.insert(1, ("lower", pants_verts_np, pants_faces_np))
    for _gname, _gverts, _gfaces in _rh_channels:
        if len(_gverts) == 0 or len(_gfaces) == 0:
            continue
        _g_lo = float(_gverts[:, 2].min())
        _g_hi = float(_gverts[:, 2].max())
        _cl, _fidx, _fv, _fn = _region_signed_clearance_samples(
            body_verts, body_faces, _gverts, _gfaces, _g_lo, _g_hi,
            max_search_m=0.08, height_axis=2, lateral_axis=0,
        )
        if len(_fidx) == 0 or len(_cl) == 0:
            continue
        _per = _cl.reshape(len(_fidx), 3).min(axis=1)
        _poke = (_per >= -CLOTH_STANDOFF_M) & (_per < HIDE_EPSILON_M)
        if not _poke.any():
            continue
        _sel = _fidx[_poke]
        # face normal (3 vertex samples per face) and the stage front axis (-Y).
        _fn_face = _fn.reshape(len(_fidx), 3, 3).mean(axis=1)
        _front = _fn_face[_poke][:, 1] < 0.0
        # #334 — the shared VERTEX-based head-joint bound: never discard the
        # head/neck/jaw above the body's own head joint.
        _below = body_verts[body_faces[_sel]].max(axis=1)[:, 2] <= head_joint_z
        # round 9 — the re-hide must not push the mask beyond the garment's OWN
        # rim: a face whose vertices rise above the garment's max extent is not
        # under the cloth (the neck above the collar, the ankle above the shoe
        # top) and hiding it would discard a surface the garment does not cover.
        _under_rim = body_verts[body_faces[_sel]].max(axis=1)[:, 2] <= _g_hi
        _pick = _sel[_front & _below & _under_rim]
        _pick = _pick[~_already_hidden[_pick]]
        _pick = _pick[~_rh_upper[_pick] & ~_rh_lower[_pick] & ~_rh_foot[_pick]]
        if _gname == "upper":
            _rh_upper[_pick] = True
        elif _gname == "lower":
            _rh_lower[_pick] = True
        else:
            _rh_foot[_pick] = True
        _rh_pokes += int(len(_pick))
        print(f"RENDER_TRUTH_REHIDE poke {_gname} region {len(_fidx)} candidates {int(_poke.sum())} picked {int(len(_pick))}")
    # Apply the re-hide per slot (additive: a fresh hidden material, so previously
    # hidden faces keep their slot; re-hidden faces are discarded at render).
    def _reclip_rehide(mask, garment_verts):
        """Mirror the pipeline's two polygon-level clips on the re-hide masks:
        #334's `clip_hide_mask_below_joint` (a re-hide polygon whose LOCAL vertex
        rises above the body's own head joint is the neck/face — un-hide it) and
        #326's silhouette re-clip (a re-hide polygon whose LOCAL vertex pokes
        outside the covering garment's x/z AABB + the contract's 2 mm slack is
        not under the cloth — un-hide it). The round-7 masks ship inside these
        bounds; the re-hide must ship inside the same ones (measured on the nurse:
        the world-matrix pre-filter let a collar re-hide 5 mm above the exported
        head joint)."""
        mask = np.array(mask, dtype=bool)
        gx_lo = float(garment_verts[:, 0].min()) - 0.002
        gx_hi = float(garment_verts[:, 0].max()) + 0.002
        gz_lo = float(garment_verts[:, 2].min()) - 0.002
        gz_hi = float(garment_verts[:, 2].max()) + 0.002
        removed = 0
        tri_i = 0
        for poly in human.data.polygons:
            n_tri = max(len(poly.vertices) - 2, 1)
            if not mask[tri_i : tri_i + n_tri].any():
                tri_i += n_tri
                continue
            bad = False
            for vi in poly.vertices:
                c = human.data.vertices[vi].co
                if c.z > head_joint_z or c.x < gx_lo or c.x > gx_hi or c.z < gz_lo or c.z > gz_hi:
                    bad = True
                    break
            if bad:
                mask[tri_i : tri_i + n_tri] = False
                removed += 1
            tri_i += n_tri
        return mask, removed

    if _rh_upper.any():
        _rh_upper, _rh_clip_upper = _reclip_rehide(_rh_upper, garment_verts)
        _rh_upper, _rh_hand_upper = scope_hide_mask_away_from_hands(human, _rh_upper, armature)
        _rh_a = apply_body_hide_material_region(human, _rh_upper, slot="upper")
        print(
            f"RENDER_TRUTH_REHIDE applied upper faces {int(_rh_upper.sum())} "
            f"reclip {_rh_clip_upper} handFaces {_rh_hand_upper} polygons {_rh_a['appliedPolygonCount']}"
        )
    if _rh_lower.any() and pants is not None:
        _rh_lower, _rh_clip_lower = _reclip_rehide(_rh_lower, pants_verts_np)
        _rh_lower, _rh_hand_lower = scope_hide_mask_away_from_hands(human, _rh_lower, armature)
        _rh_a = apply_body_hide_material_region(human, _rh_lower, slot="lower")
        print(
            f"RENDER_TRUTH_REHIDE applied lower faces {int(_rh_lower.sum())} "
            f"reclip {_rh_clip_lower} handFaces {_rh_hand_lower} polygons {_rh_a['appliedPolygonCount']}"
        )
    if _rh_foot.any():
        _rh_foot, _rh_clip_foot = _reclip_rehide(_rh_foot, footwear_verts)
        _rh_foot, _rh_hand_foot = scope_hide_mask_away_from_hands(human, _rh_foot, armature)
        _rh_a = apply_body_hide_material_region(human, _rh_foot, slot="foot")
        print(
            f"RENDER_TRUTH_REHIDE applied foot faces {int(_rh_foot.sum())} "
            f"reclip {_rh_clip_foot} handFaces {_rh_hand_foot} polygons {_rh_a['appliedPolygonCount']}"
        )
    print(f"RENDER_TRUTH_REHIDE total band {_rh_bands} pokes {_rh_pokes}")

    # #350 — extend the hide mask to the orphaned skin quads (treatment (d) in the
    # planted no-orphan-skin-slivers contract, the probed ALL-PASS).
    #
    # MEASURED PRE-FIX 2026-08-12 (pre-fix.json, this slice): the exported skin
    # primitive ships 34-39 connected components per actor, of which 22-24 are
    # orphan islands of <=12 unique vertices each, clustered at the shirt hem /
    # sleeve band (0.60-0.85 H), the waistband (0.40-0.60 H) and the boot top
    # (<0.15 H). 19/22, 19/22, 18/24 of them are FULLY position-coincident with
    # the alpha-0 `openclinxr_hidden_*` primitive vertices — the hide mask's own
    # boundary. The Blender probe (blender_pre_export_probe.py) reports ONE
    # connected component pre-export with no SOLIDIFY anywhere in the stack
    # (only the stripped MASK "Hide helpers"), so the orphaning is NOT #121's
    # export re-split of SOLIDIFY rim geometry: it is a visible skin quad whose
    # four edge-neighbours are all hidden-material quads (the mask boundary is
    # per-polygon sawtooth, and the round-7/9 unhide/rehide toggles create
    # exactly these enclosed visible quads). At export the mesh splits by
    # material, so such a quad's vertices are referenced by nothing else in the
    # skin primitive and it becomes a lone 4-vertex island.
    #
    # Treatment (d) — extend the mask to the orphaned quads. They are skin a
    # garment already covers (the contract's named-ban analysis: "Removing the
    # orphan quads IS allowed — they are skin a garment already covers"), ~0.3%
    # of the skin's triangles, and hiding them is what the mask was for.
    #
    # FOLLOW-ON 2026-09-18 (orphan-throat): the throat (~1.46 m / 1.76 m
    # stature ~= 0.83 H) sits inside the 0.60-0.85 H hem band above, so a
    # skin island in the collar V opening became MASK in front of skin and
    # rendered the remaining lit T at x=0 y=1.45-1.46. Throat islands are
    # NOT hem orphans: skip any orphan-sized component whose centroid
    # Blender-Z is above 0.78 * stature (the neck band). Hem/waist/boot
    # orphans below that line are still hidden.
    def _extend_mask_to_orphaned_quads(max_unique_verts=12):
        pos_key = [
            (round(float(v.co.x), 5), round(float(v.co.y), 5), round(float(v.co.z), 5))
            for v in human.data.vertices
        ]
        skin_polys = [i for i, p in enumerate(human.data.polygons) if p.material_index == skin_idx]
        parent = list(range(len(human.data.polygons)))

        def _find(a):
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        def _union(a, b):
            ra, rb = _find(a), _find(b)
            if ra != rb:
                parent[ra] = rb

        pos_owner = {}
        for pi in skin_polys:
            for vi in human.data.polygons[pi].vertices:
                k = pos_key[vi]
                if k in pos_owner:
                    _union(pi, pos_owner[k])
                else:
                    pos_owner[k] = pi
        comp_pos = {}
        for pi in skin_polys:
            r = _find(pi)
            comp_pos.setdefault(r, set()).update(pos_key[vi] for vi in human.data.polygons[pi].vertices)
        stature_z = max(float(v.co.z) for v in human.data.vertices)
        neck_z = 0.78 * stature_z
        throat_roots = {
            r
            for r, keys in comp_pos.items()
            if len(keys) <= max_unique_verts
            and (sum(k[2] for k in keys) / max(len(keys), 1)) > neck_z
        }
        if throat_roots:
            throat_polys = sum(1 for pi in skin_polys if _find(pi) in throat_roots)
            print(f"ORPHAN_EXTEND_SKIP_THROAT n={throat_polys} components={len(throat_roots)} neck_z={neck_z:.3f}")
        orphan_polys = [
            pi for pi in skin_polys if len(comp_pos[_find(pi)]) <= max_unique_verts and _find(pi) not in throat_roots
        ]
        if not orphan_polys:
            print(f"ORPHAN_EXTEND none (skin polys {len(skin_polys)})")
            return {"hiddenPolygons": 0, "note": "no orphan components"}
        orphan_set = set(orphan_polys)
        tri_mask = []
        for pi, poly in enumerate(human.data.polygons):
            n_tri = max(len(poly.vertices) - 2, 1)
            tri_mask.extend([pi in orphan_set] * n_tri)
        result = apply_body_hide_material_region(human, np.array(tri_mask, dtype=bool), slot="orphan")
        print(
            f"ORPHAN_EXTEND {json.dumps(result)} orphanPolygons={len(orphan_polys)} "
            f"components={len(set(_find(pi) for pi in orphan_polys))}"
        )
        return result

    _orphan_hide = _extend_mask_to_orphaned_quads()

    # HB-07 attempt 5 — same screen-space first-hit un-hide, LAST, so
    # RENDER_TRUTH_REHIDE / ORPHAN_EXTEND cannot re-paint camera-hole faces.
    # Attempt-4 bake: SCREENSPACE_UNHIDE faces 1, then REHIDE applied 222 upper.
    _ss_now = np.zeros(len(body_faces), dtype=bool)
    _tri_i = 0
    for _poly in human.data.polygons:
        _n_tri = max(len(_poly.vertices) - 2, 1)
        _mi = int(_poly.material_index)
        _mat = human.data.materials[_mi] if _mi < len(human.data.materials) else None
        _nm = (_mat.name or "").lower() if _mat is not None else ""
        if "hidden_upper" in _nm:
            _ss_now[_tri_i : _tri_i + _n_tri] = True
        _tri_i += _n_tri
    _ss_was = _ss_now.copy()
    _ss_now, _ss_final_added = _hb07_screenspace_unhide(_ss_now, resolution=4096)
    _ss_restore = _ss_was & ~_ss_now
    _ss_final_polys = 0
    if _ss_restore.any():
        _tri_i = 0
        for _poly in human.data.polygons:
            _n_tri = max(len(_poly.vertices) - 2, 1)
            if _ss_restore[_tri_i : _tri_i + _n_tri].any():
                _poly.material_index = skin_idx
                _ss_final_polys += 1
            _tri_i += _n_tri
    print(
        f"HOLE_GUARD_SCREENSPACE_UNHIDE_FINAL faces {_ss_final_added} "
        f"polygons {_ss_final_polys}",
        flush=True,
    )
    _garment_delete_group("final", faces=body_faces)

    bpy.context.scene.frame_start = 1
    bpy.context.scene.frame_end = 90
    action = bpy.data.actions.new("ClinicalIdleConversation")
    armature.animation_data_create()
    armature.animation_data.action = action

    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.context.view_layer.objects.active = armature
    armature.select_set(True)
    bpy.ops.object.mode_set(mode="POSE")
    for frame, head_z, spine_x, arm_l_z, arm_r_z in [
        (1, 0.00, 0.00, 0.00, 0.00),
        (30, 0.05, 0.025, -0.10, 0.08),
        (60, -0.035, -0.015, 0.04, -0.06),
        (90, 0.00, 0.00, 0.00, 0.00),
    ]:
        bpy.context.scene.frame_set(frame)
        for bone_name, rotation in [
            ("head", (0.0, 0.0, head_z)),
            ("spine03", (spine_x, 0.0, 0.0)),
            ("upperarm01.L", (0.0, 0.0, arm_l_z)),
            ("upperarm01.R", (0.0, 0.0, arm_r_z)),
        ]:
            pose_bone = armature.pose.bones.get(bone_name)
            if pose_bone:
                pose_bone.rotation_mode = "XYZ"
                pose_bone.rotation_euler = rotation
                pose_bone.keyframe_insert(data_path="rotation_euler", frame=frame)
    bpy.ops.object.mode_set(mode="OBJECT")

    if human.data.shape_keys:
        human.data.shape_keys.animation_data_create()
        human.data.shape_keys.animation_data.action = bpy.data.actions.new("ClinicalExpressionMicroTransition")
        key_blocks = list(human.data.shape_keys.key_blocks)[1:3]
        for frame, value in [(1, 0.0), (30, 0.15), (60, 0.05), (90, 0.0)]:
            bpy.context.scene.frame_set(frame)
            for key in key_blocks:
                key.value = value
                key.keyframe_insert(data_path="value", frame=frame)

    output = pathlib.Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)

    # #343 — the skin material is the slice. The enhanced_skin node tree loaded
    # above is Blender-only; the glTF exporter emits it as flat [1,1,1,1] (measured).
    # Bake the SHIPPED shader's output to a baseColorTexture and wire it into a
    # glTF-exportable Principled material IN THE SAME material object (same name,
    # same slot index, so the mesh's material references and the evidence name
    # lookups stay valid). The bake runs LAST, after every polygon-material
    # reassignment (eye socket unpaint, hairline snap, hide mask), so the texture
    # covers the final skin region. The exported texture is saved next to the
    # output GLB for provenance.
    bpy.context.scene.frame_set(1)  # bake at rest pose — deterministic UV sampling
    # Apply the unapplied body SUBSURF now that every mhclo fit has bound to the
    # 13,380-vert strip. remove_helpers=False: cages already gone.
    # --no-body-subdiv restores the #388-era 26,756-class body (fitted teeth/tongue
    # unaffected: they fit at subdiv_levels=0 after this stage).
    from bl_ext.user_default.mpfb.services.exportservice import ExportService as _ExportServiceSubdiv  # noqa: E402

    if not args.no_body_subdiv:
        verts_before_subdiv = len(human.data.vertices)
        tris_before_subdiv = sum(max(len(p.vertices) - 2, 0) for p in human.data.polygons)
        _ExportServiceSubdiv.bake_modifiers_remove_helpers(
            human, bake_masks=False, bake_subdiv=True, remove_helpers=False, also_proxy=True
        )
        bpy.context.view_layer.update()
        print(
            "BODY_SUBDIV_APPLIED "
            + json.dumps(
                {
                    "vertsBefore": verts_before_subdiv,
                    "vertsAfter": len(human.data.vertices),
                    "trisBefore": tris_before_subdiv,
                    "trisAfter": sum(max(len(p.vertices) - 2, 0) for p in human.data.polygons),
                }
            )
        )
    else:
        print("BODY_SUBDIV_SKIPPED --no-body-subdiv")
    # Lid-conform (tsk_83147b9cfdf9ab03, any-subject tsk_56c4fed983304ea6):
    # seat the inner lid ring on the globe mesh +0.5 mm tear-film offset.
    # Runs HERE, on the FINAL subdivided body after the helper strip +
    # subdiv bake above: both stages rebuild Basis data (strip
    # reapply_all_details, subdiv copy-bake-apply-delta), so a pre-strip
    # Basis edit does not reach the export (measured: zero-vert diff on
    # the first bake). The eye resize is long final, so the globe the
    # rays hit is the exported one; nothing downstream re-derives lid
    # verts except the export split/smooth, which preserve positions.
    # Keyed by CASE id (lid_conform_case_for_subject), not output stem;
    # the ring source is the subject's own pre-conform base bake, meshes
    # resolved by role. Absent case (or --no-lid-conform, which
    # pre-conform base bakes pass) = no-op, so every other bake stays
    # byte-stable.
    import sys as _sys_lidconform

    _lidconform_dir = (
        REPO_ROOT / "tools/openclinxr/asset-pipeline/realism-head/lid-conform"
    )
    if str(_lidconform_dir) not in _sys_lidconform.path:
        _sys_lidconform.path.insert(0, str(_lidconform_dir))
    from lid_conform import (  # noqa: E402
        base_glb_for_case as _lidconform_base_for_case,
    )
    from lid_conform import case_config as _lidconform_case_config  # noqa: E402

    _lidconform_cfg = None
    if not getattr(args, "no_lid_conform", False):
        _lidconform_case = lid_conform_case_for_subject(subject_id)
        if _lidconform_case is not None:
            _lidconform_cfg = _lidconform_case_config(_lidconform_case)
    if _lidconform_cfg is not None:
        from lid_conform import conform_lids as _conform_lids  # noqa: E402

        _lidconform_record = _conform_lids(
            human, eyes_asset,
            offset_mm=float(_lidconform_cfg["offsetMm"]),
            weights=tuple(_lidconform_cfg["weights"]),
            target_width_mm=float(_lidconform_cfg.get(
                "targetWidthMm") or 0.0) or None,
            patch_k=int(_lidconform_cfg.get("patchK", 6)),
            patch_m=int(_lidconform_cfg.get("patchM", 8)),
            patch_d=int(_lidconform_cfg.get("patchD", 2)),
            seat_ceiling_mm=float(_lidconform_cfg.get(
                "seatCeilingMm", 1.5)),
            seat_floor_mm=float(_lidconform_cfg.get("seatFloorMm", 0.5)),
            lash_follow_mm=float(_lidconform_cfg.get(
                "lashFollowMm", 4.0)),
            ring_source_glb=_lidconform_base_for_case(_lidconform_case),
            case_id=_lidconform_case)
        print("LIDCONFORM_BAKED " + json.dumps(_lidconform_record))
    else:
        print("LIDCONFORM_SKIPPED "
              + json.dumps({"subject": subject_id,
                            "noLidConform": bool(getattr(
                                args, "no_lid_conform", False))}))
    # Sclera lid-shadow bake (opt-in): ray-cast occlusion of the seated lids
    # onto the eye globe in the eye texture's UV space, multiplied into the
    # sclera texels of a per-subject eye-diffuse copy. Runs AFTER lid-conform
    # has seated the lids, on the final eye geometry, before export.
    if getattr(args, "eye_sclera_lid_ao", False):
        _ao_out = output.parent / f"{output.stem}.sclera-lid-ao.png"
        _eye_out = output.parent / f"{output.stem}.sclera-lid-eye.png"
        _eye_sclera_lid_ao(
            eyes_asset, human,
            strength=float(args.eye_sclera_lid_ao_strength),
            feather=float(args.eye_sclera_lid_ao_feather),
            uniform_probe=bool(getattr(args, "eye_sclera_lid_ao_uniform", False)),
            ao_map_path=str(_ao_out), eye_png_path=str(_eye_out))
    bpy.context.view_layer.objects.active = human
    human.select_set(True)
    # Every subject: MPFB's subdiv bake swaps body mesh data via
    # data.copy(), which keeps a `.001` suffix on assignment. Re-claim the
    # exact body name after the swap so the export matches /_body$/.
    # The prefix re-derives with the same rule as the creation claim above
    # (reference path keys off --reference, default-macro path off
    # mesh_prefix_for_subject) — never a per-subject literal.
    if reference is not None:
        _post_subdiv_prefix = f"mpfb_{args.reference}"
    else:
        _post_subdiv_prefix = mesh_prefix_for_subject(subject_id, args.eye_colour_reference)
    claim_mesh_data_name(human, f"{_post_subdiv_prefix}_body")
    bpy.ops.object.shade_smooth()
    print("BODY_SHADE_SMOOTH True")
    if skin_material_name not in [m.name for m in human.data.materials]:
        raise RuntimeError(f"#343: skin material {skin_material_name} missing before bake")
    # Keeper UV sheet, when this subject has one. The albedo is the unwrapped
    # body map in the station directory, not the quad sheet's pore tile.
    # Subjects with no directory keep the procedural enhanced_skin bake.
    _skin_sheet_dir = REPO_ROOT / "tools/openclinxr/asset-pipeline/skin"
    if str(_skin_sheet_dir) not in sys.path:
        sys.path.insert(0, str(_skin_sheet_dir))
    from mpfb_skin_sheet import load_skin_sheet_images, skin_sheet_for_subject  # noqa: E402

    _sheet = skin_sheet_for_subject(subject_id)
    _sheet_rough = None
    _sheet_cavity = None
    if _sheet is not None:
        _loaded = load_skin_sheet_images(_sheet)
        baked_img = _loaded["albedo"]
        baked_normal_img = _loaded["normal"]
        _sheet_rough = _loaded["roughness"]
        _sheet_cavity = _loaded["cavity"]
        print(
            "SKIN_SHEET "
            + json.dumps({key: str(_sheet[key]) for key in ("subjectId", "albedo", "normal", "roughness", "cavity")})
        )
    else:
        bake_png = output.parent / f"{output.stem}.skin-baked.png"
        if _family_albedo is not None:
            # st-vitphys: tone-keyed family albedo REPLACES the shader bake
            # (skin-sheet branch precedent above sets baked_img directly). A
            # DIFFUSE COLOR bake would re-contaminate the provided albedo
            # with the enhanced_skin SpotColor/VeinColor/EyelidColor layers
            # (DIAG2), so the sha-verified family PNG is downsampled to the
            # bake size and wired straight through; the normal bake below is
            # unchanged (vitfacet recipe).
            # Blender-native load/scale/save: Blender's python has no PIL on
            # this install (measured F3a deep_warm bake: ModuleNotFoundError).
            _fam_img = bpy.data.images.load(str(_family_albedo[0]), check_existing=False)
            # F3b-2: on the supplied route the sRGB colour space is set BEFORE
            # scaling and saving, so the resize runs on declared sRGB values.
            # The legacy route keeps the post-save assignment below unchanged:
            # registered-cast bakes must keep their bytes (measured F3b: on
            # this Blender the load default is already sRGB and both orders
            # write identical PNG bytes for the deep family image).
            if _SUPPLIED_PHENOTYPE is not None:
                try:
                    _fam_img.colorspace_settings.name = "sRGB"
                except TypeError:
                    pass
            _fam_size = list(_fam_img.size)
            _bake_size = [1024, 1024]
            if _fam_size != _bake_size:
                _fam_img.scale(_bake_size[0], _bake_size[1])
            _fam_img.filepath_raw = str(bake_png)
            _fam_img.file_format = "PNG"
            _fam_img.save()
            baked_img = _fam_img
            if _SUPPLIED_PHENOTYPE is None:
                try:
                    baked_img.colorspace_settings.name = "sRGB"
                except TypeError:
                    pass
            print(
                "SKIN_FAMILY_ALBEDO_REPLACES_BAKE "
                + json.dumps(
                    {
                        "tone": _skin_tone,
                        "path": str(_family_albedo[0]),
                        "sha256": _family_albedo[1],
                        "familySize": _fam_size,
                        "bakeSize": _bake_size,
                        "bakePng": str(bake_png),
                        "bytes": bake_png.stat().st_size,
                    }
                )
            )
        else:
            baked_img = bake_skin_material_to_texture(human, skin_material_name, str(bake_png), resolution=1024)
        if args.reference == "ed_chest_pain_nurse_adult":
            _blender_dir = pathlib.Path(__file__).resolve().parent
            if str(_blender_dir) not in sys.path:
                sys.path.insert(0, str(_blender_dir))
            from inpaint_skin_atlas_throat import inpaint_throat_island  # noqa: E402

            _throat = inpaint_throat_island(str(bake_png))
            print("THROAT_INPAINT " + json.dumps(_throat))
            baked_img.reload()

        # #370 — bake the shipped enhanced_skin shader's perturbed normal (procedural
        # pores) to a tangent-space normal map. Runs BEFORE the node-tree rebuild below
        # so the enhanced_skin Bump -> Principled Normal wiring is still present; the
        # rebuild then re-wires the baked image as the glTF normalTexture.
        normal_png = output.parent / f"{output.stem}.skin-normal.png"
        baked_normal_img = bake_skin_normal_to_texture(
            human, skin_material_name, str(normal_png), resolution=1024,
            stem=pathlib.Path(args.output).stem,
        )

    # #359 — the texture-mask hairline route (#341 rounds 10-16) is REMOVED. The #358 head-framed
    # comparison graded it as damage (roughly half the scalp bare skin, a hard pixel-stair-stepped
    # vertical edge, an isolated black rectangle on the right forehead) against the Anny scalp
    # material region, which read unambiguously as hair; the region wins and is the mechanism to
    # ship. The route also CONFLICTED with the region's face-clear rule: its composite painted hair
    # texels in the front face band beyond the per-polygon region (the "runs onto the cheek" leak),
    # while the per-polygon region keeps that band skin. The scalp region therefore stays a material
    # assignment on the body mesh (painted by the proven Anny function above, refined by the
    # eye-socket/forehead unpaints and the round-8 ring snap) and EXPORTS as a second primitive on
    # the body — no separate hair mesh, no texture boundary. The skin bake above keeps the
    # scalp-cover swap so the texture has no black holes under the region.
    print(f"SCALP_REGION_EXPORT {scalp_hair_region}")

    # Rebuild the SAME material object's node tree as a glTF-exportable Principled
    # material carrying the baked texture as baseColorTexture (the eye path's
    # proven binding). Node deletion + relink keeps the material name and slot.
    skin_idx = next(
        (i for i, m in enumerate(human.data.materials) if skin_material_name in (m.name or "")),
        0,
    )
    export_skin = human.data.materials[skin_idx]
    for node in list(export_skin.node_tree.nodes):
        export_skin.node_tree.nodes.remove(node)
    export_skin.blend_method = "OPAQUE"
    bsdf = export_skin.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.78
    tex_node = export_skin.node_tree.nodes.new("ShaderNodeTexImage")
    tex_node.image = baked_img
    out_node = export_skin.node_tree.nodes.new("ShaderNodeOutputMaterial")
    export_skin.node_tree.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
    # #370 — wire the baked normal map through a Normal Map node so the glTF
    # exporter emits material.normalTexture (measured: TexImage.Color ->
    # NormalMap.Color, NormalMap.Normal -> Principled.Normal survives export).
    normal_tex_node = export_skin.node_tree.nodes.new("ShaderNodeTexImage")
    normal_tex_node.image = baked_normal_img
    normal_map_node = export_skin.node_tree.nodes.new("ShaderNodeNormalMap")
    export_skin.node_tree.links.new(normal_tex_node.outputs["Color"], normal_map_node.inputs["Color"])
    export_skin.node_tree.links.new(normal_map_node.outputs["Normal"], bsdf.inputs["Normal"])
    export_skin.node_tree.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])
    if _sheet_rough is not None:
        from mpfb_skin_sheet import wire_skin_sheet_channels  # noqa: E402

        _sheet_wired = wire_skin_sheet_channels(export_skin, _sheet_rough, _sheet_cavity)
        print("SKIN_SHEET_WIRED " + json.dumps(_sheet_wired))
    export_skin.diffuse_color = (0.68, 0.53, 0.44, 1.0)
    print(
        f"SKIN_MATERIAL_EXPORTABLE {export_skin.name} "
        f"texture={baked_img.name} normal={baked_normal_img.name}"
    )

    # #370: the normal map is wired above; tangents are deliberately NOT exported
    # (the exporter defaults export_tangents=False in Blender 5.1). three.js renders
    # a tangent-space normal map without a TANGENT attribute via its derivative-based
    # getTangentFrame fallback, and omitting tangents keeps the exported body geometry
    # byte-identical to the pre-normal-map bytes (no UV/tangent seam vertex splits).
    bpy.ops.export_scene.gltf(filepath=str(output), export_format="GLB", export_animations=True)
    print(f"EXPORTED {output}")

    # #360: write the #180 role colours as baseColorFactor beside the exported garment
    # textures (the glTF exporter dropped them; see GARMENT_FACTOR_PATCH). Runs before the
    # census so the measurements below read the FINAL bytes.
    if GARMENT_FACTOR_PATCH:
        patch_glb_base_color_factors(str(output), GARMENT_FACTOR_PATCH)

    # st-weld: connect each MakeClothes garment's per-face index islands by position
    # BEFORE the #371 smoothing below. MPFB-rail garments export as one index island per
    # face (measured: the scrub shirt is 4692 raw components, welded by position exactly
    # 1), so the shoulder-span counterweights (hem-boundary cl.3, open-front-underlayer
    # cl.3) fail them by construction. The weld clusters incident faces by dihedral
    # (single linkage under 90 deg) and carries one normal per cloth side, so creases at
    # or above the flat-shade contract's 60-deg floor stay split and the sharp-split
    # count is unchanged. Order-independent with #371 by construction (same weld keys,
    # same face-normal math; verified identical on the nurse bytes post-hoc vs in-place).
    apply_garment_topology_weld(str(output), angle_deg=90.0)

    # #371: every MakeClothes garment shipped flat-shaded (100% split coplanar joins) while the
    # body shipped smooth, because the bake had no smoothing call at all. The Anny rail's
    # auto-smooth-at-60-deg knob is applied post-export to the garment NORMAL accessors
    # (apply_garment_auto_smooth_normals) — measured on Blender 5.1.1, no in-Blender API lands
    # on the bytes the exporter writes, so the smoothing runs where the contract measures.
    apply_garment_auto_smooth_normals(str(output), angle_deg=60.0)

    # Body pass: the subdiv + in-Blender shade_smooth() leave the exported GLB bytes
    # unchanged (exporter reads mesh.corner_normals; measured 2026-09-18), and the garment
    # pass above skips every non-makeclothes primitive, so the mpfb_skin_ body/face/neck
    # gets the same post-export 60-deg weld here. Only NORMAL accessor data changes.
    apply_body_auto_smooth_normals(str(output), angle_deg=60.0)

    # #372: assert the FINAL bytes still carry every authored garment texture this bake consumed
    # (the #371 rebake dropped the t-shirt texture silently and only a pixel grade caught it).
    # Runs after both smoothing passes, which copy the JSON chunk verbatim and only rewrite NORMAL
    # accessor data, so this checks exactly the bytes that ship.
    verify_garment_textures_in_glb(str(output))

    # #739 — retreat the fitted teeth after the GLB exists (probe then apply).
    run_teeth_rest_clearance(output)

    # Eyeshell: publish the shell/tearline materials as constant-output
    # KHR_materials_unlit (plus alphaMode BLEND on the shell). Runs AFTER the
    # teeth station, whose GLB rewrite drops unknown extensions (measured:
    # a pre-#739 patch loses the extension while standard fields survive), and
    # before the census so the measurements below read the FINAL bytes.
    if EYESHELL_UNLIT_BLEND:
        patch_glb_eye_occlusion(str(output), EYESHELL_UNLIT_BLEND)

    # Shell-rebind (tsk_fc93bdfcb41dad07): GLB-space lid bind for the
    # shell/tearline (lash A3 method — nearest same-side moving body vert).
    # Runs after the unlit patch on the final bytes; refuses loudly on a
    # vacuous transfer. Runs BEFORE the cornea split below: the split touches
    # only the eye mesh (name/UV classified), so the shell and its freshly
    # transferred targets survive it untouched.
    if getattr(args, "eye_occlusion_shell", False) or getattr(args, "eye_tearline", False):
        _eyshell_transfer_lid_keys(str(output))

    # Eyemesh: split the unsplit high-poly eye POST-EXPORT (GLB-space UV-box
    # classification the spike proved; the 5.1 exporter may drop alphaMode on
    # the node-tree material, so the split authors the cornea material itself).
    if EYEMESH_CORNEA_CTX.get("eye_mesh"):
        globe_name, shell_names = _eyemesh_split_cornea_glb(
            str(output), EYEMESH_CORNEA_CTX["subject_id"])

    # st-vitskin: declare the skin-shade extension from the shipped RG map.
    # Runs after every GLB rewrite above (teeth retreat, eyeshell unlit,
    # shell rebind, cornea split) so no later stage drops the extension;
    # the seated-rest bind below writes a separate candidate file, never
    # this actor. The tracked actor table is the producer allowlist; S0 proved
    # its rows share Aisha's MakeHuman UV identity for the SKIN_*_UV constants.
    if args.reference in _skin_shade_actor_table():
        patch_glb_skin_shade(str(output), args.reference)

    # #328 census: report the final exported body the same way the planted contract
    # measures it (largest non-garment/non-hidden primitive), plus the macro dict and
    # its measured source, so the orchestrator can grade the result without re-deriving.
    final_measure = measure_glb_body(str(output))
    # aisha-anny-w2 (e): height target/achieved/residual for the bake report.
    _hs = dict(_HEIGHT_SOLVE_RECORD) if isinstance(_HEIGHT_SOLVE_RECORD, dict) else {}
    if not _hs and reference is not None:
        _hs = {
            "target": reference["statureMeters"],
            "achieved": final_measure["statureMeters"],
            "residual": abs(final_measure["statureMeters"] - reference["statureMeters"]),
            "fallback": False,
        }
    census = {
        "reference": args.reference,
        "macro": macro,
        "macroSource": (
            f"apps/ui-xr/public/generated-humanoids/{args.reference}.anny_base.obj "
            "(measured stature + head-height fraction; height solved by bake-measure-interpolate)"
            if args.reference
            else "default_macro_info_dict (HumanService None path — pre-#328 Aisha bake unchanged)"
        ),
        "raceSource": _LAST_RACE_SOURCE,
        "pregnancy": (
            {
                "weight": _pregnancy_from_ref_weight,
                "sourceManifest": _pregnancy_from_ref_source,
                "stockTarget": "data/targets/stomach/stomach-pregnant-incr.target.gz",
                "mode": (
                    "pregnancy-from-reference-control"
                    if getattr(args, "pregnancy_control", False)
                    else (
                        "pregnancy-from-reference-override"
                        if _pregnancy_weight_override_record is not None
                        else "pregnancy-from-reference"
                    )
                ),
                **(
                    {"override": dict(_pregnancy_weight_override_record)}
                    if _pregnancy_weight_override_record is not None
                    else {}
                ),
            }
            if getattr(args, "pregnancy_from_reference", False)
            else (
                {"weeks": float(getattr(args, "pregnancy_weeks", 0)), "mode": "pregnancy-weeks"}
                if getattr(args, "pregnancy_weeks", 0)
                else {"mode": "none"}
            )
        ),
        "heightSolve": _hs,
        # CH2b: present only when the supplied-child volume weight solve ran.
        **({"weightSolveMpfb": dict(_WEIGHT_SOLVE_RECORD)} if _WEIGHT_SOLVE_RECORD else {}),
        "statureMeters": round(final_measure["statureMeters"], 4),
        "chestSpanMeters": round(final_measure["chestSpanMeters"], 4),
        "waistSpanMeters": round(final_measure["waistSpanMeters"], 4),
        "chestWaistRatio": round(
            final_measure["chestSpanMeters"] / final_measure["waistSpanMeters"], 4
        ),
        "lowerGarment": {
            "lib": locals().get("_lower_lib_name"),
            "mhclo": str(locals().get("pants_mhclo")) if locals().get("pants_mhclo") is not None else None,
            "licence": locals().get("_lower_lic_raw"),
        },
        # #333: the footwear channel — kind, exported substance and the grounding delta
        # (sole == body bottom after the threshold-free landmark lift).
        "footwear": {
            "kind": shoe_kind,
            "mesh": shoe.name,
            "verts": shoe_verts_after,
            "tris": shoe_tris,
            "weights": shoe_weights.get("ok"),
            "soleDeltaZ": round(delta_z, 6),
            "bodyMinZ": round(body_min_z, 6),
            "shoeMinZ": round(body_min_z, 6),
        },
        # #381: the fitted-hair channel (aisha only; None = recorded skip for kevin/child).
        # The painted scalp region stays UNDER the fitted mesh — deleting it would trade a
        # stair-step hairline for a bald patch.
        "hair": _hair_fitted,
        "outOfScopeWrongness": (
            "garment/hide-mask/poke-through were not re-graded for the new bodies; "
            "the toigo t-shirt was authored for an adult and is expected to fit the child "
            "loosely. Exact MADR 0051 §5 landmark match (shoulder/girths/limbs) is NOT "
            "claimed — follow-on."
        ),
    }
    # aisha-anny-w5 T1: record the Anny->MPFB mapping and every transferred
    # value in the bake report. Set only under --pregnancy-from-reference, so
    # every other actor's census line is unchanged.
    if _phenotype_transfer_record is not None:
        census["phenotypeTransfer"] = _phenotype_transfer_record
        # aisha-anny-w7 T2: MPFB cup-isolated breast-volume solve. P uses the w7
        # c* (identity holds today); control stays at c0. Achieved/regional/
        # underbust are the w7 solve outputs (belly 1.0, firmness 0.55);
        # non-reference actors never reach this branch.
        census["breastSolveMpfb"] = {
            "source": MPFB_BREAST_CITATION,
            "target": MPFB_BREAST_TARGET,
            "c0": _phenotype_transfer_record.get("cupsizeC0", MPFB_BREAST_C0),
            "annyCupsize": _phenotype_transfer_record.get("cupsizeSolved"),
            "mpfbCupsize": _phenotype_transfer_record.get("cupsizeMpfb"),
            "achievedRatio": MPFB_BREAST_ACHIEVED,
            "residualVsSolve": round(MPFB_BREAST_TARGET - MPFB_BREAST_ACHIEVED, 6),
            "regionalRatio": MPFB_BREAST_REGIONAL,
            "underbustChangePct": MPFB_BREAST_UB_CHANGE_PCT,
            "solvedByBisect": False,
            "control": bool(_phenotype_transfer_record.get("control")),
            "solveScript": "tools/openclinxr/evidence/blender/mpfb_breast_cup_isolation.py",
            "note": "R(anny)=1.1797 inside 1.187+-0.01, identity holds; firmness untouched",
        }
    print(f"BODY_CENSUS {json.dumps(census)}")

    # #0 — the seated actor's shipped runtime candidate is the actor GLB + the CC0 seated
    # clip. Run the bind LAST so every rebake of this actor replays the clip into the
    # candidate and its asset-adjacent report; without this, an unrelated rebake re-derives
    # the candidate from the CMU walk and silently drops the seated rest again.
    replay_seated_rest_bind(
        pathlib.Path(args.output),
        skin_recipe_id=args.skin_recipe_id,
        skin_job_root=args.skin_job_root,
        skin_attempt_dir=args.skin_attempt_dir,
        motion_bind_out_dir=args.motion_bind_out_dir,
    )

if __name__ == "__main__":
    main()
