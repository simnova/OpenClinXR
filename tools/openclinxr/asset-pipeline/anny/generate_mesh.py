#!/usr/bin/env python3
"""
Anny mesh generation (Python/PyTorch script, target <5 seconds).

This is the local, OSS-first entrypoint for role_specific_humanoid_glb base body generation.

Usage (example for peds_asthma_parent_anxiety case):
  python generate_mesh.py \
    --params '{"age": 8, "body_profile": "pediatric_school_age", "pose": "standing_neutral", "phenotype": {"skin_tone": "warm_light_child", "hair_color": "light_brown", "eye_color": "hazel", "gender_presentation": "child", "height_cm": 125, "build": "slender_asthma"}}' \
    --output .openclinxr/asset-production/peds-asthma/generated/anny-peds-asthma-patient.obj \
    --manifest .openclinxr/asset-production/peds-asthma/generated/anny-peds-asthma-patient-manifest.json \
    # Final GLB is produced by automate_blender.py.

In a real deployment the "forward pass" section loads the Anny (or Anny-compatible) PyTorch model
from the official tutorials/notebooks, runs inference on the normalized parameter vector, and
exports a production-quality mesh with clean UVs ready for StableGen / ComfyUI baking.

The script is deliberately dependency-light for the stub so it runs in CI and on M1 Max without
heavy GPU requirements for the mesh stage itself (texturing is the heavier stage, offloaded to
ComfyUI server or Blender addon).

This advances the blueprint-driven asset factory: case spec (actor description + clinical
phenotype hints) -> explicit params -> generated base mesh + provenance manifest.
"""

import argparse
import hashlib
import json
import math
import os
import contextlib
import io
from typing import Any, Dict, List, Optional, Sequence, Tuple

# issue-294 sufficiency gate: a phenotype that is merely PRESENT is not enough — at
# least one field that actually drives body geometry must be authored. Cosmetic and
# affect fields (flush, hair_color, eye_color, skin_tone, anxious, brow_tension,
# age_wrinkle, clothing_*, garmentLayers, ...) do not make a body distinguishable and
# must not satisfy the gate alone. The set is the fields build_source_body /
# normalized_anny_phenotype / automate_blender read to vary geometry; see #294 NOT
# TESTED: whether these six are the RIGHT set is a generator question, not a clinical
# claim.
PHENOTYPE_BODY_SHAPE_FIELDS = (
    "age",
    "height_cm",
    "build",
    "bmi",
    "body_profile",
    "gender_presentation",
)


def phenotype_is_sufficient(phenotype: Any) -> bool:
    """True when the authored phenotype carries at least one body-geometry-driving field.

    Presence is the criterion: an author who wrote `phenotype: {flush: 0.1}` has not
    described a body and must be refused, while an author who wrote `age: 8` has.
    Cosmetic/affect fields must not satisfy this on their own. Shared by
    generate_mesh.py and orchestrate_character.py (one predicate, not two).
    """
    if not isinstance(phenotype, dict):
        return False
    return any(field in phenotype for field in PHENOTYPE_BODY_SHAPE_FIELDS)


def parse_params(params_arg: str) -> Dict[str, Any]:
    try:
        return json.loads(params_arg)
    except Exception:
        # allow @file.json
        if params_arg.startswith("@"):
            with open(params_arg[1:], "r") as f:
                return json.load(f)
        raise


def role_material_hints(params: Dict[str, Any], phenotype: Dict[str, Any]) -> Dict[str, Any]:
    role = str(params.get("actor_role") or params.get("actorRole") or "").lower()
    cue = phenotype.get("role_visual_cue") or ("clinical_nurse" if role == "nurse" else "anxious_parent_guardian" if role == "parent" else "pediatric_patient")
    clothing_style = phenotype.get("clothing_style", f"{cue}_local_fixture_clothing")
    clothing_color = phenotype.get("clothing_color", "role_distinction_neutral")
    return {
        "wardrobeRole": phenotype.get("wardrobeRole", cue),
        "garmentLayers": phenotype.get("garmentLayers", [clothing_style]),
        "fabricPalette": phenotype.get("fabricPalette", clothing_color),
        "materialFinish": phenotype.get("materialFinish", "matte_local_fixture_cloth"),
        "accessoryMarkers": phenotype.get("accessoryMarkers", []),
        "fitProfile": phenotype.get("fitProfile", "case_actor_basic_fit"),
        "clothing_style": clothing_style,
        "clothing_color": clothing_color,
        "role_visual_cue": cue,
        "claim_scope": "procedural_role_distinction_marker_not_production_costume",
    }


