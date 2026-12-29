"""Item 18z97: retry the 18z82 Vitruvian swap on an actor whose top byteLineage level is apply_hair_material_maps.py,
as a second stacked post-export level. p18z82/ship.py for one actor (in-place swap, sidecar splice, bytes must equal
p18z82/glb/<actor>-after.glb), then p18z82/lineage_level.py (the swap becomes the newest level, old lineage under
recordedBefore), then the GLB/sidecar sha (full, 12) and byte-count pins move across tracked consumers.
  python3 redit/p18z97/ship.py <actor> <colour>   (from the station dir)"""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
Z82 = HERE.parent / "p18z82"
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
TOOL = "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py"
GH = "apps/ui-xr/public/generated-humanoids"
KEY = "vitruvianEyeSwapR120M"
NOTE = ("item 18z97: first Vitruvian swap on a live-cast GLB the 18z61-18z79 ships skipped (18z78 scan; refused as a "
        "stacked level in 18z82); colour = the pack id of its MPFB eye image; -r120m iris and eye roughness 0.1 as "
        "the four cast GLBs.")
A, COLOUR = sys.argv[1:3]
rel, srel = f"{GH}/{A}.glb", f"{GH}/{A}.provenance.json"
GLB, SC = ROOT / rel, ROOT / srel


def sha(b):
    return hashlib.sha256(b).hexdigest()


def head(r):
    return subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{r}"], capture_output=True, check=True).stdout


old, old_sc = head(rel), head(srel)
assert GLB.read_bytes() == old == (Z82 / f"glb/{A}-before.glb").read_bytes(), "live GLB is not the 18z82 pre-image"
assert SC.read_bytes() == old_sc, "sidecar differs from HEAD"
r = subprocess.run([sys.executable, TOOL, "--glb", rel, "--colour", COLOUR, "--block-key", KEY, "--sidecar-note", NOTE],
                   cwd=ROOT, capture_output=True, text=True, check=True)
print(r.stdout.strip().splitlines()[-2])
new = GLB.read_bytes()
assert new == (Z82 / f"glb/{A}-after.glb").read_bytes(), "in-place swap != 18z82 run.py swap"

# keep HEAD's formatting: output lines + the new block appended last (p18z82/ship.py splice)
want = json.loads(SC.read_text())
text = old_sc.decode()
ind = " " * len(re.search(r'\n( +)"', text).group(1))
prev = json.loads(text)
for k in ("outputSha256", "outputBytes"):
    pat = f'\n{ind}"{k}": {json.dumps(prev[k])}'
    assert text.count(pat) == 1, k
    text = text.replace(pat, f'\n{ind}"{k}": {json.dumps(want[k])}')
end = text.rstrip().rfind("}")
block = json.dumps({KEY: want[KEY]}, indent=len(ind), ensure_ascii=False)[1:-2].rstrip()
text = text[:end].rstrip() + "," + block + "\n" + text[end:]
assert json.loads(text) == want
SC.write_text(text)
subprocess.run([sys.executable, str(Z82 / "lineage_level.py"), A, COLOUR], cwd=ROOT, check=True)
new_sc = SC.read_bytes()
lv = json.loads(new_sc)["byteLineage"]
lv["correctedBy"] = f"{TOOL} (item 18z97)"
lv["why"] = lv["why"].replace("item 18z82", "item 18z97")
t = new_sc.decode().replace(f"{TOOL} (item 18z82)", f"{TOOL} (item 18z97)", 1).replace(
    '"why": "item 18z82:', '"why": "item 18z97:', 1)
assert json.loads(t)["byteLineage"] == lv
SC.write_text(t)
new_sc = SC.read_bytes()

subs = {sha(old): sha(new), sha(old)[:12]: sha(new)[:12], str(len(old)): str(len(new)),
        sha(old_sc): sha(new_sc), sha(old_sc)[:12]: sha(new_sc)[:12]}
print(A, "GLB", sha(old)[:12], len(old), "->", sha(new)[:12], len(new))
pat = re.compile(r"(?<![0-9a-f.])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f.])")
grep = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-I", "-E", "|".join(k for k in subs if len(k) >= 12)],
                      capture_output=True, text=True).stdout.split()
for f in sorted(set(grep)):
    if f in (srel,) or f.endswith("round-evidence.md") or "/redit/p18z" in f or ".openclinxr/handoffs/" in f:
        print("skip", f)
        continue
    p = ROOT / f
    s = p.read_text()
    n_s, n = pat.subn(lambda m: subs[m.group(1)], s)
    print(n, f)
    if n_s != s:
        p.write_text(n_s)
