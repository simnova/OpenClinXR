"""Item 18z93: p18z61/eye_cam.py beauty at 3000 px on the eye-bounded build, then 1:1 corner crops:
shipped / whole-head lock (p18z91) / eye-bounded r22, top to bottom.
  python3 redit/p18z93/eyecam.py -> redit/p18z93/r/partner-r22.png, r/abc-<box>.png"""
import sys
import time
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from lib.blender_run import run  # noqa: E402

R91 = HERE.parent / "p18z91" / "r"
out = HERE / "r"
out.mkdir(exist_ok=True)
f = out / "partner-r22.png"
if not f.exists():
    t0 = time.time()
    run(["--glb", str(HERE / "work/partner-facelock.glb"), "--out", str(f), "--mode", "beauty", "--res", "3000"],
        out / "partner-r22.log", script=HERE.parent / "p18z61/eye_cam.py")
    print(f, f"{time.time() - t0:.0f} s")
BOXES = {"inner-r": (900, 480, 1400, 780), "inner-l": (1640, 480, 2140, 780),
         "outer-r": (480, 480, 980, 780), "outer-l": (2040, 480, 2540, 780)}
imgs = [Image.open(R91 / "partner-ship.png"), Image.open(R91 / "partner-lock.png"), Image.open(f)]
for name, box in BOXES.items():
    cs = [i.crop(box) for i in imgs]
    sheet = Image.new("RGB", (cs[0].width, cs[0].height * 3 + 8), "white")
    for k, c in enumerate(cs):
        sheet.paste(c, (0, k * (c.height + 4)))
    sheet.save(out / f"abc-{name}.png")
