"""Item 18z91: the partner's body primitives per revision (material, verts, tris, attributes, targets).
  python3 redit/p18z91/prims.py <rev>...   (from the station dir)"""
import json
import struct
import subprocess
import sys

GLB = "apps/ui-xr/public/generated-humanoids/mpfb-family-partner-adult.glb"
for rev in sys.argv[1:]:
    raw = subprocess.run(["git", "show", f"{rev}:{GLB}"], capture_output=True, check=True).stdout
    jl = struct.unpack("<I", raw[12:16])[0]
    js = json.loads(raw[20:20 + jl])
    acc = js["accessors"]
    body = next(m for m in js["meshes"] if m["name"].endswith("_body"))
    print(rev, body["name"], "extras", json.dumps(body.get("extras", {}))[:200])
    for i, p in enumerate(body["primitives"]):
        mat = js["materials"][p["material"]] if "material" in p else {}
        print(f"  {i} {mat.get('name', '-'):40s} verts {acc[p['attributes']['POSITION']]['count']:6d} "
              f"tris {acc[p['indices']]['count'] // 3:6d} attrs {','.join(p['attributes'])} "
              f"targets {len(p.get('targets', []))} ext {json.dumps(p.get('extras', {}))[:80]}")
