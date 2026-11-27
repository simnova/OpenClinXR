"""Item 18z89: eye-only key probe. closeup_face lit at 5120 px, eye region 2400x960, one render per angle.

  python3 redit/p18z89/run.py <chain> <angle> [<angle> ...]   (from the station dir; angle 0 = shipped Key)
  -> <out>/<chain>/a<angle>/<name>-closeup_face_lit.png, out = store redit/p18z89
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from lib import blender_run  # noqa: E402
from optimise.render_views import STORE, command  # noqa: E402

REGION = ["1400", "2200", "3800", "3160"]
OUT = STORE.parent / "redit-p18z89"
chain, angles = sys.argv[1], sys.argv[2:]
for ang in angles:
    out = OUT / chain / f"a{ang}"
    extra = ("--only", "closeup_face", "--light", "lit", "--res", "5120", "--region", *REGION, "--eye-key-angle", ang)
    rec = blender_run.run(command(chain, out, extra=extra), out / "blender.log", check=False)
    print(chain, ang, json.dumps({k: rec[k] for k in ("verdict", "elapsed_s")}), flush=True)
