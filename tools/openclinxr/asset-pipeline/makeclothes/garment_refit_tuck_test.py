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


def _box(lo, hi, seg=3):
    """Axis box surface as a subdivided grid (seg x seg per face, outward
    tris -- winding checked against the box centre, so fixtures cannot
    wind inward). Subdivision matters: skin_to_draw drops shown
    components under 24 triangles, and a bare 12-tri box face set would
    be filtered away whole."""
    lo, hi = np.array(lo, float), np.array(hi, float)
    centre = (lo + hi) / 2
    P, T = [], []
    faces = [  # (fixed axis, fixed value, u axis, v axis)
        (0, lo[0], 1, 2), (0, hi[0], 1, 2),
        (1, lo[1], 0, 2), (1, hi[1], 0, 2),
        (2, lo[2], 0, 1), (2, hi[2], 0, 1),
    ]
    for ax, val, u, v in faces:
        base = len(P)
        grid = {}
        for i in range(seg + 1):
            for j in range(seg + 1):
                q = lo.copy()
                q[ax] = val
                q[u] = lo[u] + (hi[u] - lo[u]) * i / seg
                q[v] = lo[v] + (hi[v] - lo[v]) * j / seg
                grid[(i, j)] = len(P)
                P.append(q)
        for i in range(seg):
            for j in range(seg):
                a, b, c, d = grid[(i, j)], grid[(i + 1, j)], grid[(i + 1, j + 1)], grid[(i, j + 1)]
                for t in ((a, b, c), (a, c, d)):
                    n = np.cross(P[t[1]] - P[t[0]], P[t[2]] - P[t[0]])
                    T.append(t if n @ (np.array(P)[list(t)].mean(0) - centre) > 0 else (t[0], t[2], t[1]))
    return np.array(P), np.array(T)


def _boxes(parts):
    """Concatenate ((lo, hi), joint) boxes into one corner/tris/joints set."""
    P, T, J = [], [], []
    for (lo, hi), joint in parts:
        p, t = _box(lo, hi)
        T.append(t + sum(len(x) for x in P))
        P.append(p)
        J.extend([joint] * len(p))
    return np.concatenate(P), np.concatenate(T), np.array(J)


