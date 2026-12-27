#!/usr/bin/env python3
"""Unit tests for export_compact_16_glb -- synthetic mesh data, no network/GNM needed.

Run with the GNM venv python (numpy required):
    <venv>/bin/python -m unittest tools/openclinxr/asset-pipeline/gnm-head/test_export_compact_16_glb.py

The synthetic tests exercise the pure glTF builder; the exported-GLB test only
runs when the real export exists at the default trial-01 samples path.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from export_compact_16_glb import (  # noqa: E402
    CANONICAL_TARGET_NAMES,
    DEFAULT_OUTPUT,
    TARGET_SPECS,
    _anchors,
    _check_geometric_gates,
    _compute_one_target,
    _edge_index,
    _ridge_coefficients,
    accessor_array,
    build_glb,
    compute_vertex_normals,
    eye_lid_penetration,
    lid_aperture,
    lid_apertures,
    lid_loop_info,
    lip_gap_from_indices,
    midline_lip_gap,
    parse_glb,
)

EXPECTED_NAMES = [
    "brow_inner_raise",
    "brow_outer_raise",
    "brow_lower",
    "upper_lid_raise",
    "lid_tighten",
    "eyes_close",
    "cheek_raise",
    "nose_wrinkle_upper_lip_raise",
    "lip_corner_pull",
    "lip_corner_depress",
    "lip_press",
    "lip_funnel_pucker",
    "jaw_drop",
    "lower_lip_depress",
    "lip_stretch",
    "chin_raise",
]


def synthetic_mesh():
    """Two triangles forming a quad; normals from the builder's own helper."""
    positions = np.array(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [1.0, 1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.5, 0.25, 1.0],
        ],
        dtype=np.float64,
    )
    triangles = np.array([[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]], dtype=np.int64)
    normals = compute_vertex_normals(positions, triangles)
    return positions, normals, triangles


def synthetic_deltas(nverts: int):
    """16 distinct, non-zero deltas (each target moves a different vertex subset)."""
    deltas = []
    for t in range(16):
        d = np.zeros((nverts, 3), dtype=np.float64)
        d[:, 0] = 0.001 * (t + 1)
        d[t % nverts, 1] = 0.002 * (t + 1)
        d[(t + 2) % nverts, 2] = -0.0005 * (t + 1)
        deltas.append(d)
    return deltas


