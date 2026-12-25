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


class SkinTexelHolesTest(unittest.TestCase):
    """K3 (reviews/K1 FIX 2): texel dilation must not wrap round the atlas
    edge, and authored-black mouth/nostril/eye texels (protected =
    rasterized from head polys) must be kept exactly as they were, while
    covered-but-unbaked black on the legs IS filled."""

    def _atlas(self):
        import numpy as np

        px = np.zeros((24, 24, 4))          # black background
        px[:, :, 3] = 1.0
        covered = np.zeros((24, 24), bool)
        covered[9:16, 8:15] = True           # one skin island, >8px from every border texel below
        px[covered] = (0.6, 0.4, 0.3, 1.0)    # skin
        px[11:13, 11:13] = (0.0, 0.0, 0.0, 1.0)  # mouth: covered, black, authored
        covered[12, 0] = True                 # island texel on the left border
        px[12, 0] = (0.6, 0.4, 0.3, 1.0)
        px[12, 2] = (0.0, 0.0, 0.0, 1.0)      # unbaked hole just outside coverage (thin-island miss)
        px[12, 23] = (0.0, 0.0, 0.0, 1.0)     # 1px across the wrap from col 0; 9px from the island
        px[9, 8] = (0.0, 0.0, 0.0, 1.0)       # covered interior unbaked hole (leg): filled
        protected = np.zeros((24, 24), bool)
        protected[10:14, 10:14] = True        # head raster around the mouth
        return px, covered, protected

    def test_protected_mouth_texels_are_not_holes(self):
        px, covered, protected = self._atlas()
        holes, black = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertTrue(black[11, 11])
        self.assertFalse(holes[11:13, 11:13].any(), "mouth texels (protected) must be kept")

    def test_covered_unbaked_leg_texels_are_holes(self):
        px, covered, protected = self._atlas()
        holes, _ = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertTrue(holes[9, 8], "covered black OUTSIDE the head raster is an unbaked hole")

    def test_dilation_does_not_wrap_the_atlas(self):
        px, covered, protected = self._atlas()
        holes, _ = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertFalse(holes[12, 23], "roll-wrap would paint the opposite border")

    def test_uncovered_black_near_coverage_is_a_hole(self):
        px, covered, protected = self._atlas()
        holes, _ = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        self.assertTrue(holes[12, 2])
        self.assertFalse(holes[0, 0], "far black background is not a hole")

    def test_fill_paints_holes_and_keeps_mouth(self):
        import numpy as np

        px, covered, protected = self._atlas()
        holes, black = bg._skin_texel_holes(px, covered, protected=protected, dilation=8)
        ring = covered & ~black
        fill = np.median(px[ring][:, :3], axis=0)
        out = px.copy()
        out[holes, :3] = fill
        self.assertTrue(np.allclose(out[12, 2, :3], fill))
        self.assertTrue(np.allclose(out[9, 8, :3], fill), "leg hole must be filled")
        self.assertTrue(np.allclose(out[11, 11, :3], (0.0, 0.0, 0.0)), "mouth must stay authored black")
        self.assertTrue(np.allclose(out[12, 23, :3], (0.0, 0.0, 0.0)))


if __name__ == "__main__":
    unittest.main()
