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
import sys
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
# OBJ): the waist is anny.Anthropometry's defined waist vertex ring (the
# WHO-site analogue), weight 0 vs pregnant with every phenotype held fixed.
# The old site -- min hull girth height on the weight-0 body -- lies above
# the bump on the adult body and solved 2.5625 (Anny's own waist tape went
# 81.47 -> 124.97 cm, MINT z = 3.26); the ring site caps at the authored
# maximum 1.0 with the residual recorded (34 wk ships 1.0 at ~1.171 against
# the 1.190 target). Hip height = MAXIMUM torso convex-hull girth within
# 0.44-0.54 on the weight-0 body, measured at the same height on both
# bodies; the contour is built from torso-triangle/plane intersections
# rather than binned vertices: on this mesh a +-6 mm vertex bin resolves
# partial rings (measured 53 cm vs 68 cm on adjacent 5 mm steps at the
# waist), so binning cannot hold the 0.005 solve tolerance; the triangle
# contour is the same tape quantity without binning quantization.
# Symphysis-fundal height is REPORTED only (never solved): the
# straight-line distance on the anterior midline from the hip-height surface
# point to the highest point whose forward displacement vs weight 0 exceeds
# 5 mm, for comparison with INTERGROWTH-21st (median 33.2 cm at 34 wk,
# 3rd-97th 29.5-36.5; Papageorghiou BMJ 2016;355:i5662). It is labelled
# approximate: a mesh distance, not a clinical measurement.
# ---------------------------------------------------------------------------

PREGNANCY_LOCAL_CHANGE_LABEL = "stomach-pregnant-incr"
# aisha-anny T0: the weight cap is the authored local-change maximum 1.0. The
# old 3.0 ceiling let the min-girth site solve to 2.5625 (far past authored
# 1.0) and put Anny's own Anthropometry waist at 124.97 cm (MINT z = 3.26).
# The solve below measures the waist with Anny's defined waist vertex ring
# (the WHO-site analogue) and caps at 1.0 with the residual recorded; when the
# cap binds the manifest carries capped=True instead of a silently
# extrapolated belly.
PREGNANCY_MAX_WEIGHT = 1.0
PREGNANCY_RATIO_TOL = 0.005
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

# ---------------------------------------------------------------------------
# aisha-anny T1: the bust grows with pregnancy (breast growth is real; what
# was wrong in #581 was widening the ribcage). Cupsize is solved, gestation-
# gated like the weight and belly solves, so every other actor stays
# byte-identical.
#
# Target (Wunderle et al., Sci Rep 2020;10:5171, PMC7083828, CGATE cohort,
# n=100, age 32.2+-4.2, BMI 23.5+-3.9, upright optical 3D surface scan
# BreastSCAN3D): breast volume 413.1 mL (SD 226.7) at gestational week 12,
# 511.6 mL (SD 245.6) at week 40. Target ratio at week w:
# r_b(w) = (413.1 + (w-12)/28*98.5)/413.1, i.e. 1.187 at 34 wk. Laterality is
# unstated, so the ratio alone is solved. 1.187 is relative to week 12:
# breasts grow in the first trimester, so it is a LOWER BOUND against
# non-pregnant, recorded as such in the manifest and the case comment.
#
# Breast volume on the guide body = anny.Anthropometry(model).volume(body) -
# volume(same body with cupsize phenotype = 0), every other phenotype and
# local change held fixed, stature-solved body. Bisection in [c0, 1.0] where
# c0 is the value normalized_anny_phenotype gives today (0.35 for adults);
# cap at 1.0 with the residual recorded, no extrapolation. The underbust
# guard (min torso girth between waist and bust heights changes < 1% between
# the c0 belly-0 body and the cupsize-solved belly-0 body) proves the solve
# grew the bust, not the ribcage.
# ---------------------------------------------------------------------------

