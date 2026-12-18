#!/usr/bin/env python3
"""A24 S1/G1 python tests: shared fibre-material resolver mirror.

Both real subjects reproduce the independently recomputed sigmaA within
1e-6; all eight shipped attachment entries resolve; neutral/dark/saturated
synthetics are finite and ordered; a changed attachment invalidates the
old record. Run: mise exec -- python3 test_fibre_material.py
"""
import json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fibre_material as fm

ROOT = Path(__file__).resolve().parents[5]
SHIPPED = ROOT / "apps/ui-xr/public/generated-humanoids/strand-hair.json"
HASH_A = "a" * 64


def resolve(color, glb="x.glb", h=HASH_A):
    return fm.resolve("strand-hair.json", h, glb, color)


class TestFibreMaterial(unittest.TestCase):
    def test_nurse_sigma(self):
        rec = resolve("#927a5e", "mpfb-clinical-nurse-adult.glb")
        for got, want in zip(rec["linearReflectance"], [0.287441, 0.194618, 0.111932]):
            self.assertLess(abs(got - want), 1e-6)
        for got, want in zip(rec["absorptionSigmaA"], [0.044828, 0.077259, 0.138304]):
            self.assertLess(abs(got - want), 1e-6, f"{got} vs {want}")
        fm.validate_record(rec)

    def test_robert_sigma(self):
        rec = resolve("#8a7f74", "mpfb-gown-ed-robert-hayes.glb")
        for got, want in zip(rec["linearReflectance"], [0.254152, 0.212231, 0.174647]):
            self.assertLess(abs(got - want), 1e-6)
        for got, want in zip(rec["absorptionSigmaA"], [0.054117, 0.069297, 0.087819]):
            self.assertLess(abs(got - want), 1e-6, f"{got} vs {want}")
        fm.validate_record(rec)

    def test_all_eight_shipped_entries_resolve(self):
        data = json.loads(SHIPPED.read_text())
        keys = [k for k in data if k.endswith(".glb")]
        self.assertEqual(len(keys), 8)
        for k in keys:
            rec = fm.resolve_from_attachment(SHIPPED, k)
            self.assertTrue(all(v >= 0 and v == v for v in rec["absorptionSigmaA"]))
            fm.validate_record(rec)

    def test_synthetic_cases(self):
        dark = resolve("#1a120b")
        neutral = resolve("#808080")
        saturated = resolve("#ff0040")
        self.assertGreater(sum(dark["absorptionSigmaA"]), sum(neutral["absorptionSigmaA"]))
        for v in saturated["absorptionSigmaA"]:
            self.assertLess(v, float("inf"))
            self.assertEqual(v, v)  # not NaN
        self.assertGreater(saturated["absorptionSigmaA"][1], sum(neutral["absorptionSigmaA"]))

    def test_changed_attachment_invalidates_record(self):
        rec = resolve("#927a5e")
        tampered = dict(rec, authoredSrgbHex="#2b1d14")
        with self.assertRaises(ValueError):
            fm.validate_record(tampered)
        tampered2 = dict(rec, absorptionSigmaA=[0.5, 0.5, 0.5])
        with self.assertRaises(ValueError):
            fm.validate_record(tampered2)
        tampered3 = dict(rec, sourceAttachmentSha256="b" * 64)
        with self.assertRaises(ValueError):
            fm.validate_record(tampered3)

    def test_candidate_attachments_match_expected_colours(self):
        # The locked A24 candidates must resolve with the A23-recorded colours.
        p = Path("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17")
        nurse = fm.resolve_from_attachment(p / "r20/new-N/strand-hair.json", "mpfb-clinical-nurse-adult.glb")
        robert = fm.resolve_from_attachment(p / "r21/new-R/strand-hair.json", "mpfb-gown-ed-robert-hayes.glb")
        self.assertEqual(nurse["authoredSrgbHex"], "#927a5e")
        self.assertEqual(robert["authoredSrgbHex"], "#8a7f74")
        for got, want in zip(nurse["absorptionSigmaA"], [0.044828, 0.077259, 0.138304]):
            self.assertLess(abs(got - want), 1e-6)
        for got, want in zip(robert["absorptionSigmaA"], [0.054117, 0.069297, 0.087819]):
            self.assertLess(abs(got - want), 1e-6)


if __name__ == "__main__":
    unittest.main(verbosity=2)
