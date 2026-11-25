"""Item 18z82: the five live-cast GLBs that never passed the Vitruvian swap (18z78 scan). Per actor: HEAD's GLB to
glb/<actor>-before.glb, a copy swapped with apply_vitruvian_eye_texture.py --colour <pack id of its MPFB eye image>
to glb/<actor>-after.glb (the chain replay ship.py asserts against), eye_cam measure on before (eye centres), beauty
3000 px on both, then 1:1 eye crops before | after -> ab-<actor>.png.
  python3 redit/p18z82/run.py [actor ...]   (from the station dir)"""
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402
from lib.paths import repo_root  # noqa: E402

ROOT = repo_root()
TOOL = ROOT / "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py"
CAM = HERE.parent / "p18z61/eye_cam.py"
# pack id = the MPFB eye image each GLB carries (scan.py): blue_eye, brown_eye, green_eye
LIVE = {"mpfb-clinical-nurse-adult": "blue", "mpfb-gown-adult-patient": "brown",
        "mpfb-gown-ed-robert-hayes": "brown", "mpfb-peds-patient-child": "green",
        "mpfb-street-adult-male": "brown"}
G, R = HERE / "glb", HERE / "r"
G.mkdir(exist_ok=True)
R.mkdir(exist_ok=True)
for actor in sys.argv[1:] or LIVE:
    before, after = G / f"{actor}-before.glb", G / f"{actor}-after.glb"
    if not after.exists():
        head = subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:apps/ui-xr/public/generated-humanoids/{actor}.glb"],
                              capture_output=True, check=True).stdout
        before.write_bytes(head)
        shutil.copy2(before, after)
        subprocess.run([sys.executable, str(TOOL), "--glb", str(after), "--colour", LIVE[actor]],
                       cwd=ROOT, check=True, capture_output=True)
    meas = R / f"{actor}-measure.json"
    if not meas.exists():
        log = R / f"{actor}-measure.log"
        run(["--glb", str(before), "--out", str(R / f"{actor}-measure.exr"), "--mode", "measure", "--res", "3000"],
            log, script=CAM)
        meas.write_text(re.search(r"EYE_MEASURE (\{.*\})", log.read_text()).group(1))
    for tag, glb in (("before", before), ("after", after)):
        f = R / f"{actor}-{tag}.png"
        if not f.exists():
            t0 = time.time()
            run(["--glb", str(glb), "--out", str(f), "--mode", "beauty", "--res", "3000"], R / f"{actor}-{tag}.log",
                script=CAM)
            print(f, f"{time.time() - t0:.0f} s")
    ims = [np.asarray(Image.open(R / f"{actor}-{t}.png").convert("RGB")) for t in ("before", "after")]
    rows = []
    for e in json.loads(meas.read_text())["eyes"]:
        cx, cy = e["centre_px"]
        y0, x0 = max(cy - 160, 0), max(cx - 360, 0)
        rows.append(np.hstack([ims[0][y0:y0 + 320, x0:x0 + 720], np.full((320, 6, 3), 255, np.uint8),
                               ims[1][y0:y0 + 320, x0:x0 + 720]]))
    Image.fromarray(np.vstack([rows[0], np.full((6, rows[0].shape[1], 3), 255, np.uint8), rows[1]])).save(
        HERE / f"ab-{actor}.png")
    print(actor, "ab written")