BREAST_WEEK_LO_ML = 413.1
BREAST_WEEK_HI_ML = 511.6
BREAST_WEEK_LO = 12.0
BREAST_WEEK_HI = 40.0
BREAST_RATIO_TOL = 0.005
BREAST_BISECT_ITERS = 25
BREAST_MAX_CUP = 1.0
BREAST_BUST_FRAC_RANGE = (0.70, 0.78)
BREAST_GIRTH_FRAC_STEP = 0.005
BREAST_FLATNESS_CAP = 1.03  # cupsize-0 bust over underbust; above this the zero-cup chest is not flat
BREAST_UNDERBUST_CHANGE_CAP = 0.01
BREAST_CITATION = (
    "Wunderle et al., Sci Rep 2020;10:5171, PMC7083828 (CGATE cohort, n=100, "
    "age 32.2+-4.2, BMI 23.5+-3.9, upright optical 3D surface scan "
    "BreastSCAN3D): breast volume 413.1 mL (SD 226.7) at gestational week 12, "
    "511.6 mL (SD 245.6) at week 40."
)
BREAST_LOWER_BOUND_NOTE = (
    "Target ratio is relative to week 12; breasts grow in the first "
    "trimester, so 1.187 at 34 wk is a LOWER BOUND against non-pregnant."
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


def breast_target_ratio(gestational_weeks: float) -> float:
    """Breast-volume target ratio r_b(w) from the Wunderle CGATE means.

    Refuses loudly outside the measured [12, 40] week band: extrapolating
    beyond Table week 12/40 would invent the target the solve is measured
    against. 1.187 at 34 wk is relative to week 12 (a lower bound against
    non-pregnant), not to conception.
    """
    if math.isnan(gestational_weeks) or not BREAST_WEEK_LO <= gestational_weeks <= BREAST_WEEK_HI:
        raise SystemExit(
            "REFUSE (aisha-anny T1): gestational_weeks "
            f"{gestational_weeks!r} is outside the measured Wunderle band "
            f"[{BREAST_WEEK_LO:g}, {BREAST_WEEK_HI:g}] wk; the breast-volume "
            "target cannot be interpolated there."
        )
    return (
        BREAST_WEEK_LO_ML
        + (gestational_weeks - BREAST_WEEK_LO)
        / (BREAST_WEEK_HI - BREAST_WEEK_LO)
        * (BREAST_WEEK_HI_ML - BREAST_WEEK_LO_ML)
    ) / BREAST_WEEK_LO_ML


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
    gestation_state: Tuple[Any, Any],
    phenotype_kwargs: Any,
    gestational_weeks: float,
    target_height_m: float,
) -> Tuple[Dict[str, float], Dict[str, Any]]:
    """Bisect stomach-pregnant-incr so the Anthropometry waist ratio hits r(GA).

    T0 site: the waist is anny.Anthropometry's defined waist vertex ring (the
    WHO-site analogue), measured in the production frame with every phenotype
    held fixed; ratio = waist(pregnant)/waist(weight 0). The old site -- the
    height of minimum hull girth on the weight-0 body -- lies above the bump
    on the adult body, so it solved 2.5625 and put Anny's own waist tape at
    124.97 cm (MINT z = 3.26).

    Caps at the authored local-change maximum 1.0 with the residual recorded,
    never extrapolated: when the cap binds the manifest carries capped=True
    (34 wk needs ~1.09 for 1.190 and ships 1.0 at ~1.171). The hip
    counterweight and the reported-only sfh stay hull-based, as before.
    """
    import numpy as np
    import torch

    model, anthropometry = gestation_state
    target_ratio = mint_waist_cm(gestational_weeks) / MINT_WAIST_W15_CM
    tri_kwargs = {
        label: phenotype_kwargs[label]
        for label in model.phenotype_labels
        if label in phenotype_kwargs
    }
    torso_mask = _torso_vertex_mask(model)
    faces = np.asarray(model.faces.cpu())
    torso_trimask = _torso_face_mask(torso_mask, faces)

    def scaled(weight: float) -> Any:
        raw = _forward_rest_vertices_m(model, tri_kwargs, weight)
        transformed, _, _ = anny_raw_to_production_vertices(raw, target_height_m)
        return np.array(transformed)

    def ring_girth_m(xyz: Any) -> float:
        return float(
            anthropometry.waist_circumference(
                torch.tensor(xyz, dtype=torch.float32).unsqueeze(0)
            )
        )

    resting = scaled(0.0)
    stature_m = target_height_m
    ring_indices = np.asarray(anthropometry.waist_vertex_indices)
    waist_h_m = float(resting[ring_indices][:, 1].mean())
    waist_rest_m = ring_girth_m(resting)
    hip_fracs = np.arange(
        PREGNANCY_HIP_FRAC_RANGE[0], PREGNANCY_HIP_FRAC_RANGE[1] + 1e-9, PREGNANCY_FRAC_STEP
    )
    hip_frac = max(
        ((frac, _girth_at_height_m(resting, faces, torso_trimask, frac * stature_m)) for frac in hip_fracs),
        key=lambda item: item[1],
    )[0]
    hip_h_m = float(hip_frac) * stature_m
    hip_rest_m = _girth_at_height_m(resting, faces, torso_trimask, hip_h_m)

    def waist_ratio(weight: float) -> float:
        return ring_girth_m(scaled(weight)) / waist_rest_m

    if waist_ratio(PREGNANCY_MAX_WEIGHT) < target_ratio - PREGNANCY_RATIO_TOL:
        # Capped, not refused: the authored maximum binds, so 1.0 ships with
        # the residual recorded (same shape as the BMI weight-solve cap).
        solved_weight = PREGNANCY_MAX_WEIGHT
        capped = True
    else:
        lo, hi = 0.0, PREGNANCY_MAX_WEIGHT
        for _ in range(PREGNANCY_BISECT_ITERS):
            mid = (lo + hi) / 2.0
            if waist_ratio(mid) < target_ratio:
                lo = mid
            else:
                hi = mid
        solved_weight = (lo + hi) / 2.0
        capped = False
    solved = scaled(solved_weight)
    achieved_waist = ring_girth_m(solved) / waist_rest_m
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
        "residual": target_ratio - achieved_waist,
        "capped": capped,
        "achievedHipRatio": achieved_hip,
        "waistGirthCm": {
            "weight0": waist_rest_m * 100.0,
            "solved": ring_girth_m(solved) * 100.0,
        },
        "hipGirthCm": {
            "weight0": hip_rest_m * 100.0,
            "solved": _girth_at_height_m(solved, faces, torso_trimask, hip_h_m) * 100.0,
        },
        "waistHeightM": waist_h_m,
        "hipHeightM": hip_h_m,
        "waistHeightStatureFraction": waist_h_m / stature_m,
        "hipHeightStatureFraction": float(hip_frac),
        "sfhApproxCm": sfh_approx_cm,
        "sfhBaseHeightM": sfh_base_h_m,
        "sfhNote": "approximate mesh distance for INTERGROWTH-21st comparison only, not a clinical measurement",
        "method": (
            "bisection on stomach-pregnant-incr (MakeHuman target bundled in "
            "anny/data/mpfb2, CC0), capped at the authored maximum 1.0 with "
            "the residual recorded; waist = anny.Anthropometry's defined "
            "waist vertex ring (WHO-site analogue) in the production frame, "
            "weight 0 vs pregnant with every phenotype held fixed; hip = max "
            "torso convex-hull girth in 0.44-0.54 stature with the "
            "arm/hand-excluding dominant-bone mask, never an x cut"
        ),
        "citations": [MINT_CITATION, SFH_CITATION],
    }
    return weights, info