def build_simple_uv_body(params: Dict[str, Any]) -> Dict[str, Any]:
    """
    Deterministic stub "forward pass".

    Produces a low-poly but UV-mapped humanoid (head + torso + limbs) whose proportions
    are driven by the input scalars. Real Anny would replace this with the actual
    parametric decoder + UV unwrap from the model.
    """
    age = float(params.get("age", 30))
    profile = params.get("body_profile", "adult_standard")
    phenotype = params.get("phenotype", {})
    role_hints = role_material_hints(params, phenotype)
    seed_material = json.dumps({
        "seed": params.get("seed", 0),
        "profile": profile,
        "phenotype": phenotype,
        "pose": params.get("pose", "standing_neutral"),
    }, sort_keys=True)
    seed_unit = int(hashlib.sha256(seed_material.encode("utf-8")).hexdigest()[:8], 16) / 0xFFFFFFFF
    height_scale = float(phenotype.get("height_cm", 170)) / 170.0
    build = phenotype.get("build", "average")
    bmi = float(phenotype.get("bmi", 23.0))

    # Very rough parametric scaling
    if "pediatric" in profile or age < 12:
        height_scale *= 0.65
        head_scale = 1.15
    else:
        head_scale = 1.0

    if "slender" in build or "asthma" in str(phenotype).lower():
        torso_width = 0.82 + seed_unit * 0.04
    elif "bariatric" in profile:
        torso_width = 1.25
    else:
        torso_width = 0.96 + min(0.12, max(-0.06, (bmi - 23.0) * 0.015)) + seed_unit * 0.03
    shoulder_width = 0.42 * torso_width
    hip_width = 0.28 * torso_width
    limb_width = 0.055 + min(0.03, max(-0.012, (bmi - 21.0) * 0.004))

    # Simple mesh: head, torso, and limbs as smooth UV ellipsoids/capsules.
    # We generate a minimal vertex list + faces + UVs so that Blender has something
    # with valid texture coordinates for later PBR baking.
    verts = []
    uvs = []
    faces = []

    def add_vert(x, y, z, u, v):
        verts.append((x, y, z))
        uvs.append((u, v))
        return len(verts) - 1

    def add_box(cx, cy, cz, sx, sy, sz, uv_u):
        x0, x1 = cx - sx / 2, cx + sx / 2
        y0, y1 = cy - sy / 2, cy + sy / 2
        z0, z1 = cz - sz / 2, cz + sz / 2
        box = [
            add_vert(x0, y0, z0, uv_u, 0.0),
            add_vert(x1, y0, z0, uv_u + 0.1, 0.0),
            add_vert(x1, y1, z0, uv_u + 0.1, 0.2),
            add_vert(x0, y1, z0, uv_u, 0.2),
            add_vert(x0, y0, z1, uv_u, 0.25),
            add_vert(x1, y0, z1, uv_u + 0.1, 0.25),
            add_vert(x1, y1, z1, uv_u + 0.1, 0.45),
            add_vert(x0, y1, z1, uv_u, 0.45),
        ]
        quads = [
            (0, 1, 2, 3),
            (4, 7, 6, 5),
            (0, 4, 5, 1),
            (1, 5, 6, 2),
            (2, 6, 7, 3),
            (3, 7, 4, 0),
        ]
        for a, b, c, d in quads:
            faces.append((box[a], box[b], box[c]))
            faces.append((box[a], box[c], box[d]))

    def add_uv_ellipsoid(cx, cy, cz, rx, ry, rz, u0, v0, u_span=0.16, v_span=0.20, segments=16, rings=8):
        start = len(verts)
        for i in range(segments + 1):
            theta = (i / segments) * math.pi * 2
            for j in range(rings + 1):
                phi = (j / rings) * math.pi - math.pi / 2
                x = cx + rx * math.cos(phi) * math.cos(theta)
                z = cz + rz * math.cos(phi) * math.sin(theta)
                y = cy + ry * math.sin(phi)
                add_vert(x, y, z, u0 + (i / segments) * u_span, v0 + (j / rings) * v_span)
        for i in range(segments):
            for j in range(rings):
                a = start + i * (rings + 1) + j
                b = a + 1
                c = start + (i + 1) * (rings + 1) + j
                d = c + 1
                faces.append((a, b, d))
                faces.append((a, d, c))

    def add_uv_capsule(cx0, cy0, cz0, cx1, cy1, cz1, r0, r1, u0, v0, u_span=0.10, v_span=0.24, segments=14, stacks=5):
        start = len(verts)
        for k in range(stacks + 1):
            t = k / stacks
            cx = cx0 + (cx1 - cx0) * t
            cy = cy0 + (cy1 - cy0) * t
            cz = cz0 + (cz1 - cz0) * t
            radius = r0 + (r1 - r0) * t
            for i in range(segments + 1):
                theta = (i / segments) * math.pi * 2
                x = cx + radius * math.cos(theta)
                z = cz + radius * 0.82 * math.sin(theta)
                add_vert(x, cy, z, u0 + (i / segments) * u_span, v0 + t * v_span)
        for k in range(stacks):
            for i in range(segments):
                a = start + k * (segments + 1) + i
                b = a + 1
                c = start + (k + 1) * (segments + 1) + i
                d = c + 1
                faces.append((a, c, d))
                faces.append((a, d, b))

    # Head (smooth local Anny-compatible stub, not real Anny topology)
    head_y = 1.65 * height_scale
    head_rx = 0.17 * head_scale
    head_ry = 0.23 * head_scale
    head_rz = 0.15 * head_scale
    add_uv_ellipsoid(0.0, head_y, 0.0, head_rx, head_ry, head_rz, 0.00, 0.00, 0.18, 0.24, segments=18, rings=10)

    # Torso
    torso_top = head_y - 0.35 * head_scale
    torso_bot = 0.95 * height_scale
    torso_center_y = (torso_top + torso_bot) / 2
    torso_height = max(0.28, torso_top - torso_bot)
    add_uv_ellipsoid(0.0, torso_center_y, 0.0, shoulder_width * 0.55, torso_height * 0.52, 0.13, 0.20, 0.04, 0.18, 0.32, segments=18, rings=10)
    add_uv_capsule(0.0, torso_top - 0.015, 0.0, 0.0, head_y - head_ry * 0.82, 0.0, 0.045 * torso_width, 0.038 * torso_width, 0.40, 0.02, 0.08, 0.12, segments=12, stacks=4)

    # Smooth limb stubs (still deterministic fallback, but no longer box silhouettes).
    # Arms
    for side in (-1, 1):
        shoulder_x = 0.22 * torso_width * side
        hand_y = torso_top - 0.64 * height_scale
        add_uv_capsule(
            shoulder_x,
            torso_top - 0.06 * height_scale,
            0.0,
            shoulder_x + side * 0.09,
            hand_y,
            0.0,
            limb_width * 0.82,
            limb_width * 0.56,
            0.46 if side < 0 else 0.58,
            0.10,
            0.10,
            0.30,
        )
        add_uv_ellipsoid(shoulder_x + side * 0.10, hand_y - 0.035, 0.0, limb_width * 0.58, limb_width * 0.70, limb_width * 0.45, 0.48 if side < 0 else 0.60, 0.42, 0.06, 0.08, segments=10, rings=5)

    # Legs
    for side in (-1, 1):
        hip_x = 0.12 * side
        ankle_y = max(0.06 * height_scale, torso_bot - 0.88 * height_scale)
        add_uv_capsule(
            hip_x,
            torso_bot - 0.04 * height_scale,
            0.0,
            hip_x + side * 0.03,
            ankle_y,
            0.0,
            limb_width * 0.95,
            limb_width * 0.68,
            0.70 if side < 0 else 0.82,
            0.08,
            0.10,
            0.34,
            segments=14,
            stacks=6,
        )
        add_uv_ellipsoid(hip_x + side * 0.05, ankle_y - 0.035, 0.07, limb_width * 0.95, limb_width * 0.44, 0.12, 0.76 if side < 0 else 0.88, 0.44, 0.10, 0.08, segments=12, rings=5)

    # Extremely simplified faces for torso/limbs (the important part is that UVs exist
    # and are non-degenerate so StableGen/ComfyUI baking and Blender texture paint work).
    # In a real Anny output the topology + UVs would be much higher quality.

    mesh = {
        "vertices": verts,
        "uvs": uvs,
        "faces": faces,
        "material_hints": {
            "skin": phenotype.get("skin_tone", "warm_light"),
            "hair": phenotype.get("hair_color", "brown"),
            "torso_width": torso_width,
            "shoulder_width": shoulder_width,
            "hip_width": hip_width,
            "limb_width": limb_width,
            "seed_unit": seed_unit,
            "sourceTopologyMode": "smooth_uv_parametric_stub_v2_not_real_anny",
            "role": role_hints,
        },
    }
    return mesh


# ---------------------------------------------------------------------------
# aisha-anny-body T1: the age macro maps YEARS through MakeHuman anchor
# semantics, not age_years / 90.
#
# Anny's age axis is linspace(-1/3, 1, 5) over [newborn, baby, child, young,
# old] (anny/models/phenotype.py _make_phenotype_anchors; the bundled MPFB
# data/targets/macrodetails/macro.json confirms the same baby -> child ->
# young -> old macro order). Upstream MakeHuman pins the adult anchors in
# years (makehumancommunity/makehuman makehuman/apps/human.py: MIN_AGE = 1.0,
# MID_AGE = 25.0, MAX_AGE = 90.0, and the _setAgeVals diagram
# baby = 1 y / child = 10 y / young = 25 y / old = 90 y at macro
# 0 / 0.1875 / 0.5 / 1). The old code (age_years / 90) put a 34-year-old at
# 0.378, between baby and child -- a ~13-year-old body.
#
# Anchor years used here: newborn 0 (birth; MakeHuman ships no newborn
# target -- Anny extends the axis below baby, so 0 y is the only sensible
# birth value and matches Anny's own WHO-calibrated shape_calibration map,
# morphological 0 <-> anny 0), baby 1, young 25, old 90 (all exact upstream).
# Child is 11, not the 10 in MakeHuman's diagram: Anny's bundled
# shape_calibration (boys+ girls, morphological_age_anchors) anchors
# morphological 11 y, and the brief pins 11 (8 y -> 0.2333 in the python
# test). The 34 y interpolation sits between young and old either way, so
# the child nuance cannot move Aisha's solve.
# ---------------------------------------------------------------------------

AGE_ANCHOR_YEARS = (0.0, 1.0, 11.0, 25.0, 90.0)
AGE_ANCHOR_MACROS = (-1.0 / 3.0, 0.0, 1.0 / 3.0, 2.0 / 3.0, 1.0)


def anny_age_for_years(age_years: float) -> float:
    """Piecewise-linear map from years to the Anny age macro, clamped to
    [-1/3, 1]. 34 y -> 0.7128, 8 y -> 0.2333, 25 y -> 0.6667."""
    age = float(age_years)
    if age <= AGE_ANCHOR_YEARS[0]:
        return AGE_ANCHOR_MACROS[0]
    for (years_lo, years_hi), (macro_lo, macro_hi) in zip(
        zip(AGE_ANCHOR_YEARS, AGE_ANCHOR_YEARS[1:]),
        zip(AGE_ANCHOR_MACROS, AGE_ANCHOR_MACROS[1:]),
    ):
        if years_lo <= age <= years_hi:
            mixing = (age - years_lo) / (years_hi - years_lo)
            return macro_lo + mixing * (macro_hi - macro_lo)
    return AGE_ANCHOR_MACROS[-1]


