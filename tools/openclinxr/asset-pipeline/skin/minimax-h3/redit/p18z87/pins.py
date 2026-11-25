"""Item 18z87 (second half of ship.py): substitute Kevin's GLB sha (full, 12) and byte count ea2661ddfc57 /
20125156 -> the shipped bytes across tracked consumers; historical records and the ladder rows are skipped (the
ladder rows go through repin-decimation-rows.py). --dry prints counts only.
  python3 redit/p18z87/pins.py [--dry]   (from the station dir)"""
import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
OLD, OLD_BYTES = "ea2661ddfc576d953ab224b2111faae2736b14ddcab5dee6de441f825bb69aba", 20125156
new = (ROOT / "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb").read_bytes()
NEW = hashlib.sha256(new).hexdigest()
subs = {OLD: NEW, OLD[:12]: NEW[:12], str(OLD_BYTES): str(len(new))}
pat = re.compile(r"(?<![0-9a-f.])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f.])")
grep = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-I", "-E", f"{OLD[:12]}|{OLD_BYTES}"],
                      capture_output=True, text=True).stdout.split()
for rel in sorted(set(grep)):
    if rel.endswith(".provenance.json") or rel.endswith("round-evidence.md") or "/redit/p18z" in rel \
            or ".openclinxr/handoffs/" in rel or rel.endswith("manifests/mpfb-peds-nurse-kevin.json") \
            or rel.endswith("repin-decimation-rows.py") or rel.startswith("docs/openclinxr/humanoid-postopt-ladder"):
        print("skip", rel)
        continue
    p = ROOT / rel
    t = p.read_text()
    n_t, n = pat.subn(lambda m: subs[m.group(1)], t)
    print(n, rel)
    if n_t != t and "--dry" not in sys.argv:
        p.write_text(n_t)
