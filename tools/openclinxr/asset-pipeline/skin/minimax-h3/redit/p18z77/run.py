"""Item 18z77: p18z61/eye_cam.py beauty at 3000 px on redit/p18z77/glb/<actor>-<tag>.glb.
  python3 redit/p18z77/run.py <actor> <tag> [<tag> ...]   (from the station dir) -> r/<actor>-<tag>.png
Eye centres for ab.py come from redit/p18z75/r/<actor>-measure.json (same shipped geometry)."""
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402

actor, tags = sys.argv[1], sys.argv[2:]
out = HERE / "r"
out.mkdir(exist_ok=True)
for t in tags:
    f = out / f"{actor}-{t}.png"
    if f.exists():
        continue
    t0 = time.time()
    run(["--glb", str(HERE / f"glb/{actor}-{t}.glb"), "--out", str(f), "--mode", "beauty", "--res", "3000"],
        out / f"{actor}-{t}.log", script=HERE.parent / "p18z61/eye_cam.py")
    print(f, f"{time.time() - t0:.0f} s")
