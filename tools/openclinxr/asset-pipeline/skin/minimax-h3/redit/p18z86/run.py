"""Item 18z86: p18z61/eye_cam.py beauty at 3000 px on the face-locked Kevin build and the shipped HEAD Kevin.
  python3 redit/p18z86/run.py lock|ship [...]   (from the station dir) -> r/kevin-<name>.png"""
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402

ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
GLB = {"lock": HERE / "work/kevin-facelock.glb", "lock2": HERE / "work2/kevin-facelock.glb",
       "ship": ROOT / "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"}
out = HERE / "r"
out.mkdir(exist_ok=True)
for name in sys.argv[1:]:
    f = out / f"kevin-{name}.png"
    if f.exists():
        continue
    t0 = time.time()
    run(["--glb", str(GLB[name]), "--out", str(f), "--mode", "beauty", "--res", "3000"], out / f"kevin-{name}.log",
        script=HERE.parent / "p18z61/eye_cam.py")
    print(f, f"{time.time() - t0:.0f} s")
