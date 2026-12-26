"""DR2 A: a draped garment never hides thigh/shin/arm skin; a fitted
garment hides exactly what it hid before.

The draped marker is the data drape_garment.py writes into the mesh
extras (`drape`), never the mesh name. The draped hide runs in the pose
the garment was draped in (the caller passes posed cents/normals/cloth)
and hides torso skin only where the hit lands well inside the cloth
edges (DRAPED_TORSO_MARGIN_M from the nearest cloth boundary vertex).
The fitted hide is the pre-DR2 hide_covered_skin, unchanged.
"""
import unittest

import numpy as np

import garment_refit as gr


def _sheet(half=0.2, y=0.1, seg=8):
    """Open cloth sheet (like a gown panel) facing +Y, boundary = perimeter."""
    xs = np.linspace(-half, half, seg + 1)
    pos = np.array([[x, y, z] for z in xs for x in xs])
    tris = []
    for j in range(seg):
        for i in range(seg):
            a = j * (seg + 1) + i
            b, c, d = a + 1, a + seg + 1, a + seg + 2
            tris.append((a, c, b))
            tris.append((b, c, d))
    return pos, np.array(tris)


class DrapedMarkerTest(unittest.TestCase):
    def test_marker_is_extras_not_name(self):
        draped = {"name": "openclinxr_real_garment_hospital_gown_mpfb_x_mesh",
                  "extras": {"drape": {"fabric": "cotton_gown",
                                       "pose": {"pose": "lying"}}}}
        fitted_gown = {"name": "openclinxr_real_garment_hospital_gown_mpfb_x_mesh",
                       "extras": {"garmentClass": "gown"}}
        other_draped = {"name": "some_other_garment_mesh",
                        "extras": {"drape": {"pose": {"pose": "standing"}}}}
        plain = {"name": "makeclothes_library_scrub_shirt_mpfb_x_mesh"}
        self.assertTrue(gr.is_draped_mesh(draped))
        self.assertTrue(gr.is_draped_mesh(other_draped),
                        "a woven/draped garment of any name is draped")
        self.assertFalse(gr.is_draped_mesh(fitted_gown),
                         "the hospital_gown name alone is not the draped marker")
        self.assertFalse(gr.is_draped_mesh(plain))


class GownHideAllowedTest(unittest.TestCase):
    KINDS = ["shinL", "shinR", "thighL", "thighR", "torso", "upperarmL", "upperarmR"]

    def test_draped_allows_torso_only_fitted_allows_torso_and_legs(self):
        tri_seg = np.array([self.KINDS.index(k) for k in
                            ("torso", "thighL", "shinR", "upperarmL")])
        draped = gr.gown_hide_allowed(tri_seg, self.KINDS, draped=True)
        self.assertEqual(list(draped), [True, False, False, False])
        fitted = gr.gown_hide_allowed(tri_seg, self.KINDS, draped=False)
        self.assertEqual(list(fitted), [True, True, True, False])


class DrapedHideTest(unittest.TestCase):
    # cents/normals are in the draped pose; cloth is the sheet above them.
    # 0 torso centre (well inside), 1 thigh centre, 2 shin centre,
    # 3 arm centre, 4 torso near the sheet edge, 5 torso outside the sheet.
    CENTS = np.array([
        [0.0, 0.0, 0.0],
        [0.05, 0.0, 0.05],
        [-0.05, 0.0, -0.05],
        [0.08, 0.0, -0.08],
        [0.19, 0.0, 0.0],
        [0.35, 0.0, 0.0],
    ])
    NORMALS = np.tile([0.0, 1, 0], (6, 1))
    DRAPED_ALLOWED = np.array([True, False, False, False, True, True])
    FITTED_ALLOWED = np.array([True, True, True, False, True, True])

    def test_draped_keeps_leg_and_arm_skin_hides_torso_well_inside(self):
        cloth_p, cloth_t = _sheet()
        out, hidden = gr.hide_draped_covered_skin(
            np.ones(6, bool), self.CENTS, self.NORMALS,
            cloth_p, cloth_t, self.DRAPED_ALLOWED)
        self.assertFalse(out[0], "torso under the sheet centre is covered in the draped pose")
        self.assertTrue(out[1], "thigh skin is never hidden by a draped garment")
        self.assertTrue(out[2], "shin skin is never hidden by a draped garment")
        self.assertTrue(out[3], "arm skin is never hidden by a draped garment")
        self.assertTrue(out[4], "torso within the margin of the cloth edge stays drawn")
        self.assertTrue(out[5], "torso outside the sheet stays drawn")
        self.assertEqual(hidden, 1)

    def test_fitted_hides_exactly_what_it_hid_before(self):
        cloth_p, cloth_t = _sheet()
        out, hidden = gr.hide_covered_skin(
            np.ones(6, bool), self.CENTS, self.NORMALS,
            cloth_p, cloth_t, self.FITTED_ALLOWED)
        self.assertFalse(out[0])
        self.assertFalse(out[1], "fitted: thigh under cloth hides as before")
        self.assertFalse(out[2], "fitted: shin under cloth hides as before")
        self.assertTrue(out[3], "fitted: arm never hid (allowed mask) as before")
        self.assertFalse(out[4], "fitted: no edge margin applied, as before")
        self.assertTrue(out[5])
        self.assertEqual(hidden, 4)


class DrapedPoseNameTest(unittest.TestCase):
    def test_reads_the_recorded_pose(self):
        self.assertEqual(gr.draped_pose_name({"name": "g", "extras": {"drape": {"pose": {"pose": "lying"}}}}), "lying")

    def test_missing_pose_refuses(self):
        for drape in ({}, {"pose": None}, {"pose": {}}):
            with self.assertRaises(SystemExit):
                gr.draped_pose_name({"name": "g", "extras": {"drape": drape}})


if __name__ == "__main__":
    unittest.main()