_GESTATION_SOLVE_STATES: Dict[str, Tuple[Any, Any]] = {}  # topology -> (triangulated model + local changes + all phenotypes, Anthropometry)


def _gestation_solve_state(topology: str) -> Tuple[Any, Any]:
    """Lazily create the (triangulated model, Anthropometry) pair the
    gestation-gated solves measure with, keyed by topology.

    Triangulated production topology with all phenotypes and local changes,
    so it carries the cupsize axis (which _height_solve_state lacks) and
    poses the solved pregnant belly (which _height_solve_state cannot).
    Separate from _height_solve_state so the shared height/BMI solve contract
    is untouched, and instantiated only on the gestation path, so every
    actor without gestational_weeks is byte-identical to before.
    """
    if topology not in _GESTATION_SOLVE_STATES:
        import anny
        with contextlib.redirect_stdout(io.StringIO()):
            model = anny.create_fullbody_model(
                topology=topology,
                remove_unattached_vertices=True,
                triangulate_faces=True,
                extrapolate_phenotypes=True,
                local_changes=True,
                all_phenotypes=True,
            )
        _GESTATION_SOLVE_STATES[topology] = (model, anny.Anthropometry(model))
    return _GESTATION_SOLVE_STATES[topology]


def _gestation_forward(
    model: Any,
    anthropometry: Any,
    values: Dict[str, float],
    cupsize: float,
    belly_weight: float,
    height_macro: float,
    target_height_m: float,
) -> Tuple[Any, float]:
    """Forward the gestation solve-state model; return (production-frame xyz, whole-body volume m^3).

    `values` carries the solved BMI phenotype; only cupsize/height vary per
    probe. The body is scaled to the authored stature (the production frame),
    so volumes are comparable across cupsize probes: a stature-solved body.
    """
    import numpy as np
    import torch

    kw = dict(values)
    kw["cupsize"] = cupsize
    kw["height"] = height_macro
    phenotype_kwargs = {
        label: torch.tensor([kw[label]], dtype=model.dtype, device=model.device)
        for label in model.phenotype_labels
        if label in kw
    }
    local_changes_kwargs = {
        label: torch.zeros((1,), dtype=model.dtype, device=model.device)
        for label in model.local_change_labels
    }
    if PREGNANCY_LOCAL_CHANGE_LABEL in local_changes_kwargs:
        local_changes_kwargs[PREGNANCY_LOCAL_CHANGE_LABEL] = torch.tensor(
            [belly_weight], dtype=model.dtype, device=model.device
        )
    pose_parameters = torch.eye(4, dtype=model.dtype, device=model.device).reshape(1, 1, 4, 4).repeat(
        1, model.bone_count, 1, 1
    )
    with torch.no_grad():
        out = model(
            pose_parameters=pose_parameters,
            phenotype_kwargs=phenotype_kwargs,
            local_changes_kwargs=local_changes_kwargs,
        )
    raw = out["vertices"].squeeze(dim=0).cpu()
    transformed, _, _ = anny_raw_to_production_vertices(raw, target_height_m)
    xyz = np.array(transformed)
    volume_m3 = float(
        anthropometry.volume(torch.tensor(xyz, dtype=torch.float32).unsqueeze(0))
    )
    return xyz, volume_m3


_LAST_BREAST_SOLVE_INFO: Optional[Dict[str, Any]] = None  # set when the gestation-gated cupsize solve runs


def _solve_breast_cupsize(
    values: Dict[str, float],
    gestational_weeks: float,
    height_cm: float,
    target_height_m: float,
    topology: str,
) -> Tuple[float, Dict[str, Any]]:
    """Bisect the Anny cupsize macro so the breast-volume ratio hits r_b(GA).

    Breast volume at cupsize c = whole-body volume(c) minus whole-body
    volume(cupsize 0), every other phenotype and local change held fixed
    (belly 0), stature-solved body. Bisection in [c0, 1.0] where c0 is the
    value normalized_anny_phenotype maps today; caps at the authored maximum
    1.0 with the residual recorded, no extrapolation.

    Returns (solved cupsize, info). The info carries the tri-state
    production-frame bodies at cupsize 0/c0/solved (belly 0) for the
    regional cross-check the caller computes once the underbust plane is
    measured; those arrays never reach the manifest (not JSON-serializable).
    """
    import numpy as np

    model, anthropometry = _gestation_solve_state(topology)
    c0 = float(values["cupsize"])
    target_ratio = breast_target_ratio(gestational_weeks)
    # The height contract state drops cupsize, so one macro serves every cup
    # probe: stature is held constant while only the bust varies.
    height_macro = _solve_height_macro(dict(values), height_cm)

    xyz_0, vol_0 = _gestation_forward(
        model, anthropometry, values, 0.0, 0.0, height_macro, target_height_m
    )
    xyz_c0, vol_c0 = _gestation_forward(
        model, anthropometry, values, c0, 0.0, height_macro, target_height_m
    )
    breast_c0_m3 = vol_c0 - vol_0

    def breast_ratio(cupsize: float) -> float:
        _, vol = _gestation_forward(
            model, anthropometry, values, cupsize, 0.0, height_macro, target_height_m
        )
        return (vol - vol_0) / breast_c0_m3

    achieved_hi = breast_ratio(BREAST_MAX_CUP)
    if achieved_hi < target_ratio - BREAST_RATIO_TOL:
        solved = BREAST_MAX_CUP
        achieved = achieved_hi
        capped = True
    else:
        lo, hi = c0, BREAST_MAX_CUP
        for _ in range(BREAST_BISECT_ITERS):
            mid = (lo + hi) / 2.0
            if breast_ratio(mid) < target_ratio:
                lo = mid
            else:
                hi = mid
        solved = (lo + hi) / 2.0
        achieved = breast_ratio(solved)
        capped = False
    xyz_solved, vol_solved = _gestation_forward(
        model, anthropometry, values, solved, 0.0, height_macro, target_height_m
    )
    info: Dict[str, Any] = {
        "targetRatio": target_ratio,
        "c0": c0,
        "solvedCupsize": solved,
        "achievedRatio": achieved,
        "residual": target_ratio - achieved,
        "capped": capped,
        "breastVolumeMl": {
            "cupsize0": 0.0,
            "c0": breast_c0_m3 * 1e6,
            "solved": (vol_solved - vol_0) * 1e6,
        },
        "wholeBodyVolumeLMl": {
            "cupsize0": vol_0 * 1e3,
            "c0": vol_c0 * 1e3,
            "solved": vol_solved * 1e3,
        },
        "method": (
            "bisection on the Anny cupsize macro against the breast-volume "
            "ratio (whole-body Anthropometry.volume(c) minus volume(cupsize "
            "0), belly 0, stature-solved body); capped at the authored "
            "maximum 1.0, residual recorded, no extrapolation"
        ),
        "citations": [BREAST_CITATION],
        "_tri_xyz_0": xyz_0,
        "_tri_xyz_c0": xyz_c0,
        "_tri_xyz_solved": xyz_solved,
        "_tri_faces": np.asarray(model.faces.cpu()),
        "_heightMacro": height_macro,
    }
    return solved, info


