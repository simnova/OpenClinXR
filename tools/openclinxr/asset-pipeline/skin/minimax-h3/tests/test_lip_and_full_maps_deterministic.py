"""lip_detail and full_skin_maps rebuild Tara's recorded skins byte-identical, twice.

Runs on the local run6 store (4096 atlas); skipped when the store is absent. Override the run
directory with MINIMAX_SKIN_RUN6.
"""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOL = Path(__file__).resolve().parents[1]
RUN6 = Path(os.environ.get("MINIMAX_SKIN_RUN6", TOOL.parents[4] / ".openclinxr-local/minimax-skin-store/minimax-skin-cases/"
            "peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6"))
MAPS = ("albedo.png", "normal.png", "roughness.png")


def run(script, src, dst, *args):
    subprocess.run([sys.executable, "-m", script, "--run", RUN6, "--src", src, "--dst", dst, *map(str, args)],
                   cwd=TOOL, check=True, capture_output=True)


@unittest.skipUnless((RUN6 / "redit" / "skins" / "t9h").is_dir(), "run6 store not present")
class RecordedSkinsRebuild(unittest.TestCase):
    def check(self, script, src, want, *args):
        with tempfile.TemporaryDirectory() as d:
            outs = [Path(d) / "a", Path(d) / "b"]
            for o in outs:
                run(script, src, o, *args)
            for name in MAPS:
                a, b = ((o / name).read_bytes() for o in outs)
                self.assertEqual(a, b, f"{script} {name}: two runs differ")
                self.assertEqual(a, (want / name).read_bytes(), f"{script} {name}: differs from {want.name}")

    def test_lip_detail_rebuilds_t8_l0_lip(self):
        self.check("ops.lip_detail", RUN6 / "redit/rebuild-t4/16-tzone", RUN6 / "redit/skins/t8-l0-lip",
                   "--seed", 7, "--lines", 0.0)

    def test_full_skin_maps_rebuilds_t9h(self):
        self.check("ops.full_skin_maps", RUN6 / "redit/skins/t8-l0-lip", RUN6 / "redit/skins/t9h",
                   "--scalp-gain", 0.25, "--scalp-blur", 3.5, "--scalp-albedo-fine", 0.6)


if __name__ == "__main__":
    unittest.main()
