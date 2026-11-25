"""Item 18z82: take an actor back out of the ship. Robert (mpfb-gown-ed-robert-hayes) and the child
(mpfb-peds-patient-child) have an apply_hair_material_maps.py post-export level on top of their byteLineage; an
eye-swap level above it is a second stacked level, which the teeth T3 peel and the garment peel-depth contracts refuse
("peel at most once", "robert reaches the bake in 2 peels"). Restores HEAD's GLB and sidecar and reverses ship.py's
pin substitutions for that GLB in the modified files.
  python3 redit/p18z82/unship_robert.py <actor>"""
import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
GH = "apps/ui-xr/public/generated-humanoids"
A = sys.argv[1]
new_b = (ROOT / f"{GH}/{A}.glb").read_bytes()
for ext in ("glb", "provenance.json"):
    rel = f"{GH}/{A}.{ext}"
    (ROOT / rel).write_bytes(subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{rel}"], capture_output=True,
                                            check=True).stdout)
old_b = (ROOT / f"{GH}/{A}.glb").read_bytes()
new, old = hashlib.sha256(new_b).hexdigest(), hashlib.sha256(old_b).hexdigest()
if new == old:
    sys.exit(f"{A}: already at HEAD")
subs = {new: old, new[:12]: old[:12], str(len(new_b)): str(len(old_b))}
pat = re.compile(r"(?<![0-9a-f.])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f.])")
files = subprocess.run(["git", "-C", str(ROOT), "diff", "--name-only"], capture_output=True, text=True).stdout.split()
for rel in files:
    p = ROOT / rel
    if not p.is_file() or rel.endswith((".glb", ".png")):
        continue
    text = p.read_text()
    out, n = pat.subn(lambda m: subs[m.group(1)], text)
    if n:
        print(n, rel)
        p.write_text(out)
