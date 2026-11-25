#!/usr/bin/env python3
"""Blender-free iris palette selector (issue #518).

`eye_iris_colour` is pure string logic with zero bpy references, but it used to live
in `automate_blender.py` — which hard-refuses import outside Blender's embedded Python.
That meant the one function this card is about could not be called by a contract. It
moves here so a contract can import and exercise it; `automate_blender` re-exports it so
the existing materializer import keeps working (D4 — shrink what is under test).

CLAIM: f(role, phenotype) returns a staged CC0 iris asset id; an unbuildable declared
colour raises ValueError instead of silently defaulting; patient/family/nurse (and
clinician) role fallbacks survive.
NOT: whether any iris LOOKS right; not a colour-naming standard beyond the pack.
"""

from __future__ import annotations

from typing import Any, Dict

# CC0 MakeHuman system-asset iris colours (#356) — per-actor iris asset ids from the official
# `makehuman_system_assets` pack (makehumancommunity.org, makehuman_system_assets_cc0.zip).
# Every staged <colour>.mhmat carries the same in-file CC0 header as the hm08 eyes ("This asset
# was explicitly released as CC0 in september 2020", Data Collection AB / Joel Palmius / Jonas
# Hauquier; recorded in third-party-asset-licence-ledger.md). The ids ARE the pack's own
# material stems — nothing invented here. `automate_blender.py` mirrors this tuple as a literal
# because the eye contract's clause (5) NET greps that file; keep the two in sync.
_EYE_IRIS_PACK = (
    "blue", "bluegreen", "brown", "brownlight", "deepblue", "green", "grey", "ice", "lightblue",
)

# #356: break the one-iris-for-everyone monopoly so co-present actors do not share an iris
# texture by construction — the same shape as garment_shell_color (#180). The assignments are a
# staging judgement ("which colours are right" is a phenotype question the eye contract
# deliberately does not test); the patient keeps the byte-identical brown, the family and nurse
# get clearly distinct measured hues (green 49°, blue 66° vs brown 34°).
_EYE_IRIS_BY_ROLE = {
    "patient": "brown",
    "family": "green",
    "nurse": "blue",
}

# A clinician (nurse / physician / RT / MA / staff) takes the clinician fallback, not the patient
# default. #518: "physician" matched none of nurse|clinician|staff, so it fell through to
# patient-brown by substring accident.
_CLINICIAN_ROLE_TOKENS = ("nurse", "clinician", "staff", "physician", "doctor")

# Item 18z77: the eye material's roughnessFactor. The MPFB export's Principled default 0.5 on the
# one surface standing in for cornea and iris spread the environment's specular lobe over the pupil
# (runtime pupil 17-87/255); 0.2 still hazed the partner's pupil. Item 18z78: the materializer and
# eyes/apply_vitruvian_eye_texture.py both read this value.
EYE_ROUGHNESS = 0.1
_FAMILY_ROLE_TOKENS = ("family", "parent", "spouse", "guardian")


# Neutral-brown diffuse override (tsk_b1604af3eb881268 + st-viteye r2): the
# staged pack brown_eye.png renders red (texel iris-ring mean hue ~11.6 deg).
# st-viteye r1 built the CC0 Vitruvian polar resample (hazel = source as-is,
# brown/green/blue = OKLCH remap; see
# tools/openclinxr/asset-pipeline/eyes/vitruvian/manifest.json) and r2 reshaped
# its limbal transition to the shipped F edge. Every resolved pack id now feeds
# its Vitruvian texture through the SAME TEXTURE_OVERRIDES slot --eye-texture
# uses; an explicit --eye-texture keeps precedence. eye_iris_colour unchanged.
_IRIS_DIFFUSE_OVERRIDE_BY_PACK_ID = {
    "brown": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-brown-r120m.png",
    "green": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-green-r120m.png",
    "blue": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-blue-r120m.png",
    # st-viteye: hazel is not a pack id (eye_iris_colour still refuses it —
    # no staged pack .mhmat), but it IS buildable: the CC0 Vitruvian polar
    # resample. The materializer catches the selector refusal for hazel only
    # and feeds this texture through the same TEXTURE_OVERRIDES slot.
    "hazel": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-hazel-r120m.png",
}


