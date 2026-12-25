"""K1 (reviews/J1 FIX 4): the legacy gown wrapper's hide-mask helpers,
restored after J1 deleted them with the cage. Behaviour on fakes (no bpy):
stale hidden polys return to skin and slots drop; head/jaw-dominant polys
leave the hide mask while spine-dominant polys stay."""

import types
import unittest

import bake_mpfb_gown_inspect as bg


class _Mat:
    def __init__(self, name):
        self.name = name


class _FakeBody:
    def __init__(self, materials, poly_mats):
        self.data = types.SimpleNamespace(
            materials=list(materials),
            polygons=[types.SimpleNamespace(material_index=i) for i in poly_mats],
        )


class ClearStaleHideTest(unittest.TestCase):
    def test_hidden_polys_return_to_skin_and_slots_drop(self):
        body = _FakeBody(
            [_Mat("mpfb_skin_x"), _Mat("openclinxr_hidden_lower_x"), _Mat("mpfb_skin_y")],
            [1, 0, 1, 2],
        )
        rep = bg._clear_stale_body_hide_materials(body)
        self.assertEqual(rep, {"clearedPolygons": 2, "droppedSlots": 1})
        # hidden slot gone; the two cleared polys now sit on the skin slot
        self.assertEqual([m.name for m in body.data.materials], ["mpfb_skin_x", "mpfb_skin_y"])
        self.assertEqual([p.material_index for p in body.data.polygons], [0, 0, 0, 1])

    def test_no_stale_hidden_materials_is_a_noop(self):
        body = _FakeBody([_Mat("mpfb_skin_x")], [0, 0])
        rep = bg._clear_stale_body_hide_materials(body)
        self.assertEqual(rep, {"clearedPolygons": 0, "droppedSlots": 0})


class _FakeHeadBody:
    """vertex_groups[0]=head, [1]=spine01; vertex i carries one group entry."""

    def __init__(self):
        self.vertex_groups = [_Mat("head"), _Mat("spine01")]
        groups = [(0, 1.0), (0, 1.0), (0, 1.0), (1, 1.0), (1, 1.0), (1, 1.0)]
        self.data = types.SimpleNamespace(
            vertices=[types.SimpleNamespace(groups=[types.SimpleNamespace(group=g, weight=w)])
                      for g, w in groups],
            polygons=[
                types.SimpleNamespace(vertices=[0, 1, 2]),  # head-dominant tri
                types.SimpleNamespace(vertices=[3, 4, 5]),  # spine-dominant tri
            ],
        )


class ClipHideMaskOffHeadJawTest(unittest.TestCase):
    def test_head_poly_leaves_mask_spine_poly_stays(self):
        import numpy as np

        mask, removed = bg._clip_hide_mask_off_head_jaw(np.array([True, True]), _FakeHeadBody())
        self.assertEqual(mask.tolist(), [False, True])
        self.assertEqual(removed, 1)

    def test_empty_mask_is_unchanged(self):
        import numpy as np

        mask, removed = bg._clip_hide_mask_off_head_jaw(np.array([False, False]), _FakeHeadBody())
        self.assertEqual(mask.tolist(), [False, False])
        self.assertEqual(removed, 0)


if __name__ == "__main__":
    unittest.main()