# ---------------------------------------------------------------------------
# issue-302: the height macro is SOLVED against the model, not hand-fitted.
#
# The old mapping `values["height"] = max(0.08, min(0.95, (height_cm - 85.0) / 115.0))`
# is wrong by up to 47 cm, and NO formula in height_cm alone can be right: Anny's
# stature is a function of height AND age AND gender. Bisecting the macro against
# `anny.Anthropometry` (the model's own measurement of the body it just produced)
# gives 166 cm -> 0.7320, 176 cm -> 0.8635, 178 cm -> 0.5093 — a TALLER target
# takes a LOWER macro. The solve asks the tool instead of hand-authoring against
# it (same D1 lesson as bake_modifiers_remove_helpers / create_human(feet_on_ground=True)).
#
# The reachable band is the trained macro space [0, 1]. Production used to create the
# model with extrapolate_phenotypes=False (the default), so a macro above 1.0
# silently clamped and could not reach a taller target — the child (125 cm authored,
# ceiling ~115.7 cm at macro 1.0) REFUSED loudly rather than shipping a short body
# as if it were the authored height.
#
# issue-385: that ceiling is a solver/production CONFIG artifact, not a model limit.
# Measured 2026-08-14: with extrapolate_phenotypes=True (which the solve-state model
# below already used), the height macro extends smoothly past 1.0 — an 8-year-old at
# macro 1.16 measures 125.0 cm (2.92 cm per 0.05 macro, monotone). So the solve now
# searches [0, 2.0] when the target exceeds the trained ceiling, and the production
# rail creates the model with extrapolate_phenotypes=True so the solved macro is
# honoured instead of clamped. The guard still refuses loudly above the extrapolated
# band ([57.2, 174.2] cm for this child), so an absurd target can never silently
# ship a short body. Adults solve inside [0, 1] and are byte-identical (the flag is
# a no-op for in-range macros).
# ---------------------------------------------------------------------------

_HEIGHT_SOLVE_STATE: Optional[Tuple[Any, Any]] = None  # (model, Anthropometry), created once


def _height_solve_state() -> Tuple[Any, Any]:
    """Lazily create and cache the (model, Anthropometry) pair used to bisect the
    height macro. Same config the height contract measures against, so a macro the
    solver finds is measured identically by the contract's own model instance."""
    global _HEIGHT_SOLVE_STATE
    if _HEIGHT_SOLVE_STATE is None:
        import anny
        with contextlib.redirect_stdout(io.StringIO()):
            model = anny.create_fullbody_model(triangulate_faces=True, extrapolate_phenotypes=True)
        _HEIGHT_SOLVE_STATE = (model, anny.Anthropometry(model))
    return _HEIGHT_SOLVE_STATE


def _stature_cm_for(values: Dict[str, float], height_macro: float) -> float:
    """Measure the model's stature in cm for `values` with the height macro overridden."""
    model, anthropometry = _height_solve_state()
    kw = {label: float(values[label]) for label in model.phenotype_labels if label in values}
    kw["height"] = height_macro
    import torch
    with torch.no_grad():
        out = model.forward(phenotype_kwargs=kw)
    return float(anthropometry.height(out["rest_vertices"])) * 100.0


def _solve_height_macro(values: Dict[str, float], height_cm: float) -> float:
    """Bisect the Anny height macro so the model measures the authored stature.

    `values` carries every other mapped phenotype label (gender/age/weight/muscle/
    proportions already resolved); only `height` is varied. The trained band is
    [0, 1]; issue-385 extends the search to [0, 2.0] when the target exceeds the
    macro-1.0 ceiling, because production now honours extrapolated macros
    (extrapolate_phenotypes=True) and a school-age child legitimately needs one
    (~1.16 for 125 cm at age 8). A target outside even the extrapolated band
    refuses loudly (SystemExit), never a silent short body.
    """
    lo, hi = 0.0, 1.0
    ceiling_cm = _stature_cm_for(values, hi)
    if height_cm > ceiling_cm:
        # issue-385: beyond the trained maxheight anchor, but within the
        # extrapolation the production rail now honours.
        hi = 2.0
        ceiling_cm = _stature_cm_for(values, hi)
        if height_cm > ceiling_cm:
            floor_cm = _stature_cm_for(values, lo)
            raise SystemExit(
                "REFUSE (issue-302): authored height_cm "
                f"{height_cm:g} cm is outside the reachable band "
                f"[{floor_cm:.1f}, {ceiling_cm:.1f}] cm on Anny's height macro (0..2) "
                "for this age/gender/build. The solve refuses loudly instead of silently "
                "shipping a short body. Author a reachable height_cm (#293) or accept the "
                "closest achievable stature."
            )
    floor_cm = _stature_cm_for(values, lo)
    if height_cm < floor_cm:
        raise SystemExit(
            "REFUSE (issue-302): authored height_cm "
            f"{height_cm:g} cm is below the reachable band "
            f"[{floor_cm:.1f}, {ceiling_cm:.1f}] cm on Anny's height macro (0..1) "
            "for this age/gender/build. The solve refuses loudly instead of silently "
            "shipping a tall body. Author a reachable height_cm (#293) or accept the "
            "closest achievable stature."
        )
    for _ in range(25):
        mid = (lo + hi) / 2.0
        if _stature_cm_for(values, mid) < height_cm:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


# ---------------------------------------------------------------------------
# aisha-anny-body T2: the weight macro is SOLVED against the model's own
# BMI tape, not hand-fitted.
#
# The old map (bmi - 13.5) / 23.0 put Aisha (case BMI 24) at weight 0.4565,
# where anny.Anthropometry on the stature-solved body measures BMI ~17 --
# seven points under the authored body. Bisecting the macro against
# Anthropometry.bmi (same triangulated solve-state model the height contract
# measures against) closes the loop the hand formula left open: height is
# re-solved inside every probe because stature depends on the other macros.
#
# The search is capped at weight 1.0, the authored maximum: when the cap
# binds (Aisha: even 1.0 only measures ~22.1 against target 24) the solve
# keeps 1.0 and records the residual instead of extrapolating. The solve
# runs ONLY for actors whose phenotype carries gestational_weeks, so every
# other actor's output stays byte-identical in this slice; a later slice
# fixes the cast. The age fix above applies to everyone.
# ---------------------------------------------------------------------------

WEIGHT_SOLVE_BISECT_ITERS = 25
WEIGHT_SOLVE_MAX_MACRO = 1.0

_LAST_WEIGHT_SOLVE_INFO: Optional[Dict[str, Any]] = None  # set when the gestation-gated solve runs


def _weight_probe(values: Dict[str, float], weight_macro: float, height_cm_or_none: Optional[float]) -> Tuple[float, float]:
    """(BMI, waist cm) for `values` with the weight macro overridden.

    Height is re-solved inside the probe when the case authors a stature,
    because the stature a given height macro produces depends on the other
    mapped labels. Waist is anny.Anthropometry's waist ring (triangulated
    solve-state model), same tape the manifest records."""
    model, anthropometry = _height_solve_state()
    kw = {label: float(values[label]) for label in model.phenotype_labels if label in values}
    kw["weight"] = weight_macro
    if height_cm_or_none is not None:
        kw["height"] = _solve_height_macro(kw, height_cm_or_none)
    import torch
    with torch.no_grad():
        out = model.forward(
            phenotype_kwargs={label: torch.tensor([value], dtype=model.dtype, device=model.device) for label, value in kw.items()}
        )
    rest = out["rest_vertices"]
    return float(anthropometry.bmi(rest)), float(anthropometry.waist_circumference(rest)) * 100.0


