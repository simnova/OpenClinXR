"""Item 18z95: evolve canthus score of one genome (H4 sclera tint) with every Blender call run through p18z90/wrap.py.

  python3 redit/p18z95/h4.py <mode> <genome: recipe | genome JSON>   (mode 'base' = current eyes.SCLERA, else wrap.py
  modes, e.g. lat_to=0.037 for the pre-18z90 lateral ramp)
  -> store Tara run6 redit/evolve-18z95-<mode>/ (mask + base renders per mode, genome-<stem>/c0/score.json)
"""
import os
import sys
from functools import partial
from pathlib import Path

STATION = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(STATION))
os.chdir(STATION)
from lib import blender_run  # noqa: E402
from optimise import evolve  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

mode, genome = sys.argv[1], sys.argv[2]
os.environ["P18Z90"] = "" if mode == "base" else mode.replace("+", ",")
evolve.blender_run.run = partial(blender_run.run, script=STATION / "redit" / "p18z90" / "wrap.py")
run = STORE / "peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6"
sys.argv = ["evolve", "--run", str(run), "--base", str(run / "redit/skins/t15c"),
            "--out", str(run / f"redit/evolve-18z95-{mode}"), "--genome", genome]
evolve.main()
