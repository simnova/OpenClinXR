"""CH2 absolute rule: no undressed or partly dressed child is ever rendered.

`assert_child_clothed_for_render` is the ONE function every child render of
the CH2 card goes through. It refuses (raises `ChildRenderRefused`, writing
nothing) unless the scene holds VISIBLE garments covering chest, belly, hips
and thighs: a top (upper garment), bottoms (lower garment) and shoes must
all be present and visible, and a dress/gown never counts on its own (a gown
is worn only over a top and shorts/bottoms). Hidden objects never count.

The guard is bpy-free at import: callers pass plain object records
({"name", "hidden", "bbox_min", "bbox_max"} in world coordinates, height
axis 2 in Blender's z-up frame). `assert_blender_scene_clothed` builds those
records from the live Blender scene for the proof render script.

Coverage bands are stature fractions of the body's own measured height
(chest 0.72, belly 0.58, hips 0.50, thigh 0.32) — guard bands for deciding
whether a garment mesh spans the region, not clinical measurements. The
body is judged from numbers only; this module never renders anything.
"""
from __future__ import annotations

from dataclasses import dataclass


class ChildRenderRefused(RuntimeError):
    """The scene does not prove a dressed child; no render may proceed."""


# Library mesh-name fragments (GARMENTS_BY_FILE in the MPFB materializer).
# Classification is by the garment's own library name, never by guessing.
UPPER_FRAGMENTS = (
    "toigo_t_shirt",
    "crude_t_shirt",
    "fisherman_sweater",
    "scrub_shirt",
    "male_polo_shirt",
    "tube_top",
)
LOWER_FRAGMENTS = (
    "straight_leg_jeans",
    "classic_jeans",
    "tight_jeans",
    "bootcut_jeans",
    "cargo_pants",
    "wool_pants",
    "male_trouser",
    "scrub_pants",
    "shorts",
)
SHOE_FRAGMENTS = (
    "cloth_shoes",
    "footwear",
    "flats",
)
DRESS_FRAGMENTS = (
    "hospital_gown",
    "library_gown",
    "crudegown",
)


@dataclass(frozen=True)
class SceneObjectRecord:
    name: str
    hidden: bool
    bbox_min: tuple
    bbox_max: tuple


def _record(obj):
    if isinstance(obj, SceneObjectRecord):
        return obj
    return SceneObjectRecord(
        name=str(obj["name"]),
        hidden=bool(obj.get("hidden", False)),
        bbox_min=tuple(float(v) for v in obj["bbox_min"]),
        bbox_max=tuple(float(v) for v in obj["bbox_max"]),
    )


def classify_garment(name: str) -> str | None:
    """'upper' | 'lower' | 'shoe' | 'dress' | None from a mesh/object name."""
    lower = name.lower()
    if any(fragment in lower for fragment in DRESS_FRAGMENTS):
        return "dress"
    if any(fragment in lower for fragment in SHOE_FRAGMENTS):
        return "shoe"
    if any(fragment in lower for fragment in UPPER_FRAGMENTS):
        return "upper"
    if any(fragment in lower for fragment in LOWER_FRAGMENTS):
        return "lower"
    return None


def is_body_name(name: str) -> bool:
    lower = name.lower()
    return ("body_mesh" in lower or lower.endswith("_body") or "_body_" in lower) and (
        classify_garment(lower) is None
    )


COVERAGE_BANDS = (
    ("chest", 0.72),
    ("belly", 0.58),
    ("hips", 0.50),
    ("thighs", 0.32),
)
SHOE_MAX_FRACTION = 0.12


def assert_child_clothed_for_render(objects, height_axis: int = 2) -> dict:
    """Refuse unless visible top + bottoms + shoes cover the four bands.

    Returns a summary dict naming the garments relied on. Raises
    ChildRenderRefused with a plain sentence listing what is missing.
    """
    records = [_record(obj) for obj in objects]
    visible = [rec for rec in records if not rec.hidden]

    bodies = [rec for rec in records if is_body_name(rec.name)]
    if not bodies:
        raise ChildRenderRefused(
            "child render refused: no body mesh in the scene, so coverage "
            "cannot be proved from numbers; nothing was rendered"
        )

    def lo(rec):
        return rec.bbox_min[height_axis]

    def hi(rec):
        return rec.bbox_max[height_axis]

    body = max(bodies, key=lambda rec: hi(rec) - lo(rec))
    base = lo(body)
    stature = hi(body) - base
    if stature <= 0:
        raise ChildRenderRefused(
            "child render refused: the body mesh has no measurable height; "
            "nothing was rendered"
        )

    garments = {kind: [] for kind in ("upper", "lower", "shoe", "dress")}
    for rec in visible:
        kind = classify_garment(rec.name)
        if kind is not None:
            garments[kind].append(rec)

    def band_height(fraction):
        return base + fraction * stature

    def covers(kind_records, fraction):
        height = band_height(fraction)
        return any(lo(rec) <= height <= hi(rec) for rec in kind_records)

    missing = []
    # A dress/gown counts toward coverage bands but NEVER substitutes for a
    # top and bottoms: every child render has top, bottoms and shoes on.
    if not garments["upper"]:
        missing.append("a visible top garment")
    if not garments["lower"]:
        missing.append("visible bottoms")
    if not garments["shoe"]:
        missing.append("visible shoes")
    # Chest is covered by a top (or dress) only. The belly band may be
    # covered by the top tucked in OR by the bottoms' waistband over it
    # (measured CH2: the tucked tee's hem sits inside the jeans waistband,
    # whose top edge crosses the belly band on the girl bodies).
    band_records = {
        "chest": garments["upper"] + garments["dress"],
        "belly": garments["upper"] + garments["lower"] + garments["dress"],
        "hips": garments["lower"] + garments["dress"],
        "thighs": garments["lower"] + garments["dress"],
    }
    for part, fraction in COVERAGE_BANDS:
        if not covers(band_records[part], fraction):
            missing.append(f"a garment covering the {part}")
    shoe_ok = any(hi(rec) <= base + SHOE_MAX_FRACTION * stature for rec in garments["shoe"])
    if garments["shoe"] and not shoe_ok:
        missing.append("shoes at the feet")

    if missing:
        raise ChildRenderRefused(
            "child render refused: the scene does not hold visible garments "
            f"covering chest, belly, hips and thighs (missing: {'; '.join(missing)}); "
            "nothing was rendered"
        )
    return {
        "body": body.name,
        "statureM": round(stature, 4),
        "upper": [rec.name for rec in garments["upper"]],
        "lower": [rec.name for rec in garments["lower"]],
        "shoe": [rec.name for rec in garments["shoe"]],
        "dress": [rec.name for rec in garments["dress"]],
        "coveredBands": [part for part, _ in COVERAGE_BANDS],
    }


def blender_scene_records():
    """World-bbox records from the live Blender scene (imported lazily)."""
    import bpy

    records = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        corners = [obj.matrix_world @ __import__("mathutils").Vector(corner) for corner in obj.bound_box]
        mins = tuple(min(corner[i] for corner in corners) for i in range(3))
        maxs = tuple(max(corner[i] for corner in corners) for i in range(3))
        records.append(
            SceneObjectRecord(
                name=obj.name,
                hidden=bool(obj.hide_render or obj.hide_viewport),
                bbox_min=mins,
                bbox_max=maxs,
            )
        )
    return records


def assert_blender_scene_clothed() -> dict:
    """The one call every CH2 child Blender render makes before rendering."""
    return assert_child_clothed_for_render(blender_scene_records())
