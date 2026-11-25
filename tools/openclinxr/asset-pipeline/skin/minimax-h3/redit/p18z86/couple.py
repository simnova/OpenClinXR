"""Item 18z86: couple-fitted-teeth-to-lip-viseme.ts on a copy (in place on <out>), then --measure.
  python3 redit/p18z86/couple.py <in.glb|git:ref> <out.glb>   (from the station dir)"""
import os
import subprocess
import sys
from pathlib import Path

from graft import git_bytes

ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
TOOL = "tools/openclinxr/asset-pipeline/makeclothes/couple-fitted-teeth-to-lip-viseme.ts"
src, out = sys.argv[1], Path(sys.argv[2]).resolve()
out.parent.mkdir(parents=True, exist_ok=True)
out.write_bytes(git_bytes(src[4:]) if src.startswith("git:") else Path(src).read_bytes())
env = {**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"}
for args in ([str(out)], [str(out), "--measure", "--out", str(out.with_suffix(".measure.json"))]):
    r = subprocess.run(["pnpm", "exec", "tsx", TOOL, *args], cwd=ROOT, env=env, capture_output=True, text=True)
    print(r.stdout[-1500:], r.stderr[-1500:])
    if r.returncode:
        sys.exit(r.returncode)