def synthetic_face():
    """Small face-like mesh + 383-row synthetic basis for the ridge targets.

    Mirror indices are the identity (the synthetic anatomy is already
    symmetric in its targets/basis; symmetrisation only drops x motion).
    Basis rows 200/0/1 are the intended jaw / upper-lid / lower-lid modes,
    rows 201/202/2 are decoys a correct constrained solve must suppress via
    the pins (upper-lip sink, chin-only overshoot, brow/cheek lift).
    """
    positions: list[tuple] = []
    group_ids: dict[str, list[int]] = {}
    roles: dict[str, list[int]] = {}

    def add(pos, groups=(), role=None):
        idx = len(positions)
        positions.append(tuple(float(v) for v in pos))
        for name in groups:
            group_ids.setdefault(name, []).append(idx)
        if role:
            roles.setdefault(role, []).append(idx)
        return idx

    # Mouth: neutral midline gap is exactly -0.8 mm (lowest upper 0.2320,
    # highest lower 0.2328 in the |x| < 0.4 mm strip).
    add((0.0, 0.2320, 0.129), ("upper_lip",), "upper_lip")
    add((-0.0001, 0.2330, 0.129), ("upper_lip",), "upper_lip")
    add((0.0001, 0.2330, 0.129), ("upper_lip",), "upper_lip")
    for x in (-0.01, 0.01):
        add((x, 0.235, 0.128), ("upper_lip",), "upper_lip")
    for x in (-0.02, 0.02):
        add((x, 0.238, 0.125), ("upper_lip",), "upper_lip")
    add((0.0, 0.2328, 0.129), ("lower_lip",), "lower_lip")
    add((-0.0001, 0.2315, 0.129), ("lower_lip",), "lower_lip")
    add((0.0001, 0.2315, 0.129), ("lower_lip",), "lower_lip")
    for x, y in ((-0.011, 0.228), (-0.005, 0.230), (0.005, 0.230), (0.011, 0.228)):
        add((x, y, 0.127), ("lower_lip",), "lower_lip")
    for x in (-0.02, 0.02):
        add((x, 0.226, 0.125), ("lower_lip",), "lower_lip")
    for pos in ((0.0, 0.190, 0.110), (-0.01, 0.195, 0.115), (0.01, 0.195, 0.115),
                (-0.02, 0.200, 0.110), (0.02, 0.200, 0.110), (-0.005, 0.200, 0.115),
                (0.005, 0.200, 0.115)):
        add(pos, ("chin_region",), "chin")
    for x in (-0.015, -0.009, -0.003, 0.003, 0.009, 0.015):
        add((x, 0.225, 0.100), ("lower_teeth_and_gums",), "lower_teeth")
        add((x, 0.220, 0.095), ("lower_teeth_and_gums",), "lower_teeth")
        add((x, 0.242, 0.100), ("upper_teeth_and_gums",), "upper_teeth")
        add((x, 0.247, 0.095), ("upper_teeth_and_gums",), "upper_teeth")
    for pos in ((-0.01, 0.226, 0.085), (-0.005, 0.228, 0.084), (0.0, 0.226, 0.085),
                (0.005, 0.228, 0.084), (0.01, 0.226, 0.085), (0.0, 0.230, 0.080)):
        add(pos, ("tongue",), "tongue")
    # Brows, cheeks.
    for x in (0.020, 0.027, 0.034, 0.041):
        add((x, 0.316, 0.115), ("left_brow_region",), "brow")
        add((-x, 0.316, 0.115), ("right_brow_region",), "brow")
    for x in (-0.004, 0.0, 0.004):
        add((x, 0.316, 0.115), ("middle_brow_region",), "brow")
    for s, side in ((1, "left"), (-1, "right")):
        for dx, dy in ((0.050, 0.280), (0.052, 0.282), (0.054, 0.284)):
            add((s * dx, dy, 0.110), (f"{side}_cheek_region",), "cheek")
        for dx, dy in ((0.040, 0.288), (0.043, 0.289)):
            add((s * dx, dy, 0.112), (f"{side}_infraorbital_region",), "cheek")
        for dx, dy in ((0.055, 0.292), (0.057, 0.294)):
            add((s * dx, dy, 0.108), (f"{side}_zygomatic_region",), "cheek")
    # Eyes: centre group vert, eyeball verts, lid loop + skin annulus.
    triangles: list[tuple] = []
    for s, side in ((1, "left"), (-1, "right")):
        cx = s * 0.031
        add((cx, 0.303, 0.105), (f"{side}_eye",))
        for pos in ((cx, 0.303, 0.115), (cx - 0.005, 0.303, 0.114), (cx + 0.005, 0.303, 0.114),
                    (cx, 0.298, 0.1135), (cx, 0.308, 0.1135)):
            add(pos, ("eye_exteriors", "eyes"), "eyeball")
        inner_x, outer_x = cx - s * 0.011, cx + s * 0.011
        loop: list[int] = []
        loop.append(add((inner_x, 0.302, 0.111), ("skin_exterior", "eye_sockets", f"{side}_orbital_region"), "canthus"))
        for t, y in ((0.25, 0.305), (0.5, 0.306), (0.75, 0.305)):
            loop.append(add((inner_x + (outer_x - inner_x) * t, y, 0.1125),
                            ("skin_exterior", "eye_sockets", f"{side}_orbital_region"), "upper_lid"))
        loop.append(add((outer_x, 0.302, 0.111), ("skin_exterior", "eye_sockets", f"{side}_orbital_region"), "canthus"))
        for t, y in ((0.75, 0.299), (0.5, 0.298), (0.25, 0.299)):
            loop.append(add((inner_x + (outer_x - inner_x) * t, y, 0.112),
                            ("skin_exterior", "eye_sockets", f"{side}_orbital_region"), "lower_lid"))
        for pos in ((cx, 0.312, 0.116), (cx - 0.006, 0.310, 0.115), (cx + 0.006, 0.310, 0.115)):
            add(pos, ("skin_exterior", f"{side}_orbital_region"), "upper_skin")
        for pos in ((cx, 0.292, 0.114), (cx - 0.006, 0.294, 0.114), (cx + 0.006, 0.294, 0.114)):
            add(pos, ("skin_exterior", f"{side}_orbital_region"), "lower_skin")
        loop_centre = np.array([cx, 0.302, 0.1115])
        outer_centre = np.array([cx, 0.322, 0.112])
        outer = []
        for idx in loop:
            pos = outer_centre + (np.array(positions[idx]) - loop_centre) * 1.8
            outer.append(add(tuple(pos), ("skin_exterior",)))
        for i in range(len(loop)):
            a, b = loop[i], loop[(i + 1) % len(loop)]
            c, d = outer[(i + 1) % len(loop)], outer[i]
            triangles.append((a, b, c))
            triangles.append((a, c, d))

    pos_arr = np.array(positions, dtype=np.float64)
    n = len(pos_arr)
    masks = {}
    for name, ids in group_ids.items():
        arr = np.zeros(n, dtype=np.float32)
        arr[ids] = 1.0
        masks[name] = arr
    basis = np.zeros((383, n, 3), dtype=np.float64)
    for idx in roles["lower_lip"] + roles["chin"] + roles["lower_teeth"] + roles["tongue"]:
        basis[200, idx] = (0.0, -0.016, -0.004)
        basis[201, idx] = (0.0, -0.004, 0.0)
    for idx in roles["upper_lip"]:
        basis[201, idx] = (0.0, -0.006, 0.0)
    for idx in roles["brow"]:
        basis[201, idx] = (0.0, 0.004, 0.0)
    for idx in roles["chin"]:
        basis[202, idx] = (0.0, -0.020, 0.0)
    for idx in roles["upper_lid"]:
        basis[0, idx] = (0.0, -0.007, 0.0035)
        basis[2, idx] = (0.0, -0.001, 0.0)
    for idx in roles["upper_skin"]:
        basis[0, idx] = (0.0, -0.004, 0.002)
    for idx in roles["lower_lid"]:
        basis[1, idx] = (0.0, 0.0010, 0.0025)
    for idx in roles["lower_skin"]:
        basis[1, idx] = (0.0, 0.0005, 0.001)
    for idx in roles["brow"]:
        basis[2, idx] = (0.0, 0.005, 0.0)
    for idx in roles["cheek"]:
        basis[2, idx] = (0.0, 0.003, 0.0)
    return {
        "positions": pos_arr,
        "triangles": np.array(triangles, dtype=np.int64),
        "group_masks": masks,
        "mirror_indices": np.arange(n, dtype=np.int64),
        "expression_basis": basis,
        "roles": roles,
    }


