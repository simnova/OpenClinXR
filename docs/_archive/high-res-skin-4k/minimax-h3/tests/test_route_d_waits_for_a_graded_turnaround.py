"""Route D edits refuse until a graded turnaround pick is recorded, and refuse a sha that is not a candidate."""
import json
import tempfile
import unittest
from pathlib import Path

from _fixtures import ok_response, png_bytes, skin_texture, synthetic_run

from provider import generate
from provider import openrouter_images as OR
from lib import skinlib as L


def _exemplar(run: Path) -> None:
    (run / "turnaround").mkdir(exist_ok=True)
    for view in ("front", "back"):
        L.write_png(run / "turnaround" / f"control-tpose_{view}.png", skin_texture(64, 64, seed=3))


class RouteDWaitsForAGradedTurnaround(unittest.TestCase):
    def test_edits_refuse_until_the_orchestrator_records_a_pick(self):
        with tempfile.TemporaryDirectory() as d:
            run = synthetic_run(Path(d))
            _exemplar(run)
            plan = json.loads((run / "plan.json").read_text())
            sheets = [png_bytes(skin_texture(128, 64, seed=s)) for s in (11, 12)]
            out = generate.turnaround(run, plan, OR.FixtureTransport([ok_response(sheets)]))
            self.assertEqual(len(out["candidates"]), 2)
            with self.assertRaises(SystemExit):
                generate.run_analogy(run, OR.FixtureTransport([]))
            generate.pick_turnaround(run, out["candidates"][1])
            edit = OR.FixtureTransport([ok_response([png_bytes(skin_texture(160, 160, seed=7))] * 2)])
            summary = generate.run_analogy(run, edit)
            self.assertEqual(summary["calls"]["face"]["status"], "ok")
            self.assertEqual(len(edit.asked), 1)
            self.assertEqual(len(edit.asked[0]["input_references"]), 4)

    def test_a_sha_that_is_not_a_turnaround_candidate_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            run = synthetic_run(Path(d))
            (run / "turnaround").mkdir()
            L.write_json(run / "turnaround" / "turnaround-pick.json", {"candidates": ["a" * 64], "pick": None})
            with self.assertRaises(SystemExit):
                generate.pick_turnaround(run, "b" * 64)


if __name__ == "__main__":
    unittest.main()
