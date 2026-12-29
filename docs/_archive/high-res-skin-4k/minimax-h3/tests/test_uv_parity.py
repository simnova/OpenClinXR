"""uv_parity compares parsed UV arrays, not file bytes."""
import tempfile
import unittest
from pathlib import Path

from pipeline import uv_parity

OBJ = "v 0 0 0\nvt 0.0 0.0\nvt 1.0 0.0\nvt 0.0 1.0\nf 1/1 1/2 1/3\n"


def install(root: Path, name: str, obj: str) -> Path:
    ext = root / name
    (ext / "data" / "3dobjs").mkdir(parents=True)
    (ext / "data" / "3dobjs" / "base.obj").write_text(obj)
    (ext / "blender_manifest.toml").write_text('version = "2.0.18"\n')
    return ext


class UvParityComparesArraysNotBytes(unittest.TestCase):
    def test_whitespace_differs_parity_holds(self):
        with tempfile.TemporaryDirectory() as d:
            a = install(Path(d), "a", OBJ)
            b = install(Path(d), "b", "# comment\n" + OBJ)
            rec = uv_parity.run(a, b)
        self.assertTrue(rec["parity"])
        self.assertFalse(rec["fileHashEqual"])

    def test_moved_uv_breaks_parity(self):
        with tempfile.TemporaryDirectory() as d:
            a = install(Path(d), "a", OBJ)
            b = install(Path(d), "b", OBJ.replace("vt 1.0 0.0", "vt 0.5 0.0"))
            rec = uv_parity.run(a, b)
        self.assertFalse(rec["parity"])
        self.assertEqual(rec["maxUvDelta"], 0.5)


if __name__ == "__main__":
    unittest.main()
