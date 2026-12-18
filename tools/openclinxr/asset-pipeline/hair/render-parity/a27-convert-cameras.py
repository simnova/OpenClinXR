#!/usr/bin/env python3
"""A27: clinic frozen cameras (position/quaternion/fov/aspect/centre/Y) -> r21-format
cameras json (position/target/up/vfovDeg/resolution) in canonical clinic world.
Parameterised (A26 version hard-coded r26 paths). Usage:
  a27-convert-cameras.py SRC.json DST.json W H [VIEW1,VIEW2,...]
"""
import json, pathlib, sys

src, dst, w, h = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
keep = sys.argv[5].split(",") if len(sys.argv) > 5 else None
d = json.loads(pathlib.Path(src).read_text())
cams = {}
for name, v in d.items():
    if keep and name not in keep:
        continue
    cams[name] = {
        "position": v["position"], "target": v["centre"], "up": v["Y"],
        "vfovDeg": v["fov"], "resolution": [w, h], "near": 0.02, "far": 100.0,
        "yawDeg": v.get("yawDeg"), "derivedFrom": f"clinic frozen {name} ({src})",
    }
out = {"cameras": cams, "convention": "clinic world, canonical points from browser groomMatrixWorld (A27 freeze)"}
pathlib.Path(dst).write_text(json.dumps(out, indent=1) + "\n")
print("wrote", dst, list(cams.keys()))
