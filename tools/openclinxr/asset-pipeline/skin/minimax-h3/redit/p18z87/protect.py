"""Item 18z87: Kevin teethSwapB1.protectedAccessorHashes against a GLB, hashed by swap_teeth._accessor_hash (the
hash the rows were written with). Prints rows that differ, grouped; with --write, rewrites the differing rows' sha256
in the sidecar (text splice, one sha per row, formatting kept) after checking each row's slot still resolves to its
accessor index.
  python3 redit/p18z87/protect.py <glb> [--write]   (from the station dir)"""
import importlib.util
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
SC = ROOT / "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json"
spec = importlib.util.spec_from_file_location(
    "swap_teeth", ROOT / "tools/openclinxr/asset-pipeline/makeclothes/teeth-swap/swap_teeth.py")
st = importlib.util.module_from_spec(spec)
spec.loader.exec_module(st)
doc, binary, _ = st.GLB.parse_glb(Path(sys.argv[1]))


def resolve(mesh, slot):
    m = re.match(r"primitive\[(\d+)\]\.(indices|attributes\.(\w+)|targets\[(\d+)\]\.(\w+))$", slot)
    p = doc["meshes"][mesh]["primitives"][int(m.group(1))]
    if m.group(2) == "indices":
        return p["indices"]
    if m.group(3):
        return p["attributes"][m.group(3)]
    return p["targets"][int(m.group(4))][m.group(5)]


text = SC.read_text()
rows = json.loads(text)["teethSwapB1"]["protectedAccessorHashes"]
off, moved = Counter(), 0
for r in rows:
    h = st._accessor_hash(doc, binary, r["accessorIndex"])
    if resolve(r["meshIndex"], r["slot"]) != r["accessorIndex"]:
        moved += 1
        assert h == r["sha256"], r  # rows whose slot S9 re-pointed: the old accessor stays in the file
        print("slot moved", r["meshIndex"], r["slot"], r["accessorIndex"], "->", resolve(r["meshIndex"], r["slot"]),
              "hash at index", "holds" if h == r["sha256"] else "differs")
        continue
    if h != r["sha256"]:
        off[(r["meshIndex"], r["slot"].split(".")[0])] += 1
        if "--write" in sys.argv:
            pat = re.compile(rf'("slot": {re.escape(json.dumps(r["slot"]))},\s*"accessorIndex": {r["accessorIndex"]},'
                             rf'\s*"sha256": "){r["sha256"]}"')
            text, n = pat.subn(lambda m: m.group(1) + h + '"', text)
            assert n == 1, (n, r)
print(len(rows), "rows; slot moved", moved, "; hash differs", sum(off.values()), dict(off))
if "--write" in sys.argv and off:
    SC.write_text(text)
    print("wrote", SC)
