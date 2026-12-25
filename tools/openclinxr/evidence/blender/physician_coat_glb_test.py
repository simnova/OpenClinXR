"""K3 (reviews/K1 FIX 3-checks): the physician route proven on a baked GLB.

The recipe-graph compile test can only show that the bake command carries
--actor-role physician (argv). This test is the mesh-level proof: the
shipped physician bake (apps/ui-xr/public/generated-humanoids/
mpfb-clinical-physician-adult.glb) really carries a lab-coat mesh over a
scrub shirt mesh -- the coat the materializer adds for that role."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "asset-pipeline" / "makeclothes"))

from glb_index_io import read_glb  # noqa: E402


class PhysicianCoatGlbTest(unittest.TestCase):
    def test_shipped_physician_glb_has_coat_over_scrubs(self):
        glb = (Path(__file__).resolve().parents[4]
               / "apps/ui-xr/public/generated-humanoids/mpfb-clinical-physician-adult.glb")
        self.assertTrue(glb.is_file(), f"shipped physician GLB missing: {glb}")
        doc, _ = read_glb(str(glb))
        names = [m.get("name", "") for m in doc["meshes"]]
        coat = [n for n in names if "lab_coat" in n]
        scrubs = [n for n in names if "scrub_shirt" in n]
        self.assertEqual(len(coat), 1, f"expected exactly one lab-coat mesh, got {coat} in {names}")
        self.assertEqual(len(scrubs), 1, f"expected exactly one scrub-shirt mesh under the coat, got {scrubs}")


if __name__ == "__main__":
    unittest.main()
