"""drape_garment.py (DR1): fabric sourcing, product pose parsing, the
pose/inverse round trip, boundary-loop pins, weight smoothing, the
crossing counter, and start-of-run tool preflight -- pinned on synthetic
inputs so a silent pose retype or an unsourced fabric value fails here."""
import unittest
from unittest import mock
from pathlib import Path

import numpy as np

import drape_garment as dg


class FabricTableTest(unittest.TestCase):
    def test_every_fabric_value_has_a_source(self):
        for name in ("cotton_gown", "scrub_cotton", "knit", "denim_heavy"):
            self.assertIn(name, dg.FABRICS)
            for key, val in dg.FABRICS[name].items():
                if key == "label":
                    continue
                self.assertIsInstance(val, tuple, f"{name}.{key} carries no source")
                self.assertTrue(val[1].strip(), f"{name}.{key} source is empty")
        p = dg.fabric_params("cotton_gown")
        for key in ("mass", "tension_stiffness", "bending_stiffness", "friction", "quality"):
            self.assertIn(key, p)

    def test_unknown_fabric_refused(self):
        with self.assertRaises(SystemExit):
            dg.fabric_params("velvet")


class ProductPoseParseTest(unittest.TestCase):
    def test_root_euler_read_from_product_source(self):
        parsed = dg.parse_product_lying_pose(dg.DEFAULT_POSE_SOURCE)
        x, y, z = parsed["root_euler_xyz"]
        self.assertAlmostEqual(x, -np.pi / 2, places=9)
        self.assertAlmostEqual(y, 0.0, places=9)
        self.assertAlmostEqual(z, np.pi / 2, places=9)
        self.assertIn("pelvis", parsed["bone_eulers"])
        self.assertAlmostEqual(parsed["bone_eulers"]["thighL"]["x"], -np.pi, places=9)

    def test_root_basis_maps_head_left_face_as_product_documents(self):
        # supine-pose.ts: head -> -X, left (+X bind) -> -Z, face (+Z bind) -> +Y
        R = dg.euler_xyz_matrix((-np.pi / 2, 0.0, np.pi / 2))
        self.assertTrue(np.allclose(R @ [0, 1, 0], [-1, 0, 0], atol=1e-9))
        self.assertTrue(np.allclose(R @ [1, 0, 0], [0, 0, -1], atol=1e-9))
        self.assertTrue(np.allclose(R @ [0, 0, 1], [0, 1, 0], atol=1e-9))
        self.assertAlmostEqual(float(np.linalg.det(R)), 1.0, places=9)

    def test_missing_pose_source_refused(self):
        with self.assertRaises(SystemExit):
            dg.parse_product_lying_pose(Path("/nonexistent/supine-pose.ts"))


class PreflightTest(unittest.TestCase):
    def test_explicit_missing_blender_refused_at_start(self):
        with self.assertRaises(SystemExit) as cm:
            dg.resolve_blender("/nonexistent/Blender-5.3")
        self.assertIn("not an executable file", str(cm.exception))

    def test_preflight_refuses_missing_support_glb(self):
        # CI has no Blender: stand in for the binary so the support check is reached.
        with mock.patch.object(dg, "resolve_blender", return_value=Path("/blender")), \
                mock.patch.object(dg, "blender_version", return_value="5.3.0"), \
                self.assertRaises(SystemExit) as cm:
            dg.preflight(support_glb=Path("/nonexistent/bed.glb"), fabric="cotton_gown")
        self.assertIn("support GLB", str(cm.exception))