def _solve_weight_macro(
    values: Dict[str, float], target_bmi: float, height_cm_or_none: Optional[float]
) -> Tuple[float, Dict[str, Any]]:
    """Bisect the Anny weight macro so the model measures the authored BMI.

    Returns (macro, info). Caps at WEIGHT_SOLVE_MAX_MACRO: when the cap
    binds the macro stays 1.0 and info carries capped=True with the
    target - achieved residual. The low end clamps at 0.0 the same way
    (no realistic case BMI binds there; the residual still records it)."""
    lo, hi = 0.0, WEIGHT_SOLVE_MAX_MACRO
    bmi_hi, waist_hi = _weight_probe(values, hi, height_cm_or_none)
    bmi_lo, waist_lo = _weight_probe(values, lo, height_cm_or_none)
    if bmi_hi < target_bmi:
        return hi, {
            "targetBMI": target_bmi,
            "achievedBMI": bmi_hi,
            "residualBMI": target_bmi - bmi_hi,
            "capped": True,
            "weightMacro": hi,
            "waistCircumferenceCm": {"weight0": waist_lo, "solved": waist_hi},
            "method": (
                "bisection on the Anny weight macro against anny.Anthropometry.bmi "
                "of the stature-solved body (height re-solved inside every probe); "
                "capped at the authored maximum 1.0, residual recorded, no extrapolation"
            ),
        }
    if bmi_lo > target_bmi:
        return lo, {
            "targetBMI": target_bmi,
            "achievedBMI": bmi_lo,
            "residualBMI": target_bmi - bmi_lo,
            "capped": False,
            "weightMacro": lo,
            "waistCircumferenceCm": {"weight0": waist_lo, "solved": waist_lo},
            "method": (
                "bisection on the Anny weight macro against anny.Anthropometry.bmi "
                "of the stature-solved body (height re-solved inside every probe); "
                "target below the weight-0 floor, clamped at 0.0"
            ),
        }
    for _ in range(WEIGHT_SOLVE_BISECT_ITERS):
        mid = (lo + hi) / 2.0
        if _weight_probe(values, mid, height_cm_or_none)[0] < target_bmi:
            lo = mid
        else:
            hi = mid
    solved = (lo + hi) / 2.0
    achieved, waist_solved = _weight_probe(values, solved, height_cm_or_none)
    return solved, {
        "targetBMI": target_bmi,
        "achievedBMI": achieved,
        "residualBMI": target_bmi - achieved,
        "capped": False,
        "weightMacro": solved,
        "waistCircumferenceCm": {"weight0": waist_lo, "solved": waist_solved},
        "method": (
            "bisection on the Anny weight macro against anny.Anthropometry.bmi "
            "of the stature-solved body (height re-solved inside every probe)"
        ),
    }


# ---------------------------------------------------------------------------
# aisha-anny-w1: third-trimester belly solved against measured tape data.
#
# build_real_anny_body sets every Anny local change to zero. When the case
# phenotype carries gestational_weeks, the "stomach-pregnant-incr" MakeHuman
# target (bundled in anny/data/mpfb2, CC0) is set to a weight SOLVED by
# bisection against the MINT cohort waist means; every other local change
# stays 0. Without gestational_weeks the zero path below is untouched, so
# every other actor's output is byte-identical to before.
#
# Measured target (MINT cohort, Ramirez et al., Eur J Clin Nutr 2026;80:833,
# PMC13493314, Table 2, tape waist at WHO site, cohort baseline 33 y,
# 163.8 cm, BMI 25): waist mean 85.6 cm at 15 wk, 94.3 at 25 wk, 102.7 at
# 35 wk; hip 103.3 / 105.2 / 105.7. Target ratio r(GA) = W(GA)/W(15) with W
# linearly interpolated (34 wk -> 101.86/85.6 = 1.190). Hip counterweight:
# hip ratio must stay <= 105.7/103.3 = 1.023.
#
# Measurement is on the mesh in the production frame (both bodies after the
# stature scale, sharing anny_raw_to_production_vertices with the shipped
# OBJ): waist height = height of MINIMUM torso girth on the weight-0 body
# within 0.55-0.68 of stature; hip height = MAXIMUM torso girth within
# 0.44-0.54. Girth = perimeter of the 2D convex hull (tape over
# concavities) of the torso cross-section in a +-6 mm horizontal slice,
# excluding arm/hand vertices by Anny skinning weights (dominant bone),
# never by an x cut. The contour is built from torso-triangle/plane
# intersections rather than binned vertices: on this mesh a +-6 mm vertex
# bin resolves partial rings (measured 53 cm vs 68 cm on adjacent 5 mm
# steps at the waist), so binning cannot hold the 0.005 solve tolerance;
# the triangle contour is the same tape quantity without binning
# quantization. Symphysis-fundal height is REPORTED only (never solved): the
# straight-line distance on the anterior midline from the hip-height surface
# point to the highest point whose forward displacement vs weight 0 exceeds
# 5 mm, for comparison with INTERGROWTH-21st (median 33.2 cm at 34 wk,
# 3rd-97th 29.5-36.5; Papageorghiou BMJ 2016;355:i5662). It is labelled
# approximate: a mesh distance, not a clinical measurement.
# ---------------------------------------------------------------------------

PREGNANCY_LOCAL_CHANGE_LABEL = "stomach-pregnant-incr"
PREGNANCY_MAX_WEIGHT = 3.0
PREGNANCY_RATIO_TOL = 0.005
PREGNANCY_WAIST_FRAC_RANGE = (0.55, 0.68)
PREGNANCY_HIP_FRAC_RANGE = (0.44, 0.54)
PREGNANCY_FRAC_STEP = 0.005
PREGNANCY_SLICE_HALF_M = 0.006
PREGNANCY_MIDLINE_HALF_M = 0.012
PREGNANCY_FWD_DISP_MIN_M = 0.005
PREGNANCY_BISECT_ITERS = 25
MINT_WAIST_CM_BY_WEEK = ((15.0, 85.6), (25.0, 94.3), (35.0, 102.7))
MINT_WAIST_W15_CM = 85.6
# aisha-anny-body T3: absolute tape for the REPORTED-ONLY check. MINT Table 2
# waist SD at 35 wk (same table as the means above); the reference at the
# case's week is the linear 25->35 wk interpolation (34 wk -> 101.86 cm).
MINT_WAIST_SD_CM_AT_35WK = 7.1
PREGNANCY_HIP_RATIO_CAP = 1.023  # 105.7/103.3
MINT_CITATION = (
    "Ramirez et al., MINT cohort, Eur J Clin Nutr 2026;80:833, PMC13493314, Table 2 "
    "(tape waist at WHO site; cohort baseline 33 y, 163.8 cm, BMI 25; waist means "
    "85.6/94.3/102.7 cm at 15/25/35 wk; hip 103.3/105.2/105.7 cm)."
)
SFH_CITATION = (
    "Papageorghiou et al., INTERGROWTH-21st, BMJ 2016;355:i5662 (symphysis-fundal "
    "height standards; median 33.2 cm at 34 wk, 3rd-97th 29.5-36.5 cm). sfhApproxCm "
    "is an approximate mesh distance for comparison only, not a clinical claim."
)

# Dominant-bone substrings that mark a vertex as arm/hand (excluded from torso
# girth slices via skinning weights, never via an x cut). Legs stay: at hip
# height the buttocks/upper-thigh surface is upperleg-dominant, and the MINT
# hip counterweight is a tape-around-hips measure. Breast/pelvis/spine stay:
# they are torso. Head/face bones never fall inside the slice bands.
_ARM_BONE_SUBSTRINGS = (
    "clavicle",
    "shoulder",
    "upperarm",
    "lowerarm",
    "wrist",
    "finger",
    "metacarpal",
)


def _gestational_weeks_or_none(phenotype: Any) -> Optional[float]:
    """Case phenotype's gestational_weeks, or None when the case states none.

    Refuses loudly on a non-numeric value or a week outside the measured
    [15, 35] band: extrapolating the MINT means beyond Table 2 would invent
    the target the solve is supposed to be measured against.
    """
    if not isinstance(phenotype, dict):
        return None
    value = phenotype.get("gestational_weeks")
    if value is None:
        return None
    try:
        weeks = float(value)
    except (TypeError, ValueError):
        raise SystemExit(
            "REFUSE (aisha-anny-w1): phenotype.gestational_weeks "
            f"{value!r} is not numeric; author a numeric week in [15, 35]."
        )
    if math.isnan(weeks) or not 15.0 <= weeks <= 35.0:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): gestational_weeks "
            f"{value!r} is outside the measured MINT band [15, 35] wk; "
            "the waist target cannot be interpolated there."
        )
    return weeks


def mint_waist_cm(gestational_weeks: float) -> float:
    """Piecewise-linear MINT waist mean at a gestational week."""
    points = MINT_WAIST_CM_BY_WEEK
    for (week_lo, waist_lo), (week_hi, waist_hi) in zip(points, points[1:]):
        if week_lo <= gestational_weeks <= week_hi:
            span = week_hi - week_lo
            mixing = (gestational_weeks - week_lo) / span if span > 0 else 0.0
            return waist_lo + mixing * (waist_hi - waist_lo)
    raise SystemExit(
        "REFUSE (aisha-anny-w1): gestational_weeks "
        f"{gestational_weeks!r} is outside the measured MINT band [15, 35] wk."
    )


