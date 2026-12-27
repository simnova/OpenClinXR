#!/usr/bin/env python3
"""Stdlib unittest for rig_mapping.py/json and the exported GNM head GLB.

Run:
    <venv>/python -m unittest discover -s tools/openclinxr/asset-pipeline/gnm-head -p 'test_*.py' -v
"""

from __future__ import annotations

import copy
import json
import math
import struct
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import rig_mapping as rm  # noqa: E402

REFERENCE_GLB = Path(
    "/Volumes/files/src/openclinxr/apps/ui-xr/dist/generated-humanoids/"
    "mpfb-gown-adult-patient.glb"
)
EXPORTED_GLB = Path(
    "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/"
    "openclinxr-gnm-trial-01/renders/gnm_head_webxr.glb"
)
TIMING_JSON = Path(
    "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/"
    "openclinxr-gnm-trial-01/renders/blender_timing.json"
)


def read_glb(path: Path):
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError(f"not a GLB: {path}")
    chunk_len = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + chunk_len].decode("utf-8"))
    off = 20 + chunk_len
    bin_len = struct.unpack_from("<I", data, off)[0]
    buf = data[off + 8 : off + 8 + bin_len]
    return gltf, buf


def accessor_rows(gltf, buf, index):
    acc = gltf["accessors"][index]
    view = gltf["bufferViews"][acc["bufferView"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[acc["type"]]
    dtype = {5126: "f", 5123: "H", 5125: "I", 5121: "B"}[acc["componentType"]]
    offset = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    fmt = f"<{acc['count'] * ncomp}{dtype}"
    vals = struct.unpack_from(fmt, buf, offset)
    return [vals[i * ncomp : (i + 1) * ncomp] for i in range(acc["count"])]


def mat4_col_major_to_row_major(v):
    return [[v[col * 4 + row] for col in range(4)] for row in range(4)]


def invert4(m):
    # Only used for eye world positions from IBMs; Gauss-Jordan on 4x4.
    n = 4
    a = [row[:] + [1.0 if i == j else 0.0 for j in range(n)] for i, row in enumerate(m)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(a[r][col]))
        a[col], a[piv] = a[piv], a[col]
        d = a[col][col]
        a[col] = [x / d for x in a[col]]
        for r in range(n):
            if r != col and a[r][col] != 0.0:
                f = a[r][col]
                a[r] = [x - f * y for x, y in zip(a[r], a[col])]
    return [row[n:] for row in a]


def rotation(axis, degrees):
    return rm.rotation_from_axis_angle(axis, math.radians(degrees))


NONTRIVIAL_RESTS = [
    rotation((1, 0, 0), 23),
    rotation((0.3, -0.7, 0.64), 71),
    rm.matmul3(rotation((0, 1, 0), -38), rotation((1, 0.2, 0), 54)),
    rotation((-0.5, 0.5, 0.7071), 179),
]
NONTRIVIAL_DELTAS = [
    rotation((1, 0, 0), 12),
    rotation((0.2, 0.9, -0.39), -47),
    rm.matmul3(rotation((0, 0, 1), 31), rotation((1, 0, 0), -19)),
    rotation((0.577, 0.577, 0.577), 96),
]


def assert_mat_close(tc: unittest.TestCase, a, b, tol=1e-9):
    for i in range(3):
        for j in range(3):
            tc.assertAlmostEqual(a[i][j], b[i][j], delta=tol)


def orthonormalise3(m):
    """Gram-Schmidt orthonormalisation of a (possibly scaled) 3x3 rotation."""
    def norm(v):
        return math.sqrt(sum(x * x for x in v))

    def normalize(v):
        n = norm(v) or 1.0
        return [x / n for x in v]

    r = [[float(m[i][j]) for j in range(3)] for i in range(3)]
    u0 = normalize(r[0])
    d = sum(r[1][i] * u0[i] for i in range(3))
    u1 = normalize([r[1][i] - d * u0[i] for i in range(3)])
    u2 = [
        u0[1] * u1[2] - u0[2] * u1[1],
        u0[2] * u1[0] - u0[0] * u1[2],
        u0[0] * u1[1] - u0[1] * u1[0],
    ]
    return (tuple(u0), tuple(u1), tuple(u2))


def fk_world_deltas(chain, rest_world_by_bone, local_delta_by_bone):
    """Standard FK: node rotation is rest_local * R_local per bone.

    Returns world delta ``R_world_anim * R_rest_world^-1`` per bone, where the
    cumulative animated world rotation multiplies node rotations down the chain
    and ``rest_local = R_rest_world_parent^-1 * R_rest_world_bone``.
    """
    parent_rest = rm.identity3()
    anim_world = rm.identity3()
    out = {}
    for bone in chain:
        rest_world = rest_world_by_bone[bone]
        rest_local = rm.matmul3(rm.transpose3(parent_rest), rest_world)
        node = rm.matmul3(rest_local, local_delta_by_bone.get(bone, rm.identity3()))
        anim_world = rm.matmul3(anim_world, node)
        out[bone] = rm.matmul3(anim_world, rm.transpose3(rest_world))
        parent_rest = rest_world
    return out


class TestMappingData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mapping = rm.load_mapping()
        cls.by_name = {j["name"]: j for j in cls.mapping["joints"]}

    def test_joints_parents_and_gnm_block(self):
        self.assertEqual([j["index"] for j in self.mapping["joints"]], [0, 1, 2, 3])
        self.assertEqual([j["name"] for j in self.mapping["joints"]],
                         ["neck", "head", "left_eye", "right_eye"])
        self.assertEqual([j["parentIndex"] for j in self.mapping["joints"]], [-1, 0, 1, 1])
        self.assertEqual([j["parentName"] for j in self.mapping["joints"]],
                         [None, "neck", "head", "head"])
        gnm = self.mapping["gnm"]
        self.assertEqual(gnm["jointNames"], [j["name"] for j in self.mapping["joints"]])
        self.assertEqual(gnm["jointParentIndices"],
                         [j["parentIndex"] for j in self.mapping["joints"]])
        self.assertEqual(gnm["rotationFrame"], "world_aligned")

    def test_neck_weights_sum_to_one(self):
        dist = self.mapping["neckRotationDistribution"]
        self.assertEqual(sorted(dist["weights"]), ["neck01", "neck02", "neck03"])
        self.assertAlmostEqual(sum(dist["weights"].values()), 1.0, delta=1e-9)
        self.assertAlmostEqual(dist["weightSum"], 1.0, delta=1e-9)
        self.assertEqual(self.by_name["neck"]["targetBonesMPFB2"],
                         ["neck01", "neck02", "neck03"])

    def test_targets_and_aliases(self):
        self.assertEqual(self.by_name["head"]["targetBonesMPFB2"], ["head"])
        self.assertEqual(self.by_name["left_eye"]["targetBonesMPFB2"], ["eye.L"])
        self.assertEqual(self.by_name["right_eye"]["targetBonesMPFB2"], ["eye.R"])
        self.assertEqual(self.by_name["neck"]["mixamoName"], "mixamorig:Neck")
        self.assertEqual(self.by_name["head"]["mixamoName"], "mixamorig:Head")
        self.assertEqual(self.by_name["left_eye"]["mixamoName"], "mixamorig:LeftEye")
        self.assertEqual(self.by_name["right_eye"]["mixamoName"], "mixamorig:RightEye")
        self.assertEqual(self.by_name["neck"]["annyAlias"]["runtimeName"], "neck")
        self.assertEqual(self.by_name["head"]["annyAlias"]["runtimeName"], "head")
        self.assertEqual(self.by_name["left_eye"]["annyAlias"]["runtimeName"], "eye.L")
        self.assertEqual(self.by_name["right_eye"]["annyAlias"]["runtimeName"], "eye.R")

    def test_left_right_sign(self):
        self.assertGreater(self.by_name["left_eye"]["templatePositionGlTF"][0], 0)
        self.assertLess(self.by_name["right_eye"]["templatePositionGlTF"][0], 0)
        conv = rm.left_right_convention(self.mapping)
        self.assertGreater(conv["gnmLeftEyeX"], 0)
        self.assertLess(conv["gnmRightEyeX"], 0)
        self.assertTrue(conv["subjectLeftIsPlusX"])

    def test_rotation_composition_rule_documented(self):
        rule = self.mapping.get("rotationCompositionRule")
        self.assertIsInstance(rule, str)
        self.assertIn("parent-relative", rule)
        self.assertIn("R_neck * R_head", rule)
        self.assertIn("5e-6", rule)
        self.assertIn("rest_local * R_local", rule)
        self.assertIn("TOTAL", rule)
        self.assertIn("strip the neck rotation", rule)

    def test_neck_rationale_authored_not_measured(self):
        rationale = self.mapping["neckRotationDistribution"]["rationale"]
        self.assertIn("authored defaults", rationale)
        self.assertIn("unmeasured", rationale)
        self.assertIn("pivots differ", rationale)
        self.assertNotIn("so head excursion matches", rationale)

    def test_gaps_documented(self):
        gaps = self.mapping["gaps"]
        self.assertIn("jaw", gaps)
        self.assertIn("tongue", gaps)
        self.assertIn("no jaw joint", gaps["jaw"])
        self.assertIn("no tongue joints", gaps["tongue"])


class TestMalformedMappings(unittest.TestCase):
    def base(self):
        return copy.deepcopy(rm.load_mapping())

    def assert_bad(self, mutate):
        data = self.base()
        mutate(data)
        with self.assertRaises(ValueError):
            rm.validate_mapping(data)

    def test_weight_sum_not_one(self):
        self.assert_bad(lambda d: d["neckRotationDistribution"]["weights"].update({"neck01": 0.9}))

    def test_negative_weight(self):
        def m(d):
            d["neckRotationDistribution"]["weights"]["neck02"] = -0.35
            d["neckRotationDistribution"]["weights"]["neck03"] = 1.1
        self.assert_bad(m)

    def test_missing_joint(self):
        self.assert_bad(lambda d: d["joints"].pop())

    def test_duplicate_index(self):
        self.assert_bad(lambda d: d["joints"][3].update({"index": 2}))

    def test_wrong_parent(self):
        self.assert_bad(lambda d: d["joints"][2].update({"parentIndex": 0}))

    def test_wrong_parent_name(self):
        self.assert_bad(lambda d: d["joints"][1].update({"parentName": "left_eye"}))

    def test_empty_targets(self):
        self.assert_bad(lambda d: d["joints"][1].update({"targetBonesMPFB2": []}))

    def test_bad_mixamo_name(self):
        self.assert_bad(lambda d: d["joints"][0].update({"mixamoName": "Neck"}))

    def test_short_template_position(self):
        self.assert_bad(lambda d: d["joints"][0].update({"templatePositionGlTF": [0.0, 1.0]}))

    def test_missing_top_level_key(self):
        self.assert_bad(lambda d: d.pop("gaps"))

    def test_left_eye_sign_flipped(self):
        def m(d):
            for j in d["joints"]:
                if j["name"] == "left_eye":
                    j["templatePositionGlTF"][0] = -abs(j["templatePositionGlTF"][0])
        self.assert_bad(m)


class TestRotations(unittest.TestCase):
    def test_world_local_round_trip(self):
        for rest in NONTRIVIAL_RESTS:
            for delta in NONTRIVIAL_DELTAS:
                local = rm.world_delta_to_bone_local(delta, rest)
                back = rm.bone_local_to_world_delta(local, rest)
                assert_mat_close(self, back, delta, tol=1e-9)
                world2 = rm.bone_local_to_world_delta(local, rest)
                local2 = rm.world_delta_to_bone_local(world2, rest)
                assert_mat_close(self, local2, local, tol=1e-9)

    def test_identity_delta_stays_identity(self):
        for rest in NONTRIVIAL_RESTS:
            assert_mat_close(self, rm.world_delta_to_bone_local(rm.identity3(), rest),
                             rm.identity3(), tol=1e-12)

    def test_scaled_rotation_scales_angle(self):
        delta = rotation((0.3, -0.8, 0.52), 80)
        axis, angle = rm.axis_angle_from_rotation(rm.scaled_rotation(delta, 0.4))
        self.assertAlmostEqual(angle, math.radians(80) * 0.4, delta=1e-9)
        orig_axis, _ = rm.axis_angle_from_rotation(delta)
        dot = sum(axis[i] * orig_axis[i] for i in range(3))
        self.assertAlmostEqual(abs(dot), 1.0, delta=1e-9)

    def test_distribute_neck_rotation(self):
        mapping = rm.load_mapping()
        weights = mapping["neckRotationDistribution"]["weights"]
        rests = {
            "neck01": rotation((1, 0, 0), 11),
            "neck02": rotation((0.2, 1, 0.1), -24),
            "neck03": rotation((1, 0.3, -0.4), 63),
        }
        delta = rotation((0.8, 0.1, -0.59), 54)
        locals_by_bone = rm.distribute_neck_rotation(delta, rests, mapping=mapping)
        self.assertEqual(sorted(locals_by_bone), ["neck01", "neck02", "neck03"])
        total_scaled = 0.0
        for bone, local in locals_by_bone.items():
            world = rm.bone_local_to_world_delta(local, rests[bone])
            _, ang = rm.axis_angle_from_rotation(world)
            self.assertAlmostEqual(ang, math.radians(54) * weights[bone], delta=1e-9)
            total_scaled += ang
        self.assertAlmostEqual(total_scaled, math.radians(54), delta=1e-9)

    def test_distribute_requires_all_rests(self):
        with self.assertRaises(ValueError):
            rm.distribute_neck_rotation(rotation((1, 0, 0), 10), {"neck01": rm.identity3()})


class TestFKComposition(unittest.TestCase):
    CHAIN = ["spine01", "neck01", "neck02", "neck03", "head",
             "special06.L", "special05.L", "eye.L"]

    def _check_fk(self, rests):
        r_neck = rotation((1, 0.2, -0.3), 37)
        r_head = rotation((-0.4, 1, 0.25), -28)
        r_eye = rotation((0.7, -0.2, 0.68), 19)
        local_deltas = dict(rm.distribute_neck_rotation(r_neck, rests, mapping=rm.load_mapping()))
        local_deltas["head"] = rm.world_delta_to_bone_local(r_head, rests["head"])
        local_deltas["eye.L"] = rm.world_delta_to_bone_local(r_eye, rests["eye.L"])
        # spine01 / special06.L / special05.L stay at rest (identity delta).
        deltas = fk_world_deltas(self.CHAIN, rests, local_deltas)
        assert_mat_close(self, deltas["neck03"], r_neck, tol=1e-9)
        assert_mat_close(self, deltas["head"], rm.matmul3(r_neck, r_head), tol=1e-9)
        assert_mat_close(
            self,
            deltas["eye.L"],
            rm.matmul3(rm.matmul3(r_neck, r_head), r_eye),
            tol=1e-9,
        )

    def test_fk_synthetic_nonidentity_rests(self):
        rest_list = [
            rotation((1, 0, 0), 23),
            rotation((0.3, -0.7, 0.64), 71),
            rm.matmul3(rotation((0, 1, 0), -38), rotation((1, 0.2, 0), 54)),
            rotation((-0.5, 0.5, 0.7071), 179),
            rotation((0.2, 0.9, -0.39), -47),
            rm.matmul3(rotation((0, 0, 1), 31), rotation((1, 0, 0), -19)),
            rotation((0.577, 0.577, 0.577), 96),
            rotation((1, -0.4, 0.2), -63),
        ]
        rests = dict(zip(self.CHAIN, rest_list))
        self._check_fk(rests)

    def test_fk_reference_glb_rests(self):
        if not REFERENCE_GLB.exists():
            self.skipTest(f"reference GLB absent: {REFERENCE_GLB}")
        gltf, buf = read_glb(REFERENCE_GLB)
        skin = gltf["skins"][0]
        ibms = accessor_rows(gltf, buf, skin["inverseBindMatrices"])
        names = [gltf["nodes"][i].get("name") for i in skin["joints"]]
        rests = {}
        for bone in self.CHAIN:
            if bone not in names:
                self.skipTest(f"{bone} not in reference skin joints")
            ibm = ibms[names.index(bone)]
            world = invert4(mat4_col_major_to_row_major(ibm))
            top3 = [[world[i][j] for j in range(3)] for i in range(3)]
            rests[bone] = orthonormalise3(top3)
        self._check_fk(rests)


class TestReferenceGLB(unittest.TestCase):
    def test_target_bones_exist_and_flags_match(self):
        if not REFERENCE_GLB.exists():
            self.skipTest(f"reference GLB absent: {REFERENCE_GLB}")
        gltf, _buf = read_glb(REFERENCE_GLB)
        node_names = {n.get("name") for n in gltf.get("nodes", [])}
        mapping = rm.load_mapping()
        for joint in mapping["joints"]:
            for bone in joint["targetBonesMPFB2"]:
                self.assertIn(bone, node_names, f"{bone} missing from reference GLB")
                self.assertTrue(joint["existsInReferenceGLB"][bone])
            mix = joint["mixamoName"]
            self.assertEqual(joint["existsInReferenceGLB"][mix], mix in node_names)
            self.assertFalse(joint["existsInReferenceGLB"][mix],
                             "Mixamo bones must not exist in the shipped MPFB2 GLB")

    def test_reference_eye_left_right_sign(self):
        if not REFERENCE_GLB.exists():
            self.skipTest(f"reference GLB absent: {REFERENCE_GLB}")
        gltf, buf = read_glb(REFERENCE_GLB)
        skin = gltf["skins"][0]
        ibms = accessor_rows(gltf, buf, skin["inverseBindMatrices"])
        names = [gltf["nodes"][i].get("name") for i in skin["joints"]]
        world_x = {}
        for name, ibm in zip(names, ibms):
            if name in ("eye.L", "eye.R"):
                world = invert4(mat4_col_major_to_row_major(ibm))
                world_x[name] = world[0][3]
        self.assertIn("eye.L", world_x)
        self.assertIn("eye.R", world_x)
        self.assertGreater(world_x["eye.L"], 0, "eye.L must be at +X (subject left)")
        self.assertLess(world_x["eye.R"], 0, "eye.R must be at -X")


class TestExportedGLB(unittest.TestCase):
    def test_exported_glb_skin_morphs_height(self):
        if not EXPORTED_GLB.exists():
            self.skipTest(f"exported GLB absent: {EXPORTED_GLB}")
        gltf, _buf = read_glb(EXPORTED_GLB)
        skins = gltf.get("skins", [])
        self.assertEqual(len(skins), 1)
        self.assertEqual(len(skins[0]["joints"]), 4)
        joint_names = {gltf["nodes"][i].get("name") for i in skins[0]["joints"]}
        self.assertEqual(joint_names, {"neck", "head", "left_eye", "right_eye"})

        prim = gltf["meshes"][0]["primitives"][0]
        self.assertGreaterEqual(len(prim.get("targets", [])), 2)
        target_names = (gltf["meshes"][0].get("extras", {}) or {}).get("targetNames")
        if target_names is not None:
            self.assertIn("happy", target_names)
            self.assertIn("surprise", target_names)

        pos_acc = gltf["accessors"][prim["attributes"]["POSITION"]]
        height = pos_acc["max"][1] - pos_acc["min"][1]
        self.assertAlmostEqual(height, 0.34, delta=0.01)

    def test_eye_exteriors_is_clear_cornea_in_export(self):
        if not EXPORTED_GLB.exists():
            self.skipTest(f"exported GLB absent: {EXPORTED_GLB}")
        gltf, _buf = read_glb(EXPORTED_GLB)
        by_name = {m.get("name"): m for m in gltf.get("materials", [])}
        self.assertIn("gnm_eye_exteriors", by_name)
        mat = by_name["gnm_eye_exteriors"]
        self.assertEqual(mat.get("alphaMode"), "BLEND")
        pbr = mat.get("pbrMetallicRoughness", {})
        bcf = pbr.get("baseColorFactor", [])
        self.assertEqual(len(bcf), 4)
        self.assertGreaterEqual(bcf[3], 0.0)
        self.assertLessEqual(bcf[3], 0.1)
        self.assertLessEqual(pbr.get("roughnessFactor", 1.0), 0.2)
        # Geometry retained: the eye_exteriors primitive still has positions.
        mat_index = gltf["materials"].index(mat)
        eye_prims = [
            p for mesh in gltf["meshes"] for p in mesh["primitives"]
            if p.get("material") == mat_index
        ]
        self.assertTrue(eye_prims)
        for prim in eye_prims:
            self.assertGreater(gltf["accessors"][prim["attributes"]["POSITION"]]["count"], 0)

    def test_every_primitive_has_two_morph_targets(self):
        if not EXPORTED_GLB.exists():
            self.skipTest(f"exported GLB absent: {EXPORTED_GLB}")
        gltf, _buf = read_glb(EXPORTED_GLB)
        self.assertTrue(gltf.get("meshes"))
        for mesh in gltf["meshes"]:
            for prim in mesh["primitives"]:
                self.assertEqual(len(prim.get("targets", [])), 2)


class TestTimingReport(unittest.TestCase):
    def test_device_and_gnm_parse_timing(self):
        if not TIMING_JSON.exists():
            self.skipTest(f"timing JSON absent: {TIMING_JSON}")
        timing = json.loads(TIMING_JSON.read_text(encoding="utf-8"))
        if timing.get("engine") == "BLENDER_EEVEE":
            self.assertNotEqual(timing.get("device"), "CPU")
            self.assertEqual(timing.get("device"), timing.get("gpu_platform_renderer"))
        gnm_parse = timing.get("gnm_sample_file_read_and_parse_seconds_not_blender_import")
        self.assertIsInstance(gnm_parse, dict)
        for name in ("neutral", "happy", "surprise"):
            self.assertGreater(gnm_parse[name], 0.0)


if __name__ == "__main__":
    unittest.main()
