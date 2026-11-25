"""Item 18z85: p18z61/eye_cam.py beauty at 3000 px on the face-locked and control rungs.
  python3 redit/p18z85/run.py lock|nolock [...]   (from the station dir) -> r/<name>.png"""
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402

GLB = {"lock": "glb", "nolock": "glb-nolock"}
out = HERE / "r"
out.mkdir(exist_ok=True)
for name in sys.argv[1:]:
    f = out / f"kevin-{name}.png"
    if f.exists():
        continue
    t0 = time.time()
    run(["--glb", str(HERE / GLB[name] / "kevin-435d85314-fp-r0.3.glb"), "--out", str(f), "--mode", "beauty",
         "--res", "3000"], out / f"kevin-{name}.log", script=HERE.parent / "p18z61/eye_cam.py")
    print(f, f"{time.time() - t0:.0f} s")