class TestCanonicalNames(unittest.TestCase):
    def test_exact_16_names_in_order(self):
        self.assertEqual(CANONICAL_TARGET_NAMES, EXPECTED_NAMES)
        self.assertEqual(len(set(CANONICAL_TARGET_NAMES)), 16)
        self.assertFalse(any("tongue" in n.lower() for n in CANONICAL_TARGET_NAMES))


class TestBuildGlbSynthetic(unittest.TestCase):
    def setUp(self):
        self.positions, self.normals, self.triangles = synthetic_mesh()
        self.deltas = synthetic_deltas(len(self.positions))
        self.glb = build_glb(self.positions, self.normals, self.triangles, self.deltas)

    def test_magic_version_and_length(self):
        self.assertEqual(self.glb[:4], b"glTF")
        version, total = np.frombuffer(self.glb[4:12], dtype="<u4")
        self.assertEqual(int(version), 2)
        self.assertEqual(int(total), len(self.glb))

    def test_json_and_bin_chunks(self):
        gltf, buf = parse_glb(self.glb)
        self.assertEqual(gltf["asset"]["version"], "2.0")
        self.assertEqual(len(buf), gltf["buffers"][0]["byteLength"])
        json_len = int(np.frombuffer(self.glb[12:16], dtype="<u4")[0])
        self.assertEqual(self.glb[16:20], b"JSON")
        self.assertEqual(json_len % 4, 0)

    def test_single_mesh_target_names_in_order(self):
        gltf, _buf = parse_glb(self.glb)
        self.assertEqual(len(gltf["meshes"]), 1)
        self.assertEqual(gltf["meshes"][0]["extras"]["targetNames"], EXPECTED_NAMES)

    def test_attributes_indices_and_16_targets(self):
        gltf, buf = parse_glb(self.glb)
        prim = gltf["meshes"][0]["primitives"][0]
        self.assertEqual(set(prim["attributes"]), {"POSITION", "NORMAL"})
        self.assertEqual(len(prim["targets"]), 16)
        joined = accessor_array(gltf, buf, prim["indices"])
        self.assertTrue(np.array_equal(joined.reshape(-1, 3).astype(int), self.triangles))

    def test_positions_roundtrip_and_bounds(self):
        gltf, buf = parse_glb(self.glb)
        prim = gltf["meshes"][0]["primitives"][0]
        pos = accessor_array(gltf, buf, prim["attributes"]["POSITION"])
        self.assertTrue(np.allclose(pos, self.positions, atol=1e-6))
        acc = gltf["accessors"][prim["attributes"]["POSITION"]]
        self.assertTrue(np.allclose(acc["min"], self.positions.min(axis=0), atol=1e-6))
        self.assertTrue(np.allclose(acc["max"], self.positions.max(axis=0), atol=1e-6))

    def test_morph_deltas_nonzero_with_matching_bounds(self):
        gltf, buf = parse_glb(self.glb)
        prim = gltf["meshes"][0]["primitives"][0]
        for i, (target, expected) in enumerate(zip(prim["targets"], self.deltas)):
            got = accessor_array(gltf, buf, target["POSITION"])
            self.assertTrue(np.allclose(got, expected, atol=1e-7), EXPECTED_NAMES[i])
            self.assertGreater(float(np.linalg.norm(expected, axis=1).max()), 0.0, EXPECTED_NAMES[i])
            acc = gltf["accessors"][target["POSITION"]]
            self.assertTrue(np.allclose(acc["min"], expected.min(axis=0), atol=1e-7), EXPECTED_NAMES[i])
            self.assertTrue(np.allclose(acc["max"], expected.max(axis=0), atol=1e-7), EXPECTED_NAMES[i])

    def test_vertex_colors_round_trip_and_reject_out_of_range(self):
        colors = np.linspace(0.0, 1.0, self.positions.size).reshape(self.positions.shape)
        glb = build_glb(self.positions, self.normals, self.triangles, self.deltas, vertex_colors=colors)
        gltf, buf = parse_glb(glb)
        accessor = gltf["meshes"][0]["primitives"][0]["attributes"]["COLOR_0"]
        self.assertTrue(np.allclose(accessor_array(gltf, buf, accessor), colors, atol=1e-6))
        with self.assertRaises(ValueError):
            build_glb(self.positions, self.normals, self.triangles, self.deltas, vertex_colors=colors + 0.5)

    def test_builder_rejects_zero_delta(self):
        bad = [d.copy() for d in self.deltas]
        bad[3][:] = 0.0
        with self.assertRaises(ValueError):
            build_glb(self.positions, self.normals, self.triangles, bad)

    def test_builder_rejects_tongue_target_name(self):
        with self.assertRaises(ValueError):
            build_glb(
                self.positions,
                self.normals,
                self.triangles,
                self.deltas,
                target_names=["tongue_out"] + EXPECTED_NAMES[1:],
            )

    def test_builder_rejects_out_of_range_indices(self):
        bad = self.triangles.copy()
        bad[0, 0] = len(self.positions)
        with self.assertRaises(ValueError):
            build_glb(self.positions, self.normals, bad, self.deltas)

    def test_measure_indices_stored_under_separate_extras_key(self):
        glb = build_glb(
            self.positions, self.normals, self.triangles, self.deltas,
            measure_indices={
                "upper_lip_midline": [0, 1],
                "left_upper_lid_margin_centre": 3,
            },
        )
        gltf, _buf = parse_glb(glb)
        extras = gltf["meshes"][0]["extras"]
        self.assertEqual(extras["targetNames"], EXPECTED_NAMES)
        self.assertEqual(
            extras["openclinxrGnmMeasure"],
            {"upper_lip_midline": [0, 1], "left_upper_lid_margin_centre": 3},
        )
        with self.assertRaises(ValueError):
            build_glb(
                self.positions, self.normals, self.triangles, self.deltas,
                measure_indices={"upper_lip_midline": [len(self.positions)]},
            )


