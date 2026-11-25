"""Item 18z77: scratch GLBs with the eye material roughnessFactor patched in the JSON chunk.
  python3 redit/p18z77/patch.py <actor> <rough> [<rough> ...]   (from the station dir)
Writes redit/p18z77/glb/<actor>-before.glb (shipped copy) and <actor>-r<rough*100:03d>.glb."""
import json
import shutil
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[6]
actor, roughs = sys.argv[1], [float(v) for v in sys.argv[2:]]
out = HERE / "glb"
out.mkdir(exist_ok=True)
src = ROOT / f"apps/ui-xr/public/generated-humanoids/{actor}.glb"
shutil.copyfile(src, out / f"{actor}-before.glb")
b = src.read_bytes()
n = struct.unpack_from("<I", b, 12)[0]
rest = b[20 + n:]
for r in roughs:
    g = json.loads(b[20:20 + n])
    hit = [m for m in g["materials"] if "makeclothes_library_eyes" in m.get("name", "")]
    assert len(hit) == 1, [m.get("name") for m in hit]
    hit[0]["pbrMetallicRoughness"]["roughnessFactor"] = r
    js = json.dumps(g, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    body = struct.pack("<II", len(js), 0x4E4F534A) + js + rest
    f = out / f"{actor}-r{round(r * 100):03d}.glb"
    f.write_bytes(struct.pack("<III", 0x46546C67, 2, 12 + len(body)) + body)
    print(f, hit[0]["name"], r)