class CoverageHideTest(unittest.TestCase):
    """K3 (reviews/K1 FIX 1+3): hide only skin the cloth actually covers.
    Cone rays from skin under a toe box / sole hit the shoe (covered);
    skin seen through the shoe opening escapes (kept). The `allowed`
    mask is the gown rule's torso/legs-only restriction."""

    def _cloth(self):
        # sole slab + toe-box slab over the front half; opening behind it
        parts = [(((0.045, 0.0, -0.045), (0.175, 0.008, 0.245)), 0),
                 (((0.045, 0.06, 0.13), (0.175, 0.075, 0.245)), 0),
                 (((0.045, 0.008, 0.23), (0.175, 0.06, 0.245)), 0)]
        return _boxes(parts)[:2]

    def test_covered_hidden_opening_kept(self):
        cloth_p, cloth_t = self._cloth()
        cents = np.array([
            [0.11, 0.07, 0.18],    # dorsum under toe box
            [0.11, 0.07, 0.06],    # dorsum under the opening
            [0.11, 0.01, 0.06],    # sole skin (normal down)
            [0.11, 0.07, 0.18],    # same as toe dorsum but disallowed (arm rule)
        ])
        normals = np.array([[0., 1, 0], [0., 1, 0], [0., -1, 0], [0., 1, 0]])
        allowed = np.array([True, True, True, False])
        out, hidden = gr.hide_covered_skin(np.ones(4, bool), cents, normals,
                                           cloth_p, cloth_t, allowed)
        self.assertFalse(out[0], "skin under the toe box is covered by the shoe")
        self.assertTrue(out[1], "skin seen through the opening stays drawn")
        self.assertFalse(out[2], "sole skin is covered by the sole")
        self.assertTrue(out[3], "disallowed segment (arm) is never hidden by coverage")
        self.assertEqual(hidden, 2)

    def test_tilted_toe_box_shoe_decision(self):
        # K4 (reviews/K3 defect 1): a TILTED toe box (the entry-point shoe
        # above is axis-aligned, so a covered toe with a tilted normal was
        # never tested). This case calls shoe_covers and
        # shoe_decision_covered themselves:
        # - toe-front tri beside the tilted toe box: cone-covered, its
        #   vertical ray escapes beside the toe box, normal tilted
        #   up-forward (y=0.20) -- the K3 override drew it; the strict
        #   opening rule (seen from above = down-ray clear AND mostly
        #   up-facing AND inside the footprint) keeps it hidden.
        # - dorsum tri under the tilted toe box: cone-covered and blocked
        #   from above -- hidden.
        # - dorsum tri under the opening: cone escapes -- drawn.
        def tilt_box(lo, hi, cen, deg):
            p, t = _box(lo, hi, seg=4)
            c = np.array(cen, float)
            th = np.radians(deg)
            rot = np.array([[1, 0, 0], [0, np.cos(th), -np.sin(th)], [0, np.sin(th), np.cos(th)]])
            return (p - c) @ rot.T + c, t

        parts = [_box((0.045, 0.0, -0.045), (0.175, 0.008, 0.245), seg=4),
                 tilt_box((0.045, 0.055, 0.13), (0.175, 0.07, 0.20), (0.11, 0.0625, 0.165), -35),
                 _box((0.045, 0.008, 0.23), (0.175, 0.12, 0.245), seg=4),
                 _box((0.045, 0.008, -0.03), (0.06, 0.09, 0.13), seg=4),
                 _box((0.16, 0.008, -0.03), (0.175, 0.09, 0.13), seg=4),
                 _box((0.045, 0.008, 0.13), (0.06, 0.09, 0.23), seg=4),
                 _box((0.16, 0.008, 0.13), (0.175, 0.09, 0.23), seg=4),
                 _box((0.045, 0.008, -0.045), (0.175, 0.09, -0.03), seg=4)]
        cloth_p = np.concatenate([p for p, _ in parts])
        cloth_t = np.concatenate([t + sum(len(x) for x, _ in parts[:i]) for i, (_, t) in enumerate(parts)])
        cents = np.array([
            [0.11, 0.025, 0.220],   # toe-front beside the tilted toe box
            [0.11, 0.045, 0.160],   # dorsum under the tilted toe box
            [0.11, 0.060, -0.020],  # dorsum under the opening
            [0.11, 0.012, 0.262],   # toe-tip skin outside the shell, sole band
        ])
        normals = gr.unit(np.array([[0, 0.20, 0.98], [0, 0.75, 0.66], [0.0, 1, 0], [0, 0.20, 0.98]]))
        cone = gr.shoe_covers(cents, normals, cloth_p, cloth_t)
        up_covered = gr.cloth_covers(cents, np.tile([0.0, 1, 0], (4, 1)), cloth_p, cloth_t)
        self.assertTrue(cone[0], "toe-front tri is cone-covered by the tilted toe box")
        self.assertFalse(up_covered[0], "its vertical ray escapes beside the toe box (the K3 defect shape)")
        self.assertTrue(cone[1], "dorsum under the tilted toe box is cone-covered")
        self.assertFalse(cone[2], "dorsum under the opening escapes the cone")
        self.assertFalse(cone[3], "toe-tip tri outside the shell escapes the cone (past the tip)")
        decision = gr.shoe_decision_covered(cents, normals, cloth_p, cloth_t)
        self.assertTrue(decision[0], "toe-front tri beside the toe box must stay hidden (not seen through the opening)")
        self.assertTrue(decision[1], "dorsum under the tilted toe box must stay hidden")
        self.assertFalse(decision[2], "dorsum seen through the opening must be drawn")
        self.assertTrue(decision[3], "sole-band skin outside the shell at the toe tip must stay hidden")

    def test_low_shoe_mesh_names(self):
        self.assertTrue(gr.is_low_shoe_mesh("makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_x_mesh"))
        self.assertTrue(gr.is_low_shoe_mesh("makeclothes_library_footwear_toigo_flats_mpfb_x_mesh"))
        self.assertFalse(gr.is_low_shoe_mesh("makeclothes_library_footwear_culturalibre_male_boots_mpfb_x_mesh"))
        self.assertFalse(gr.is_low_shoe_mesh("makeclothes_library_scrub_shirt_mpfb_x_mesh"))