class TestRidgeSolveDirect(unittest.TestCase):
    def test_recovers_known_coefficients(self):
        block = np.zeros((2, 2, 3), dtype=np.float64)
        block[0, 0] = (0.01, 0.0, 0.0)
        block[1, 1] = (0.0, 0.0, 0.01)
        targets = np.array([[0.02, 0.0, 0.0], [0.0, 0.0, -0.01]])
        coeffs = _ridge_coefficients(block, [0, 1], targets, [1.0, 1.0], 1e-9)
        self.assertTrue(np.allclose(coeffs, [2.0, -1.0], atol=1e-5))


class TestGeometricGateChecker(unittest.TestCase):
    def _passing_measures(self):
        return {
            "jaw_drop": {
                "lip_gap_m": 0.016,
                "lower_lip_centre_dy_m": -0.016,
                "chin_dy_m": -0.016,
                "lower_teeth_dy_m": -0.015,
                "upper_lip_mean_abs_dy_m": 0.0002,
                "upper_teeth_max_m": 0.0,
                "tongue_mean_m": [0.0, -0.015, -0.004],
                "tongue_max_dz_m": -0.003,
                "brow_max_m": 0.0004,
                "eyes_max_m": 0.0,
            },
            "eyes_close": {
                "lid_apertures_m": {"left": 0.0008, "right": 0.0008},
                "brow_max_m": 0.0003,
                "eyes_max_m": 0.0,
                "lid_penetration_max_m": -0.001,
                "tongue_max_magnitude_m": 0.0,
            },
        }

    def test_passing_measures_do_not_raise(self):
        _check_geometric_gates(self._passing_measures())

    def test_broken_measures_raise(self):
        broken = self._passing_measures()
        broken["jaw_drop"]["lip_gap_m"] = -0.0007  # old jaw_drop: lips overlap
        with self.assertRaises(RuntimeError):
            _check_geometric_gates(broken)
        broken = self._passing_measures()
        broken["eyes_close"]["lid_apertures_m"]["left"] = 0.00625  # old eyes_close
        with self.assertRaises(RuntimeError):
            _check_geometric_gates(broken)
        broken = self._passing_measures()
        broken["eyes_close"]["lid_penetration_max_m"] = 0.001
        with self.assertRaises(RuntimeError):
            _check_geometric_gates(broken)


