"""CH2b render guard tests: marked-only garments, faces at several heights.

Synthetic tube bodies/garments exercise the real guard; mesh names are
the REAL names found in the six CH2 refit GLBs. The agreement test pins
the guard's fragments to CHILD_GARMENT_MARKS in shared-schemas-lib.
assert_blender_scene_clothed is driven through a fake bpy scene.
"""
import math
import re
import unittest
from pathlib import Path

from child_render_guard import (
    MARKED_GARMENT_FRAGMENTS,
    ChildRenderRefused,
    assert_blender_scene_clothed,
    assert_child_clothed_for_render,
    classify_garment,
)

H = 1.40


def ring(cx, cy, rx, ry, z, n=16):
    return [
        (cx + rx * math.cos(2 * math.pi * i / n), cy + ry * math.sin(2 * math.pi * i / n), z)
        for i in range(n)
    ]


def body_points():
    pts = []
    z = 0.02
    while z <= 1.40:
        pts += ring(0.0, 0.0, 0.15, 0.10, z)
        z += 0.02
    z = 0.02
    while z <= 0.62:  # legs inside the torso tube's lower part
        pts += ring(-0.08, 0.0, 0.065, 0.075, z)
        pts += ring(0.08, 0.0, 0.065, 0.075, z)
        z += 0.02
    z = 0.35
    while z <= 0.80:  # hands: dense points far to the sides
        pts += ring(-0.30, 0.05, 0.03, 0.03, z, n=8)
        pts += ring(0.30, 0.05, 0.03, 0.03, z, n=8)
        z += 0.02
    return pts


def tee_points(z_lo=0.80, z_hi=1.22):
    pts = []
    z = z_lo
    while z <= z_hi:
        pts += ring(0.0, 0.0, 0.17, 0.115, z)
        z += 0.02
    return pts


def jeans_points(z_hi=0.85):
    pts = []
    z = 0.55
    while z <= z_hi:
        pts += ring(0.0, 0.0, 0.17, 0.115, z)
        z += 0.02
    z = 0.06
    while z <= 0.60:
        pts += ring(-0.08, 0.0, 0.080, 0.090, z)
        pts += ring(0.08, 0.0, 0.080, 0.090, z)
        z += 0.02
    return pts


def shoe_points():
    pts = []
    z = 0.0
    while z <= 0.07:
        pts += ring(-0.08, 0.03, 0.07, 0.09, z)
        pts += ring(0.08, 0.03, 0.07, 0.09, z)
        z += 0.02
    return pts


def auto_faces(points):
    return [(i, i + 1, i + 2) for i in range(len(points) - 2)]


def rec(name, points, hidden=False, alpha=1.0, faces=100, face_indices="auto"):
    record = {"name": name, "hidden": hidden, "vertices": points, "face_count": faces, "alpha": alpha}
    if face_indices == "auto":
        record["faces"] = auto_faces(points)
        record["face_count"] = len(record["faces"])
    elif face_indices is not None:
        record["faces"] = face_indices
    return record


BODY = rec("mpfb_test_body_mesh", body_points())
TEE = rec("makeclothes_library_toigo_t_shirt_mpfb_test_mesh", tee_points())
JEANS = rec("makeclothes_library_straight_leg_jeans_pants_mpfb_test_mesh", jeans_points())
SHOES = rec("makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_test_mesh", shoe_points())
GOWN = rec("openclinxr_real_garment_hospital_gown_mpfb_test_mesh", tee_points(0.30, 1.22))


