"""Item 18z83: canthus facets. p18z61/eye_cam.py beauty at 3000 px on the shipped GLB with body probes.
  python3 redit/p18z83/run.py <actor> <tag> [<tag> ...]   (from the station dir) -> r/<actor>-<tag>.png
tags: base | s<N> (--body-subdiv N) | t<X> (--terminator X) | s<N>t<X>"""
import re
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402
from lib.paths import repo_root  # noqa: E402

actor, tags = sys.argv[1], sys.argv[2:]
glb = HERE / f"glb/{actor}.glb"
if not glb.exists():
    glb.parent.mkdir(exist_ok=True)
    shutil.copy2(repo_root() / f"apps/ui-xr/public/generated-humanoids/{actor}.glb", glb)
out = HERE / "r"
out.mkdir(exist_ok=True)
for tag in tags:
    f = out / f"{actor}-{tag}.png"
    if f.exists():
        continue
    extra = []
    if m := re.search(r"s(\d+)", tag):
        extra += ["--body-subdiv", m.group(1)]
    if m := re.search(r"t([\d.]+)", tag):
        extra += ["--terminator", m.group(1)]
    t0 = time.time()
    run(["--glb", str(glb), "--out", str(f), "--mode", "beauty", "--res", "3000", *extra],
        out / f"{actor}-{tag}.log", script=HERE.parent / "p18z61/eye_cam.py")
    print(f, f"{time.time() - t0:.0f} s")