def pregnancy_target_ratio(phenotype: Any) -> Optional[float]:
    """Waist-girth target ratio r(GA) = W(GA)/W(15), or None with no pregnancy."""
    weeks = _gestational_weeks_or_none(phenotype)
    if weeks is None:
        return None
    return mint_waist_cm(weeks) / MINT_WAIST_W15_CM


def anny_raw_to_production_vertices(
    raw_vertices: Any, target_height_m: float
) -> Tuple[List[Tuple[float, float, float]], float, float]:
    """Scale raw Anny rest vertices (Z-up, Y-depth) to the authored stature.

    Single home for the raw->production frame shared by the shipped OBJ and
    the pregnancy girth solve, so recorded ratios describe the shipped body,
    not the unscaled model output: x right, y up from the feet, z forward.
    Returns (transformed vertices, stature scale, unscaled source height).
    """
    min_values = raw_vertices.min(dim=0).values
    max_values = raw_vertices.max(dim=0).values
    source_height = float(max_values[2] - min_values[2])
    scale = target_height_m / source_height if source_height > 0 else 1.0
    min_z = float(min_values[2])
    transformed: List[Tuple[float, float, float]] = []
    # Anny is Z-up with Y depth. The existing Blender stage expects local Y-up and
    # positive Z as the face/camera direction for procedural eyes and landmarks.
    for vertex in raw_vertices.tolist():
        x = float(vertex[0]) * scale
        y = (float(vertex[2]) - min_z) * scale
        z = -float(vertex[1]) * scale
        transformed.append((x, y, z))
    return transformed, scale, source_height


def _torso_vertex_mask(model: Any) -> Any:
    """Boolean mask of torso vertices via dominant skinning bone (no x cut)."""
    import numpy as np

    labels = [str(name).lower() for name in model.bone_labels]
    indices = np.asarray(model.vertex_bone_indices)
    weights = np.asarray(model.vertex_bone_weights)
    dominant = indices[np.arange(indices.shape[0]), weights.argmax(axis=1)]
    return np.array(
        [
            not any(part in labels[int(bone)] for part in _ARM_BONE_SUBSTRINGS)
            for bone in dominant
        ]
    )


def _torso_face_mask(torso_vertex_mask: Any, faces: Any) -> Any:
    """Per-triangle torso mask: all three corners pass the vertex mask."""
    import numpy as np

    return torso_vertex_mask[faces[:, 0]] & torso_vertex_mask[faces[:, 1]] & torso_vertex_mask[faces[:, 2]]


def _convex_hull_perimeter_m(points_xy: Any) -> float:
    """2D convex-hull perimeter in metres (tape over concavities)."""
    from scipy.spatial import ConvexHull

    hull = ConvexHull(points_xy)
    ring = points_xy[hull.vertices]
    import numpy as np

    edges = np.linalg.norm(np.roll(ring, -1, axis=0) - ring, axis=1)
    return float(edges.sum())


def _girth_at_height_m(
    scaled_xyz: Any,
    faces: Any,
    torso_trimask: Any,
    height_m: float,
) -> float:
    """Girth of the torso cross-section at an absolute height (production frame).

    The +-6 mm slice selects the cross-section: torso triangles crossing the
    mid-slice plane contribute their triangle/plane intersection points, and
    the girth is the convex-hull perimeter of that contour. Intersection (not
    vertex binning) because a vertex bin resolves partial rings on this mesh.
    """
    import numpy as np

    vertices = np.asarray(scaled_xyz)
    tri_y = vertices[faces][:, :, 1]
    delta = tri_y - height_m
    delta[delta == 0.0] = 1e-12
    crossing = (
        torso_trimask
        & (tri_y.min(axis=1) < height_m)
        & (tri_y.max(axis=1) > height_m)
    )
    if not bool(crossing.any()):
        raise SystemExit(
            "REFUSE (aisha-anny-w1): no torso cross-section at "
            f"{height_m:.4f} m; cannot measure girth."
        )
    points = []
    for first, second in ((0, 1), (1, 2), (2, 0)):
        straddle = crossing & (delta[:, first] * delta[:, second] < 0)
        if not bool(straddle.any()):
            continue
        mix = (delta[straddle, first] / (delta[straddle, first] - delta[straddle, second]))[:, None]
        corner_a = vertices[faces[straddle][:, first]]
        corner_b = vertices[faces[straddle][:, second]]
        points.append(corner_a + mix * (corner_b - corner_a))
    cloud = np.concatenate(points, axis=0)[:, (0, 2)]
    if cloud.shape[0] < 3:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): torso cross-section at "
            f"{height_m:.4f} m holds {cloud.shape[0]} contour points; no hull exists."
        )
    return _convex_hull_perimeter_m(cloud)


def _forward_rest_vertices_m(model: Any, phenotype_kwargs: Any, pregnant_weight: float) -> Any:
    """Raw Anny rest vertices for one stomach-pregnant-incr weight (Z-up metres)."""
    import torch

    if PREGNANCY_LOCAL_CHANGE_LABEL not in model.local_change_labels:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): this Anny build carries no local change "
            f"{PREGNANCY_LOCAL_CHANGE_LABEL!r}; cannot solve the pregnancy belly."
        )
    local_changes_kwargs = {
        label: torch.zeros((1,), dtype=model.dtype, device=model.device)
        for label in model.local_change_labels
    }
    local_changes_kwargs[PREGNANCY_LOCAL_CHANGE_LABEL] = torch.tensor(
        [pregnant_weight], dtype=model.dtype, device=model.device
    )
    pose_parameters = torch.eye(4, dtype=model.dtype, device=model.device).reshape(1, 1, 4, 4).repeat(
        1, model.bone_count, 1, 1
    )
    with torch.no_grad():
        output = model(
            pose_parameters=pose_parameters,
            phenotype_kwargs=phenotype_kwargs,
            local_changes_kwargs=local_changes_kwargs,
        )
    return output["vertices"].squeeze(dim=0).cpu()


def _sfh_approx_m(resting_xyz: Any, solved_xyz: Any, torso_mask: Any, hip_height_m: float) -> Any:
    """Approximate symphysis-fundal height (reported, never solved).

    Single-frame measure on the solved (shipped) body: from the
    hip-joint-height surface point on the anterior midline to the highest
    anterior-midline point whose forward displacement vs weight 0 exceeds
    5 mm. The hip-girth maximum can sit low enough that the midline is still
    the open thigh gap, so the base anchors at the first midline surface
    point at or above hip height (the pubic surface where the gap closes).
    Returns (sfh_metres, base_height_metres).
    """
    import numpy as np

    midline = torso_mask & (np.abs(solved_xyz[:, 0]) <= PREGNANCY_MIDLINE_HALF_M)
    base = None
    base_h_m = hip_height_m
    while base_h_m <= hip_height_m + 0.15:
        base_band = midline & (np.abs(solved_xyz[:, 1] - base_h_m) <= PREGNANCY_SLICE_HALF_M)
        if int(base_band.sum()) > 0:
            base = solved_xyz[base_band][np.argmax(solved_xyz[base_band][:, 2])]
            break
        base_h_m += PREGNANCY_FRAC_STEP
    if base is None:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): no anterior-midline surface point within 15 cm "
            f"above hip height {hip_height_m:.4f} m; cannot anchor sfhApproxCm."
        )
    forward_disp = solved_xyz[:, 2] - resting_xyz[:, 2]
    fundus_band = midline & (forward_disp > PREGNANCY_FWD_DISP_MIN_M)
    if int(fundus_band.sum()) == 0:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): no anterior-midline point displaces forward by "
            "> 5 mm; the solved belly is indistinguishable from weight 0."
        )
    fundus = solved_xyz[fundus_band][np.argmax(solved_xyz[fundus_band][:, 1])]
    return float(np.linalg.norm(fundus - base)), float(base_h_m)