class MarkedFragmentsAgreementTest(unittest.TestCase):
    EXPECTED = {
        "toigo_basic_tucked_t-shirt": ("toigo_t_shirt", "upper"),
        "toigo_fisherman_sweater": ("fisherman_sweater", "upper"),
        "elvs_jeans_straight_leg": ("straight_leg_jeans", "lower"),
        "punkduck_male_classic_jeans": ("classic_jeans", "lower"),
        "toigo_mj_cloth_shoes": ("cloth_shoes", "shoe"),
    }

    def test_guard_fragments_agree_with_child_garment_marks(self):
        repo = Path(__file__).resolve().parents[4]
        source = (repo / "packages/openclinxr/shared-schemas-lib/child-garment-marks/src/child-garment-marks.ts").read_text(encoding="utf-8")
        marks_block = source[source.index("export const CHILD_GARMENT_MARKS"):]
        marks_block = marks_block[:marks_block.index("];")]
        tokens = set(re.findall(r'token:\s*"([^"]+)"', marks_block))
        self.assertEqual(tokens, set(self.EXPECTED), "guard test mapping is stale vs CHILD_GARMENT_MARKS")
        self.assertEqual(
            {fragment: kind for fragment, kind in MARKED_GARMENT_FRAGMENTS.items()},
            {fragment: kind for fragment, kind in self.EXPECTED.values()},
        )
        for fragment, kind in MARKED_GARMENT_FRAGMENTS.items():
            self.assertEqual(classify_garment(f"makeclothes_library_{fragment}_mpfb_x_mesh"), kind)

    def test_unmarked_garments_never_classify(self):
        for name in (
            "makeclothes_library_tube_top_mpfb_x_mesh",
            "makeclothes_library_male_polo_shirt_mpfb_x_mesh",
            "makeclothes_library_cargo_pants_mpfb_x_mesh",
            "makeclothes_library_bootcut_jeans_mpfb_x_mesh",
            "makeclothes_library_wool_pants_mpfb_x_mesh",
            "makeclothes_library_female_tight_jeans_pants_mpfb_x_mesh",
            "makeclothes_library_scrub_shirt_mpfb_x_mesh",
        ):
            self.assertIsNone(classify_garment(name), name)


class ChildRenderGuardTest(unittest.TestCase):
    def test_dressed_child_passes(self):
        summary = assert_child_clothed_for_render([BODY, TEE, JEANS, SHOES])
        self.assertEqual(summary["coveredBands"], ["chest", "belly", "hips", "thighs"])
        self.assertEqual(len(summary["upper"]), 1)
        self.assertEqual(len(summary["lower"]), 1)

    def test_naked_body_refused(self):
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY])

    def test_tube_top_and_polo_do_not_satisfy(self):
        tube = rec("makeclothes_library_tube_top_mpfb_test_mesh", tee_points())
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, tube, JEANS, SHOES])
        self.assertIn("top garment marked for children", str(caught.exception))
        polo = rec("makeclothes_library_male_polo_shirt_mpfb_test_mesh", tee_points())
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, polo, JEANS, SHOES])

    def test_cargo_and_bootcut_do_not_satisfy(self):
        for name in ("makeclothes_library_cargo_pants_mpfb_test_mesh", "makeclothes_library_bootcut_jeans_mpfb_test_mesh"):
            cargo = rec(name, jeans_points())
            with self.assertRaises(ChildRenderRefused):
                assert_child_clothed_for_render([BODY, TEE, cargo, SHOES])

    def test_tight_jeans_do_not_satisfy(self):
        # CH2b: punkduck_female_tight_jeans left the children's list.
        tight = rec("makeclothes_library_female_tight_jeans_pants_mpfb_test_mesh", jeans_points())
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, TEE, tight, SHOES])

    def test_classic_jeans_pass(self):
        classic = rec("makeclothes_library_classic_jeans_pants_mpfb_test_mesh", jeans_points())
        summary = assert_child_clothed_for_render([BODY, TEE, classic, SHOES])
        self.assertEqual(len(summary["lower"]), 1)

    def test_transparent_garment_does_not_count(self):
        ghost = rec(TEE["name"], TEE["vertices"], alpha=0.0)
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, ghost, JEANS, SHOES])

    def test_no_faces_garment_does_not_count(self):
        empty = rec(JEANS["name"], JEANS["vertices"], faces=0, face_indices=[])
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, TEE, empty, SHOES])

    def test_vertex_only_garment_never_proves_coverage(self):
        # CH2c (reviews/CH2b FIX 2): buffer vertices at every height with
        # a nonzero face_count but NO face indices prove no slice.
        vertex_only = rec(JEANS["name"], JEANS["vertices"], face_indices=None)
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, TEE, vertex_only, SHOES])

    def test_one_waist_triangle_jeans_refused(self):
        # The reviewer's counterexample: jeans indices are one waist
        # triangle, leg positions still in the buffer. Faces in the
        # thigh slices do not exist, so coverage must refuse.
        mutant = rec(JEANS["name"], JEANS["vertices"], face_indices=[(0, 1, 2)])
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, TEE, mutant, SHOES])
        self.assertIn("thighs", str(caught.exception))

    def test_hidden_garment_does_not_count(self):
        hidden = rec(TEE["name"], TEE["vertices"], hidden=True)
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, hidden, JEANS, SHOES])

    def test_midriff_gap_between_hem_and_waistband_refused(self):
        # Crop top ending at 0.92 m over jeans ending at 0.85 m: an
        # uncovered band (continuity fractions ~0.62-0.64 of stature).
        crop = rec(TEE["name"], tee_points(z_lo=0.92))
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, crop, JEANS, SHOES])
        self.assertIn("uncovered band", str(caught.exception))

    def test_gown_alone_refused(self):
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, GOWN, SHOES])

    def test_no_shoes_refused(self):
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, TEE, JEANS])
        self.assertIn("shoes", str(caught.exception))

    def test_no_body_refused(self):
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([TEE, JEANS, SHOES])