def absolute_pregnancy_check(
    phenotype_kwargs: Any,
    pregnant_weight: float,
    gestational_weeks: float,
    target_height_m: float,
    gestation_state: Tuple[Any, Any],
) -> Dict[str, Any]:
    """REPORTED-ONLY absolute waist check (never solved).

    Measures the solved pregnant waist with anny.Anthropometry's own waist
    ring on the triangulated gestation solve-state model (solved phenotype,
    solved cupsize, and solved stomach-pregnant-incr weight, scaled to the
    authored stature, so it describes the shipped body in the production
    frame) and reports it beside the MINT cohort mean at the case's week --
    linear 25->35 wk interpolation, SD 7.1 cm at 35 wk -- as a z-score. A
    large |z| does not refuse: the relative solve above is the gate, this
    number is context.
    """
    import torch

    model, anthropometry = gestation_state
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


def _production_forward_xyz(
    model: Any,
    pose_parameters: Any,
    phenotype_kwargs: Any,
    cupsize: float,
    belly_weight: float,
    target_height_m: float,
) -> Any:
    """Production-frame verts for one (cupsize, belly) state (gestation path only).

    Every other phenotype is held at the solved values carried by
    phenotype_kwargs; only cupsize and the stomach-pregnant-incr weight vary.
    """
    import numpy as np
    import torch

    kwargs = dict(phenotype_kwargs)
    kwargs["cupsize"] = torch.tensor([cupsize], dtype=model.dtype, device=model.device)
    local_changes_kwargs = {
        label: (
            torch.tensor([belly_weight], dtype=model.dtype, device=model.device)
            if label == PREGNANCY_LOCAL_CHANGE_LABEL
            else torch.zeros((1,), dtype=model.dtype, device=model.device)
        )
        for label in model.local_change_labels
    }
    with torch.no_grad():
        out = model(
            pose_parameters=pose_parameters,
            phenotype_kwargs=kwargs,
            local_changes_kwargs=local_changes_kwargs,
        )
    raw = out["vertices"].squeeze(dim=0).cpu()
    transformed, _, _ = anny_raw_to_production_vertices(raw, target_height_m)
    return np.array(transformed)


def _signed_tet_sum_above_plane_m3(tri_xyz: Any, faces: Any, plane_h_m: float) -> float:
    """Sum of signed tetra volumes for triangles with centroid above a plane.

    float64 numpy reduction (deterministic); not a closed-mesh volume, but the
    same triangle set is differenced across cupsize states, so the delta
    isolates the regional change above the plane.
    """
    import numpy as np

    tri = np.asarray(tri_xyz)[np.asarray(faces)]
    sel = tri[:, :, 1].mean(axis=1) > plane_h_m
    corner = tri[sel]
    if corner.shape[0] == 0:
        return 0.0
    cross = np.cross(corner[:, 0, :], corner[:, 1, :])
    return float((cross * corner[:, 2, :]).sum() / 6.0)


