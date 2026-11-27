"""Item 18z97: run vitest files against HEAD's copy of every tracked file the item modified (git diff --name-only),
then put the working bytes back (finally). Failing tests print; log redit/p18z97/<log>.
  python3 redit/p18z97/headrun.py <log> <file...>"""
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
ITEM = ["apps/ui-xr/public/generated-humanoids/", "packages/openclinxr/stations/",
        "tools/openclinxr/evidence/skin-footprint-inpaint/"]
changed = [f for f in subprocess.run(["git", "-C", str(ROOT), "diff", "--name-only"], capture_output=True,
                                     text=True).stdout.split() if any(f.startswith(p) for p in ITEM)]
saved = {f: (ROOT / f).read_bytes() for f in changed}
print("HEAD for", changed)
try:
    for f in changed:
        (ROOT / f).write_bytes(subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{f}"], capture_output=True,
                                              check=True).stdout)
    r = subprocess.run(["pnpm", "exec", "vitest", "run", "--exclude", "**/redit/**", "--exclude", "**/node_modules/**",
                        *sys.argv[2:]], cwd=ROOT, capture_output=True, text=True)
finally:
    for f, b in saved.items():
        (ROOT / f).write_bytes(b)
out = r.stdout + r.stderr
(HERE / sys.argv[1]).write_text(out)
for ln in out.splitlines():
    s = re.sub(r"\x1b\[[0-9;]*m", "", ln)
    if re.search(r"^\s*(FAIL|×)|Test Files|Tests  ", s.strip()):
        print(s[:300])