class TestSyntheticRidgeTargets(unittest.TestCase):
    def setUp(self):
        self.face = synthetic_face()
        self.pos = self.face["positions"]
        self.tri = self.face["triangles"]
        self.masks = self.face["group_masks"]
        self.basis = self.face["expression_basis"]
        self.mirror = self.face["mirror_indices"]
        src, dst, degree = _edge_index(self.tri, len(self.pos))
        self.edge = (src, dst, degree)
        self.tongue_mask = self.masks["tongue"] > 0.5
        self.anchors = _anchors(self.pos, self.masks)

    def _compute(self, name, amplitude=None):
        spec = next(s for s in TARGET_SPECS if s[0] == name)
        if amplitude is not None:
            spec = (spec[0], spec[1], spec[2], amplitude, spec[4])
        src, dst, degree = self.edge
        return _compute_one_target(
            spec, self.pos, self.basis, self.masks, self.mirror,
            src, dst, degree, self.tongue_mask, self.anchors, triangles=self.tri,
        )

    def _ids(self, group):
        return np.nonzero(self.masks[group] > 0.5)[0]

    def test_jaw_drop_opens_gap_and_moves_teeth(self):
        delta, diag = self._compute("jaw_drop")
        self.assertEqual(diag["method"], "constrained_ridge")
        self.assertEqual(diag["ridge_lambda"], 0.01)
        self.assertFalse(diag["amplitude_applied"])
        posed = self.pos + delta
        self.assertGreaterEqual(midline_lip_gap(posed, self.masks), 0.010)
        downs = [
            float(delta[self._ids("lower_lip"), 1].mean()),
            float(delta[self._ids("chin_region"), 1].mean()),
            float(delta[self._ids("lower_teeth_and_gums"), 1].mean()),
        ]
        for dy in downs:
            self.assertLessEqual(dy, -0.008)
        self.assertLessEqual(max(downs) - min(downs), 0.003)
        self.assertLessEqual(
            float(np.abs(delta[self._ids("upper_lip"), 1]).mean()), 0.001
        )
        self.assertLessEqual(
            float(np.linalg.norm(delta[self._ids("upper_teeth_and_gums")], axis=1).max()),
            0.0001,
        )
        # Tongue rides with the jaw for jaw_drop only, with no forward motion.
        tongue = delta[self._ids("tongue")]
        self.assertLessEqual(float(tongue[:, 1].mean()), -0.008)
        self.assertLessEqual(float(tongue[:, 2].max()), 0.0001)

    def test_jaw_amplitude_does_not_rescale_solve(self):
        d1, _ = self._compute("jaw_drop", amplitude=0.012)
        d2, _ = self._compute("jaw_drop", amplitude=0.0001)
        np.testing.assert_array_equal(d1, d2)

    def test_eyes_close_closes_lids(self):
        delta, diag = self._compute("eyes_close")
        self.assertEqual(diag["method"], "constrained_ridge")
        self.assertEqual(diag["ridge_lambda"], 0.001)
        self.assertFalse(diag["amplitude_applied"])
        posed = self.pos + delta
        # Centre vertices are derived from the neutral mesh (as in the exporter).
        for side, info in lid_loop_info(self.pos, self.tri, self.masks).items():
            aperture = lid_aperture(posed, info["upper_centre"], info["lower_centre"])
            self.assertGreaterEqual(aperture, -0.0005, side)
            self.assertLessEqual(aperture, 0.0015, side)
        brow = np.nonzero(
            self.masks["left_brow_region"] + self.masks["right_brow_region"]
            + self.masks["middle_brow_region"] > 0.5
        )[0]
        self.assertLessEqual(float(np.linalg.norm(delta[brow], axis=1).max()), 0.001)
        self.assertEqual(float(np.linalg.norm(delta[self._ids("eyes")], axis=1).max()), 0.0)
        self.assertEqual(float(np.linalg.norm(delta[self._ids("tongue")], axis=1).max()), 0.0)
        pen = eye_lid_penetration(self.pos, self.masks, delta, 1.0)
        for side, value in pen.items():
            self.assertLessEqual(value, 0.0, side)

    def test_eyes_amplitude_does_not_rescale_solve(self):
        d1, _ = self._compute("eyes_close", amplitude=0.004)
        d2, _ = self._compute("eyes_close", amplitude=0.0001)
        np.testing.assert_array_equal(d1, d2)

    def test_measures_discriminate_broken_morphs(self):
        # Neutral/broken poses must fail the geometric gates.
        self.assertAlmostEqual(midline_lip_gap(self.pos, self.masks), -0.0008, delta=1e-9)
        self.assertLess(midline_lip_gap(self.pos, self.masks), 0.010)
        broken_jaw = np.zeros_like(self.pos)
        broken_jaw[self._ids("lower_lip"), 1] += 0.003  # lower lip pushed UP
        self.assertLess(
            midline_lip_gap(self.pos + broken_jaw, self.masks),
            midline_lip_gap(self.pos, self.masks),
        )
        neutral_aper = lid_apertures(self.pos, self.tri, self.masks)
        for aperture in neutral_aper.values():
            self.assertAlmostEqual(aperture, 0.008, delta=1e-9)
            self.assertGreater(aperture, 0.0015)  # open eye fails the closed gate
        info = lid_loop_info(self.pos, self.tri, self.masks)
        broken_eyes = np.zeros_like(self.pos)
        broken_eyes[info["left"]["upper_chain"][1:-1], 1] += 0.004  # lid pushed UP (opens)
        broken_eyes[info["right"]["upper_chain"][1:-1], 1] += 0.004
        self.assertGreater(
            lid_aperture(
                self.pos + broken_eyes,
                info["left"]["upper_centre"], info["left"]["lower_centre"],
            ),
            neutral_aper["left"],
        )


