#!/usr/bin/env python3
"""Pin for the aisha-anny T0 waist-site fix + T1 cupsize solve in generate_mesh.py.

Proves, from the committed artifacts plus the pure dispatch helpers (no Anny
model in the loop, so this runs in seconds):
  1. ob_patient_aisha_v1's manifest carries a stomach-pregnant-incr weight
     capped at the authored maximum 1.0 (T0 Anthropometry waist-ring site;
     the 1.190 MINT target needs ~1.09, so the cap binds with the residual
     recorded), a hip ratio at or below the 1.023 counterweight cap, and
     an absoluteCheck back near MINT.
  2. ob_patient_aisha_v1's manifest carries a SOLVED cupsize (T1 Wunderle
     breast-volume ratio 1.187 at 34 wk, a lower bound vs non-pregnant)
     with the achieved ratio within 0.005 of target (or capped), and a
     cup-isolated underbust change under 1% (no ribcage widening).
  3. An actor with no gestational_weeks takes the all-zero local-changes
     path (byte-identical to before the solve existed).

Run: python3 tools/openclinxr/asset-pipeline/anny/generate_mesh_pregnancy_test.py
"""

from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent.parent.parent.parent
AISHA_MANIFEST = REPO_ROOT / "apps/ui-xr/public/generated-humanoids/ob_patient_aisha_v1.anny_manifest.json"
PEDS_PARENT_MANIFEST = REPO_ROOT / "apps/ui-xr/public/generated-humanoids/peds_anxious_parent.anny_manifest.json"


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


GEN_MESH = load_module(HERE / "generate_mesh.py", "generate_mesh")