class _FakeVertex:
    def __init__(self, co):
        self.co = co


class _FakeMatrix:
    def __matmul__(self, other):
        return tuple(other)


class _FakeAlphaInput:
    def __init__(self, value, linked=False):
        self.default_value = value
        self.links = [object()] if linked else []


class _FakeNode:
    def __init__(self, alpha):
        self.type = "BSDF_PRINCIPLED"
        self.name = "Principled BSDF"
        self.inputs = {"Alpha": _FakeAlphaInput(alpha)}


class _FakeMaterial:
    def __init__(self, alpha=1.0, principled_alpha=None):
        self.diffuse_color = (0.5, 0.5, 0.5, alpha)
        self.node_tree = type("NT", (), {"nodes": [_FakeNode(principled_alpha)]})() if principled_alpha is not None else None


class _FakePolygon:
    def __init__(self, vertices):
        self.vertices = vertices


class _FakeMeshData:
    def __init__(self, points, alpha=1.0, principled_alpha=None):
        self.vertices = [_FakeVertex(p) for p in points]
        self.polygons = [_FakePolygon(f) for f in auto_faces(points)]
        self.materials = [_FakeMaterial(alpha, principled_alpha)]


class _FakeObject:
    def __init__(self, name, points, hidden=False, alpha=1.0, principled_alpha=None):
        self.name = name
        self.type = "MESH"
        self.matrix_world = _FakeMatrix()
        self.data = _FakeMeshData(points, alpha=alpha, principled_alpha=principled_alpha)
        self.hide_render = hidden
        self.hide_viewport = False


class _FakeBpy:
    def __init__(self, objects):
        self.context = type("Ctx", (), {"scene": type("Scene", (), {"objects": objects})()})()


def _fake_scene(tee_alpha=1.0, tee_hidden=False, tee_principled_alpha=None):
    return _FakeBpy([
        _FakeObject("mpfb_test_body_mesh", body_points()),
        _FakeObject("makeclothes_library_toigo_t_shirt_mpfb_test_mesh", tee_points(),
                    hidden=tee_hidden, alpha=tee_alpha, principled_alpha=tee_principled_alpha),
        _FakeObject("makeclothes_library_straight_leg_jeans_pants_mpfb_test_mesh", jeans_points()),
        _FakeObject("makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_test_mesh", shoe_points()),
    ])


class AssertBlenderSceneClothedFakeBpyTest(unittest.TestCase):
    def test_dressed_scene_passes_through_assert_blender_scene_clothed(self):
        summary = assert_blender_scene_clothed(_fake_scene(), vector_cls=lambda c: tuple(c))
        self.assertEqual(summary["coveredBands"], ["chest", "belly", "hips", "thighs"])

    def test_transparent_top_refused_through_assert_blender_scene_clothed(self):
        with self.assertRaises(ChildRenderRefused):
            assert_blender_scene_clothed(_fake_scene(tee_alpha=0.0), vector_cls=lambda c: tuple(c))

    def test_hidden_top_refused_through_assert_blender_scene_clothed(self):
        with self.assertRaises(ChildRenderRefused):
            assert_blender_scene_clothed(_fake_scene(tee_hidden=True), vector_cls=lambda c: tuple(c))

    def test_principled_alpha_zero_refused_even_when_diffuse_alpha_is_one(self):
        # CH2c (reviews/CH2b FIX 1): real Blender materials keep
        # diffuse_color alpha 1.0 while Principled BSDF Alpha is 0.
        with self.assertRaises(ChildRenderRefused):
            assert_blender_scene_clothed(
                _fake_scene(tee_alpha=1.0, tee_principled_alpha=0.0), vector_cls=lambda c: tuple(c)
            )


if __name__ == "__main__":
    unittest.main()
