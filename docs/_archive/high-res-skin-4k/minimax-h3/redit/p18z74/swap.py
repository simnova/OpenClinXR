"""Item 18z74: scratch GLB = shipped <actor>.glb with the scratch -r126m <colour> PNG as its eye image.
  python3 redit/p18z74/swap.py <actor> <colour> [png-dir]   (from the station dir)
Writes redit/p18z74/glb/<actor>.glb (after) and <actor>-before.glb (shipped copy); the palette lookup is
redirected to the scratch PNG, so iris_palette.py and the shipped sidecar stay untouched."""
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[6]
sys.path.insert(0, str(ROOT / "tools/openclinxr/asset-pipeline/eyes"))
import apply_vitruvian_eye_texture as tool  # noqa: E402

actor, colour = sys.argv[1:3]
pngdir = Path(sys.argv[3]).resolve() if len(sys.argv) > 3 else HERE
out = HERE / "glb"
out.mkdir(exist_ok=True)
src = ROOT / f"apps/ui-xr/public/generated-humanoids/{actor}.glb"
shutil.copyfile(src, out / f"{actor}-before.glb")
shutil.copyfile(src, out / f"{actor}.glb")
tex = (pngdir / f"vitruvian-iris-{colour}-r126m.png").relative_to(ROOT)
tool.iris_diffuse_override = lambda c: str(tex)
sys.argv = ["swap", "--glb", str(out / f"{actor}.glb"), "--colour", colour]
tool.main()