def solve_pregnancy_local_changes(
    model: Any,
    phenotype_kwargs: Any,
    gestational_weeks: float,
    target_height_m: float,
) -> Tuple[Dict[str, float], Dict[str, Any]]:
    """Bisect stomach-pregnant-incr so the waist-girth ratio hits r(GA).

    Returns (weights by local-change label, manifest info dict). Refuses
    loudly (SystemExit naming the numbers) when the solve needs weight > 3.0,
    misses the ratio tolerance, or breaches the hip counterweight.
    """
    import numpy as np

    target_ratio = mint_waist_cm(gestational_weeks) / MINT_WAIST_W15_CM
    torso_mask = _torso_vertex_mask(model)
    faces = np.asarray(model.faces.cpu())
    torso_trimask = _torso_face_mask(torso_mask, faces)

    def scaled(weight: float) -> Any:
        raw = _forward_rest_vertices_m(model, phenotype_kwargs, weight)
        transformed, _, _ = anny_raw_to_production_vertices(raw, target_height_m)
        return np.array(transformed)

    resting = scaled(0.0)
    stature_m = target_height_m

    waist_fracs = np.arange(
        PREGNANCY_WAIST_FRAC_RANGE[0], PREGNANCY_WAIST_FRAC_RANGE[1] + 1e-9, PREGNANCY_FRAC_STEP
    )
    waist_frac = min(
        ((frac, _girth_at_height_m(resting, faces, torso_trimask, frac * stature_m)) for frac in waist_fracs),
        key=lambda item: item[1],
    )[0]
    hip_fracs = np.arange(
        PREGNANCY_HIP_FRAC_RANGE[0], PREGNANCY_HIP_FRAC_RANGE[1] + 1e-9, PREGNANCY_FRAC_STEP
    )
    hip_frac = max(
        ((frac, _girth_at_height_m(resting, faces, torso_trimask, frac * stature_m)) for frac in hip_fracs),
        key=lambda item: item[1],
    )[0]
    waist_h_m = float(waist_frac) * stature_m
    hip_h_m = float(hip_frac) * stature_m
    waist_rest_m = _girth_at_height_m(resting, faces, torso_trimask, waist_h_m)
    hip_rest_m = _girth_at_height_m(resting, faces, torso_trimask, hip_h_m)

    def waist_ratio(weight: float) -> float:
        return _girth_at_height_m(scaled(weight), faces, torso_trimask, waist_h_m) / waist_rest_m

    if waist_ratio(PREGNANCY_MAX_WEIGHT) < target_ratio - PREGNANCY_RATIO_TOL:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): waist ratio "
            f"{waist_ratio(PREGNANCY_MAX_WEIGHT):.4f} at weight {PREGNANCY_MAX_WEIGHT} "
            f"cannot reach target {target_ratio:.4f} (GA {gestational_weeks:g} wk); "
            "the solve would need weight > 3.0."
        )
    lo, hi = 0.0, PREGNANCY_MAX_WEIGHT
    for _ in range(PREGNANCY_BISECT_ITERS):
        mid = (lo + hi) / 2.0
        if waist_ratio(mid) < target_ratio:
            lo = mid
        else:
            hi = mid
    solved_weight = (lo + hi) / 2.0
    solved = scaled(solved_weight)
    achieved_waist = _girth_at_height_m(solved, faces, torso_trimask, waist_h_m) / waist_rest_m
    if abs(achieved_waist - target_ratio) > PREGNANCY_RATIO_TOL:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): bisection settled at weight "
            f"{solved_weight:.4f} with waist ratio {achieved_waist:.4f}, missing "
            f"target {target_ratio:.4f} by more than {PREGNANCY_RATIO_TOL}."
        )
    achieved_hip = _girth_at_height_m(solved, faces, torso_trimask, hip_h_m) / hip_rest_m
    if achieved_hip > PREGNANCY_HIP_RATIO_CAP:
        raise SystemExit(
            "REFUSE (aisha-anny-w1): solved weight "
            f"{solved_weight:.4f} drives hip ratio to {achieved_hip:.4f}, above "
            f"the {PREGNANCY_HIP_RATIO_CAP} counterweight cap (105.7/103.3)."
        )
    sfh_approx_cm, sfh_base_h_m = _sfh_approx_m(resting, solved, torso_mask, hip_h_m)
    sfh_approx_cm *= 100.0

    weights = {label: 0.0 for label in model.local_change_labels}
    weights[PREGNANCY_LOCAL_CHANGE_LABEL] = solved_weight
    info: Dict[str, Any] = {
        "localChanges": {PREGNANCY_LOCAL_CHANGE_LABEL: solved_weight},
        "gestationalWeeks": gestational_weeks,
        "targetWaistRatio": target_ratio,
        "achievedWaistRatio": achieved_waist,
        "achievedHipRatio": achieved_hip,
        "waistGirthCm": {
            "weight0": waist_rest_m * 100.0,
            "solved": _girth_at_height_m(solved, faces, torso_trimask, waist_h_m) * 100.0,
        },
        "hipGirthCm": {
            "weight0": hip_rest_m * 100.0,
            "solved": _girth_at_height_m(solved, faces, torso_trimask, hip_h_m) * 100.0,
        },
        "waistHeightM": waist_h_m,
        "hipHeightM": hip_h_m,
        "waistHeightStatureFraction": float(waist_frac),
        "hipHeightStatureFraction": float(hip_frac),
        "sfhApproxCm": sfh_approx_cm,
        "sfhBaseHeightM": sfh_base_h_m,
        "sfhNote": "approximate mesh distance for INTERGROWTH-21st comparison only, not a clinical measurement",
        "method": (
            "bisection on stomach-pregnant-incr (MakeHuman target bundled in "
            "anny/data/mpfb2, CC0); waist = min torso convex-hull girth in "
            "0.55-0.68 stature on the weight-0 body, hip = max in 0.44-0.54; "
            "contour from torso-triangle/plane intersections (vertex binning "
            "resolves partial rings on this mesh); arm/hand vertices excluded "
            "by dominant skinning bone, never by x cut"
        ),
        "citations": [MINT_CITATION, SFH_CITATION],
    }
    return weights, info


_ABSOLUTE_CHECK_STATE: Optional[Tuple[Any, Any]] = None  # (triangulated model + local changes, Anthropometry)


def _absolute_check_state() -> Tuple[Any, Any]:
    """Lazily create the (triangulated + local-changes model, Anthropometry)
    pair the REPORTED-ONLY absolute check measures with. Separate from
    _height_solve_state (which carries no local changes, so it cannot pose
    the solved pregnant belly) so the shared solve contract is untouched."""
    global _ABSOLUTE_CHECK_STATE
    if _ABSOLUTE_CHECK_STATE is None:
        import anny
        with contextlib.redirect_stdout(io.StringIO()):
            model = anny.create_fullbody_model(
                triangulate_faces=True, extrapolate_phenotypes=True, local_changes=True
            )
        _ABSOLUTE_CHECK_STATE = (model, anny.Anthropometry(model))
    return _ABSOLUTE_CHECK_STATE


def absolute_pregnancy_check(
    phenotype_kwargs: Any,
    pregnant_weight: float,
    gestational_weeks: float,
    target_height_m: float,
) -> Dict[str, Any]:
    """REPORTED-ONLY absolute waist check (never solved).

    Measures the solved pregnant waist with anny.Anthropometry's own waist
    ring on the triangulated solve-state model (solved phenotype plus the
    solved stomach-pregnant-incr weight, scaled to the authored stature, so
    it describes the shipped body in the production frame) and reports it
    beside the MINT cohort mean at the case's week -- linear 25->35 wk
    interpolation, SD 7.1 cm at 35 wk -- as a z-score. A large |z| does not
    refuse: the relative solve above is the gate, this number is context.
    """
    import torch

    model, anthropometry = _absolute_check_state()
    tri_kwargs = {
        label: torch.tensor([float(phenotype_kwargs[label].item())], dtype=model.dtype, device=model.device)
        for label in model.phenotype_labels
        if label in phenotype_kwargs
    }
    raw = _forward_rest_vertices_m(model, tri_kwargs, pregnant_weight)
    transformed, _, _ = anny_raw_to_production_vertices(raw, target_height_m)
    batch = torch.tensor(transformed, dtype=torch.float32).unsqueeze(0)
    solved_cm = float(anthropometry.waist_circumference(batch)) * 100.0
    reference_cm = mint_waist_cm(gestational_weeks)
    return {
        "solvedPregnantWaistCm": solved_cm,
        "mintWaistCm": reference_cm,
        "mintSDCm": MINT_WAIST_SD_CM_AT_35WK,
        "gestationalWeeks": gestational_weeks,
        "zScore": (solved_cm - reference_cm) / MINT_WAIST_SD_CM_AT_35WK,
        "method": (
            "reported only, not solved: anny.Anthropometry waist ring on the "
            "triangulated model with the solved phenotype and solved "
            "stomach-pregnant-incr weight, authored stature; reference is the "
            "MINT linear 25->35 wk mean at the case week, SD 7.1 cm at 35 wk"
        ),
        "citations": [MINT_CITATION],
    }


