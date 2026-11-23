"""A refused unit keeps the CC0 base region in the albedo, and the spend cap stops calls."""
import json
import tempfile
import unittest
from pathlib import Path

from _fixtures import refusal_response, synthetic_run

from pipeline import composite
from provider import generate
from provider import openrouter_images as OR
from lib import skinlib as L


class ARefusalKeepsTheCC0Region(unittest.TestCase):
    def test_refused_unit_is_recorded_once_and_the_albedo_equals_the_control(self):
        with tempfile.TemporaryDirectory() as d:
            run = synthetic_run(Path(d))
            t = OR.FixtureTransport([refusal_response()])
            summary = generate.run_route(run, "A", t)
            self.assertEqual(len(t.asked), 1, "no retry, no reworded prompt")
            self.assertEqual(summary["calls"]["face"]["status"], "refused")
            rec = json.loads((run / "calls" / "A-face.json").read_text())
            self.assertIn("1026", json.dumps(rec["errorBody"]))
            L.write_json(run / "gates.json", {"bounds": {}, "routes": {"A": {"face": {"candidates": [], "pick": None}}}})
            a = composite.run(run, "A")
            c = composite.run(run, "control")
            self.assertEqual(a["files"]["albedo.png"], c["files"]["albedo.png"])
            self.assertEqual(a["units"], {"face": None})

    def test_the_spend_cap_stops_calls(self):
        with tempfile.TemporaryDirectory() as d:
            run = synthetic_run(Path(d))
            L.write_json(run / "calls" / "prior.json", {"usage": {"cost": 1.5}})
            t = OR.FixtureTransport([])
            summary = generate.run_route(run, "A", t)
            self.assertEqual(t.asked, [])
            self.assertEqual(summary["skipped"], ["face: spend cap"])


if __name__ == "__main__":
    unittest.main()
