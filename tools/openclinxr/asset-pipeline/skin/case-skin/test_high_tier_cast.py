#!/usr/bin/env python3
"""The cast-wide 4K skin command: who is behind and why, and what a batch reuses.

Run:  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/test_high_tier_cast.py -v
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import high_tier as ht  # noqa: E402

NOW = {"skin2kSha256": "a", "chain": "b", "tools": "c", "settings": "d"}


class WhoIsBehindTest(unittest.TestCase):
    def test_a_current_pack_is_left_alone(self):
        self.assertEqual(ht.behind({"provenance": {"madeFrom": dict(NOW)}}, NOW), [])

    def test_each_change_is_named(self):
        self.assertEqual(ht.behind(None, NOW), ["no 4K skin yet"])
        for key, why in ht.REASONS.items():
            made = {**NOW, key: "older"}
            self.assertEqual(ht.behind({"provenance": {"madeFrom": made}}, NOW), [why])

    def test_one_persons_settings_reach_only_that_person(self):
        cast = json.loads(ht.CAST.read_text())
        before = {stem: ht.stamps(stem, ht.settings(cast, stem), "x") for stem in cast["people"]}
        cast["people"]["mpfb-peds-nurse-kevin"] = {"detail": {"cavity": 0.9}}
        after = {stem: ht.stamps(stem, ht.settings(cast, stem), "x") for stem in cast["people"]}
        self.assertEqual([s for s in before if before[s] != after[s]], ["mpfb-peds-nurse-kevin"])

    def test_every_person_has_a_skin_recipe(self):
        people = json.loads(ht.CAST.read_text())["people"]
        recipes = json.loads((HERE / "cast.json").read_text())["actorByGlb"]
        self.assertEqual([s for s in people if s not in recipes], [])


class BatchReuseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        run = root / "run"
        for step in ("00-first", "20-last"):
            (run / "redit" / step).mkdir(parents=True)
            for name in ("albedo.png", "normal.png", "roughness.png"):
                (run / "redit" / step / name).write_text(f"{step} {name}")
        (run / "regions").mkdir()
        (run / "regions/face-mask.png").write_text("mask")
        patch = mock.patch.object(ht, "WORK", root / "work")
        patch.start()
        self.addCleanup(patch.stop)
        self.root, self.work = root, root

    def test_a_packing_change_does_not_repeat_the_slow_chain(self):
        ht.keep_chain(self.work, ht.WORK / "someone", ht.chain_key(NOW))
        with mock.patch.object(ht, "run") as slow:
            kept = ht.chain_result("someone", ht.chain_key({**NOW, "tools": "new", "settings": "new"}), self.root / "log")
        slow.assert_not_called()
        self.assertEqual((kept / "run/redit/20-last/albedo.png").read_text(), "20-last albedo.png")

    def test_a_new_2k_skin_or_recipe_repeats_it(self):
        ht.keep_chain(self.work, ht.WORK / "someone", ht.chain_key(NOW))
        for key in ("skin2kSha256", "chain"):
            with mock.patch.object(ht, "run", side_effect=RuntimeError("chain ran")) as slow:
                with self.assertRaisesRegex(RuntimeError, "chain ran"):
                    ht.chain_result("someone", ht.chain_key({**NOW, key: "new"}), self.root / "log")
            slow.assert_called_once()


if __name__ == "__main__":
    unittest.main()
