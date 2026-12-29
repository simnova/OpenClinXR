"""Item 18z90: render_skin with probe patches from env P18Z90 (comma list), run as the Blender script.

  nofill / norim / nokey: drop that LIT sun; nolat / nomed / noplica: that sclera tint gain 0;
  smoother: lateral tint ramp SMOOTHERSTEP; <SCLERA key>=<value>: override, e.g. lat_to=0.030;
  subdiv: Subdivision 2 on the eyes, added after the eye geometry guard (at the eye key, render time).
"""
import os
import sys
from pathlib import Path

STATION = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(STATION))
from blender import eyes, scene  # noqa: E402

MODES = set(filter(None, os.environ.get("P18Z90", "").split(",")))
scene.LIT = tuple(s for s in scene.LIT if f"no{s[0].lower()}" not in MODES)
_set = eyes.set_sclera


def set_sclera(p):
    over = {k: float(v) for k, v in (m.split("=") for m in MODES if "=" in m)}
    _set({**p, **{f"{k}_gain": 0.0 for k in ("lat", "med", "plica") if f"no{k}" in MODES}, **over})
    if "smoother" in MODES:
        for n in eyes.SCLERA_NODES:
            n["lat"].interpolation_type = "SMOOTHERSTEP"


eyes.set_sclera = set_sclera
_key = scene.eye_key


def eye_key(e, angle):
    if "subdiv" in MODES and not e.modifiers.get("P18Z90Subdiv"):
        m = e.modifiers.new("P18Z90Subdiv", "SUBSURF")
        m.levels = m.render_levels = 2
    return _key(e, angle) + f"; P18Z90 {sorted(MODES)} LIT {[s[0] for s in scene.LIT]}"


scene.eye_key = eye_key
sys.argv[0] = str(STATION / "blender" / "render_skin.py")
from blender import render_skin  # noqa: E402

render_skin.main(sys.argv[sys.argv.index("--") + 1:])
