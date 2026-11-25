"""Item 18z80: catchlight size. p18z61/eye_cam.py beauty at 3000 px on the shipped GLB (copied to glb/<actor>.glb),
key area light size in metres per tag (0.6 is eye_cam's key; energy held at 12 W, so the catchlight gets brighter
per area as it shrinks).
  python3 redit/p18z80/run.py <actor> <size> [<size> ...]   (from the station dir) -> r/<actor>-k<size>.png"""
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402
from lib.paths import repo_root  # noqa: E402

actor, sizes = sys.argv[1], sys.argv[2:]
# a tag "<size>z<height>" also sets the key height above the eye centre (eye_cam default 0.35 m)
glb = HERE / f"glb/{actor}.glb"
if not glb.exists():
    glb.parent.mkdir(exist_ok=True)
    shutil.copy2(repo_root() / f"apps/ui-xr/public/generated-humanoids/{actor}.glb", glb)
out = HERE / "r"
out.mkdir(exist_ok=True)
for s in sizes:
    f = out / f"{actor}-k{s}.png"
    if f.exists():
        continue
    t0 = time.time()
    size, _, z = s.partition("z")
    run(["--glb", str(glb), "--out", str(f), "--mode", "beauty", "--res", "3000", "--key-size", size]
        + (["--key-z", z] if z else []),
        out / f"{actor}-k{s}.log", script=HERE.parent / "p18z61/eye_cam.py")
    print(f, f"{time.time() - t0:.0f} s")
