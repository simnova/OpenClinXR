"""make_idles: looping, centring and refusal of idle clips (no models needed)."""

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import make_idles as mi  # noqa: E402
from keyposes import SOMA  # noqa: E402
from rig import rotvec_to_mat  # noqa: E402


def clip(sway_m: float, head_deg: float, tremble_m: float = 0.0):
    """Three hundred frames of a person facing +x whose hips sway to their left and whose head nods."""
    n, t = 300, np.arange(300) / 30
    joints = np.zeros((n, 77, 3))
    joints[:, 0] = [0, 0.9, 0]
    joints[:, SOMA["neck1"]] = [0, 1.4, 0]
    joints[:, SOMA["arm.L"]], joints[:, SOMA["arm.R"]] = [0, 1.35, -0.2], [0, 1.35, 0.2]
    joints[:, 0, 2] -= sway_m * np.sin(2 * np.pi * t / 5) + tremble_m * np.sin(2 * np.pi * 9 * t)
    rots = np.tile(np.eye(3), (n, 77, 1, 1))
    for f in range(n):
        rots[f, 6] = rotvec_to_mat(np.radians(head_deg) * np.sin(2 * np.pi * t[f] / 4) * np.array([0, 0, -1.0]))
    return joints, rots


class MakeIdlesTest(unittest.TestCase):
    def test_idle_is_centred_loops_and_is_told_in_the_persons_own_directions(self) -> None:
        idle = mi.idle_from_clip(*clip(0.02, 4))
        hips = idle["hips"]
        self.assertEqual(len(hips), 240)
        self.assertTrue(np.allclose(hips.mean(0), 0, atol=1e-9))
        self.assertGreater(np.ptp(hips[:, 0]), 0.03)  # to their left
        self.assertLess(np.ptp(hips[:, 2]), 1e-6)
        steps = np.linalg.norm(np.diff(np.vstack([hips, hips[:1]]), axis=0), axis=1)
        self.assertLess(steps[-1], steps.max() * 1.01)  # the last sample runs on into the first
        head = idle["rotations"]["head"]
        self.assertGreater(np.ptp(head[:, 0]), np.radians(5))  # a nod is about the left-right axis
        self.assertLess(np.ptp(head[:, 1:]), 1e-3)
        self.assertEqual(mi.check("standing", idle), [])

    def test_trembling_is_smoothed_away(self) -> None:
        still, shaky = (mi.idle_from_clip(*clip(0.02, 4, tremble))["hips"] for tremble in (0.0, 0.01))
        self.assertTrue(np.allclose(still, shaky, atol=2e-4))

    def test_a_lifeless_and_a_wild_clip_are_refused(self) -> None:
        self.assertEqual(mi.check("standing", mi.idle_from_clip(*clip(0.0, 0))), ["hips hardly move", "upper body hardly moves"])
        self.assertIn("head leaves the pose", mi.check("seated", mi.idle_from_clip(*clip(0.0, 40))))


if __name__ == "__main__":
    unittest.main()
