"""Item 18z76: print the glTF materials of a shipped GLB whose name mentions eye or cornea, and the extensions used.
  python3 redit/p18z76/mat.py <actor>   (from the station dir)"""
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
glb = ROOT / f"apps/ui-xr/public/generated-humanoids/{sys.argv[1]}.glb"
b = glb.read_bytes()
n = struct.unpack_from("<I", b, 12)[0]
g = json.loads(b[20:20 + n])
print("extensionsUsed", g.get("extensionsUsed"))
for i, m in enumerate(g["materials"]):
    if any(k in m.get("name", "").lower() for k in ("eye", "cornea", "iris", "pupil")):
        print(i, json.dumps(m))
for me in g["meshes"]:
    for p in me["primitives"]:
        mi = p.get("material")
        if mi is not None and any(k in g["materials"][mi].get("name", "").lower() for k in ("eye", "cornea")):
            print("mesh", me.get("name"), "material", mi)
