#!/usr/bin/env python3
"""A27: extract frozen bone+camera matrices from a clinic bench.json into the
relative-camera file the parity lab consumes (appAdvancedHair.cameraRelative).
Usage: a27-prep-relative.py BENCH.json OUT.json [view,...]
"""
import json, pathlib, sys

bench = json.load(open(sys.argv[1]))
out_path = sys.argv[2]
keep = sys.argv[3].split(",") if len(sys.argv) > 3 else None
out = {}
for row in bench:
    view = row.get("view")
    if not view or (keep and view not in keep):
        continue
    if row.get("kind") != "strand":
        continue
    out[view] = {"boneMatrix": row["bone_matrix"], "camMatrix": row["cam_matrixWorld"]}
pathlib.Path(out_path).write_text(json.dumps(out, indent=1) + "\n")
print("wrote", out_path, list(out.keys()))
