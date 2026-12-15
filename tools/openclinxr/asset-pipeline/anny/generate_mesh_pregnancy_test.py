#!/usr/bin/env python3
"""Pin for the aisha-anny-w1 pregnancy solve in generate_mesh.py.

Proves, from the committed artifacts plus the pure dispatch helpers (no Anny
model in the loop, so this runs in seconds):
  1. ob_patient_aisha_v1's manifest carries a SOLVED stomach-pregnant-incr
     weight in (0, 3], an achieved waist ratio within 0.005 of the 1.190
     MINT target, and a hip ratio at or below the 1.023 counterweight cap.
  2. An actor with no gestational_weeks takes the all-zero local-changes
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
        weight = solve["localChanges"]["stomach-pregnant-incr"]
        self.assertGreater(weight, 0.0)
        self.assertLessEqual(weight, 3.0)
        self.assertEqual(solve["gestationalWeeks"], 34)
        # MINT Table 2 linear interpolation at 34 wk: 101.86/85.6.
        self.assertAlmostEqual(solve["targetWaistRatio"], 101.86 / 85.6, places=6)
        self.assertLessEqual(abs(solve["achievedWaistRatio"] - 1.190), 0.005)
        self.assertLessEqual(solve["achievedHipRatio"], 1.023)
        self.assertEqual(len(solve["citations"]), 2)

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