def _assemble_breast_solve(
    model: Any,
    pose_parameters: Any,
    phenotype_kwargs: Any,
    breast_core: Dict[str, Any],
    pregnancy_solve: Dict[str, Any],
    shipped_xyz: Any,
    target_height_m: float,
    stature_m: float,
) -> Dict[str, Any]:
    """Bust/underbust girths on production-frame bodies + regional cross-check.

    The guard pair is cup-isolating: (c0, belly 0) vs (solved cup, belly 0).
    The underbust must change < 1% between exactly these two, proving the
    cupsize solve grew the bust, not the ribcage (#581 was a ribcage
    widening). The shipped (solved cup, solved belly) bust/underbust are
    reported alongside for transparency: the belly fills the lower band, so
    that comparison is belly-driven, not a cup defect.
    """
    import numpy as np

    c0 = float(breast_core["c0"])
    solved_cup = float(breast_core["solvedCupsize"])
    torso_mask = _torso_vertex_mask(model)
    faces = np.asarray(model.faces.cpu())
    torso_trimask = _torso_face_mask(torso_mask, faces)

    def profile(xyz: Any, lo_f: float, hi_f: float) -> Dict[float, float]:
        fracs = np.arange(lo_f, hi_f + 1e-12, BREAST_GIRTH_FRAC_STEP)
        return {
            round(float(frac), 4): _girth_at_height_m(
                xyz, faces, torso_trimask, float(frac) * stature_m
            )
            * 100.0
            for frac in fracs
        }

    ring_h_m = float(pregnancy_solve["waistHeightM"])

    ref_xyz = _production_forward_xyz(
        model, pose_parameters, phenotype_kwargs, c0, 0.0, target_height_m
    )
    sol0_xyz = _production_forward_xyz(
        model, pose_parameters, phenotype_kwargs, solved_cup, 0.0, target_height_m
    )
    cup0_xyz = _production_forward_xyz(
        model, pose_parameters, phenotype_kwargs, 0.0, 0.0, target_height_m
    )

    def bust_and_underbust(xyz: Any) -> Dict[str, float]:
        bust_prof = profile(xyz, BREAST_BUST_FRAC_RANGE[0], BREAST_BUST_FRAC_RANGE[1])
        bust_f = max(bust_prof, key=bust_prof.get)
        ub_prof = profile(xyz, ring_h_m / stature_m, bust_f)
        ub_f = min(ub_prof, key=ub_prof.get)
        return {
            "bustCm": float(bust_prof[bust_f]),
            "bustStatureFraction": float(bust_f),
            "bustHeightM": float(bust_f) * stature_m,
            "underbustCm": float(ub_prof[ub_f]),
            "underbustStatureFraction": float(ub_f),
            "underbustHeightM": float(ub_f) * stature_m,
        }

    ref = bust_and_underbust(ref_xyz)
    sol0 = bust_and_underbust(sol0_xyz)
    cup0 = bust_and_underbust(cup0_xyz)
    shipped = bust_and_underbust(np.asarray(shipped_xyz))

    underbust_change = (sol0["underbustCm"] - ref["underbustCm"]) / ref["underbustCm"]
    if abs(underbust_change) > BREAST_UNDERBUST_CHANGE_CAP:
        raise SystemExit(
            "REFUSE (aisha-anny T1): cupsize solve moved the underbust "
            f"{underbust_change * 100.0:.3f}% "
            f"({ref['underbustCm']:.3f} -> {sol0['underbustCm']:.3f} cm), above the "
            f"{BREAST_UNDERBUST_CHANGE_CAP * 100.0:.0f}% ribcage guard: the bust growth "
            "widened the ribcage (#581). Numbers reported, no tuning."
        )

    flatness = cup0["bustCm"] / cup0["underbustCm"]
    flat = flatness <= BREAST_FLATNESS_CAP

    # Regional cross-check on the tri-state bodies (same production frame):
    # volume above the reference underbust plane, cupsize-0 region subtracted.
    plane_h_m = float(ref["underbustHeightM"])
    tri_faces = np.asarray(breast_core["_tri_faces"])
    region_0 = _signed_tet_sum_above_plane_m3(breast_core["_tri_xyz_0"], tri_faces, plane_h_m)
    region_c0 = _signed_tet_sum_above_plane_m3(breast_core["_tri_xyz_c0"], tri_faces, plane_h_m)
    region_sol = _signed_tet_sum_above_plane_m3(breast_core["_tri_xyz_solved"], tri_faces, plane_h_m)
    regional_c0_ml = (region_c0 - region_0) * 1e6
    regional_sol_ml = (region_sol - region_0) * 1e6
    regional_ratio = regional_sol_ml / regional_c0_ml
    whole_sol_ml = float(breast_core["breastVolumeMl"]["solved"])
    regional_agreement_ml = abs(regional_sol_ml - whole_sol_ml)
    if flat:
        volume_method = (
            "whole-body Anthropometry.volume difference drove the bisection: "
            "the zero-cup chest is flat "
            f"(cupsize-0 bust/underbust = {flatness:.4f} <= {BREAST_FLATNESS_CAP}), "
            "so V(c) - V(0) isolates the breast."
        )
    else:
        volume_method = (
            "whole-body Anthropometry.volume difference drove the bisection; "
            "the zero-cup chest is not flat "
            f"(cupsize-0 bust/underbust = {flatness:.4f} > {BREAST_FLATNESS_CAP}), "
            "so the regional above-underbust integral (same cupsize-0 region "
            "subtracted) is reported as a cross-check and agrees to within "
            f"{regional_agreement_ml:.2f} mL "
            f"(regional ratio {regional_ratio:.5f} vs whole-body "
            f"{breast_core['achievedRatio']:.5f})."
        )

    shipped_ub_change = (shipped["underbustCm"] - ref["underbustCm"]) / ref["underbustCm"]
    return {
        "citation": BREAST_CITATION,
        "targetNote": BREAST_LOWER_BOUND_NOTE,
        "gestationalWeeks": float(pregnancy_solve["gestationalWeeks"]),
        "targetRatio": float(breast_core["targetRatio"]),
        "baselineWeek12Ml": BREAST_WEEK_LO_ML,
        "week40Ml": BREAST_WEEK_HI_ML,
        "c0": c0,
        "solvedCupsize": solved_cup,
        "achievedRatio": float(breast_core["achievedRatio"]),
        "residual": float(breast_core["residual"]),
        "capped": bool(breast_core["capped"]),
        "breastVolumeMl": {
            "cupsize0": 0.0,
            "c0": float(breast_core["breastVolumeMl"]["c0"]),
            "solved": whole_sol_ml,
        },
        "regionVolumeAboveUnderbustLMl": {
            "cupsize0": region_0 * 1e3,
            "c0": region_c0 * 1e3,
            "solved": region_sol * 1e3,
        },
        "regionalBreastVolumeMl": {
            "c0": regional_c0_ml,
            "solved": regional_sol_ml,
        },
        "regionalAchievedRatio": float(regional_ratio),
        "underbustPlaneHeightM": plane_h_m,
        "volumeMethod": volume_method,
        "bustGirthCm": {
            "nonPregnant": ref["bustCm"],
            "solved": sol0["bustCm"],
        },
        "underbustGirthCm": {
            "nonPregnant": ref["underbustCm"],
            "solved": sol0["underbustCm"],
        },
        "underbustChangePct": underbust_change * 100.0,
        "bustHeightM": {
            "nonPregnant": ref["bustHeightM"],
            "solved": sol0["bustHeightM"],
        },
        "cupsizeZeroBustGirthCm": cup0["bustCm"],
        "cupsizeZeroUnderbustGirthCm": cup0["underbustCm"],
        "flatnessRatioCup0BustOverUnderbust": float(flatness),
        "flatZeroCupChest": bool(flat),
        "shippedBustGirthCm": shipped["bustCm"],
        "shippedUnderbustGirthCm": shipped["underbustCm"],
        "shippedUnderbustChangePct": shipped_ub_change * 100.0,
        "shippedNote": (
            "shipped state carries the solved belly, which fills the lower "
            "underbust band; its underbust change vs non-pregnant is "
            "belly-driven, not a cup defect (cup-isolated change above)."
        ),
        "method": (
            "convex-hull torso girths on production-frame bodies (arm/hand "
            "vertices excluded by dominant skinning bone, never by x cut); "
            "bust = max girth in 0.70-0.78 stature, underbust = min girth "
            "between the Anthropometry waist-ring height and the bust height; "
            "cup-isolating pair (c0 vs solved cup, both belly 0) guards the "
            "ribcage, shipped pair reported for transparency"
        ),
        "citations": [BREAST_CITATION],
    }


