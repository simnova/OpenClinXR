"""tuck() lowers a tucked shirt's hem under the waistband without stepping it at the angle-sector edges.

A per-sector constant drop and hem height scalloped the re-baked child's shirt along the waistband (child-fix
2026-12-15, cap/sub view w). Interpolating both between sector centres keeps the hem continuous in angle."""
import types
import unittest

import numpy as np

import garment_refit as gr


def shirt_and_waist(rings=12, around=360):
    """A cylinder shirt (radius 0.15 m) whose hem rises with angle, over a flat waistband ring at y=0."""
    ang = np.linspace(-np.pi, np.pi, around, endpoint=False) + 1e-3
    hem = 0.05 + 0.03 * np.sin(ang)  # 20-80 mm above the band: skin shows all round
    rows = []
    for r in range(rings):
        rows.append(np.stack([0.15 * np.sin(ang), hem + 0.02 * r, 0.15 * np.cos(ang)], 1))
    p = np.concatenate(rows)
    g = types.SimpleNamespace(p=p.copy(), one=np.arange(len(p)), id=np.arange(len(p)))
    wa = np.linspace(-np.pi, np.pi, 720, endpoint=False)
    waist = np.concatenate([np.stack([0.16 * np.sin(wa), y + 0.002 * np.cos(wa), 0.16 * np.cos(wa)], 1) for y in np.linspace(-0.03, 0.0, 7)])
    return g, p, waist, around


class TuckTest(unittest.TestCase):
    def test_hem_reaches_under_the_band(self):
        g, _, waist, around = shirt_and_waist()
        gr.tuck(g, waist)
        self.assertLess(g.p[:around, 1].max(), waist[:, 1].max() - 0.01, "the hem ends less than 10 mm under the waistband top")

    def test_hem_has_no_steps_at_sector_edges(self):
        g, before, waist, around = shirt_and_waist()
        gr.tuck(g, waist)
        drop = before[:, 1] - g.p[:, 1]
        # neighbours 1 degree apart: a continuous hem changes by well under a millimetre
        for ring in (0, 2):
            d = drop[ring * around:(ring + 1) * around]
            jump = np.abs(np.diff(np.append(d, d[0]))).max()
            self.assertLess(jump, 0.001, f"ring {ring}: {jump * 1000:.2f} mm step between neighbouring vertices")


class PosesKeyTest(unittest.TestCase):
    """F3c-8: a supplied person gets the NEUTRAL poses without any flag. Pose
    selection lives in refit_poses(): an explicit poses file with this actor's
    key keeps the legacy stored poses; a poses file with NO entry for this
    actor (the shipped-cast npz handed to an invented person) falls back to
    the neutral rest/check poses instead of refusing; no flags at all also
    means neutral. A pose fixture keeps its legacy bind+fixture poses."""

    def _args(self, **kw):
        base = dict(poses=None, pose_fixture=None, neutral_poses=None)
        base.update(kw)
        return types.SimpleNamespace(**base)

    def test_no_flags_gives_neutral_poses(self):
        doc, blob = NeutralPosesTest()._synthetic()
        poses = gr.refit_poses(self._args(), doc, blob, doc["skins"][0], "person_x")
        self.assertEqual(len(poses), 2)  # neutral rest + check

    def test_missing_poses_key_falls_back_to_neutral(self):
        import tempfile as _tf
        from pathlib import Path as _P
        doc, blob = NeutralPosesTest()._synthetic()
        with _tf.TemporaryDirectory() as tmp:
            poses_path = _P(tmp) / "poses.npz"
            np.savez(poses_path, other_actor=np.zeros((1, 2, 3, 4)))
            poses = gr.refit_poses(self._args(poses=poses_path), doc, blob, doc["skins"][0], "person_x")
        self.assertEqual(len(poses), 2)  # neutral fallback, not a refusal

    def test_stored_poses_key_wins_when_present(self):
        import tempfile as _tf
        from pathlib import Path as _P
        doc, blob = NeutralPosesTest()._synthetic()
        with _tf.TemporaryDirectory() as tmp:
            poses_path = _P(tmp) / "poses.npz"
            stored = np.tile(np.eye(4)[None, :3], (1, 2, 1, 1))
            np.savez(poses_path, person_x=stored)
            poses = gr.refit_poses(self._args(poses=poses_path), doc, blob, doc["skins"][0], "person_x")
        self.assertEqual(len(poses), 2)  # bind identity + the one stored pose
        self.assertTrue(np.allclose(poses[0], np.eye(4)[None, :3].repeat(2, 0)))


