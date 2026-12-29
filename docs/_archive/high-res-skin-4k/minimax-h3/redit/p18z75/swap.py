"""Item 18z75: scratch GLB = shipped <actor>.glb with the scratch vitruvian-iris-<colour>-<tag>.png as its eye image.
  python3 redit/p18z75/swap.py <actor> <colour> <tag>   (from the station dir; tag e.g. r120m)
Writes redit/p18z75/glb/<actor>-<tag>.glb and <actor>-before.glb (shipped copy, -r126m); the palette lookup is
redirected to the scratch PNG, so iris_palette.py and the shipped sidecar stay untouched."""
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[6]
sys.path.insert(0, str(ROOT / "tools/openclinxr/asset-pipeline/eyes"))
import apply_vitruvian_eye_texture as tool  # noqa: E402

actor, colour, tag = sys.argv[1:4]
out = HERE / "glb"
out.mkdir(exist_ok=True)
src = ROOT / f"apps/ui-xr/public/generated-humanoids/{actor}.glb"
shutil.copyfile(src, out / f"{actor}-before.glb")
shutil.copyfile(src, out / f"{actor}-{tag}.glb")
tex = (HERE / f"vitruvian-iris-{colour}-{tag}.png").relative_to(ROOT)
tool.iris_diffuse_override = lambda c: str(tex)
sys.argv = ["swap", "--glb", str(out / f"{actor}-{tag}.glb"), "--colour", colour]
tool.main()