class TestExportedGlbIfPresent(unittest.TestCase):
    def test_exported_glb_structure(self):
        path = Path(DEFAULT_OUTPUT)
        if not path.exists():
            self.skipTest(f"exported GLB not present at {path} (run export_compact_16_glb.py)")
        gltf, buf = parse_glb(path.read_bytes())
        self.assertEqual(gltf["meshes"][0]["extras"]["targetNames"], EXPECTED_NAMES)
        prim = gltf["meshes"][0]["primitives"][0]
        self.assertIn("POSITION", prim["attributes"])
        self.assertIn("NORMAL", prim["attributes"])
        colors = accessor_array(gltf, buf, prim["attributes"]["COLOR_0"])
        self.assertGreaterEqual(len(np.unique(colors, axis=0)), 8)  # skin, lips, gums, teeth, tongue, mouth, eye, iris/pupil
        self.assertEqual(len(prim["targets"]), 16)
        pos_acc = gltf["accessors"][prim["attributes"]["POSITION"]]
        self.assertEqual(pos_acc["count"], 17821)
        self.assertEqual(pos_acc["type"], "VEC3")
        idx_acc = gltf["accessors"][prim["indices"]]
        self.assertEqual(idx_acc["count"] % 3, 0)
        for name, target in zip(EXPECTED_NAMES, prim["targets"]):
            delta = accessor_array(gltf, buf, target["POSITION"])
            self.assertEqual(delta.shape, (17821, 3), name)
            self.assertGreater(float(np.linalg.norm(delta, axis=1).max()), 0.0, name)
            acc = gltf["accessors"][target["POSITION"]]
            self.assertTrue(np.allclose(acc["min"], delta.min(axis=0), atol=1e-6), name)

    def test_exported_glb_geometric_gates(self):
        path = Path(DEFAULT_OUTPUT)
        if not path.exists():
            self.skipTest(f"exported GLB not present at {path} (run export_compact_16_glb.py)")
        gltf, buf = parse_glb(path.read_bytes())
        prim = gltf["meshes"][0]["primitives"][0]
        extras = gltf["meshes"][0]["extras"]
        self.assertEqual(extras["targetNames"], EXPECTED_NAMES)
        self.assertIn("openclinxrGnmMeasure", extras)
        m = extras["openclinxrGnmMeasure"]
        pos = accessor_array(gltf, buf, prim["attributes"]["POSITION"])
        deltas = {
            name: accessor_array(gltf, buf, target["POSITION"])
            for name, target in zip(EXPECTED_NAMES, prim["targets"])
        }

        def max_norm(delta, ids):
            return float(np.linalg.norm(delta[np.asarray(ids)], axis=1).max())

        # Neutral measures reproduce the audit (lip overlap; eyes open).
        gap_neutral = lip_gap_from_indices(pos, m["upper_lip_midline"], m["lower_lip_midline"])
        self.assertAlmostEqual(gap_neutral, -0.00084, delta=0.0001)

        jaw = deltas["jaw_drop"]
        self.assertGreaterEqual(
            lip_gap_from_indices(pos + jaw, m["upper_lip_midline"], m["lower_lip_midline"]),
            0.010,
        )
        downs = [
            float(jaw[np.asarray(m["lower_lip_midline"]), 1].mean()),
            float(jaw[np.asarray(m["chin_region"]), 1].mean()),
            float(jaw[np.asarray(m["lower_teeth_and_gums"]), 1].mean()),
        ]
        for dy in downs:
            self.assertLessEqual(dy, -0.008)
        self.assertLessEqual(max(downs) - min(downs), 0.003)
        self.assertLessEqual(
            float(np.abs(jaw[np.asarray(m["upper_lip_midline"]), 1]).mean()), 0.001
        )
        self.assertLessEqual(max_norm(jaw, m["upper_teeth_and_gums"]), 0.0001)
        tongue_jaw = jaw[np.asarray(m["tongue"])]
        self.assertLessEqual(float(tongue_jaw[:, 1].mean()), -0.008)
        self.assertLessEqual(float(tongue_jaw[:, 2].max()), 0.0001)

        eyes = deltas["eyes_close"]
        for side in ("left", "right"):
            upper_c = m[f"{side}_upper_lid_margin_centre"]
            lower_c = m[f"{side}_lower_lid_margin_centre"]
            self.assertGreater(lid_aperture(pos, upper_c, lower_c), 0.005)
            closed = lid_aperture(pos + eyes, upper_c, lower_c)
            self.assertGreaterEqual(closed, -0.0005, side)
            self.assertLessEqual(closed, 0.0015, side)
        for delta in (jaw, eyes):
            self.assertLessEqual(max_norm(delta, m["brow_regions"]), 0.001)
            self.assertEqual(max_norm(delta, m["eyes"]), 0.0)
        # Every target except jaw_drop keeps strictly zero tongue motion.
        for name, delta in deltas.items():
            if name != "jaw_drop":
                self.assertEqual(max_norm(delta, m["tongue"]), 0.0, name)


if __name__ == "__main__":
    unittest.main()
