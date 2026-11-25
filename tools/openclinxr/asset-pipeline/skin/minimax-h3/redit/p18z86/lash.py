"""Item 18z86: repack_lash_follow.py on a grafted GLB in a scratch dir.
  python3 redit/p18z86/lash.py <in.glb> <dir>   (from the station dir)"""
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
src, d = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
d.mkdir(parents=True, exist_ok=True)
shutil.copyfile(src, d / "mpfb-peds-nurse-kevin.glb")
(d / "mpfb-peds-nurse-kevin.provenance.json").write_bytes(subprocess.run(
    ["git", "-C", str(ROOT), "show",
     "8108f27c0:apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json"],
    capture_output=True, check=True).stdout)
sys.exit(subprocess.run(
    ["mise", "exec", "--", "python3", "tools/openclinxr/asset-pipeline/makeclothes/eye-lash/repack_lash_follow.py",
     "--directory", str(d), "--actor", "mpfb-peds-nurse-kevin.glb"],
    cwd=ROOT, env={**__import__("os").environ, "MISE_EXEC_AUTO_INSTALL": "false"}).returncode)