def normalized_anny_phenotype(params: Dict[str, Any], labels: Sequence[str], dtype: Any, device: Any) -> Dict[str, Any]:
    phenotype = params.get("phenotype", {})
    role = str(params.get("actor_role") or params.get("actorRole") or "").lower()
    age_years = float(params.get("age", phenotype.get("age", 30)))
    height_cm = float(phenotype.get("height_cm", 170))
    height_cm_authored = "height_cm" in phenotype
    bmi = float(phenotype.get("bmi", 23.0))
    build = str(phenotype.get("build", "")).lower()
    gender_presentation = str(phenotype.get("gender_presentation", role)).lower()

    values = {label: 0.5 for label in labels}
    if "gender" in values:
        # Anny's gender axis runs 0 = MALE, 1 = FEMALE (measured, #299). The authored presentation
        # maps to the near poles (0.85 / 0.15) so female/male bodies span ~70% of Anny's achievable
        # dimorphism instead of the old 28% (0.18 / 0.35 was inverted AND compressed). A role with no
        # stated sex stays neutral (0.5); the old role special-casing (nurse -> 0.08 regardless of
        # stated sex) is dropped because every authored preset carries an explicit
        # gender_presentation marker — reading it alone is the correct source of truth.
        if "female" in gender_presentation:
            values["gender"] = 0.85
        elif "male" in gender_presentation:
            values["gender"] = 0.15
        else:
            values["gender"] = 0.5
    if "age" in values:
        values["age"] = anny_age_for_years(age_years)
    global _LAST_WEIGHT_SOLVE_INFO
    _LAST_WEIGHT_SOLVE_INFO = None
    if "weight" in values:
        if isinstance(phenotype, dict) and phenotype.get("gestational_weeks") is not None:
            solved_weight, weight_info = _solve_weight_macro(
                values, bmi, height_cm if height_cm_authored else None
            )
            values["weight"] = solved_weight
            _LAST_WEIGHT_SOLVE_INFO = weight_info
        else:
            values["weight"] = max(0.08, min(0.95, (bmi - 13.5) / 23.0))
    if "muscle" in values:
        values["muscle"] = 0.32 if ("slender" in build or "asthma" in build) else 0.42 if role == "parent" else 0.5
    if "proportions" in values:
        values["proportions"] = 0.42 if age_years < 12 else 0.5
    if "cupsize" in values:
        values["cupsize"] = 0.08 if age_years < 13 else 0.35
    if "firmness" in values:
        values["firmness"] = 0.55
    if "african" in values:
        values["african"] = float(phenotype.get("african", 0.18))
    if "asian" in values:
        values["asian"] = float(phenotype.get("asian", 0.22))
    if "caucasian" in values:
        values["caucasian"] = float(phenotype.get("caucasian", 0.60))
    if "height" in values:
        if height_cm_authored:
            # Solved against the model's own anthropometry last, because the stature a
            # given height macro produces depends on the other mapped labels (age/gender/
            # weight/muscle/proportions) that were just resolved above (#302).
            values["height"] = _solve_height_macro(values, height_cm)
        else:
            # Unspecified height: no authored target exists to miss, so the legacy
            # formula stays as the neutral default rather than solving toward a
            # fabricated 170 cm (which is unreachable for e.g. a child and would
            # wrongly refuse an otherwise-valid {age: 8} body — #294 contract (3)).
            values["height"] = max(0.08, min(0.95, (height_cm - 85.0) / 115.0))

    import torch
    return {label: torch.tensor([values[label]], dtype=dtype, device=device) for label in labels}


def build_real_anny_body(params: Dict[str, Any]) -> Dict[str, Any]:
    """
    Local real Anny forward pass using the installed Apache-2.0 package and bundled MPFB2 data.

    This path does not call the Anny noncommercial download helper, cloud providers, paid APIs,
    credentials, or external network. It is still a quarantined source candidate until downstream
    provenance, rig, isolated model-vetting, and visual realism gates clear.
    """
    import anny
    import torch

    phenotype = params.get("phenotype", {})
    topology = str(phenotype.get("anny_topology") or params.get("anny_topology") or "default-noeyes-notongue")
    allowed_topologies = {"default", "default-noeyes-notongue", "default-noeyes", "default-notongue"}
    if topology not in allowed_topologies:
        raise ValueError(f"Unsupported Anny topology {topology!r}; expected one of {sorted(allowed_topologies)}")

    with contextlib.redirect_stdout(io.StringIO()):
        model = anny.create_fullbody_model(
            rig="default",
            topology=topology,
            remove_unattached_vertices=True,
            all_phenotypes=True,
            local_changes=True,
            # issue-385: honour solved height macros above 1.0 (school-age
            # children solve at ~1.16). A no-op for in-range macros, so the
            # adults' bodies are unchanged.
            extrapolate_phenotypes=True,
        )
    model = model.to(dtype=torch.float32, device=torch.device("cpu"))
    pose_parameters = torch.eye(4, dtype=model.dtype, device=model.device).reshape(1, 1, 4, 4).repeat(1, model.bone_count, 1, 1)
    phenotype_kwargs = normalized_anny_phenotype(params, model.phenotype_labels, model.dtype, model.device)
    age_years_case = float(params.get("age", phenotype.get("age", 30)))
    age_solve: Dict[str, Any] = {
        "ageYears": age_years_case,
        "ageMacro": anny_age_for_years(age_years_case),
        "anchorYears": list(AGE_ANCHOR_YEARS),
        "anchorMacros": list(AGE_ANCHOR_MACROS),
        "map": (
            "piecewise-linear interpolation through MakeHuman-anchored "
            "(years, macro) points, clamped to [-1/3, 1] (see T1 comment)"
        ),
    }
    weight_solve = _LAST_WEIGHT_SOLVE_INFO
    gestational_weeks = _gestational_weeks_or_none(params.get("phenotype", {}))
    pregnancy_solve: Optional[Dict[str, Any]] = None
    absolute_check: Optional[Dict[str, Any]] = None
    if gestational_weeks is None:
        local_changes_kwargs = {label: torch.zeros((1,), dtype=model.dtype, device=model.device) for label in model.local_change_labels}
    else:
        target_height_m = float(params.get("phenotype", {}).get("height_cm", 170)) / 100.0
        solved_weights, pregnancy_solve = solve_pregnancy_local_changes(
            model, phenotype_kwargs, gestational_weeks, target_height_m
        )
        local_changes_kwargs = {
            label: torch.tensor([solved_weights[label]], dtype=model.dtype, device=model.device)
            for label in model.local_change_labels
        }
        absolute_check = absolute_pregnancy_check(
            phenotype_kwargs,
            solved_weights[PREGNANCY_LOCAL_CHANGE_LABEL],
            gestational_weeks,
            target_height_m,
        )

    with torch.no_grad():
        output = model(
            pose_parameters=pose_parameters,
            phenotype_kwargs=phenotype_kwargs,
            local_changes_kwargs=local_changes_kwargs,
        )

    vertices = output["vertices"].squeeze(dim=0).cpu()
    faces = model.faces.cpu().tolist()
    target_height = float(params.get("phenotype", {}).get("height_cm", 170)) / 100.0
    transformed, scale, source_height = anny_raw_to_production_vertices(vertices, target_height)

    min_x = min(v[0] for v in transformed)
    max_x = max(v[0] for v in transformed)
    min_y = min(v[1] for v in transformed)
    max_y = max(v[1] for v in transformed)
    width = max(max_x - min_x, 1e-6)
    height = max(max_y - min_y, 1e-6)
    uvs = [((x - min_x) / width, (y - min_y) / height) for x, y, _z in transformed]

    return {
        "vertices": transformed,
        "uvs": uvs,
        "faces": faces,
        "source": {
            "kind": "real_anny_forward_pass",
            "package_path": os.path.abspath(os.path.dirname(anny.__file__)),
            "model": f"anny.create_fullbody_model(default/{topology})",
            "topology": topology,
            "topologyIncludesEyes": "noeyes" not in topology,
            "topologyIncludesTongue": "notongue" not in topology,
            "source_vertex_count": int(vertices.shape[0]),
            "source_face_count": len(faces),
            "source_height": source_height,
            "target_height": target_height,
            "scale": scale,
            "external_network_used": False,
            "model_download_used": False,
            "noncommercial_download_used": False,
        },
        "material_hints": {
            "skin": phenotype.get("skin_tone", "warm_light"),
            "hair": phenotype.get("hair_color", "brown"),
            "sourceTopologyMode": "real_anny_mpfb2_forward_pass_v1",
            "role": role_material_hints(params, phenotype),
        },
        **({"pregnancy_solve": pregnancy_solve} if pregnancy_solve is not None else {}),
        **({"age_solve": age_solve} if age_solve is not None else {}),
        **({"weight_solve": weight_solve} if weight_solve is not None else {}),
        **({"absolute_check": absolute_check} if absolute_check is not None else {}),
    }


