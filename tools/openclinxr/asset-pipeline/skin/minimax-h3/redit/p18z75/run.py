"""Item 18z75: p18z61/eye_cam.py at 3000 px on redit/p18z75/glb/<actor>{-before,-<tag>}.glb.
  python3 redit/p18z75/run.py <actor> measure            -> r/<actor>-measure.json + r/<actor>-show.json (show.py)
  python3 redit/p18z75/run.py <actor> beauty <tag>       -> r/<actor>-before.png, r/<actor>-<tag>.png
The measure code image is UV distance only, so it does not depend on the iris texture; it runs on the shipped copy."""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402

actor, mode = sys.argv[1:3]
out = HERE / "r"
out.mkdir(exist_ok=True)
cam = HERE.parent / "p18z61/eye_cam.py"
if mode == "measure":
    log = out / f"{actor}-measure.log"
    exr = out / f"{actor}.exr"
    run(["--glb", str(HERE / f"glb/{actor}-before.glb"), "--out", str(exr), "--mode", "measure", "--res", "3000"],
        log, script=cam)
    line = next(x for x in log.read_text().splitlines() if x.startswith("EYE_MEASURE "))
    (out / f"{actor}-measure.json").write_text(line[len("EYE_MEASURE "):] + "\n")
    print(line)
    slog = out / f"{actor}-show.log"
    run(["--exr", str(exr)], slog, script=HERE / "show.py")
    line = next(x for x in slog.read_text().splitlines() if x.startswith("EYE_SHOW "))
    (out / f"{actor}-show.json").write_text(line[len("EYE_SHOW "):] + "\n")
    print(json.dumps([{k: e[k] for k in ("down30_px", "vertical_gap_px")} for e in json.loads(line[9:])["eyes"]]))
else:
    tag = sys.argv[3]
    for t, suf in (("before", "-before"), (tag, f"-{tag}")):
        f = out / f"{actor}-{t}.png"
        if not f.exists():
            run(["--glb", str(HERE / f"glb/{actor}{suf}.glb"), "--out", str(f), "--mode", "beauty", "--res", "3000"],
                out / f"{actor}-{t}.log", script=cam)
        print(f)
