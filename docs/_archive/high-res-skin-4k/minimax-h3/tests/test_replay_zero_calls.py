"""Replay makes zero provider calls and rebuilds the route composite byte-identical from recorded picks."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from _fixtures import ok_response, png_bytes, skin_texture, synthetic_run

from pipeline import composite
from provider import generate
from provider import openrouter_images as OR
from lib import skinlib as L


class ReplayMakesZeroCalls(unittest.TestCase):
    def test_generate_under_replay_cannot_reach_the_network(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"MINIMAX_SKIN_REPLAY": "1"}):
            run = synthetic_run(Path(d))
            with self.assertRaises(OR.ReplayForbidsNetwork):
                generate.run_route(run, "A", OR.LiveTransport())
            self.assertFalse((run / "calls").exists() and any((run / "calls").iterdir()))

    def test_the_route_composite_rebuilds_byte_identical_from_recorded_picks(self):
        with tempfile.TemporaryDirectory() as d:
            run = synthetic_run(Path(d))
            cand = png_bytes(skin_texture(160, 160, seed=7))
            generate.run_route(run, "A", OR.FixtureTransport([ok_response([cand])]))
            sha = L.sha256_bytes(cand)
            ident = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]
            L.write_json(run / "gates.json", {"bounds": {}, "routes": {"A": {"face": {
                "candidates": [{"sha": sha, "warp": ident}], "pick": sha}}}})
            first = composite.run(run, "A")["files"]
            with mock.patch.dict(os.environ, {"MINIMAX_SKIN_REPLAY": "1"}):
                second = composite.run(run, "A")["files"]
            self.assertEqual(first, second)
            control = composite.run(run, "control")["files"]
            self.assertNotEqual(first["albedo.png"], control["albedo.png"])


if __name__ == "__main__":
    unittest.main()