def _phenotype_macros_module():
    """CH2b: the one age/weight decision home (body_param/phenotype_macros.py),
    loaded by path the same way the MPFB materializer loads it — no second copy."""
    body_param = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "..",
        "packages", "openclinxr", "factory-stations", "src", "body_param",
    )
    body_param = os.path.normpath(body_param)
    if body_param not in sys.path:
        sys.path.insert(0, body_param)
    import phenotype_macros

    return phenotype_macros


def _weight_volume_probe(values: Dict[str, float], weight_macro: float, height_cm_or_none: Optional[float]) -> float:
    """Closed helper-free body volume in litres for `values` at `weight_macro`.

    Height is re-solved inside the probe when the case authors a stature
    (same discipline as _weight_probe); volume is anny.Anthropometry.volume
    of the triangulated solve-state body, in m³ × 1000."""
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
    return float(anthropometry.volume(out["rest_vertices"])) * 1000.0


_FAT_SOLVE_MODEL: Optional[Any] = None  # CH2c: all-phenotype model (fat locals live there)


def _fat_solve_model() -> Any:
    """The all-phenotype Anny model used by the CH2c fat-stage volume probe
    and by the production forward (same shape/local labels as
    build_real_anny_body's model)."""
    global _FAT_SOLVE_MODEL
    if _FAT_SOLVE_MODEL is None:
        import anny

        with contextlib.redirect_stdout(io.StringIO()):
            _FAT_SOLVE_MODEL = anny.create_fullbody_model(
                triangulate_faces=True,
                extrapolate_phenotypes=True,
                all_phenotypes=True,
                local_changes=True,
            )
    return _FAT_SOLVE_MODEL


def _weight_volume_probe_fat(values: Dict[str, float], weight_macro: float, fat_scale: float, height_cm_or_none: Optional[float]) -> float:
    """CH2c: closed body volume in litres at (weight_macro, fat_scale) on the
    all-phenotype model — the fat/measure locals at one uniform scale plus
    the weight macro (extrapolated past 1.0 by extrapolate_phenotypes).
    Height macro is solved on the 6-label state exactly as the production
    forward resolves it, then the all-model forward carries it."""
    import numpy as np
    import torch

    macros = _phenotype_macros_module()
    kw6 = {label: float(values[label]) for label in ("gender", "age", "muscle", "weight", "proportions") if label in values}
    kw6["weight"] = weight_macro
    height_macro = _solve_height_macro(kw6, height_cm_or_none) if height_cm_or_none is not None else float(values.get("height", 0.5))
    model = _fat_solve_model()
    phenotype_kwargs = {
        label: torch.tensor([float(values.get(label, 0.5))], dtype=model.dtype, device=model.device)
        for label in model.phenotype_labels
        if label in values
    }
    phenotype_kwargs["weight"] = torch.tensor([weight_macro], dtype=model.dtype, device=model.device)
    phenotype_kwargs["height"] = torch.tensor([height_macro], dtype=model.dtype, device=model.device)
    local_changes_kwargs = {
        label: torch.tensor([fat_scale if label in macros.CHILD_FAT_LABELS else 0.0], dtype=model.dtype, device=model.device)
        for label in model.local_change_labels
    }
    with torch.no_grad():
        out = model.forward(phenotype_kwargs=phenotype_kwargs, local_changes_kwargs=local_changes_kwargs)
    verts = np.asarray(out["rest_vertices"]).reshape(-1, 3)
    faces = np.asarray(model.faces.cpu())
    a, b, c = verts[faces[:, 0]], verts[faces[:, 1]], verts[faces[:, 2]]
    volume_m3 = abs(float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum()) / 6.0)
    return volume_m3 * 1000.0


