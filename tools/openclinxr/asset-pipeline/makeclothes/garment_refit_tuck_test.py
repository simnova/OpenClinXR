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

    def _neutral(self, doc, blob):
        return gr.neutral_pose_matrices(doc, blob, doc["skins"][0], gr.DEFAULT_NEUTRAL_POSES)

    def _assert_poses_equal(self, got, want):
        self.assertEqual(len(got), len(want))
        for g, w in zip(got, want):
            self.assertTrue(np.allclose(g, w), f"pose matrices differ:\n{g}\nvs\n{w}")

    def test_no_flags_gives_neutral_poses(self):
        doc, blob = NeutralPosesTest()._synthetic()
        poses = gr.refit_poses(self._args(), doc, blob, doc["skins"][0], "person_x")
        self._assert_poses_equal(poses, self._neutral(doc, blob))

    def test_missing_poses_key_falls_back_to_neutral(self):
        import tempfile as _tf
        from pathlib import Path as _P
        doc, blob = NeutralPosesTest()._synthetic()
        with _tf.TemporaryDirectory() as tmp:
            poses_path = _P(tmp) / "poses.npz"
            np.savez(poses_path, other_actor=np.zeros((1, 2, 3, 4)))
            poses = gr.refit_poses(self._args(poses=poses_path), doc, blob, doc["skins"][0], "person_x")
        self._assert_poses_equal(poses, self._neutral(doc, blob))

    def test_missing_poses_key_with_pose_fixture_refuses(self):
        # J1-4a (reviews/F3c FIX 1): a --poses file with no entry for this actor
        # plus a --pose-fixture must refuse again -- the fixture is keyed to a
        # different cast npz, and silently writing a fixture refit while the
        # log says "neutral fallback" hides the mismatch.
        import json as _json
        import tempfile as _tf
        from pathlib import Path as _P
        doc, blob = NeutralPosesTest()._synthetic()
        with _tf.TemporaryDirectory() as tmp:
            poses_path = _P(tmp) / "poses.npz"
            np.savez(poses_path, other_actor=np.zeros((1, 2, 3, 4)))
            fixture = _P(tmp) / "fixture.json"
            fixture.write_text(_json.dumps({"actors": {"person_x.glb": [{"rotations": {}}]}}))
            with self.assertRaises(SystemExit) as cm:
                gr.refit_poses(self._args(poses=poses_path, pose_fixture=fixture),
                               doc, blob, doc["skins"][0], "person_x")
        msg = str(cm.exception)
        self.assertIn("person_x", msg)
        self.assertIn("--pose-fixture", msg)

    def test_stored_poses_key_wins_when_present(self):
        import tempfile as _tf
        from pathlib import Path as _P
        doc, blob = NeutralPosesTest()._synthetic()
        with _tf.TemporaryDirectory() as tmp:
            poses_path = _P(tmp) / "poses.npz"
            stored = np.tile(np.eye(4)[None, :3], (1, 2, 1, 1))
            stored[0, 0, 0, 3] = 0.25  # a distinctive stored matrix, not identity
            stored[0, 1, 1, 3] = -0.5
            np.savez(poses_path, person_x=stored)
            poses = gr.refit_poses(self._args(poses=poses_path), doc, blob, doc["skins"][0], "person_x")
        self.assertEqual(len(poses), 2)  # bind identity + the one stored pose
        self.assertTrue(np.allclose(poses[0], np.eye(4)[None, :3].repeat(2, 0)))
        self.assertTrue(np.allclose(poses[1], stored[0]),
                        f"stored pose matrices lost:\n{poses[1]}\nvs\n{stored[0]}")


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


class LowShoeSkinHideTest(unittest.TestCase):
    """K1-2: skin inside a closed low shoe (below its rim) is not drawn --
    sole/side/toe skin showed through the closed parts from outside -- while
    skin at/above the rim (the ankle entering the shoe) keeps its decision."""

    def test_hides_below_rim_only(self):
        # centroids: sole skin (y .005), dorsum (y .04), ankle at rim (y .075),
        # ankle above rim (y .12), same set on the right foot, one outside hull
        cents = np.array([
            [0.19, 0.005, 0.14], [0.19, 0.040, 0.14], [0.19, 0.075, 0.14], [0.19, 0.120, 0.14],
            [-0.19, 0.005, 0.14], [-0.19, 0.040, 0.14], [-0.19, 0.120, 0.14],
            [0.00, 0.005, 0.14],
        ])
        inside = np.array([True] * 7 + [False])
        show = np.ones(len(cents), bool)
        out, hidden = gr.hide_skin_inside_low_shoes(show, cents, inside, {True: 0.086, False: 0.086})
        self.assertFalse(out[0] or out[1] or out[4] or out[5], out)  # below rim-15mm: hidden
        self.assertTrue(out[2] and out[3] and out[6] and out[7], out)  # at/above rim, outside hull: kept
        self.assertEqual(hidden, 4)

    def test_low_shoe_mesh_names(self):
        self.assertTrue(gr.is_low_shoe_mesh("makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_x_mesh"))
        self.assertTrue(gr.is_low_shoe_mesh("makeclothes_library_footwear_toigo_flats_mpfb_x_mesh"))
        self.assertFalse(gr.is_low_shoe_mesh("makeclothes_library_footwear_culturalibre_male_boots_mpfb_x_mesh"))
        self.assertFalse(gr.is_low_shoe_mesh("makeclothes_library_scrub_shirt_mpfb_x_mesh"))


class FoldEaseClampTest(unittest.TestCase):
    """J1-5 (reviews/G2 FIX): fold-ease blends the lift toward neighbours AFTER
    the clearance loop; a vertex held at the layer floor must never be pulled
    back inside the body by that blend -- the ease result is re-clamped to
    the floor the clearance loop computed."""

    def test_eased_vertex_stays_at_or_above_its_floor(self):
        # one triangle, third vertex spiked 200 mm along +Z: the face turns
        # past 60 degrees, so fold-ease pulls it toward its neighbours (both
        # at 0). Its clearance floor is 150 mm (a layer demand), and the
        # eased value must not fall below it.
        p0 = np.array([[0.0, 0.0, 0.0], [0.1, 0.0, 0.0], [0.0, 0.1, 0.0]])
        cloth = np.array([[0, 1, 2]])
        normals = np.tile(np.array([0.0, 0.0, 1.0]), (3, 1))
        adj = np.array([[0.0, 1.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 0.0]])
        deg = adj.sum(1, keepdims=True)

        def mean(x):
            return adj @ x / deg

        h = np.array([0.0, 0.0, 0.20])
        floor = np.array([-np.inf, -np.inf, 0.15])
        out = gr.ease_folds(h.copy(), p0, normals, cloth, mean, floor)
        self.assertTrue(np.all(out >= floor), f"eased lift under the floor: {out} < {floor}")
        self.assertLess(out[2], 0.20, "the spike must actually be eased down")


if __name__ == "__main__":
    unittest.main()
