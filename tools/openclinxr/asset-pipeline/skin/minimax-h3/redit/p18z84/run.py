"""Item 18z84: p18z61/eye_cam.py beauty at 3000 px on a probe GLB (glb/<name>.glb, see scan.py --extract).
  python3 redit/p18z84/run.py <name> [<name> ...]   (from the station dir) -> r/<name>.png"""
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402

out = HERE / "r"
out.mkdir(exist_ok=True)
for name in sys.argv[1:]:
    f = out / f"{name}.png"
    if f.exists():
        continue
    t0 = time.time()
    run(["--glb", str(HERE / f"glb/{name}.glb"), "--out", str(f), "--mode", "beauty", "--res", "3000"],
        out / f"{name}.log", script=HERE.parent / "p18z61/eye_cam.py")
    print(f, f"{time.time() - t0:.0f} s")
