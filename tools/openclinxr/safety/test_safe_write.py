"""python3 tools/openclinxr/safety/test_safe_write.py"""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

from safe_write import UnsafeOutput, output_path  # noqa: E402


class OutputPathTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.own = self.root / "own"
        self.other = self.own / "nested" / "other"
        for checkout in (self.own, self.other):
            (checkout / ".git").mkdir(parents=True)
        self.store = self.root / "store"
        self.outside = self.root / "outside"
        self.outside.mkdir()
        env = {"OPENCLINXR_ASSET_STORE": str(self.store), "OPENCLINXR_OUTPUT_ROOTS": ""}
        for patch in (mock.patch.dict(os.environ, env), mock.patch("tempfile.gettempdir", return_value=str(self.root / "temp"))):
            patch.start()
            self.addCleanup(patch.stop)

    def allowed(self, path):
        return output_path(path, worktree=self.own)

    def refused(self, path, words):
        with self.assertRaisesRegex(UnsafeOutput, words):
            self.allowed(path)

    def test_own_worktree_and_temp_are_allowed(self):
        self.assertEqual(self.allowed(self.own / "new" / "a.glb"), self.own / "new" / "a.glb")
        self.assertEqual(self.allowed(self.root / "temp" / "a.glb"), self.root / "temp" / "a.glb")

    def test_another_checkout_is_refused_even_inside_this_one(self):
        self.refused(self.other / "a.glb", "another checkout")
        self.refused(self.own / ".." / "own" / "nested" / "other" / "a.glb", "another checkout")

    def test_a_link_out_of_the_worktree_is_followed_first(self):
        (self.own / "link").symlink_to(self.other)
        self.refused(self.own / "link" / "a.glb", "another checkout")

    @unittest.skipIf(Path(tempfile.gettempdir()).resolve().is_relative_to(Path("/tmp").resolve()), "test folders are under /tmp here")
    def test_elsewhere_is_refused_until_named(self):
        self.refused(self.outside / "a.glb", "OPENCLINXR_OUTPUT_ROOTS")
        with mock.patch.dict(os.environ, {"OPENCLINXR_OUTPUT_ROOTS": str(self.outside)}):
            self.assertEqual(self.allowed(self.outside / "a.glb"), self.outside / "a.glb")

    def test_naming_a_parent_folder_does_not_open_the_checkouts_in_it(self):
        with mock.patch.dict(os.environ, {"OPENCLINXR_OUTPUT_ROOTS": str(self.root)}):
            self.refused(self.other / "a.glb", "another checkout")
        with mock.patch.dict(os.environ, {"OPENCLINXR_OUTPUT_ROOTS": str(self.other)}):
            self.assertEqual(self.allowed(self.other / "a.glb"), self.other / "a.glb")

    def test_asset_originals_behind_a_link_are_refused(self):
        (self.own / "blobs").mkdir()
        self.store.mkdir()
        (self.store / "sha256").symlink_to(self.own / "blobs")
        self.refused(self.store / "sha256" / "a.glb", "asset original")

    def test_asset_originals_are_refused_even_when_the_store_is_named(self):
        with mock.patch.dict(os.environ, {"OPENCLINXR_OUTPUT_ROOTS": str(self.store)}):
            self.refused(self.store / "sha256" / "ab" / "a.glb", "asset original")
            self.assertEqual(self.allowed(self.store / "runs" / "a.glb"), self.store / "runs" / "a.glb")


if __name__ == "__main__":
    unittest.main()
