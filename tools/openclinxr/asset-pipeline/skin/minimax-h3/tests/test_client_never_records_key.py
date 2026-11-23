"""The OpenRouter client writes no byte holding the API key, hashes references, and refuses live calls under replay."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from _fixtures import ok_response, png_bytes, skin_texture

from provider import openrouter_images as OR

SENTINEL = "sk-or-test-SENTINEL-0123456789"


class TheClientNeverRecordsTheKey(unittest.TestCase):
    def test_no_written_byte_contains_the_key_and_references_are_hashed(self):
        ref = png_bytes(skin_texture(64, 64))
        body = OR.build_request("p", [ref, ref], n=1, resolution="2K", aspect="1:1")
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"OPENROUTER_API_KEY": SENTINEL}):
            t = OR.FixtureTransport([ok_response([png_bytes(skin_texture(32, 32, 3))])])
            rec = OR.generate(body, t, Path(d), call_id="A-face", route="A", unit="face")
            self.assertEqual(rec["status"], "ok")
            for p in Path(d).rglob("*"):
                if p.is_file():
                    self.assertNotIn(SENTINEL.encode(), p.read_bytes(), p.name)
            urls = [r["image_url"]["url"] for r in rec["request"]["input_references"]]
            self.assertTrue(all(u.startswith("sha256:") for u in urls))
            self.assertNotIn("base64", str(rec["request"]))

    def test_the_live_transport_refuses_during_replay(self):
        with mock.patch.dict(os.environ, {"MINIMAX_SKIN_REPLAY": "1", "OPENROUTER_API_KEY": SENTINEL}), \
                self.assertRaises(OR.ReplayForbidsNetwork):
            OR.LiveTransport().post({"model": OR.MODEL})


if __name__ == "__main__":
    unittest.main()
