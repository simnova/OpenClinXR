#!/usr/bin/env python3
"""Stdlib unittest: orchestrate_character.generate() runs generate_mesh then automate_blender.

generate() has no stage split and does not read the wcg-wardrobe-lock sidecar;
the world-compile lock skip is enforced before orchestrate_character.py is
called (invoke-planned-world-compile-bakers.ts never hands a skipped node to
the runner). These tests pin that a sidecar next to the GLB changes nothing.

subprocess.check_call is faked (FakeRunner) — no Blender, no Anny model.
Run: python3 tools/openclinxr/asset-pipeline/anny/orchestrate_character_stage_test.py
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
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


ORCH = load_module(HERE / "orchestrate_character.py", "orchestrate_character")


def make_params() -> dict:
    # phenotype carries a body-shape field (age) so the issue-294 refuse gate passes.
    return {
        "age": 8,
        "body_profile": "pediatric_school_age",
        "seed": 1001,
        "phenotype": {
            "age": 8,
            "height_cm": 125,
            "build": "slender_asthma",
            "garmentLayers": ["short_sleeve_exam_tshirt"],
        },
    }


class FakeRunner:
    """Records run_cmd calls; materializes mesh-stage outputs on disk."""

    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str], cwd=None, timeout=None) -> None:
        self.calls.append(list(cmd))
        if str(ORCH.GEN_MESH) in cmd:
            out = Path(cmd[cmd.index("--output") + 1])
            man = Path(cmd[cmd.index("--manifest") + 1])
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text("mock anny base obj\n", encoding="utf-8")
            man.write_text("{}\n", encoding="utf-8")

    def has_mesh(self) -> bool:
        return any(str(ORCH.GEN_MESH) in call for call in self.calls)

    def has_blender(self) -> bool:
        return any(str(ORCH.BLENDER_STAGE) in call for call in self.calls)


class GenerateRunsBothStagesTest(unittest.TestCase):
    def setUp(self) -> None:
        self._runner = FakeRunner()
        self._orig_run_cmd = ORCH.run_cmd
        ORCH.run_cmd = self._runner
        self._tmp = tempfile.TemporaryDirectory(prefix="openclinxr-orch-stage-")

    def tearDown(self) -> None:
        ORCH.run_cmd = self._orig_run_cmd
        self._tmp.cleanup()

    def _glb(self, name: str = "actor.glb") -> str:
        return str(Path(self._tmp.name) / name)

    def test_both_default_runs_mesh_then_blender(self) -> None:
        glb = self._glb()
        out = ORCH.generate(make_params(), "peds_asthma_parent_anxiety_v1", "patient", glb)
        self.assertEqual(len(self._runner.calls), 2)
        self.assertTrue(self._runner.has_mesh())
        self.assertTrue(self._runner.has_blender())
        self.assertIn("glb", out)

    def _write_wardrobe_lock_sidecar(self, glb: str, payload: dict) -> None:
        sidecar = Path(glb).with_name(Path(glb).stem + ".wcg-wardrobe-lock.json")
        sidecar.write_text(json.dumps(payload), encoding="utf-8")

    def test_wardrobe_lock_sidecar_leaves_behavior_unchanged(self) -> None:
        glb = self._glb()
        self._write_wardrobe_lock_sidecar(glb, {"skipBlender": True, "locked": True})
        out = ORCH.generate(make_params(), "peds_asthma_parent_anxiety_v1", "patient", glb)
        self.assertEqual(len(self._runner.calls), 2)
        self.assertTrue(self._runner.has_mesh())
        self.assertTrue(self._runner.has_blender())
        self.assertIn("glb", out)


class NoWebServiceTest(unittest.TestCase):
    def test_module_exposes_no_web_app(self) -> None:
        self.assertFalse(hasattr(ORCH, "app"))
        self.assertNotIn("fastapi", sys.modules)

    def test_cli_still_lists_presets(self) -> None:
        out = io.StringIO()
        argv = sys.argv
        sys.argv = ["orchestrate_character.py", "--list-presets"]
        try:
            with contextlib.redirect_stdout(out):
                ORCH.main()
        finally:
            sys.argv = argv
        self.assertIn("patient_maya_johnson_v1", out.getvalue())


if __name__ == "__main__":
    unittest.main(verbosity=2)
