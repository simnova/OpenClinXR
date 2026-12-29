"""Item 18z87: ray hits at the C2′ pixel (E-front-low-30 @843,184) on HEAD Kevin and the shipped working-tree Kevin,
through a scratch vitest probe beside the collar test (zz-18z87-collar-probe.test.ts, deleted before commit).
  python3 redit/p18z87/collar.py [extra glb...]   (from the station dir)"""
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
head = HERE / "glb/kevin-head.glb"
head.parent.mkdir(exist_ok=True)
head.write_bytes(subprocess.run(["git", "-C", str(ROOT), "show",
                                 "HEAD:apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"],
                                capture_output=True, check=True).stdout)
glbs = [str(head), str(ROOT / "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"), *sys.argv[1:]]
r = subprocess.run(["pnpm", "exec", "vitest", "run",
                    "packages/openclinxr/stations/humanoid-vetting-evidence/src/humanoid-vetting/zz-18z87-collar-probe.test.ts"],
                   cwd=ROOT, capture_output=True, text=True,
                   env={**os.environ, "PROBE_GLBS": ",".join(glbs), "PROBE_OUT": str(HERE / "collar.txt")})
print("\n".join(ln for ln in (r.stdout + r.stderr).splitlines() if "Tests " in ln or "Error" in ln))
print((HERE / "collar.txt").read_text())
