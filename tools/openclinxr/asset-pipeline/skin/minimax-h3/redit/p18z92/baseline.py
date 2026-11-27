"""Item 18z92 (p18z87/baseline.py for the partner): run the given test files against HEAD's versions of this item's
changed files, then restore them from redit/p18z92/mine/ in a finally block.
  python3 redit/p18z92/baseline.py <test files...> -> redit/p18z92/baseline.log"""
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
CHANGED = [
    "apps/ui-xr/public/generated-humanoids/mpfb-family-partner-adult.glb",
    "apps/ui-xr/public/generated-humanoids/mpfb-family-partner-adult.provenance.json",
    "docs/openclinxr/humanoid-postopt-ladder-2026-09-10.json",
    "packages/openclinxr/asset-registry/src/case-frozen-scene-plans.ts",
    "packages/openclinxr/stations/humanoid-bake-evidence/src/humanoid-bake/the-physician-teeth-seat-in-its-mouth.measure.json",
    "tools/openclinxr/asset-pipeline/trellis/repin-decimation-rows.py",
    "tools/openclinxr/evidence/skin-footprint-inpaint/the-nurse-hide-footprint-is-filled-from-its-own-skin.test.ts",
    "tools/openclinxr/evidence/supine-control-freeze/supine-control-freeze.record.json",
]
mine = HERE / "mine"
for rel in CHANGED:
    dst = mine / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / rel, dst)
try:
    for rel in CHANGED:
        (ROOT / rel).write_bytes(subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{rel}"], capture_output=True,
                                                check=True).stdout)
    r = subprocess.run([sys.executable, str(HERE / "tests.py"), *sys.argv[1:]], capture_output=True, text=True)
    print(r.stdout[-12000:])
    shutil.copyfile(HERE / "tests.log", HERE / "baseline.log")
finally:
    for rel in CHANGED:
        shutil.copyfile(mine / rel, ROOT / rel)
    print("restored", len(CHANGED))