class NeutralPosesTest(unittest.TestCase):
    """Neutral poses (F3b-6): stem-independent rest/check delta rotations from
    tools/openclinxr/asset-pipeline/makeclothes/neutral-poses.json, applied to
    any body's rest local rotations. Rest (identity deltas) must reproduce the
    GLB rest skin matrices; the check pose must move the check joints."""

    def _synthetic(self):
        import json as _json
        ibm = np.tile(np.eye(4, dtype="<f4").ravel(), 2)
        doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
               "nodes": [{"mesh": 0, "skin": 0},
                         {"name": "root", "children": [2, 3]},
                         {"name": "upperarm01.L", "translation": [0.1, 0.0, 0.0],
                          "rotation": [0.0, 0.0, 0.3826834, 0.9238795]},
                         {"name": "upperleg01.L", "translation": [0.0, -0.1, 0.0]}],
               "skins": [{"joints": [2, 3], "inverseBindMatrices": 0}],
               "meshes": [{"name": "mpfb_test_body", "primitives": []}],
               "accessors": [{"count": 2, "componentType": 5126, "type": "MAT4", "bufferView": 0}],
               "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": int(ibm.nbytes)}],
               "buffers": [{"byteLength": int(ibm.nbytes)}]}
        return doc, ibm.tobytes()

    def test_neutral_file_shape(self):
        import json as _json
        from pathlib import Path as _P
        path = _P(__file__).with_name("neutral-poses.json")
        doc = _json.loads(path.read_text())
        self.assertIn("rest", doc["poses"])
        self.assertIn("check", doc["poses"])
        self.assertTrue(all(q == [0.0, 0.0, 0.0, 1.0] for q in doc["poses"]["rest"].values()))
        self.assertEqual(set(doc["poses"]["check"]),
                         {"upperarm01.L", "upperarm01.R", "upperleg01.L", "upperleg01.R",
                          "lowerleg01.L", "lowerleg01.R"})
        text = path.read_text()
        for shipped in ("aisha", "ob-patient", "mpfb-ob", "kevin", "robert"):
            self.assertNotIn(shipped, text)

    def test_rest_is_rest_and_check_moves(self):
        import tempfile as _tf
        from pathlib import Path as _P
        doc, blob = self._synthetic()
        skin = doc["skins"][0]
        with _tf.TemporaryDirectory() as tmp:
            poses_path = _P(tmp) / "neutral.json"
            poses_path.write_text(_P(__file__).with_name("neutral-poses.json").read_text())
            mats = gr.neutral_pose_matrices(doc, blob, skin, poses_path)
        self.assertEqual(len(mats), 2)
        # rest: world matrices equal the GLB rest locals (identity IBM)
        self.assertTrue(np.allclose(mats[0][0][:3, :3],
                                    gr.quat_matrix([0.0, 0.0, 0.3826834, 0.9238795])[:3, :3], atol=1e-6))
        self.assertTrue(np.allclose(mats[0][1][:3, :3], np.eye(3), atol=1e-6))
        # check: upperarm01.L delta -45deg about Z composed on rest; leg +60 about X
        self.assertFalse(np.allclose(mats[1][0][:3, :3], mats[0][0][:3, :3], atol=1e-6))
        self.assertTrue(np.allclose(mats[1][1][:3, :3],
                                    gr.quat_matrix([0.5, 0.0, 0.0, 0.8660254])[:3, :3], atol=1e-6))

    def test_non_unit_quat_refuses_plainly(self):
        import json as _json
        import tempfile as _tf
        from pathlib import Path as _P
        doc, blob = self._synthetic()
        with _tf.TemporaryDirectory() as tmp:
            bad = _P(tmp) / "bad.json"
            bad.write_text(_json.dumps({"poses": {"rest": {"upperarm01.L": [2.0, 0.0, 0.0, 0.0]}}}))
            with self.assertRaises(SystemExit) as cm:
                gr.neutral_pose_matrices(doc, blob, doc["skins"][0], bad)
            self.assertIn("not a unit quaternion", str(cm.exception))


if __name__ == "__main__":
    unittest.main()
