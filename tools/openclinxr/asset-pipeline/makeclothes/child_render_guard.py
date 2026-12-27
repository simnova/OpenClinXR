"""CH2/CH2b absolute rule: no undressed or partly dressed child is rendered.

`assert_child_clothed_for_render` is the ONE function every child render
goes through (the CH2b proof renders call `assert_blender_scene_clothed`
in Blender before any render; the recipe stills route applies the same
rule server-side in stills.ts). It refuses (raises `ChildRenderRefused`,
writing nothing) unless the scene holds garments covering chest, belly,
hips and thighs — judged from garment FACES around the body at several
heights, never from one plane through a bounding box:

- accepted garments are ONLY the child-marked ones (CHILD_GARMENT_MARKS in
  shared-schemas; the fragments below are pinned to that list by
  child_render_guard_test.py, so a polo, tube top, wool/cargo trousers or
  bootcut jeans can never satisfy this guard);
- a garment that is fully transparent (alpha 0) or has no faces never
  counts;
- chest needs the top's faces around the body at several heights, hips
  and thighs need the bottoms', belly needs top-or-waistband, and a
  continuity sweep between thighs and chest refuses any uncovered band
  between the top's hem and the waistband;
- a dress/gown never substitutes for a top and bottoms.

The guard is bpy-free at import: callers pass plain object records
({"name", "hidden", "bbox_min", "bbox_max", "vertices", "face_count",
"alpha"} — vertices in world coordinates, height axis 2 in Blender's
z-up frame). `assert_blender_scene_clothed` builds those records from
the live Blender scene. The body is judged from numbers only; this
module never renders anything.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field


class ChildRenderRefused(RuntimeError):
    """The scene does not prove a dressed child; no render may proceed."""


# CH2b: accepted mesh-name fragments, DERIVED from the child-marked list
# (CHILD_GARMENT_MARKS tokens -> the mesh names those files produce):
#   toigo_basic_tucked_t-shirt  -> toigo_t_shirt          (upper)
#   toigo_fisherman_sweater     -> fisherman_sweater      (upper)
#   elvs_jeans_straight_leg     -> straight_leg_jeans     (lower)
#   punkduck_male_classic_jeans -> classic_jeans          (lower)
#   toigo_mj_cloth_shoes        -> cloth_shoes            (shoe)
# child_render_guard_test.py pins this table to CHILD_GARMENT_MARKS so the
# two can never disagree. (Sex testing of the classic jeans lives in the
# marks/R4/compile offering; this render guard proves coverage.)
MARKED_GARMENT_FRAGMENTS = {
    "toigo_t_shirt": "upper",
    "fisherman_sweater": "upper",
    "straight_leg_jeans": "lower",
    "classic_jeans": "lower",
    "cloth_shoes": "shoe",
}
UPPER_FRAGMENTS = tuple(f for f, kind in MARKED_GARMENT_FRAGMENTS.items() if kind == "upper")
LOWER_FRAGMENTS = tuple(f for f, kind in MARKED_GARMENT_FRAGMENTS.items() if kind == "lower")
SHOE_FRAGMENTS = tuple(f for f, kind in MARKED_GARMENT_FRAGMENTS.items() if kind == "shoe")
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
    vertices: tuple = field(default_factory=tuple)
    face_count: int | None = None
    alpha: float = 1.0
    # CH2c (reviews/CH2b FIX 2): vertex-index faces, when the caller has
    # them (the Blender path always does). Coverage is proved from FACE
    # centroids in each slice, never from buffer vertices alone: a
    # garment whose indices are one waist triangle while leg positions
    # sit in the buffer covers nothing at the thighs.
    faces: tuple | None = None


def _record(obj):
    if isinstance(obj, SceneObjectRecord):
        return obj
    vertices = tuple(tuple(float(v) for v in point) for point in obj.get("vertices", ()))
    faces = obj.get("faces") if isinstance(obj, dict) else getattr(obj, "faces", None)
    face_count = obj.get("face_count")
    if face_count is None and faces is not None:
        face_count = len(faces)
    return SceneObjectRecord(
        name=str(obj["name"]),
        hidden=bool(obj.get("hidden", False)),
        bbox_min=tuple(float(v) for v in obj["bbox_min"]) if "bbox_min" in obj else _bbox(vertices),
        bbox_max=tuple(float(v) for v in obj["bbox_max"]) if "bbox_max" in obj else _bbox(vertices, upper=True),
        vertices=vertices,
        face_count=None if face_count is None else int(face_count),
        alpha=float(obj.get("alpha", 1.0)),
        faces=None if faces is None else tuple(tuple(int(i) for i in face) for face in faces),
    )


def _bbox(vertices, upper=False):
    if not vertices:
        return (0.0, 0.0, 0.0)
    pick = max if upper else min
    return tuple(pick(point[i] for point in vertices) for i in range(3))


def classify_garment(name: str) -> str | None:
    """'upper' | 'lower' | 'shoe' | 'dress' | None from a mesh/object name.

    Only child-marked fragments classify as upper/lower/shoe (CH2b);
    dresses are named for reporting but never count toward coverage.
    """
    lower = name.lower()
    if any(fragment in lower for fragment in DRESS_FRAGMENTS):
        return "dress"
    kind = None
    for fragment, fragment_kind in MARKED_GARMENT_FRAGMENTS.items():
        if fragment in lower:
            kind = fragment_kind
            break
    return kind


def is_body_name(name: str) -> bool:
    lower = name.lower()
    return ("body_mesh" in lower or lower.endswith("_body") or "_body_" in lower) and (
        classify_garment(lower) is None
    )


COVERAGE_BANDS = (
    ("chest", (0.68, 0.72, 0.76), ("upper",)),
    ("belly", (0.54, 0.58, 0.62), ("upper", "lower")),
    ("hips", (0.46, 0.50, 0.54), ("lower",)),
    ("thighs", (0.26, 0.32, 0.38), ("lower",)),
)
# Continuity sweep (fractions of stature): no uncovered band anywhere
# between the thigh band and the chest band — the hem-to-waistband gap.
CONTINUITY_FRACTIONS = tuple(0.36 + 0.04 * i for i in range(11))  # 0.36..0.76
SHOE_MAX_FRACTION = 0.12
SLICE_HALF_WIDTH_FRACTION = 0.015
MIN_SECTORS = 6  # of 8 horizontal sectors around the body axis
MIN_SLICE_POINTS = 8


def assert_child_clothed_for_render(objects, height_axis: int = 2) -> dict:
    """Refuse unless marked garments' faces cover the four bands at
    several heights with no uncovered band between them.

    Returns a summary dict naming the garments relied on. Raises
    ChildRenderRefused with a plain sentence listing what is missing.
    """
    records = [_record(obj) for obj in objects]

    def axis_low(rec):
        if rec.vertices:
            return min(point[height_axis] for point in rec.vertices)
        return rec.bbox_min[height_axis]

    def axis_high(rec):
        if rec.vertices:
            return max(point[height_axis] for point in rec.vertices)
        return rec.bbox_max[height_axis]

    bodies = [rec for rec in records if is_body_name(rec.name)]
    if not bodies:
        raise ChildRenderRefused(
            "child render refused: no body mesh in the scene, so coverage "
            "cannot be proved from numbers; nothing was rendered"
        )
    body = max(bodies, key=lambda rec: axis_high(rec) - axis_low(rec))
    base = axis_low(body)
    stature = axis_high(body) - base
    if stature <= 0:
        raise ChildRenderRefused(
            "child render refused: the body mesh has no measurable height; "
            "nothing was rendered"
        )

    def countable(rec) -> bool:
        # Visible, has faces, and not fully transparent (CH2b).
        return not rec.hidden and rec.face_count not in (None, 0) and rec.alpha > 0

    garments = {kind: [] for kind in ("upper", "lower", "shoe", "dress")}
    for rec in records:
        kind = classify_garment(rec.name)
        if kind is not None and countable(rec):
            garments[kind].append(rec)

    horizontal = [axis for axis in range(3) if axis != height_axis]
    body_points = list(body.vertices)

    def _median(values):
        ordered = sorted(values)
        return ordered[len(ordered) // 2]

    def slice_points(fraction):
        centre_h = base + fraction * stature
        half = SLICE_HALF_WIDTH_FRACTION * stature
        return [p for p in body_points if abs(p[height_axis] - centre_h) <= half]

    def _slice_midpoint_x(points):
        # Midpoint of the slice extremes: symmetric (hands/elbows both
        # sides in bind pose), unlike any median, which lands inside one
        # leg cluster where the slice is bimodal.
        xs = [p[horizontal[0]] for p in points]
        return (min(xs) + max(xs)) / 2.0

    def torso_slice_points(fraction):
        # The central band of the slice: hands hang outside it and are
        # vertex-dense, so a mean/median over every body vertex in the
        # slice would be dragged toward the hands.
        points = slice_points(fraction)
        if not points:
            return []
        centre_x = _slice_midpoint_x(points)
        widest = max(abs(p[horizontal[0]] - centre_x) for p in points)
        return [p for p in points if abs(p[horizontal[0]] - centre_x) <= 0.6 * widest] or points

    def torso_centre(fraction):
        raw = slice_points(fraction)
        torso = torso_slice_points(fraction)
        if not raw or not torso:
            return None
        return (
            _slice_midpoint_x(raw),
            _median([p[horizontal[1]] for p in torso]),
        )

    def garment_slice_points(kinds, fraction):
        # CH2c: coverage is proved from FACE CENTROIDS in the slice. A
        # record with no face indices (faces is None) contributes no
        # points: buffer vertices alone never prove coverage (reviews/
        # CH2b FIX 2 — one waist triangle with leg positions in the
        # buffer passed the old vertex test).
        centre_h = base + fraction * stature
        half = SLICE_HALF_WIDTH_FRACTION * stature
        points = []
        for kind in kinds:
            for rec in garments[kind]:
                if rec.faces is None:
                    continue
                for face in rec.faces:
                    if len(face) < 3 or max(face) >= len(rec.vertices):
                        continue
                    cx = sum(rec.vertices[i][height_axis] for i in face[:3]) / 3
                    if abs(cx - centre_h) <= half:
                        points.append(tuple(
                            sum(rec.vertices[i][axis] for i in face[:3]) / 3 for axis in range(3)
                        ))
        return points

    def sectors_around(points, centre) -> int:
        seen = set()
        for point in points:
            angle = math.atan2(point[horizontal[1]] - centre[1], point[horizontal[0]] - centre[0])
            seen.add(int(((angle + math.pi) / (2 * math.pi)) * 8) % 8)
        return len(seen)

    def sector_ok(kinds, fraction) -> bool:
        centre = torso_centre(fraction)
        if centre is None:
            return False
        if fraction < 0.44 and "lower" in kinds:
            # Thighs are two leg tubes, not one ring around the torso axis:
            # each side's garment must wrap its own leg.
            body_slice = torso_slice_points(fraction)
            for side in (0, 1):
                leg_body = [
                    p for p in body_slice
                    if (p[horizontal[0]] < centre[0]) == (side == 0)
                ]
                leg_garment = [
                    p for p in garment_slice_points(("lower",), fraction)
                    if (p[horizontal[0]] < centre[0]) == (side == 0)
                ]
                if len(leg_body) < 4 or len(leg_garment) < MIN_SLICE_POINTS:
                    return False
                leg_centre = (
                    _median([p[horizontal[0]] for p in leg_body]),
                    _median([p[horizontal[1]] for p in leg_body]),
                )
                if sectors_around(leg_garment, leg_centre) < MIN_SECTORS:
                    return False
            return True
        points = garment_slice_points(kinds, fraction)
        return len(points) >= MIN_SLICE_POINTS and sectors_around(points, centre) >= MIN_SECTORS

    missing = []
    if not garments["upper"]:
        missing.append("a visible top garment marked for children")
    if not garments["lower"]:
        missing.append("visible bottoms marked for children")
    if not garments["shoe"]:
        missing.append("visible shoes marked for children")

    covered_bands = []
    for part, fractions, kinds in COVERAGE_BANDS:
        if all(sector_ok(kinds, fraction) for fraction in fractions):
            covered_bands.append(part)
        else:
            missing.append(f"a garment covering the {part} at several heights")

    uncovered = [f for f in CONTINUITY_FRACTIONS if not sector_ok(("upper", "lower"), f)]
    if uncovered:
        missing.append(
            "no uncovered band between the top and the bottoms (uncovered at "
            + ", ".join(f"{f:.2f}" for f in uncovered)
            + " of stature)"
        )

    shoe_ok = False
    for rec in garments["shoe"]:
        heights = [p[height_axis] for p in rec.vertices] or [axis_low(rec), axis_high(rec)]
        has_faces = rec.faces is None or len(rec.faces) > 0
        if heights and has_faces and max(heights) <= base + SHOE_MAX_FRACTION * stature and len(heights) >= 4:
            shoe_ok = True
    if garments["shoe"] and not shoe_ok:
        missing.append("shoes at the feet")

    if missing:
        raise ChildRenderRefused(
            "child render refused: the scene does not prove a dressed child "
            f"(missing: {'; '.join(missing)}); nothing was rendered"
        )
    return {
        "body": body.name,
        "statureM": round(stature, 4),
        "upper": [rec.name for rec in garments["upper"]],
        "lower": [rec.name for rec in garments["lower"]],
        "shoe": [rec.name for rec in garments["shoe"]],
        "dress": [rec.name for rec in garments["dress"]],
        "coveredBands": covered_bands,
        "continuityChecked": [round(f, 2) for f in CONTINUITY_FRACTIONS],
    }


def _material_alpha(material) -> float:
    """Rendered alpha: the MINIMUM of every stated alpha (CH2c, reviews/
    CH2b FIX 1). Real Blender materials keep diffuse_color alpha at 1.0
    while the Principled BSDF Alpha input is 0, so the old diffuse-first
    return never ran the node walk and a fully transparent marked shirt
    still counted. A Principled Alpha that is LINKED (driven by a
    texture/network) states no scalar default: it contributes nothing
    here, exactly as an unlinked 1.0 does not hide a diffuse 0."""
    alphas = []
    color = getattr(material, "diffuse_color", None)
    if color is not None and len(color) >= 4:
        alphas.append(float(color[3]))
    node_tree = getattr(material, "node_tree", None)
    if node_tree is not None:
        for node in getattr(node_tree, "nodes", ()):
            if getattr(node, "type", None) != "BSDF_PRINCIPLED" and "Principled" not in str(getattr(node, "name", "")):
                continue
            inputs = getattr(node, "inputs", None)
            if inputs is None:
                continue
            try:
                alpha_input = inputs["Alpha"]
            except Exception:
                continue
            if getattr(alpha_input, "links", None):
                continue
            try:
                alphas.append(float(alpha_input.default_value))
            except Exception:
                continue
    return min(alphas) if alphas else 1.0


def blender_scene_records(bpy_module=None, vector_cls=None):
    """World records from the live Blender scene (bpy imported lazily;
    tests inject a fake bpy + Vector through the same seams)."""
    if bpy_module is None:
        import bpy as bpy_module  # noqa: PLC0415
    if vector_cls is None:
        from mathutils import Vector as vector_cls  # noqa: PLC0415

    records = []
    for obj in bpy_module.context.scene.objects:
        if obj.type != "MESH":
            continue
        world = obj.matrix_world
        vertices = tuple(
            tuple(float(v) for v in (world @ vector_cls(vertex.co)))
            for vertex in getattr(obj.data, "vertices", ())
        )
        materials = getattr(obj.data, "materials", ()) or ()
        alpha = min((_material_alpha(m) for m in materials if m is not None), default=1.0)
        faces = []
        for polygon in getattr(obj.data, "polygons", ()):
            try:
                faces.append(tuple(int(i) for i in polygon.vertices))
            except Exception:
                continue
        records.append(
            SceneObjectRecord(
                name=obj.name,
                hidden=bool(getattr(obj, "hide_render", False) or getattr(obj, "hide_viewport", False)),
                bbox_min=_bbox(vertices),
                bbox_max=_bbox(vertices, upper=True),
                vertices=vertices,
                face_count=len(getattr(obj.data, "polygons", ())),
                alpha=alpha,
                faces=tuple(faces),
            )
        )
    return records


def assert_blender_scene_clothed(bpy_module=None, vector_cls=None) -> dict:
    """The one call every child Blender render makes before rendering."""
    return assert_child_clothed_for_render(blender_scene_records(bpy_module, vector_cls))