class LowShoeEntryPointTest(unittest.TestCase):
    """K3 (reviews/K1 FIX 3-checks): the shoe rule through the REAL entry
    point -- garment_refit.run() on a synthetic GLB built in-test (body +
    open low shoe, real in_footwear/boot/coverage/expansion paths).
    Asserts the foot is IN the shoe: dorsum through the opening drawn,
    sole and toe-under-toebox hidden, shoe shell expanded off the foot."""

    JOINTS = [  # (node name, rest translation); skin order = this order
        ("pelvis", (0, 0.95, 0)), ("spine01", (0, 1.10, 0)),
        ("shoulder01.L", (-0.18, 1.35, 0)), ("shoulder01.R", (0.18, 1.35, 0)),
        ("upperarm01.L", (-0.28, 1.32, 0)), ("upperarm01.R", (0.28, 1.32, 0)),
        ("upperarm02.L", (-0.30, 1.15, 0)), ("upperarm02.R", (0.30, 1.15, 0)),
        ("lowerarm01.L", (-0.30, 0.95, 0)), ("lowerarm01.R", (0.30, 0.95, 0)),
        ("upperleg01.L", (-0.11, 0.90, 0)), ("upperleg01.R", (0.11, 0.90, 0)),
        ("lowerleg01.L", (-0.11, 0.50, 0)), ("lowerleg01.R", (0.11, 0.50, 0)),
        ("foot.L", (-0.11, 0.08, 0.02)), ("foot.R", (0.11, 0.08, 0.02)),
        ("toe.L", (-0.11, 0.03, 0.20)), ("toe.R", (0.11, 0.03, 0.20)),
    ]

    def _person_glb(self, path):
        import json as _json

        from glb_index_io import append_index_arrays, write_glb

        J = {n: i for i, (n, _) in enumerate(self.JOINTS)}
        body_parts = [
            (((-0.16, 0.95, -0.10), (0.16, 1.45, 0.10)), J["spine01"]),
            (((-0.32, 1.05, -0.04), (-0.24, 1.35, 0.04)), J["upperarm02.L"]),
            (((0.24, 1.05, -0.04), (0.32, 1.35, 0.04)), J["upperarm02.R"]),
            (((-0.34, 0.70, -0.04), (-0.26, 1.05, 0.04)), J["lowerarm01.L"]),
            (((0.26, 0.70, -0.04), (0.34, 1.05, 0.04)), J["lowerarm01.R"]),
            (((-0.16, 0.50, -0.06), (-0.06, 0.95, 0.06)), J["upperleg01.L"]),
            (((0.06, 0.50, -0.06), (0.16, 0.95, 0.06)), J["upperleg01.R"]),
            (((-0.15, 0.16, -0.04), (-0.07, 0.50, 0.05)), J["lowerleg01.L"]),
            (((0.07, 0.16, -0.04), (0.15, 0.50, 0.05)), J["lowerleg01.R"]),
            (((-0.14, 0.07, 0.00), (-0.08, 0.16, 0.06)), J["lowerleg01.L"]),
            (((0.08, 0.07, 0.00), (0.14, 0.16, 0.06)), J["lowerleg01.R"]),
        ]
        foot = J["foot.R"]
        # ONE foot box per side (subdivided top face gives the dorsum zones);
        # stacked segment boxes would add internal seam faces no body has.
        body_parts.append((((0.06, 0.01, -0.03), (0.16, 0.07, 0.23)), foot))
        body_parts.append((((-0.16, 0.01, -0.03), (-0.06, 0.07, 0.23)), J["foot.L"]))
        shoe_parts = [
            (((0.045, 0.0, -0.045), (0.175, 0.008, 0.245)), foot),     # sole
            (((0.045, 0.06, 0.13), (0.175, 0.075, 0.245)), foot),      # toe-box top (intersects dorsum)
            (((0.045, 0.008, 0.23), (0.175, 0.06, 0.245)), foot),      # toe front
            (((0.045, 0.008, 0.13), (0.060, 0.06, 0.23)), foot),       # side walls, front
            (((0.160, 0.008, 0.13), (0.175, 0.06, 0.23)), foot),
            (((0.045, 0.008, -0.03), (0.060, 0.055, 0.13)), foot),     # side walls, opening rim
            (((0.160, 0.008, -0.03), (0.175, 0.055, 0.13)), foot),
            (((0.045, 0.008, -0.045), (0.175, 0.065, -0.03)), foot),   # heel
        ]
        bp, bt, bj = _boxes(body_parts)
        sp, st, sj = _boxes(shoe_parts)
        doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0, 19, 20]}],
               "nodes": [{"name": "root", "children": list(range(1, 19))}]
               + [{"name": n, "translation": list(t)} for n, t in self.JOINTS]
               + [{"name": "body_node", "mesh": 0, "skin": 0},
                  {"name": "shoe_node", "mesh": 1, "skin": 0}],
               "skins": [{"joints": list(range(1, 19)), "skeleton": 0, "inverseBindMatrices": 0}],
               "meshes": [{"name": "mpfb_test_body", "primitives": [{}]},
                          {"name": "makeclothes_library_footwear_toigo_mj_cloth_shoes_test_mesh",
                           "primitives": [{}]}],
               "materials": [{"name": "mpfb_skin_test"}, {"name": "shoe_mat"}],
               "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}]}
        blob = bytearray()

        def attr(values, ctype, gtype):
            while len(blob) % 4:
                blob.append(0)
            raw = np.ascontiguousarray(values).tobytes()
            off = len(blob)
            blob.extend(raw)
            doc["bufferViews"].append({"buffer": 0, "byteOffset": off, "byteLength": len(raw)})
            acc = {"bufferView": len(doc["bufferViews"]) - 1, "byteOffset": 0,
                   "componentType": ctype, "count": len(values), "type": gtype}
            if gtype == "VEC3" and ctype == 5126:
                arr = np.asarray(values, float)
                acc["min"], acc["max"] = arr.min(0).tolist(), arr.max(0).tolist()
            doc["accessors"].append(acc)
            return len(doc["accessors"]) - 1

        # inverse bind matrices: world = translation(pos), IBM = translation(-pos), glTF column-major
        ibm = []
        for _, t in self.JOINTS:
            m = np.eye(4, dtype="<f4")
            m[:3, 3] = [-v for v in t]
            ibm.append(m.T.tobytes())  # column-major, as glTF stores MAT4
        doc["skins"][0]["inverseBindMatrices"] = attr(
            np.frombuffer(b"".join(ibm), dtype="<f4").reshape(-1, 16), 5126, "MAT4")

        def prim(p, t, j, mat):
            n = len(p)
            ids = np.arange(n)
            nrm = gr.normals(p, t, ids)
            w = np.zeros((n, 4), "<f4")
            w[:, 0] = 1.0
            jj = np.zeros((n, 4), "<u2")
            jj[:, 0] = j
            at = {"POSITION": attr(p.astype("<f4"), 5126, "VEC3"),
                  "NORMAL": attr(nrm.astype("<f4"), 5126, "VEC3"),
                  "JOINTS_0": attr(jj, 5123, "VEC4"),
                  "WEIGHTS_0": attr(w, 5126, "VEC4"),
                  "TEXCOORD_0": attr(np.zeros((n, 2), "<f4"), 5126, "VEC2")}
            idx = append_index_arrays(doc, blob, {"i": t.ravel()}, 5123)["i"]
            return {"attributes": at, "indices": idx, "material": mat}

        doc["meshes"][0]["primitives"] = [prim(bp, bt, bj, 0)]
        doc["meshes"][1]["primitives"] = [prim(sp, st, sj, 1)]
        doc["buffers"][0]["byteLength"] = len(blob)
        write_glb(str(path), doc, bytes(blob))
        return path

    def test_foot_in_open_shoe_through_run(self):
        import tempfile as _tf
        from pathlib import Path as _P

        from glb_index_io import decode, read_glb

        with _tf.TemporaryDirectory() as tmp:
            src = self._person_glb(_P(tmp) / "person.glb")
            out = _P(tmp) / "refit.glb"
            rep = gr.run(types.SimpleNamespace(
                glb=src, out=out, poses=None, pose_fixture=None, neutral_poses=None,
                library=[], actor=None))
            self.assertGreater(rep["shoe_lift_mm"][next(iter(rep["shoe_lift_mm"]))], 0)
            doc, blob = read_glb(str(out))
            body = next(m for m in doc["meshes"] if m["name"].endswith("_body"))
            drawn = np.zeros(0, bool)  # placeholder replaced below
            tris_drawn, all_pos, all_tris = [], [], []
            off = 0
            for p in body["primitives"]:
                pos = decode(doc, blob, p["attributes"]["POSITION"]).astype(float)
                t = decode(doc, blob, p["indices"]).reshape(-1, 3).astype(int) + off
                hidden = "_hidden_" in doc["materials"][p["material"]].get("name", "")
                tris_drawn.extend([not hidden] * len(t))
                all_tris.append(t)
                all_pos.append(pos)
                off += len(pos)
            pos = np.concatenate(all_pos)
            tris = np.concatenate(all_tris)
            drawn = np.array(tris_drawn, bool)
            cents = pos[tris].mean(1)
            fn = gr.unit(np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]]))

            def zone(name, sel):
                self.assertTrue(sel.any(), f"zone {name} has no triangles")
                return drawn[sel]

            right = cents[:, 0] > 0.04
            # opening interior (z<0.10): the tri at z~0.112 sits under the
            # toe-box corner -- covered there is correct (rim margin)
            dorsum_opening = zone("dorsum opening", right & (fn[:, 1] > 0.9) & (cents[:, 1] > 0.06) & (cents[:, 1] < 0.09) & (cents[:, 2] > 0.04) & (cents[:, 2] < 0.10))
            self.assertTrue(dorsum_opening.all(), "dorsum seen through the opening must be drawn")
            toe = zone("toe", right & (fn[:, 1] > 0.9) & (cents[:, 1] > 0.06) & (cents[:, 1] < 0.09) & (cents[:, 2] > 0.15))
            self.assertFalse(toe.any(), "skin under the toe box must stay hidden")
            sole = zone("sole", right & (fn[:, 1] < -0.9) & (cents[:, 1] < 0.03))
            self.assertFalse(sole.any(), "sole skin under the shoe sole must stay hidden")
            ankle = zone("ankle", right & (fn[:, 2] > 0.9) & (cents[:, 1] > 0.09) & (cents[:, 1] < 0.2) & (np.abs(cents[:, 2] - 0.06) < 0.01))
            self.assertTrue(ankle.all(), "ankle above the rim must stay drawn")
            # shoe shell expanded off the foot: no shoe vertex inside the body
            shoe = next(m for m in doc["meshes"] if "footwear" in m["name"].lower())
            spos = np.concatenate([decode(doc, blob, q["attributes"]["POSITION"]).astype(float)
                                   for q in shoe["primitives"]])
            d = gr.near(spos, pos[tris])[2]
            self.assertGreater(float(d.min()), -0.002, f"shoe still inside body by {-d.min()*1000:.1f}mm")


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