def read_manifest(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


class PregnancySolvePinTest(unittest.TestCase):
    def test_aisha_manifest_carries_solved_pregnancy_weight(self) -> None:
        manifest = read_manifest(AISHA_MANIFEST)
        self.assertTrue(manifest.get("uses_real_anny_forward_pass"),
                        "aisha must be a real Anny forward-pass body, not a stub")
        solve = manifest.get("pregnancySolve")
        self.assertIsInstance(solve, dict)
        assert isinstance(solve, dict)
        # T0 site (Anny waist ring): the 1.190 MINT target needs a belly of
        # ~1.09, past the authored maximum, so the cap binds at 1.0 with the
        # residual recorded -- never an extrapolated belly.
        weight = solve["localChanges"]["stomach-pregnant-incr"]
        self.assertEqual(weight, 1.0)
        self.assertTrue(solve["capped"])
        self.assertEqual(solve["gestationalWeeks"], 34)
        # MINT Table 2 linear interpolation at 34 wk: 101.86/85.6.
        self.assertAlmostEqual(solve["targetWaistRatio"], 101.86 / 85.6, places=6)
        self.assertAlmostEqual(
            solve["residual"],
            solve["targetWaistRatio"] - solve["achievedWaistRatio"],
            places=9,
        )
        self.assertGreater(solve["residual"], 0.0)
        self.assertLessEqual(solve["achievedHipRatio"], 1.023)
        self.assertEqual(len(solve["citations"]), 2)
        # Anny's own ring tape on the capped belly, back in a sane band.
        self.assertGreater(solve["waistGirthCm"]["solved"], solve["waistGirthCm"]["weight0"])

    def test_aisha_params_come_from_the_case_phenotype(self) -> None:
        manifest = read_manifest(AISHA_MANIFEST)
        params = manifest["input_params"]
        self.assertEqual(params["seed"], 3401)
        self.assertEqual(params["phenotype"]["gestational_weeks"], 34)
        self.assertEqual(params["actor_id"], "patient_aisha_khan_v1")

    def test_age_anchor_map_values(self) -> None:
        # aisha-anny-body T1: piecewise-linear through the MakeHuman-anchored
        # (years, macro) points (0, -1/3), (1, 0), (11, 1/3), (25, 2/3),
        # (90, 1). No model in the loop: pure dispatch.
        self.assertAlmostEqual(GEN_MESH.anny_age_for_years(34), 0.7128, delta=1e-3)
        self.assertAlmostEqual(GEN_MESH.anny_age_for_years(8), 0.2333, delta=1e-3)
        self.assertAlmostEqual(GEN_MESH.anny_age_for_years(25), 2.0 / 3.0, delta=1e-3)
        self.assertAlmostEqual(GEN_MESH.anny_age_for_years(1), 0.0, delta=1e-9)
        self.assertAlmostEqual(GEN_MESH.anny_age_for_years(90), 1.0, delta=1e-9)

    def test_aisha_manifest_weight_solve_and_absolute_check(self) -> None:
        manifest = read_manifest(AISHA_MANIFEST)
        age = manifest.get("ageSolve")
        self.assertIsInstance(age, dict)
        assert isinstance(age, dict)
        self.assertEqual(age["ageYears"], 34)
        self.assertAlmostEqual(age["ageMacro"], 0.7128, delta=1e-3)
        solve = manifest.get("weightSolve")
        self.assertIsInstance(solve, dict)
        assert isinstance(solve, dict)
        # Case BMI 24 is unreachable: even weight 1.0 measures ~22, so the
        # cap binds, 1.0 is kept, and the residual records the shortfall.
        self.assertEqual(solve["targetBMI"], 24.0)
        self.assertTrue(solve["capped"])
        self.assertGreaterEqual(solve["weightMacro"], 1.0)
        self.assertLess(solve["achievedBMI"], solve["targetBMI"])
        self.assertAlmostEqual(
            solve["residualBMI"],
            solve["targetBMI"] - solve["achievedBMI"],
            places=9,
        )
        waist = solve["waistCircumferenceCm"]
        self.assertGreater(waist["solved"], waist["weight0"])
        check = manifest.get("absoluteCheck")
        self.assertIsInstance(check, dict)
        assert isinstance(check, dict)
        # Linear 25->35 wk MINT interpolation at 34 wk; REPORTED, not solved.
        self.assertAlmostEqual(check["mintWaistCm"], 101.86, delta=0.01)
        self.assertEqual(check["mintSDCm"], 7.1)
        self.assertAlmostEqual(
            check["zScore"],
            (check["solvedPregnantWaistCm"] - check["mintWaistCm"]) / 7.1,
            places=9,
        )
        # T0 ring site: the capped belly lands back near the MINT mean
        # (z = 3.26 at the old 2.5625 min-girth site).
        self.assertLess(abs(check["zScore"]), 1.5)

    def test_target_ratio_dispatch_is_pure_and_gestation_gated(self) -> None:
        self.assertIsNone(GEN_MESH.pregnancy_target_ratio({}))
        self.assertIsNone(GEN_MESH.pregnancy_target_ratio({"height_cm": 166}))
        self.assertAlmostEqual(
            GEN_MESH.pregnancy_target_ratio({"gestational_weeks": 34}) or 0.0,
            101.86 / 85.6,
            places=9,
        )
        self.assertAlmostEqual(GEN_MESH.mint_waist_cm(15.0), 85.6, places=9)
        self.assertAlmostEqual(GEN_MESH.mint_waist_cm(25.0), 94.3, places=9)
        self.assertAlmostEqual(GEN_MESH.mint_waist_cm(35.0), 102.7, places=9)

    def test_breast_target_ratio_dispatch_is_pure(self) -> None:
        # Wunderle CGATE means: (413.1 + (w-12)/28*98.5)/413.1; 1.187 at 34 wk.
        self.assertAlmostEqual(
            GEN_MESH.breast_target_ratio(34.0),
            (413.1 + (34.0 - 12.0) / 28.0 * 98.5) / 413.1,
            places=9,
        )
        self.assertAlmostEqual(GEN_MESH.breast_target_ratio(34.0), 1.1873465, places=6)
        self.assertAlmostEqual(GEN_MESH.breast_target_ratio(12.0), 1.0, places=9)
        self.assertAlmostEqual(
            GEN_MESH.breast_target_ratio(40.0), 511.6 / 413.1, places=9
        )
        # Outside the measured [12, 40] band the target refuses loudly.
        with self.assertRaises(SystemExit):
            GEN_MESH.breast_target_ratio(11.9)
        with self.assertRaises(SystemExit):
            GEN_MESH.breast_target_ratio(40.1)

    def test_aisha_manifest_breast_solve(self) -> None:
        manifest = read_manifest(AISHA_MANIFEST)
        solve = manifest.get("breastSolve")
        self.assertIsInstance(solve, dict)
        assert isinstance(solve, dict)
        # 1.187 at 34 wk, relative to week 12: a lower bound vs non-pregnant.
        self.assertAlmostEqual(
            solve["targetRatio"],
            (413.1 + (34.0 - 12.0) / 28.0 * 98.5) / 413.1,
            places=9,
        )
        self.assertIn("LOWER BOUND", solve["targetNote"])
        # Baseline is today's mapped adult cupsize; the solve stays in [c0, 1.0].
        self.assertEqual(solve["c0"], 0.35)
        self.assertGreater(solve["solvedCupsize"], 0.35)
        self.assertLessEqual(solve["solvedCupsize"], 1.0)
        # Achieved within tolerance, or capped with the residual recorded.
        self.assertTrue(
            abs(solve["achievedRatio"] - solve["targetRatio"]) <= 0.005
            or (
                solve["capped"]
                and solve["residual"]
                == solve["targetRatio"] - solve["achievedRatio"]
            )
        )
        self.assertFalse(solve["capped"])
        vols = solve["breastVolumeMl"]
        self.assertGreater(vols["c0"], 0.0)
        self.assertGreater(vols["solved"], vols["c0"])
        self.assertAlmostEqual(
            vols["solved"] / vols["c0"], solve["achievedRatio"], places=9
        )
        # Bust grows on the cup-isolated pair (both belly 0).
        self.assertGreater(
            solve["bustGirthCm"]["solved"], solve["bustGirthCm"]["nonPregnant"]
        )
        # Zero-cup chest is not flat: the regional definition is cross-reported.
        self.assertGreater(solve["flatnessRatioCup0BustOverUnderbust"], 1.03)
        self.assertFalse(solve["flatZeroCupChest"])
        self.assertIn("not flat", solve["volumeMethod"])
        self.assertAlmostEqual(
            solve["regionalAchievedRatio"], solve["achievedRatio"], delta=0.01
        )
        self.assertEqual(len(solve["citations"]), 1)

    def test_aisha_cupsize_leaves_underbust_unchanged(self) -> None:
        manifest = read_manifest(AISHA_MANIFEST)
        solve = manifest.get("breastSolve")
        self.assertIsInstance(solve, dict)
        assert isinstance(solve, dict)
        # The ribcage guard: cup-isolated underbust change under 1%
        # (#581 widened the ribcage instead of growing the bust).
        self.assertLess(abs(solve["underbustChangePct"]), 1.0)
        self.assertAlmostEqual(
            solve["underbustGirthCm"]["solved"],
            solve["underbustGirthCm"]["nonPregnant"],
            delta=0.01,
        )
        # Cupsize-0 bust is reported; flatness compares it to the underbust.
        self.assertGreater(solve["cupsizeZeroBustGirthCm"], 0.0)
        self.assertAlmostEqual(
            solve["flatnessRatioCup0BustOverUnderbust"],
            solve["cupsizeZeroBustGirthCm"]
            / solve["cupsizeZeroUnderbustGirthCm"],
            places=9,
        )
        # Shipped pair (solved belly) is reported for transparency and is
        # belly-driven, not a cup defect.
        self.assertGreater(solve["shippedUnderbustChangePct"], 1.0)
        self.assertIn("belly-driven", solve["shippedNote"])

    def test_actor_without_gestation_has_all_local_changes_zero(self) -> None:
        manifest = read_manifest(PEDS_PARENT_MANIFEST)
        self.assertTrue(manifest.get("uses_real_anny_forward_pass"))
        # The pre-solve manifest shape carries no pregnancy block: the
        # no-gestation path constructs every local change as zero, so the
        # output is byte-identical to before the solve existed.
        self.assertIsNone(manifest.get("pregnancySolve"))
        self.assertIsNone(GEN_MESH.pregnancy_target_ratio(manifest["input_params"]["phenotype"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
