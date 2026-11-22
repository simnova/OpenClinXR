import unittest

from pipeline import write_mhmat

EXPECTED = """name minimax_skin_x_A
tag minimax_h3
diffuseTexture albedo.png
normalmapTexture normal.png
roughnessmapTexture roughness.png
roughness 0.55
normalmapIntensity 0.8
sssEnabled True
sssRScale 5.0
sssGScale 2.5
sssBScale 1.0
license CC0
"""


class TheMhmatIsTheDesignLiteral(unittest.TestCase):
    def test_literal(self):
        self.assertEqual(write_mhmat.render("minimax_skin_x_A", "CC0"), EXPECTED)

    def test_a_newline_cannot_inject_a_key(self):
        with self.assertRaises(ValueError):
            write_mhmat.render("x\ndiffuseTexture evil.png", "CC0")


if __name__ == "__main__":
    unittest.main()
