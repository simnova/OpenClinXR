import json
import os
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import importlib.util

_spec = importlib.util.spec_from_file_location(
    "resting_pose_cli", os.path.join(os.path.dirname(os.path.abspath(__file__)), "resting-pose.py")
)
R = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(R)


def tiny_glb():
    pos = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    idx = struct.pack("<3H", 0, 1, 2)
    js = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [
            {"name": "root", "translation": [0, 0.9, 0], "children": [1]},
            {"name": "upperarm01.L", "translation": [0.1, 0.2, 0], "mesh": 0},
        ],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
        "buffers": [{"byteLength": len(pos) + len(idx)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos)},
            {"buffer": 0, "byteOffset": len(pos), "byteLength": len(idx)},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
            {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"},
        ],
    }
    jsb = json.dumps(js).encode()
    jsb += b" " * ((4 - len(jsb) % 4) % 4)
    binb = pos + idx
    binb += b"\0" * ((4 - len(binb) % 4) % 4)
    return (
        b"glTF"
        + struct.pack("<II", 2, 12 + 8 + len(jsb) + 8 + len(binb))
        + struct.pack("<I", len(jsb))
        + b"JSON"
        + jsb
        + struct.pack("<I", len(binb))
        + b"BIN\0"
        + binb
    )


class TestClassifyPose(unittest.TestCase):
    def test_hand_cloth_are_warnings_but_head_gap_is_hard(self):
        # PHY6: the head gap is a hard check again (soft pillow + trunk correction meet it);
        # only the gown-cloth faults stay warnings.
        pose = {
            "failed_checks": [
                "head_gap_-15_10mm",
                "handL_no_cloth_crossing_le_5mm",
                "handR_no_cloth_crossing_le_5mm",
            ],
            "measurements": {
                "head": {"gap_mm": 12.0},
                "handL_cloth_crossing_mm": 15.2,
                "handR_cloth_crossing_mm": 23.7,
            },
        }
        warnings, hard = R.classify_pose(pose)
        self.assertEqual(hard, ["head_gap_-15_10mm"])
        self.assertEqual(
            warnings,
            ["handL_no_cloth_crossing_le_5mm", "handR_no_cloth_crossing_le_5mm"],
        )
        for name in warnings:
            self.assertIn("known open fault", R.warning_sentence(name, pose))

    def test_other_failed_checks_are_hard(self):
        pose = {
            "failed_checks": ["buttocks_gap_-15_10mm", "joint_limits_ok"],
            "measurements": {},
        }
        # joint_limits_ok never appears in failed_checks in real poses; the
        # point here is only that non-warning names stay hard.
        warnings, hard = R.classify_pose(pose)
        self.assertEqual(warnings, [])
        self.assertEqual(hard, ["buttocks_gap_-15_10mm", "joint_limits_ok"])

    def test_seat_cloth_crossing_over_limit_is_a_warning(self):
        pose = {"failed_checks": [], "measurements": {"seat_cloth_crossing_mm": 44.5}}
        warnings, hard = R.classify_pose(pose)
        self.assertEqual((warnings, hard), (["seat_cloth_crossing_mm"], []))
        self.assertIn("gown cloth", R.warning_sentence("seat_cloth_crossing_mm", pose))
        pose["measurements"]["seat_cloth_crossing_mm"] = 3.0
        self.assertEqual(R.classify_pose(pose), ([], []))

    def test_clean_pose_has_no_warnings(self):
        self.assertEqual(R.classify_pose({"failed_checks": [], "measurements": {}}), ([], []))


class TestPosedGlb(unittest.TestCase):
    def test_pose_rotations_and_root_translation_are_written(self):
        with tempfile.TemporaryDirectory() as folder:
            src = os.path.join(folder, "person.glb")
            out = os.path.join(folder, "posed.glb")
            with open(src, "wb") as f:
                f.write(tiny_glb())
            pose = {
                "bones": {
                    "root": [0.0, 0.0, 0.7071068, 0.7071068],
                    "upperarm01.L": [0.1, 0.2, 0.3, 0.9273619],
                },
                "root_position_support_frame": [0.1, 0.72, 0.05],
            }
            R.write_posed_glb(src, pose, out)
            with open(out, "rb") as f:
                data = f.read()
            self.assertEqual(data[:4], b"glTF")
            total = struct.unpack("<I", data[8:12])[0]
            self.assertEqual(total, len(data))
            json_len = struct.unpack("<I", data[12:16])[0]
            js = json.loads(data[20 : 20 + json_len])
            nodes = {n["name"]: n for n in js["nodes"]}
            self.assertEqual(nodes["root"]["rotation"], pose["bones"]["root"])
            self.assertEqual(nodes["root"]["translation"], [0.1, 0.72, 0.05])
            self.assertEqual(nodes["upperarm01.L"]["rotation"], pose["bones"]["upperarm01.L"])
            # The BIN chunk survives byte-for-byte at its new offset.
            original = tiny_glb()
            orig_json_len = struct.unpack("<I", original[12:16])[0]
            orig_bin = original[20 + orig_json_len :]
            bin_off = 20 + json_len
            self.assertEqual(data[bin_off:], orig_bin)


if __name__ == "__main__":
    unittest.main()
