"""Move pins from the interim swap (interim-shas.json, tool byteLength = declared + delta) to the final GLB/sidecar
shas (byteLength = last bufferView end), in repin.py's files plus the trellis plan and its two ladders."""
import ast
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
GH = "apps/ui-xr/public/generated-humanoids"
# repin.py's FILES list, read without running it (running it re-pins from HEAD)
FILES = next(ast.literal_eval(n.value) for n in ast.parse((Path(__file__).parent / "repin.py").read_text()).body
             if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "FILES")

EXTRA = ["tools/openclinxr/asset-pipeline/trellis/repin-decimation-rows.py",
         "docs/openclinxr/humanoid-postopt-ladder-2026-09-10.json",
         "docs/openclinxr/humanoid-postopt-ladder-face-preserving-2026-09-11.json"]
interim = json.loads((Path(__file__).parent / "interim-shas.json").read_text())
subs = {}
for name, old in interim.items():
    new = hashlib.sha256((ROOT / GH / name).read_bytes()).hexdigest()
    if new != old:
        subs[old], subs[old[:12]] = new, new[:12]
pat = re.compile(r"(?<![0-9a-f])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f])")
for rel in FILES + EXTRA:
    p = ROOT / rel
    text = p.read_text()
    new, n = pat.subn(lambda m: subs[m.group(1)], text)
    print(n, rel)
    if new != text:
        p.write_text(new)
