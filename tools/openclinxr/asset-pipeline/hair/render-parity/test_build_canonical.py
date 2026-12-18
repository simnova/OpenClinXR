#!/usr/bin/env python3
"""A23 regression tests for build_canonical.hairline_density.

Discriminating case for the A22 np.hypot(x, y, z) bug: numpy treats the
third positional argument as the output buffer, so the old code computed a
2-D norm AND overwrote z with it — the z<=0 front/back test then read the
corrupted (non-negative) z and back-of-head roots were density-clipped
like front hairline roots.
"""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_canonical import hairline_density, validate_export_protocol  # noqa: E402


def fake(root):
    guides = np.zeros((1, 2, 4), dtype=np.float64)
    guides[0, 0, :3] = root
    return {
        "skull": {"centre": [0.0, 0.0, 0.0], "radii": [1.0, 1.0, 1.0],
                  "hairline": [0.0] * 16},
        "guides": guides,
        "w0": np.array([1.0]), "w1": np.array([0.0]),
        "g0": np.array([0]), "g1": np.array([0]), "g2": np.array([0]),
    }


class HairlineDensityTest(unittest.TestCase):
    def test_back_root_is_full_density(self):
        # z<0 (back of head): production returns 1 before any hairline math.
        # Under the A22 bug z was overwritten by hypot(x, y) = 0.3 > 0 and
        # this returned the clipped 0.1 instead.
        self.assertEqual(float(hairline_density(fake([0.3, 0.0, -0.9]), np.array([0]))[0]), 1.0)

    def test_front_low_root_is_clipped(self):
        self.assertEqual(float(hairline_density(fake([0.0, -0.5, 0.8]), np.array([0]))[0]), 0.1)

    def test_front_high_root_is_full(self):
        self.assertEqual(float(hairline_density(fake([0.0, 0.8, 0.6]), np.array([0]))[0]), 1.0)

    def test_zero_root_never_nan(self):
        v = float(hairline_density(fake([0.0, 0.0, 0.0]), np.array([0]))[0])
        self.assertEqual(v, 1.0)  # z == 0 -> front/back guard, norm guard avoids 0/0


class ExportProtocolTest(unittest.TestCase):
    def good(self):
        return {"sha1": "abc", "capsulesInfo": {"count": 6, "packed": [0.0] * 42,
                "bodyProjection": 1, "groomMatrixWorld": [1.0] * 16}}

    def test_nested_record_passes(self):
        validate_export_protocol(self.good(), "abc", 6, 1, True)

    def test_flat_capsules_sidecar_refused(self):
        # A26 defect: capsules-clinic.json has count/packed at top level.
        flat = {"count": 6, "packed": [0.0] * 42, "bodyProjection": 1}
        with self.assertRaises(AssertionError):
            validate_export_protocol(flat, "abc", 6, 1, True)

    def test_sha_mismatch_refused(self):
        with self.assertRaises(AssertionError):
            validate_export_protocol(self.good(), "different", 6, 1, True)

    def test_missing_browser_matrix_refused(self):
        e = self.good(); del e["capsulesInfo"]["groomMatrixWorld"]
        with self.assertRaises(AssertionError):
            validate_export_protocol(e, "abc", 6, 1, True)

    def test_wrong_capsule_count_refused(self):
        with self.assertRaises(AssertionError):
            validate_export_protocol(self.good(), "abc", 0, 1, True)


if __name__ == "__main__":
    unittest.main()