def authored_body_age(params: Dict[str, Any]) -> Any:
    """The age this body is built at; refuses one below 6 or not a usable number."""
    phenotype = params.get("phenotype", {})
    # CH2b: the one age decision (phenotype_macros.authored_age_classification).
    # An ABSENT age keeps the legacy adult default 30 (byte-identical adult
    # path); a PRESENT age that is text/null/NaN refuses plainly instead of
    # raising TypeError or silently reading as an adult, and under-6 refuses.
    _macros = _phenotype_macros_module()
    _age_present = "age" in params or (isinstance(phenotype, dict) and "age" in phenotype)
    if "age" in params:
        _raw_age = params.get("age")
    elif isinstance(phenotype, dict) and "age" in phenotype:
        _raw_age = phenotype.get("age")
    else:
        _raw_age = 30
    _age_classification = _macros.authored_age_classification(_raw_age)
    if _age_classification in ("invalid", "missing") and _age_present:
        raise SystemExit(
            f"REFUSE (CH2b): child body age {_raw_age!r} is not a usable number "
            "of years; an unnamed age is never read as an adult and children "
            "under 6 are not built."
        )
    if _age_classification == "under_6":
        raise SystemExit(
            f"REFUSE (CH2): child body age {float(_raw_age):g} is below 6; "
            "children under 6 are not built."
        )
    return _raw_age


