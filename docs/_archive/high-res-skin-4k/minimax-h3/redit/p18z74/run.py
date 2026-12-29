"""Item 18z74: p18z61/eye_cam.py at 3000 px on redit/p18z74/glb/<actor>{-before,}.glb.
  python3 redit/p18z74/run.py <actor> [measure|beauty]   (from the station dir)
measure -> r/<actor>-measure.json (eye centres); beauty -> r/<actor>-{before,after}.png."""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402

actor = sys.argv[1]
mode = sys.argv[2] if len(sys.argv) > 2 else "beauty"
out = HERE / "r"
out.mkdir(exist_ok=True)
cam = HERE.parent / "p18z61/eye_cam.py"
if mode == "measure":
    log = out / f"{actor}-measure.log"
    run(["--glb", str(HERE / f"glb/{actor}.glb"), "--out", str(out / f"{actor}.exr"), "--mode", "measure",
         "--res", "3000"], log, script=cam)
    line = next(x for x in log.read_text().splitlines() if x.startswith("EYE_MEASURE "))
    (out / f"{actor}-measure.json").write_text(line[len("EYE_MEASURE "):] + "\n")
    print(line)
else:
    for tag, suf in (("before", "-before"), ("after", "")):
        f = out / f"{actor}-{tag}.png"
        run(["--glb", str(HERE / f"glb/{actor}{suf}.glb"), "--out", str(f), "--mode", "beauty", "--res", "3000"],
            out / f"{actor}-{tag}.log", script=cam)
        print(f)