# Eye plan Step 11 (item 18z50): every path is the -r114 set (eyes/vitruvian_derive_iris_radius.py),
# iris edge 113.8 px = the MPFB procedural edge the skin station renders; the 133.5 px originals
# drew a 15.3 mm iris on the posed eye. Item 18z57: the -r114l files carry the 18z54 limbal ring
# (eyes/vitruvian_limbus_r114l.py, dark 0.35). Item 18z61: the -r126l files (same tool, --radius 126) put the
# edge at 126 px (14.2 mm), the smallest radius with no sclera above or below the iris on the shipped cast's
# front view at rest (the r114 iris showed sclera under it on Kevin, the partner and the physician).
# Item 18z74: the -r126m files (same tool, --mode multiply) replace the grey ring with the iris's own colour
# darkened (dark 0.6, feather 0.12); the operator read the -r126l ring on the green iris as grey.
# Item 18z79: the -r120m files (--radius 120, same ring) put the edge at 120 px (13.5 mm), operator verdict
# round 19; a thin strip of sclera shows under Kevin R and the physician R at rest (18z75 measure, 4-5 px).
_VITRUVIAN_IRIS_TEXTURE_BY_COLOUR = {
    "hazel": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-hazel-r120m.png",
    "brown": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-brown-r120m.png",
    "green": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-green-r120m.png",
    "blue": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-blue-r120m.png",
    "dark_brown": "tools/openclinxr/asset-pipeline/eyes/vitruvian/vitruvian-iris-dark_brown-r120m.png",
}

# Eye plan Step 11: a declared colour that is a darker shade of a pack id. eye_iris_colour
# selects the pack id by substring ("dark_brown" -> brown.mhmat); this swaps the diffuse for the
# shade's own Vitruvian texture (vitruvian_derive_dark_brown.py, item 18z45) so the shipped GLB
# matches the skin station instead of rendering the lighter brown.
_IRIS_SHADE_OVERRIDE_BY_DECLARED = {
    "dark_brown": _VITRUVIAN_IRIS_TEXTURE_BY_COLOUR["dark_brown"],
}


def declared_iris_override(declared: str) -> str | None:
    """Diffuse texture for a declared shade colour, taking precedence over iris_diffuse_override.

    Pure f(declared eye_color) -> repo-relative texture path or None. Spaces and hyphens fold to
    underscores ("dark brown", "dark-brown"). eye_iris_colour return values are unchanged.
    """
    key = "_".join((declared or "").strip().lower().replace("-", " ").split())
    return _IRIS_SHADE_OVERRIDE_BY_DECLARED.get(key)


def vitruvian_iris_texture(colour: str) -> str | None:
    """Repo-relative path of the st-viteye CC0 Vitruvian resample for a colour.

    Pure f(colour) -> path or None. Hazel is the source as-is; brown, green
    and blue are the OKLCH remap; dark_brown is derived from brown (see
    vitruvian/manifest.json for fitted geometry, OKLCH parameters, the
    derivation and output shas). Returns None for colours
    with no resample. Does NOT change eye_iris_colour return values.
    """
    return _VITRUVIAN_IRIS_TEXTURE_BY_COLOUR.get((colour or "").strip().lower())


def iris_diffuse_override(pack_id: str) -> str | None:
    """Diffuse texture replacing the pack texture for a selected iris id.

    Pure f(pack id) -> repo-relative texture path or None. brown/green/blue
    resolve to the st-viteye CC0 Vitruvian resamples; "hazel" resolves to the
    Vitruvian hazel (not a pack id — the materializer catches the selector
    refusal for hazel only); every other id returns None and the bake keeps
    the pack texture. eye_iris_colour return values are unchanged — this maps
    the SELECTED id, never a role or phenotype.
    """
    return _IRIS_DIFFUSE_OVERRIDE_BY_PACK_ID.get((pack_id or "").strip().lower())


def eye_iris_colour(actor_role: str, phenotype: Dict[str, Any] | None = None) -> str:
    """Declared iris asset id for the actor: f(role, phenotype) — #356, #518.

    The returned id names a <colour>.mhmat staged under
    `.openclinxr-local/provider-cache/eyes/makehuman-system-assets/`; the MPFB materializer
    consumes that declared material via the generic .mhmat path (D1 — no table copied, no
    colour invented). A phenotype that names an eye colour explicitly (the blueprint's snake_case
    `eye_color`, plus the legacy camelCase keys for back-compat) overrides the role fallback;
    a named colour with no staged .mhmat is REFUSED loudly (ValueError) rather than silently
    defaulted. Otherwise the role fallback mirrors garment_shell_color.
    """
    role = (actor_role or "").lower()
    phen = phenotype or {}
    declared = str(
        phen.get("eye_color")
        or phen.get("eyeColour")
        or phen.get("irisColour")
        or phen.get("eye")
        or ""
    ).strip().lower()
    if declared:
        for key in _EYE_IRIS_PACK:
            if key in declared:
                return key
        raise ValueError(
            f"unbuildable iris colour {declared!r}: not in the staged CC0 "
            f"makehuman-system-assets pack ({', '.join(_EYE_IRIS_PACK)})"
        )
    if any(token in role for token in _CLINICIAN_ROLE_TOKENS):
        return _EYE_IRIS_BY_ROLE["nurse"]
    if any(token in role for token in _FAMILY_ROLE_TOKENS):
        return _EYE_IRIS_BY_ROLE["family"]
    return _EYE_IRIS_BY_ROLE["patient"]
