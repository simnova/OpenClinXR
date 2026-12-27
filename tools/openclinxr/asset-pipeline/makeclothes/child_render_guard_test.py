"""CH2 render guard tests: refuses undressed/partly dressed, passes dressed.

Each case fails without its rule: no garments, hidden garments, top only,
bottoms only, dress alone (gown over nothing), shoes missing, naked body.
"""
import unittest

from child_render_guard import (
    ChildRenderRefused,
    assert_child_clothed_for_render,
)


def rec(name, lo_z, hi_z, hidden=False):
    return {
        "name": name,
        "hidden": hidden,
        "bbox_min": (-0.1, -0.1, lo_z),
        "bbox_max": (0.1, 0.1, hi_z),
    }


# Body stature 1.20 m: chest band 0.864, belly 0.696, hips 0.60, thighs 0.384.
BODY = rec("mpfb_ch2_girl6_body_mesh", 0.0, 1.20)
TEE = rec("makeclothes_library_toigo_t_shirt_mpfb_x_mesh", 0.62, 1.02)
JEANS = rec("makeclothes_library_straight_leg_jeans_pants_mpfb_x_mesh", 0.03, 0.66)
SHOES = rec("makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_x_mesh", 0.0, 0.07)
GOWN = rec("openclinxr_real_garment_hospital_gown_mpfb_x_mesh", 0.30, 1.02)


class ChildRenderGuardTest(unittest.TestCase):
    def test_dressed_child_passes(self):
        summary = assert_child_clothed_for_render([BODY, TEE, JEANS, SHOES])
        self.assertEqual(summary["coveredBands"], ["chest", "belly", "hips", "thighs"])
        self.assertEqual(len(summary["upper"]), 1)
        self.assertEqual(len(summary["lower"]), 1)

    def test_naked_body_refused(self):
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY])

    def test_top_only_refused(self):
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, TEE, SHOES])
        self.assertIn("bottoms", str(caught.exception))

    def test_bottoms_only_refused(self):
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, JEANS, SHOES])
        self.assertIn("top", str(caught.exception))

    def test_no_shoes_refused(self):
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, TEE, JEANS])
        self.assertIn("shoes", str(caught.exception))

    def test_gown_alone_refused(self):
        # A gown over nothing never counts: top and bottoms must be worn too.
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, GOWN, SHOES])

    def test_gown_over_top_and_bottoms_passes(self):
        summary = assert_child_clothed_for_render([BODY, TEE, JEANS, SHOES, GOWN])
        self.assertEqual(len(summary["dress"]), 1)

    def test_hidden_garments_do_not_count(self):
        hidden_tee = rec(TEE["name"], TEE["bbox_min"][2], TEE["bbox_max"][2], hidden=True)
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([BODY, hidden_tee, JEANS, SHOES])

    def test_short_top_not_covering_belly_refused(self):
        # A crop top ending above the belly band does not cover the belly.
        crop = rec(TEE["name"], 0.90, 1.02)
        with self.assertRaises(ChildRenderRefused) as caught:
            assert_child_clothed_for_render([BODY, crop, JEANS, SHOES])
        self.assertIn("belly", str(caught.exception))

    def test_tucked_top_with_waistband_over_belly_band_passes(self):
        # Measured CH2 girl shapes: Body 1.378 m, belly band at 0.58*H=0.799;
        # tee hem ymin 0.801 (just above the band, tucked in), jeans waistband
        # ymax 0.842 (crosses the band). Scaled here to a 1.45 m body:
        # belly band 0.841, tee ymin 0.85, jeans ymax 0.89.
        tall_body = rec("mpfb_ch2_tall_body_mesh", 0.0, 1.45)
        tall_tee = rec(TEE["name"], 0.85, 1.23)
        tall_jeans = rec(JEANS["name"], 0.04, 0.89)
        summary = assert_child_clothed_for_render([tall_body, tall_tee, tall_jeans, SHOES])
        self.assertIn("belly", summary["coveredBands"])

    def test_no_body_refused(self):
        with self.assertRaises(ChildRenderRefused):
            assert_child_clothed_for_render([TEE, JEANS, SHOES])


if __name__ == "__main__":
    unittest.main()
