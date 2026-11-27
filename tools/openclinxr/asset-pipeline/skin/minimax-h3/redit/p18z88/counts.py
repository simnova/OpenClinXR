"""Item 18z88: partner body primitive 0 vertex/triangle counts and total triangles per revision.
  python3 redit/p18z88/counts.py <rev>...   (from the station dir)"""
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
    tot = sum(acc[p["indices"]]["count"] // 3 for m in js["meshes"] for p in m["primitives"] if "indices" in p)
    body = next(m for m in js["meshes"] if m["name"].endswith("_body"))
    p0 = body["primitives"][0]
    print(rev, len(raw), "body", body["name"], "prims", len(body["primitives"]), "p0 verts",
          acc[p0["attributes"]["POSITION"]]["count"], "p0 tris", acc[p0["indices"]]["count"] // 3, "total tris", tot)
