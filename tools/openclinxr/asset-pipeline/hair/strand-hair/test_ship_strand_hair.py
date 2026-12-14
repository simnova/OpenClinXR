"""mise exec -- python3 tools/openclinxr/asset-pipeline/hair/strand-hair/test_ship_strand_hair.py"""
import struct
import unittest

import numpy as np

from ship_strand_hair import CLEARANCE, closest, finish

# A 20 cm square of skin facing up.
SKIN = np.array([[[-0.1, 0, -0.1], [-0.1, 0, 0.1], [0.1, 0, 0.1]], [[-0.1, 0, -0.1], [0.1, 0, 0.1], [0.1, 0, -0.1]]], float)


def groom(points):
    head = bytearray(64)
    head[:4] = b"CXRH"
    head[8:16] = struct.pack("<2I", 1, len(points))
    head[40:64] = struct.pack("<6f", -0.01, -0.01, -0.01, 0.01, 0.01, 0.01)
    return bytes(head) + np.c_[points, np.ones(len(points))].astype("<f4").tobytes() + b"tail"


class Finish(unittest.TestCase):
    def test_distance_is_signed_by_the_side_of_the_skin(self):
        hit, normal, signed = closest(np.array([[0, 0.01, 0], [0, -0.01, 0], [0.13, 0.04, 0]]), SKIN)
        np.testing.assert_allclose(signed, [0.01, -0.01, 0.04], atol=1e-9)
        np.testing.assert_allclose(hit[2], [0.1, 0, 0], atol=1e-9)
        np.testing.assert_allclose(normal[0], [0, 1, 0], atol=1e-9)

    def test_lifts_points_under_the_skin_and_keeps_root_and_far_points(self):
        data, lifted = finish(groom([[0, 0.0004, 0], [0.01, -0.001, 0], [0.02, 0.01, 0], [0.03, -0.05, 0]]), SKIN, 0.001, 0)
        rows = np.frombuffer(data, "<f4", 16, 64).reshape(4, 4)
        self.assertEqual(lifted, 1)
        np.testing.assert_allclose(rows[:, 1], [0.0004, CLEARANCE, 0.01, -0.05], atol=1e-7)
        self.assertTrue(data.endswith(b"tail"))
        np.testing.assert_allclose(struct.unpack("<6f", data[40:64]), [-0.01, -0.05, -0.01, 0.03, 0.01, 0.01], atol=1e-7)

    def test_smoothing_flattens_a_crimp_and_holds_the_ends(self):
        crimp = np.c_[np.linspace(0, 0.09, 20), 0.05 + 0.002 * (-1.0) ** np.arange(20), np.zeros(20)]
        rows = np.frombuffer(finish(groom(crimp), SKIN, 0.001, 25)[0], "<f4", 80, 64).reshape(20, 4)
        self.assertLess(np.ptp(rows[5:15, 1]), 0.0008)
        np.testing.assert_allclose(rows[[0, -1], :3], crimp[[0, -1]], atol=1e-7)


if __name__ == "__main__":
    unittest.main()