def build_source_body(params: Dict[str, Any]) -> Dict[str, Any]:
    if params.get("force_stub_mesh") is True:
        mesh = build_simple_uv_body(params)
        mesh["fallback_reason"] = "force_stub_mesh_param"
        return mesh
    # issue-291/294 refuse gate: a missing OR insufficient phenotype that silently
    # yields a generic adult is how six humanoids became one body (#276). Refuse
    # before any fallback, so even the broken-real-Anny path cannot quietly default.
    phenotype = params.get("phenotype")
    if not phenotype_is_sufficient(phenotype):
        raise SystemExit(
            "REFUSE (issue-294): params carry no phenotype field that drives body geometry "
            "(expected at least one of " + ", ".join(PHENOTYPE_BODY_SHAPE_FIELDS) + "). "
            "Cosmetic/affect fields (flush, hair_color, ...) do not make a body distinguishable "
            "and still yield a generic adult (#276). Author a body-shape field on the scenario "
            "fixture actor record and let orchestrate_character.py resolve it, or pass an "
            "explicit phenotype dict with a body-shape field (force_stub_mesh is the escape hatch)."
        )
    try:
        return build_real_anny_body(params)
    except Exception as exc:
        mesh = build_simple_uv_body(params)
        mesh["fallback_reason"] = f"{exc.__class__.__name__}: {exc}"
        return mesh


def write_obj(mesh: Dict[str, Any], path: str) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    source_kind = mesh.get("source", {}).get("kind") if isinstance(mesh.get("source"), dict) else "stub"
    mtl_path = os.path.join(os.path.dirname(path) or ".", "anny_stub.mtl")
    with open(mtl_path, "w") as mtl:
        mtl.write("newmtl skin\n")
        mtl.write("Kd 0.82 0.66 0.56\n")
        mtl.write("Ks 0.12 0.10 0.08\n")
        mtl.write("Ns 24\n")
        mtl.write("d 1.0\n")
    with open(path, "w") as f:
        f.write(f"# OpenClinXR Anny source mesh ({source_kind})\n")
        f.write("mtllib anny_stub.mtl\n")
        for (x, y, z), (u, v) in zip(mesh["vertices"], mesh["uvs"]):
            f.write(f"v {x:.6f} {y:.6f} {z:.6f}\n")
            f.write(f"vt {u:.6f} {v:.6f}\n")
        f.write("usemtl skin\n")
        for face in mesh["faces"]:
            # OBJ is 1-based and Blender accepts triangles or quads.
            refs = " ".join(f"{int(index)+1}/{int(index)+1}" for index in face)
            f.write(f"f {refs}\n")


def write_manifest(params: Dict[str, Any], mesh: Dict[str, Any], out_path: str, obj_path: str) -> None:
    source = mesh.get("source") if isinstance(mesh.get("source"), dict) else {}
    uses_real_anny = source.get("kind") == "real_anny_forward_pass"
    fallback_reason: Optional[str] = mesh.get("fallback_reason") if isinstance(mesh.get("fallback_reason"), str) else None
    pregnancy_solve = mesh.get("pregnancy_solve") if isinstance(mesh.get("pregnancy_solve"), dict) else None
    age_solve = mesh.get("age_solve") if isinstance(mesh.get("age_solve"), dict) else None
    weight_solve = mesh.get("weight_solve") if isinstance(mesh.get("weight_solve"), dict) else None
    absolute_check = mesh.get("absolute_check") if isinstance(mesh.get("absolute_check"), dict) else None
    manifest = {
        "schema_version": "openclinxr.anny-source-manifest.v1",
        "generator": "tools/openclinxr/asset-pipeline/anny/generate_mesh.py",
        "source_kind": "real_anny_candidate_unverified" if uses_real_anny else "anny_compatible_stub_mesh",
        "generator_mode": "real_anny_local_forward_pass" if uses_real_anny else "stub",
        "uses_real_anny_forward_pass": uses_real_anny,
        "real_anny_weights_used": False,
        "fallback_active": not uses_real_anny,
        **({"fallback_reason": fallback_reason} if fallback_reason else {}),
        "input_params": params,
        "output": {
            "obj_path": os.path.abspath(obj_path),
            "vertex_count": len(mesh["vertices"]),
            "face_count": len(mesh["faces"]),
            "has_uvs": True,
            "source_topology_mode": mesh.get("material_hints", {}).get("sourceTopologyMode", "unknown"),
            "uv_coverage_note": "planar normalized review UVs over real Anny source mesh" if uses_real_anny else "smooth local UV ellipsoid/capsule unwrap for head/torso/limbs; production Anny produces production unwraps",
        },
        "anny_forward_pass": source if uses_real_anny else None,
        "phenotype_summary": params.get("phenotype", {}),
        "material_hints": mesh.get("material_hints", {}),
        **({"pregnancySolve": pregnancy_solve} if pregnancy_solve is not None else {}),
        **({"ageSolve": age_solve} if age_solve is not None else {}),
        **({"weightSolve": weight_solve} if weight_solve is not None else {}),
        **({"absoluteCheck": absolute_check} if absolute_check is not None else {}),
        "not_evidence_for": [
            *([] if uses_real_anny else ["real_anny_model_output"]),
            "b_plus_visual_realism_gate",
            "production_asset_readiness",
            "quest_readiness",
        ],
        "notes": [
            "This source OBJ came from a local Anny forward pass using bundled package data; no external provider, credential, paid API, model download, or noncommercial download helper was used." if uses_real_anny else "This is a deterministic stub so the rest of the pipeline (Blender rigging + texturing) can be exercised without the real Anny package path.",
            "This remains a quarantined source candidate and is not a B+ realism, production, Quest, learner, clinical, or scoring readiness claim.",
            "The produced OBJ + this manifest are the handoff into the headless Blender stage (automate_blender.py).",
        ],
    }
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w") as f:
        json.dump(manifest, f, indent=2)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--params", required=True, help="JSON string or @path/to/params.json with age, body_profile, pose, phenotype, etc.")
    ap.add_argument("--output", required=True, help="Path to write the .obj (Anny base mesh with UVs)")
    ap.add_argument("--manifest", required=True, help="Path to write the Anny source manifest (provenance + params)")
    ap.add_argument("--gltf", required=False, help="Deprecated compatibility option; ignored because automate_blender.py produces the final GLB")
    args = ap.parse_args()

    params = parse_params(args.params)
    mesh = build_source_body(params)

    write_obj(mesh, args.output)
    write_manifest(params, mesh, args.manifest, args.output)

    print(f"[anny] wrote base mesh with UVs: {args.output}")
    print(f"[anny] wrote manifest: {args.manifest}")
    if args.gltf:
        print(f"[anny] --gltf ignored: final GLB is produced by automate_blender.py ({args.gltf})")
    print("[anny] ready for headless Blender rigging + StableGen/ComfyUI texturing stage.")


if __name__ == "__main__":
    main()