class InversePoseTest(unittest.TestCase):
    def test_rigid_round_trip_is_exact(self):
        rng = np.random.default_rng(7)
        R = dg.euler_xyz_matrix((-np.pi / 2, 0.0, np.pi / 2))
        mats = np.tile(np.eye(4), (3, 1, 1))
        mats[:, :3, :3] = R
        mats[:, :3, 3] = [0.1, 0.5, -0.2]
        pos = rng.normal(size=(50, 3))
        w = np.zeros((50, 3)); w[:, 0] = 1.0
        posed = dg.dense_lbs(pos, w, mats)
        back = dg.inverse_lbs(posed, w, mats)
        self.assertLess(float(np.linalg.norm(back - pos, axis=1).max()), 1e-9)

    def test_blended_two_bone_round_trip(self):
        rng = np.random.default_rng(3)
        m1 = np.eye(4); m1[:3, :3] = dg.euler_xyz_matrix((0.3, 0.0, 0.0)); m1[:3, 3] = [0, 0.1, 0]
        m2 = np.eye(4); m2[:3, :3] = dg.euler_xyz_matrix((0.0, 0.2, -0.1)); m2[:3, 3] = [0.05, 0, 0]
        mats = np.stack([m1, m2])
        pos = rng.normal(size=(40, 3)) * 0.3
        w = np.column_stack([np.linspace(0, 1, 40), np.linspace(1, 0, 40)])
        posed = dg.dense_lbs(pos, w, mats)
        back = dg.inverse_lbs(posed, w, mats)
        self.assertLess(float(np.linalg.norm(back - pos, axis=1).max()), 1e-8)


class BoundaryAndSmoothingTest(unittest.TestCase):
    def _tube(self, rings=4, around=8):
        pos = []
        for r in range(rings):
            for k in range(around):
                a = 2 * np.pi * k / around
                pos.append((0.2 * np.cos(a), r * 0.1, 0.2 * np.sin(a)))
        tris = []
        for r in range(rings - 1):
            for k in range(around):
                a0 = r * around + k; b0 = r * around + (k + 1) % around
                tris.append((a0, b0, b0 + around)); tris.append((a0, b0 + around, a0 + around))
        return np.array(pos), np.array(tris)

    def test_boundary_loops_are_two_rings(self):
        _p, tris = self._tube()
        loops = dg.boundary_loops(tris)
        self.assertEqual(sorted(len(x) for x in loops), [8, 8])

    def test_smooth_weights_reduces_centreline_jump(self):
        pos, tris = self._tube()
        w = np.zeros((len(pos), 2))
        w[pos[:, 0] < 0, 0] = 1.0; w[pos[:, 0] >= 0, 1] = 1.0
        e = np.unique(np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1), axis=0)
        before = np.abs(w[e[:, 0]] - w[e[:, 1]]).sum(1).max()
        out = dg.smooth_weights(w, tris, passes=8)
        after = np.abs(out[e[:, 0]] - out[e[:, 1]]).sum(1).max()
        self.assertEqual(before, 2.0)
        self.assertLess(float(after), 1.5)
        self.assertTrue(np.allclose(out.sum(1), 1.0))


class CrossingCountTest(unittest.TestCase):
    def test_intersecting_triangles_counted_clear_ones_not(self):
        # cloth triangle pierced by a body triangle vs the same triangle clear above it
        cloth = np.array([[0.0, 0.0, 0.0], [0.2, 0.0, 0.0], [0.1, 0.2, 0.0]])
        body = np.array([[0.1, -0.1, -0.1], [0.1, 0.3, -0.1], [0.1, 0.1, 0.2]])
        tri = np.array([[0, 1, 2]])
        hit_a, _ = dg.count_tri_intersections(cloth, tri, body, tri, radius=1.0)
        self.assertEqual(len(hit_a), 1)
        hit_a2, _ = dg.count_tri_intersections(cloth + [0, 0, 1.0], tri, body, tri, radius=1.0)
        self.assertEqual(len(hit_a2), 0)

    def test_crossing_zones(self):
        # shoulder tip at origin-ish, plane at y=0: one centroid in each zone
        cents = np.array([
            [0.0, 0.50, 0.0],    # within 130 mm of the shoulder tip below
            [0.50, 0.02, 0.10],  # within 40 mm above the plane -> under body
            [0.50, 0.50, 0.10],  # neither -> visible
        ])
        tips = [np.array([-0.05, 0.42, 0.0])]
        z = dg.crossing_zones(cents, plane_y=0.0, shoulder_tips=tips)
        self.assertEqual(z, {"shoulderArmpit": 1, "underBody": 1, "visible": 1})


if __name__ == "__main__":
    unittest.main()
