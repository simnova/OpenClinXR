"""Item 18z90: the 18z89 closeup_face lit probe (eye key 0.2, recipe default) with wrap.py patches.

  python3 redit/p18z90/run.py <chain> <mode[+mode]> [...]   (from the station dir; mode 'base' = no patch)
  -> store redit-p18z89/<chain>/a<mode>/<name>-closeup_face_lit.png; p18z89/{crop,measure}.py take <mode> as the angle
     (the 18z89 render a0.2 is the base)
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from lib import blender_run  # noqa: E402
from optimise.render_views import STORE, command  # noqa: E402

REGION = ["1400", "2200", "3800", "3160"]
OUT = STORE.parent / "redit-p18z89"
chain, modes = sys.argv[1], sys.argv[2:]
for mode in modes:
    out = OUT / chain / f"a{mode}"
    os.environ["P18Z90"] = "" if mode == "base" else mode.replace("+", ",")
    extra = ("--only", "closeup_face", "--light", "lit", "--res", "5120", "--region", *REGION)
    rec = blender_run.run(command(chain, out, extra=extra), out / "blender.log", check=False,
                          script=Path(__file__).parent / "wrap.py")
    print(chain, mode, json.dumps({k: rec[k] for k in ("verdict", "elapsed_s")}), flush=True)