def normalized_anny_phenotype(params: Dict[str, Any], labels: Sequence[str], dtype: Any, device: Any) -> Dict[str, Any]:
    phenotype = params.get("phenotype", {})
    role = str(params.get("actor_role") or params.get("actorRole") or "").lower()
    _raw_age = authored_body_age(params)
    _macros = _phenotype_macros_module()
    _age_classification = _macros.authored_age_classification(_raw_age)
    age_years = float(_raw_age)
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
    # aisha-anny T1: the cupsize/firmness/ancestry defaults resolve here,
    # BEFORE the weight and cupsize solves below, so the gestation-gated
    # solves bisect on the true phenotype, not the 0.5-neutral defaults.
    # These labels are dropped by the 6-label height/BMI contract state, so
    # resolving them earlier is byte-identical for every actor.
    if "cupsize" in values:
        # CH2: every child body (6-17) keeps the small cupsize the under-13
        # child already had; adults keep 0.35 byte-identical.
        values["cupsize"] = 0.08 if age_years < 18 else 0.35
    if "firmness" in values:
        values["firmness"] = 0.55
    if "african" in values:
        values["african"] = float(phenotype.get("african", 0.18))
    if "asian" in values:
        values["asian"] = float(phenotype.get("asian", 0.22))
    if "caucasian" in values:
        values["caucasian"] = float(phenotype.get("caucasian", 0.60))
    global _LAST_WEIGHT_SOLVE_INFO
    _LAST_WEIGHT_SOLVE_INFO = None
    if "weight" in values:
        if isinstance(phenotype, dict) and phenotype.get("gestational_weeks") is not None:
            solved_weight, weight_info = _solve_weight_macro(
                values, bmi, height_cm if height_cm_authored else None
            )
            values["weight"] = solved_weight
            _LAST_WEIGHT_SOLVE_INFO = weight_info
        elif _age_classification == "child" and isinstance(phenotype, dict):
            # CH2b: a supplied child person's case weight reaches the Anny
            # guide by VOLUME (closed helper-free mesh × stated density at
            # the case height), not the adult BMI anchor below. An explicitly
            # authored weight macro still wins; adults never enter this
            # branch, so their macros stay byte-identical.
            _authored_weight = phenotype.get("weight")
            if (
                isinstance(_authored_weight, (int, float))
                and not isinstance(_authored_weight, bool)
                and math.isfinite(float(_authored_weight))
            ):
                values["weight"] = max(0.0, min(1.0, float(_authored_weight)))
            else:
                _target_kg = _macros.target_weight_kg(phenotype) if height_cm_authored else None
                if _target_kg is not None:
                    _probe_height = height_cm if height_cm_authored else None
                    try:
                        # CH2c staged solve: fat=0 in-range probes keep the
                        # 6-label volume probe (CH2b macros byte-identical);
                        # fat/extension stages probe the all-phenotype model.
                        def _child_probe(w, fat, _values=values, _height=_probe_height):
                            if fat == 0.0 and w <= 1.0:
                                return _weight_volume_probe(_values, w, _height)
                            return _weight_volume_probe_fat(_values, w, fat, _height)

                        _solved_weight, _solved_fat, _weight_info = _macros.solve_child_weight_for_volume(
                            _child_probe, _target_kg, fat_cap=_macros.CHILD_FAT_CAP_ANNY
                        )
                    except _macros.WeightSolveRefused as _refused:
                        raise SystemExit(f"REFUSE (CH2c): {_refused}")
                    values["weight"] = _solved_weight
                    _achieved_bmi, _waist_cm = _weight_probe(values, _solved_weight, _probe_height)
                    _weight_info = {
                        **_weight_info,
                        "achievedBMI": _achieved_bmi,
                        "waistCircumferenceCm": _waist_cm,
                        "caseHeightCm": height_cm,
                    }
                    _LAST_WEIGHT_SOLVE_INFO = _weight_info
                    if _weight_info.get("warning"):
                        print(_weight_info["warning"], file=sys.stderr)
                else:
                    values["weight"] = max(0.08, min(0.95, (bmi - 13.5) / 23.0))
        else:
            values["weight"] = max(0.08, min(0.95, (bmi - 13.5) / 23.0))
    # aisha-anny T1: the cupsize solve runs in the same gestation gate, AFTER
    # the weight solve (order: BMI weight, then cupsize, then the belly -- the
    # waist solve re-checks its ratio after the cup change) and BEFORE the
    # height solve below (the height contract state drops cupsize, so the
    # solved cup cannot move the height macro: byte-identical stature).
    global _LAST_BREAST_SOLVE_INFO
    _LAST_BREAST_SOLVE_INFO = None
    if "cupsize" in values:
        if isinstance(phenotype, dict) and phenotype.get("gestational_weeks") is not None:
            weeks_for_breast = _gestational_weeks_or_none(phenotype)
            assert weeks_for_breast is not None  # gated on non-None above
            solved_cup, breast_info = _solve_breast_cupsize(
                values,
                weeks_for_breast,
                height_cm,
                height_cm / 100.0,
                str(phenotype.get("anny_topology") or params.get("anny_topology") or "default-noeyes-notongue"),
            )
            values["cupsize"] = solved_cup
            _LAST_BREAST_SOLVE_INFO = breast_info
    if "muscle" in values:
        values["muscle"] = 0.32 if ("slender" in build or "asthma" in build) else 0.42 if role == "parent" else 0.5
    if "proportions" in values:
        values["proportions"] = 0.42 if age_years < 12 else 0.5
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
    breast_solve_core = _LAST_BREAST_SOLVE_INFO
    gestational_weeks = _gestational_weeks_or_none(params.get("phenotype", {}))
    pregnancy_solve: Optional[Dict[str, Any]] = None
    absolute_check: Optional[Dict[str, Any]] = None
    breast_solve: Optional[Dict[str, Any]] = None
    if gestational_weeks is None:
        local_changes_kwargs = {label: torch.zeros((1,), dtype=model.dtype, device=model.device) for label in model.local_change_labels}
        # CH2c: a heavy child whose staged solve used the stock fat set
        # carries that uniform scale into the production forward (the
        # solve recorded it; fat 0 leaves this byte-identical).
        _child_fat = float((weight_solve or {}).get("fatScale", 0.0) or 0.0)
        if _child_fat > 0:
            _fat_labels = _phenotype_macros_module().CHILD_FAT_LABELS
            for _label in _fat_labels:
                if _label in local_changes_kwargs:
                    local_changes_kwargs[_label] = torch.tensor([_child_fat], dtype=model.dtype, device=model.device)
    else:
        import numpy as np

        target_height_m = float(params.get("phenotype", {}).get("height_cm", 170)) / 100.0
        gestation_state = _gestation_solve_state(topology)
        if breast_solve_core is None:
            raise SystemExit(
                "REFUSE (aisha-anny T1): gestation path reached the belly solve "
                "with no cupsize solve recorded; normalized_anny_phenotype must "
                "solve cupsize (BMI weight, then cupsize, then belly) first."
            )
        solved_weights, pregnancy_solve = solve_pregnancy_local_changes(
            gestation_state, phenotype_kwargs, gestational_weeks, target_height_m
        )
        # T1 order gate: the belly solve consumed the solved cupsize. Prove
        # the cup change did not move the waist the belly was solved against:
        # the waist ratio at (c0, solved belly) must match the achieved ratio.
        # (Cupsize provably leaves the Anthropometry ring untouched, so this
        # passes without a second bisection; it stays as the guard.)
        tri_model, tri_anthropometry = gestation_state
        values_float = {
            label: float(phenotype_kwargs[label].item())
            for label in tri_model.phenotype_labels
            if label in phenotype_kwargs
        }
        belly_w = float(solved_weights[PREGNANCY_LOCAL_CHANGE_LABEL])
        xyz_c0belly, _vol_c0belly = _gestation_forward(
            tri_model,
            tri_anthropometry,
            values_float,
            float(breast_solve_core["c0"]),
            belly_w,
            float(breast_solve_core["_heightMacro"]),
            target_height_m,
        )
        waist_c0belly_m = float(
            tri_anthropometry.waist_circumference(
                torch.tensor(np.asarray(xyz_c0belly), dtype=torch.float32).unsqueeze(0)
            )
        )
        ratio_c0belly = waist_c0belly_m / (
            float(pregnancy_solve["waistGirthCm"]["weight0"]) / 100.0
        )
        if abs(ratio_c0belly - float(pregnancy_solve["achievedWaistRatio"])) > 0.001:
            raise SystemExit(
                "REFUSE (aisha-anny T1 order): waist ratio at c0 cup "
                f"({ratio_c0belly:.5f}) differs from the solved-cup achieved ratio "
                f"({float(pregnancy_solve['achievedWaistRatio']):.5f}): the cup change "
                "moved the waist, so the belly must be re-solved."
            )
        local_changes_kwargs = {
            label: torch.tensor([solved_weights.get(label, 0.0)], dtype=model.dtype, device=model.device)
            for label in model.local_change_labels
        }
        absolute_check = absolute_pregnancy_check(
            phenotype_kwargs,
            belly_w,
            gestational_weeks,
            target_height_m,
            gestation_state,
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

    if gestational_weeks is not None:
        # Cup-isolating bust/underbust pair (c0 vs solved cup, both belly 0)
        # plus the shipped pair for transparency; refuses on a ribcage move.
        assert pregnancy_solve is not None and breast_solve_core is not None
        breast_solve = _assemble_breast_solve(
            model,
            pose_parameters,
            phenotype_kwargs,
            breast_solve_core,
            pregnancy_solve,
            transformed,
            target_height,
            target_height,
        )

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
        **({"breast_solve": breast_solve} if breast_solve is not None else {}),
        **({"age_solve": age_solve} if age_solve is not None else {}),
        **({"weight_solve": weight_solve} if weight_solve is not None else {}),
        **({"absolute_check": absolute_check} if absolute_check is not None else {}),
    }


def build_source_body(params: Dict[str, Any]) -> Dict[str, Any]:
    # First, so neither the stand-in body nor a missing body model gets past the age rule.
    authored_body_age(params)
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
    breast_solve = mesh.get("breast_solve") if isinstance(mesh.get("breast_solve"), dict) else None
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
        **({"breastSolve": breast_solve} if breast_solve is not None else {}),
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
