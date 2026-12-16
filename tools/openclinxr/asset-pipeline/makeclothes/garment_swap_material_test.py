"""library_material() dresses a swapped-in garment in its own .mhmat diffuse texture.

garment_swap kept the replaced cover shell's material, so the child's tight jeans shipped untextured at
the shell's pale-blue role colour (0.55, 0.68, 0.80) and rendered near-white (child-jeans 2026-12-16)."""
import tempfile
import unittest
from pathlib import Path

import garment_swap as gs

PNG = b"\x89PNG\r\n\x1a\nfake-denim"


def library(tmp: Path, texture: bool = True) -> Path:
    (tmp / "jeans.mhclo").write_text("name Jeans\nobj_file jeans.obj\nmaterial jeans.mhmat\n")
    (tmp / "jeans.mhmat").write_text("name jeans\ndiffuseColor 1.0 1.0 1.0\ndiffuseTexture jeans.png\n")
    if texture:
        (tmp / "jeans.png").write_bytes(PNG)
    return tmp / "jeans.mhclo"


def shell_doc() -> dict:
    return {"bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 3}], "samplers": [{}], "images": [],
            "textures": [], "materials": [{"name": "mat_makeclothes_library_cargo_pants.001", "doubleSided": True,
                                           "pbrMetallicRoughness": {"baseColorFactor": [0.55, 0.68, 0.8, 1],
                                                                    "roughnessFactor": 0.8}}]}


class LibraryMaterialTest(unittest.TestCase):
    def test_garment_wears_its_own_texture_without_the_shell_factor(self):
        with tempfile.TemporaryDirectory() as d:
            doc, out = shell_doc(), bytearray(b"abc")
            idx, rec = gs.library_material(doc, out, library(Path(d)), "tight_jeans_pants", 0)
            mat = doc["materials"][idx]
            self.assertEqual(mat["name"], "mat_makeclothes_library_tight_jeans_pants")
            pbr = mat["pbrMetallicRoughness"]
            self.assertNotIn("baseColorFactor", pbr, "the shell's role colour would tint the denim")
            self.assertEqual(pbr["roughnessFactor"], 0.8)
            self.assertTrue(mat["doubleSided"])
            img = doc["images"][doc["textures"][pbr["baseColorTexture"]["index"]]["source"]]
            view = doc["bufferViews"][img["bufferView"]]
            self.assertEqual(img["mimeType"], "image/png")
            self.assertEqual(bytes(out[view["byteOffset"]:view["byteOffset"] + view["byteLength"]]), PNG)
            self.assertEqual(view["byteOffset"] % 4, 0)
            # the shell material is untouched for any other primitive
            self.assertIn("baseColorFactor", doc["materials"][0]["pbrMetallicRoughness"])
            self.assertEqual(rec["replacedMaterial"], "mat_makeclothes_library_cargo_pants.001")

    def test_a_missing_texture_refuses_the_swap(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(SystemExit):
                gs.library_material(shell_doc(), bytearray(b"abc"), library(Path(d), texture=False), "k", 0)


class MaterialDirTest(unittest.TestCase):
    """A replay stages only the .mhclo and .obj; the .mhmat and texture come from --material-dir."""

    def staged(self, root: Path, mhclo_text: str | None = None) -> Path:
        lib = root / "lib"
        lib.mkdir()
        library(lib)
        stage = root / "inputs"
        stage.mkdir()
        (stage / "jeans.mhclo").write_text(mhclo_text or (lib / "jeans.mhclo").read_text())
        return stage / "jeans.mhclo"

    def test_staged_mhclo_resolves_its_material_from_the_library_dir(self):
        with tempfile.TemporaryDirectory() as d:
            mhclo = self.staged(Path(d))
            doc, out = shell_doc(), bytearray(b"abc")
            _, rec = gs.library_material(doc, out, mhclo, "k", 0, Path(d) / "lib")
            self.assertEqual(rec["textureSha256"], gs.hashlib.sha256(PNG).hexdigest())
            self.assertEqual(len(rec["mhmatSha256"]), 64)

    def test_without_the_library_dir_a_staged_mhclo_refuses(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(SystemExit):
                gs.library_material(shell_doc(), bytearray(b"abc"), self.staged(Path(d)), "k", 0)

    def test_a_library_dir_for_a_different_mhclo_refuses(self):
        with tempfile.TemporaryDirectory() as d:
            mhclo = self.staged(Path(d), "name Other\nobj_file jeans.obj\nmaterial jeans.mhmat\n")
            with self.assertRaises(SystemExit):
                gs.library_material(shell_doc(), bytearray(b"abc"), mhclo, "k", 0, Path(d) / "lib")


if __name__ == "__main__":
    unittest.main()
