"""CH2b weight solve orchestration: volume target, 5% / 15% tiers.

Drives solve_weight_macro_for_volume with fake monotonic probes (the real
Anny/MPFB probes are exercised by the rebuild). Leo-shaped case: target
48 with a 35.8-max probe refuses beyond 15% naming both numbers.
"""
import unittest

from phenotype_macros import (
    WeightSolveRefused,
    solve_child_weight_for_volume,
    solve_weight_macro_for_volume,
    target_weight_kg,
)


def linear_probe(lo_litres, hi_litres):
    calls = []

    def probe(macro):
        calls.append(macro)
        return lo_litres + (hi_litres - lo_litres) * macro

    probe.calls = calls
    return probe


class ChildWeightSolveTest(unittest.TestCase):
    def test_reachable_target_solves_within_5pct(self):
        # Mara-shaped: 15.8..21.9 L against 19 kg.
        probe = linear_probe(15.8, 21.9)
        macro, info = solve_weight_macro_for_volume(probe, 19.0)
        self.assertEqual(info["outcome"], "within_5pct")
        self.assertAlmostEqual(info["achievedKg"], 19.0, delta=0.5)
        self.assertLessEqual(info["errorPercent"], 5.0)
        self.assertIsNone(info["warning"])
        # Fixed small probing: 2 endpoints + 8 bisection + final(s).
        self.assertLessEqual(len(probe.calls), 12)

    def test_unreachable_within_15pct_builds_nearest_with_plain_warning(self):
        # Max 45.4 L against 48 kg: 5.4% away -> nearest + warning, both numbers.
        probe = linear_probe(31.8, 45.4)
        macro, info = solve_weight_macro_for_volume(probe, 48.0)
        self.assertEqual(macro, 1.0)
        self.assertEqual(info["outcome"], "nearest_warning")
        self.assertIn("48", info["warning"])
        self.assertIn("45.4", info["warning"])

    def test_unreachable_beyond_15pct_refuses_with_both_numbers(self):
        # Leo-shaped on the authored range: max 35.8 L against 48 kg (25% away).
        probe = linear_probe(31.8, 35.8)
        with self.assertRaises(WeightSolveRefused) as caught:
            solve_weight_macro_for_volume(probe, 48.0)
        message = str(caught.exception)
        self.assertIn("48", message)
        self.assertIn("35.8", message)
        self.assertEqual(caught.exception.info["outcome"], "refused_beyond_15pct")

    def test_target_below_range_builds_nearest_zero(self):
        probe = linear_probe(20.0, 30.0)
        macro, info = solve_weight_macro_for_volume(probe, 18.0)
        self.assertEqual(macro, 0.0)
        self.assertEqual(info["outcome"], "nearest_warning")

    # CH2c staged solve: probe(w, fat) litres — w in [0,1] adds 6, fat adds
    # 20 per unit scale, extension past 1 adds 5 per unit. Caps (w<=2,
    # fat<=0.4) top out at 28+6+8+5 = 47 litres.
    @staticmethod
    def staged_probe(w, fat):
        ext = 5.0 * max(0.0, w - 1.0)
        return 28.0 + 6.0 * min(w, 1.0) + 20.0 * fat + ext

    def test_stage_a_in_range_unchanged(self):
        w, fat, info = solve_child_weight_for_volume(self.staged_probe, 31.0, fat_cap=0.4)
        self.assertEqual(info["stage"], "weight_in_range")
        self.assertEqual(fat, 0.0)
        self.assertAlmostEqual(w, 0.5, delta=0.01)
        self.assertEqual(info["outcome"], "within_5pct")

    def test_stage_b_fat_set_at_weight_1(self):
        w, fat, info = solve_child_weight_for_volume(self.staged_probe, 40.0, fat_cap=0.4)
        self.assertEqual(info["stage"], "fat_at_weight_1")
        self.assertEqual(w, 1.0)
        self.assertAlmostEqual(fat, 0.3, delta=0.01)
        self.assertEqual(info["outcome"], "within_5pct")

    def test_stage_c_weight_extension_at_fat_cap(self):
        w, fat, info = solve_child_weight_for_volume(self.staged_probe, 46.0, fat_cap=0.4)
        self.assertEqual(info["stage"], "weight_extended_at_fat_cap")
        self.assertEqual(fat, 0.4)
        self.assertAlmostEqual(w, 1.8, delta=0.02)
        self.assertEqual(info["outcome"], "within_5pct")

    def test_caps_endpoint_within_5pct_builds_at_caps(self):
        # Leo-shaped on the caps: endpoint 47.0 against 48 kg (2.1% away).
        w, fat, info = solve_child_weight_for_volume(self.staged_probe, 48.0, fat_cap=0.4)
        self.assertEqual((w, fat), (2.0, 0.4))
        self.assertEqual(info["stage"], "capped_both")
        self.assertEqual(info["outcome"], "within_5pct")
        self.assertAlmostEqual(info["achievedKg"], 47.0, delta=0.01)

    def test_beyond_caps_beyond_15pct_refuses_with_both_numbers(self):
        with self.assertRaises(WeightSolveRefused) as caught:
            solve_child_weight_for_volume(self.staged_probe, 60.0, fat_cap=0.4)
        self.assertIn("60", str(caught.exception))
        self.assertIn("47.0", str(caught.exception))
        self.assertEqual(caught.exception.info["fatScale"], 0.4)
        self.assertEqual(caught.exception.info["weightMacro"], 2.0)

    def test_target_weight_kg_prefers_authored_weight_then_bmi(self):
        self.assertEqual(target_weight_kg({"weight_kg": 48, "bmi": 24.5, "height_cm": 140}), 48.0)
        self.assertAlmostEqual(target_weight_kg({"bmi": 20.0, "height_cm": 150}), 45.0)
        self.assertIsNone(target_weight_kg({"bmi": 20.0}))
        self.assertIsNone(target_weight_kg({"weight_kg": "48", "height_cm": 140}))


if __name__ == "__main__":
    unittest.main()
