"""Item 18z61: eye_cam.py on a set of GLBs. Run from the station dir:
  python3 redit/p18z61/run_cam.py <measure|beauty> <tag> <glb-dir> [res] [suffix]
glb-dir holds <actor><suffix>.glb; writes redit/p18z61/<tag>/<actor>.{exr|png} and, for measure, <tag>/measure.json."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from lib.blender_run import run  # noqa: E402

CAST = ["mpfb-peds-nurse-kevin", "mpfb-ob-patient-aisha", "mpfb-family-partner-adult", "mpfb-clinical-physician-adult"]
HERE = Path(__file__).resolve().parent
mode, tag, src = sys.argv[1:4]
res = sys.argv[4] if len(sys.argv) > 4 else "3000"
suffix = sys.argv[5] if len(sys.argv) > 5 else ""  # e.g. -before for <actor>-before.glb
out = HERE / tag
out.mkdir(parents=True, exist_ok=True)
rows = {}
for a in CAST:
    f = out / f"{a}.{'exr' if mode == 'measure' else 'png'}"
    log = out / f"{a}.log"
    run(["--glb", str(Path(src).resolve() / f"{a}{suffix}.glb"), "--out", str(f), "--mode", mode, "--res", res], log,
        script=HERE / "eye_cam.py")
    if mode == "measure":
        line = next(x for x in log.read_text().splitlines() if x.startswith("EYE_MEASURE "))
        rows[a] = json.loads(line[len("EYE_MEASURE "):])["eyes"]
        print(a, json.dumps(rows[a]))
    else:
        print(a, f)
if rows:
    (out / "measure.json").write_text(json.dumps(rows, indent=1) + "\n")
