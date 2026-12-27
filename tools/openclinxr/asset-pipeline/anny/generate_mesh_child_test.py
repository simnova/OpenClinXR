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


# The body model is not in the spine's pinned requirements; without it only the refusals can run.
needs_body_model = unittest.skipUnless(importlib.util.find_spec("anny") and importlib.util.find_spec("torch"), "needs anny and torch")


def obj_volume_litres(path: Path) -> float:
    """Closed volume of the written mesh, so the test reads the body itself and not the solver's record of it."""
    verts, volume = [], 0.0
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("v "):
            verts.append([float(x) for x in line.split()[1:4]])
        elif line.startswith("f "):
            corners = [verts[int(x.split("/")[0]) - 1] for x in line.split()[1:]]
            for b, c in zip(corners[1:], corners[2:]):
                a = corners[0]
                volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    return abs(volume) * 1000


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

    @needs_body_model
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
    # CH2c (reviews/CH2b §3): golden LITERALS recorded from the adult
    # outputs as they stood before CH2c — not recomputed from the same
    # formula the code uses, so an adult macro drift fails here even if
    # someone edits both sides of the old assertion together.
    GOLDEN_ADULTS = {
        "F41": (
            {"age": 41, "phenotype": {"age": 41, "gender_presentation": "female", "bmi": 24.0, "build": "average"}},
            {"gender": 0.85, "age": 0.748718, "muscle": 0.5, "weight": 0.456522, "height": 0.73913,
             "proportions": 0.5, "cupsize": 0.35, "firmness": 0.55, "african": 0.18, "asian": 0.22, "caucasian": 0.6},
        ),
        "M67": (
            {"age": 67, "phenotype": {"age": 67, "gender_presentation": "male", "bmi": 32.0, "build": "heavy_adult"}},
            {"gender": 0.15, "age": 0.882051, "muscle": 0.5, "weight": 0.804348, "height": 0.73913,
             "proportions": 0.5, "cupsize": 0.35, "firmness": 0.55, "african": 0.18, "asian": 0.22, "caucasian": 0.6},
        ),
    }

    @needs_body_model
    def test_adult_macros_byte_equal_to_golden_literals(self):
        # No height_cm authored: the height solve (and its model) never runs,
        # so this pins the pure macro translation only.
        for name, (params, golden) in self.GOLDEN_ADULTS.items():
            with self.subTest(adult=name):
                values = normalized_values(params)
                for label, expected in golden.items():
                    self.assertAlmostEqual(values[label], expected, places=6, msg=f"{name}.{label}")
                self.assertIsNone(GEN_MESH._LAST_WEIGHT_SOLVE_INFO)

    @needs_body_model
    def test_heavy_child_builds_through_staged_solve(self):
        # CH2c: Leo (10 y, 140 cm, 48 kg) — unreachable at weight<=1 (35.8 kg
        # max, CH2b), builds via fat stage + weight extension within 5% on
        # the REAL Anny probe (not a fake linear probe).
        params = {
            "age": 10,
            "body_profile": "pediatric_school_age",
            "pose": "standing_neutral",
            "actor_role": "patient",
            "phenotype": {
                "age": 10,
                "gender_presentation": "male_child",
                "height_cm": 140,
                "weight_kg": 48,
                "bmi": 24.5,
                "build": "heavy",
                "skin_tone": "warm_light_child",
            },
        }
        rc, output, obj, manifest = run_cli(params)
        self.assertEqual(rc, 0, output)
        self.assertTrue(obj.exists())
        info = json.loads(manifest.read_text(encoding="utf-8"))["weightSolve"]
        self.assertEqual(info["fatScale"], 0.4)
        self.assertGreater(info["weightMacro"], 1.0)
        self.assertLessEqual(abs(info["achievedKg"] - 48.0) / 48.0, 0.05, info)
        self.assertAlmostEqual(obj_volume_litres(obj), 48.0, delta=2.4)
        self.assertIn(info["stage"], ("weight_extended_at_fat_cap", "capped_both"))

    @needs_body_model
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
