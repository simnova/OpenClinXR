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
    """A poses file with no entry for this actor refuses plainly (F3a), naming
    the available keys instead of a numpy KeyError traceback."""

    def test_missing_poses_key_refuses_plainly(self):
        import json as _json
        import struct as _struct
        import tempfile as _tf
        from pathlib import Path as _P

        doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
               "nodes": [{"mesh": 0, "skin": 0}, {"name": "root"}],
               "skins": [{"joints": [1], "inverseBindMatrices": 0}],
               "meshes": [{"name": "mpfb_test_body", "primitives": []}],
               "accessors": [{"count": 16, "componentType": 5126, "type": "MAT4"}],
               "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 256}],
               "buffers": [{"byteLength": 256}]}
        jb = _json.dumps(doc).encode()
        jb += b" " * (-len(jb) % 4)
        blob = b"\x00" * 256
        glb = (b"glTF" + _struct.pack("<II", 2, 12 + 8 + len(jb) + 8 + len(blob))
               + _struct.pack("<I", len(jb)) + _struct.pack("<I", 0x4E4F534A) + jb
               + _struct.pack("<I", len(blob)) + _struct.pack("<I", 0x004E4942) + blob)
        with _tf.TemporaryDirectory() as tmp:
            glb_path = _P(tmp) / "person_x.glb"
            glb_path.write_bytes(glb)
            poses = _P(tmp) / "poses.npz"
            np.savez(poses, other_actor=np.zeros((1, 1, 3, 4)))
            a = types.SimpleNamespace(glb=glb_path, poses=poses, actor=None, pose_fixture=None)
            with self.assertRaises(SystemExit) as cm:
                gr.run(a)
            self.assertIn("no entry for 'person_x'", str(cm.exception))


if __name__ == "__main__":
    unittest.main()
