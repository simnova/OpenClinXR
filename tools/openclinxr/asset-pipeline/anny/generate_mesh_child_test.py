#!/usr/bin/env python3
"""CH2b: generate_mesh age refusal through its real CLI + adult macro pins.

Owner decision (review §3): the refusal is driven through the CLI, not a
helper constant. Each refusal case writes NO obj and NO manifest. The
adult pin fails if the child-only branches ever touch adult macros
(byte-equal), and the authored-weight pin fails if a child's authored
weight macro stops winning over the volume solve.
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


GEN_MESH = load_module(HERE / "generate_mesh.py", "generate_mesh")


def run_cli(params: dict) -> tuple[int, str, Path, Path]:
    tmp = Path(tempfile.mkdtemp(prefix="genmesh-child-"))
    params_path = tmp / "params.json"
    params_path.write_text(json.dumps(params), encoding="utf-8")
    obj = tmp / "out.obj"
    manifest = tmp / "out.manifest.json"
    proc = subprocess.run(
        [sys.executable, str(HERE / "generate_mesh.py"), "--params", f"@{params_path}",
         "--output", str(obj), "--manifest", str(manifest)],
        capture_output=True, text=True, timeout=600,
    )
    return proc.returncode, proc.stdout + proc.stderr, obj, manifest


def child_params(age):
    return {
        "age": age,
        "body_profile": "pediatric_school_age",
        "pose": "standing_neutral",
        "actor_role": "patient",
        "phenotype": {
            "gender_presentation": "female_child",
            "height_cm": 120,
            "bmi": 16.0,
            "build": "average",
            "skin_tone": "warm_light_child",
        },
    }


class GenerateMeshChildCliTest(unittest.TestCase):
    def assert_refused(self, params, needle):
        rc, output, obj, manifest = run_cli(params)
        self.assertNotEqual(rc, 0, output)
        self.assertIn(needle, output)
        self.assertFalse(obj.exists(), "refusal must write no obj")
        self.assertFalse(manifest.exists(), "refusal must write no manifest")

    def test_age_5_refused_through_cli(self):
        self.assert_refused(child_params(5), "below 6")

    def test_age_5_99_refused_through_cli(self):
        self.assert_refused(child_params(5.99), "below 6")

    def test_age_null_refused_through_cli(self):
        self.assert_refused(child_params(None), "not a usable number")

    def test_age_text_refused_through_cli(self):
        self.assert_refused(child_params("8"), "not a usable number")

    def test_age_nan_refused_through_cli(self):
        self.assert_refused(child_params(float("nan")), "not a usable number")

    def test_missing_age_adult_default_still_builds(self):
        params = child_params(41)
        del params["age"]
        params["phenotype"]["height_cm"] = 170
        rc, output, obj, manifest = run_cli(params)
        self.assertEqual(rc, 0, output)
        self.assertTrue(obj.exists())
        self.assertTrue(manifest.exists())


LABELS = ["gender", "age", "muscle", "weight", "height", "proportions", "cupsize", "firmness", "african", "asian", "caucasian"]


def normalized_values(params):
    import torch

    kwargs = GEN_MESH.normalized_anny_phenotype(params, LABELS, torch.float32, torch.device("cpu"))
    return {label: float(kwargs[label].item()) for label in LABELS}


class AdultMacroByteEqualTest(unittest.TestCase):
    def test_adult_weight_and_cupsize_byte_equal_to_pre_ch2b(self):
        # No height_cm authored: the height solve (and its model) never runs,
        # so this pins the pure macro translation only.
        params = {
            "age": 41,
            "phenotype": {"age": 41, "gender_presentation": "female", "bmi": 24.0, "build": "average"},
        }
        values = normalized_values(params)
        self.assertAlmostEqual(values["weight"], max(0.08, min(0.95, (24.0 - 13.5) / 23.0)), places=6)
        self.assertAlmostEqual(values["cupsize"], 0.35, places=6)
        self.assertIsNone(GEN_MESH._LAST_WEIGHT_SOLVE_INFO)

    def test_child_authored_weight_macro_wins_over_solve(self):
        params = {
            "age": 10,
            "phenotype": {"age": 10, "gender_presentation": "male_child", "bmi": 24.5, "weight": 0.33, "build": "heavy"},
        }
        values = normalized_values(params)
        self.assertAlmostEqual(values["weight"], 0.33, places=6)
        self.assertIsNone(GEN_MESH._LAST_WEIGHT_SOLVE_INFO)


if __name__ == "__main__":
    unittest.main()
