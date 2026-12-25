"""G2-4 (e): cast_bind_check spike segments refuse torn/spiked cloth.

Pure-helper behaviour tests (no GLB, no MPFB data): the G2 sweater cuff sat
48.5 mm off the wrist against a 12.0 mm segment p95; shipped drape (a tucked
shirt's bust apex, 44.1 mm at 2.8x a 15.8 mm p95) must not fail.
"""
import unittest

import numpy as np

import cast_bind_check as cbc


def seg_dist_mm(values_mm, seg="forearmL"):
    return np.array(values_mm, float) / 1000, np.array([seg] * len(values_mm))


class SpikeSegmentsTest(unittest.TestCase):
    def test_torn_cuff_shape_fails(self):
        # 199 verts of sleeve drape, one torn vertex at the measured G2 values.
        vals = list(np.linspace(4, 12, 199)) + [48.5]
        d, s = seg_dist_mm(vals)
        out = cbc.spike_segments(d, s)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["segment"], "forearmL")
        self.assertEqual(out[0]["maxMm"], 48.5)
        self.assertEqual(out[0]["verts"], 1)

    def test_fixed_cuff_shape_passes(self):
        vals = list(np.linspace(4, 13.2, 298)) + [21.5]
        d, s = seg_dist_mm(vals, "forearmR")
        self.assertEqual(cbc.spike_segments(d, s), [])

    def test_shipped_bust_apex_drape_passes(self):
        # Aisha torso segment measured: p95 15.8 mm, max 44.1 mm (2.8x) -- real drape.
        vals = list(np.linspace(3, 15.8, 1139)) + [44.1] * 11
        d, s = seg_dist_mm(vals, "torso")
        self.assertEqual(cbc.spike_segments(d, s), [])

    def test_small_segment_is_never_judged(self):
        vals = [5.0] * 10 + [90.0]
        d, s = seg_dist_mm(vals)
        self.assertEqual(cbc.spike_segments(d, s), [])

    def test_segment_labelling(self):
        self.assertEqual(cbc.segment_of_joint("lowerarm01.L"), "forearmL")
        self.assertEqual(cbc.segment_of_joint("upperleg01.R"), "thighR")
        self.assertEqual(cbc.segment_of_joint("spine01"), "torso")
        self.assertEqual(cbc.segment_of_joint("head"), "torso")


if __name__ == "__main__":
    unittest.main()
