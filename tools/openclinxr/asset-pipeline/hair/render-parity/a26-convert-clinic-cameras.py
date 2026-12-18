#!/usr/bin/env python3
"""Clinic frozen cameras (position/quaternion/fov/aspect/centre/Y) -> r21-format
cameras json (position/target/up/vfovDeg/resolution) in canonical clinic world.
Canonical points are baked in clinic world coords (build_canonical from clinic
guides + groom matrixWorld), so clinic camera poses apply verbatim — no rebase.
"""
import json, pathlib, sys
P = pathlib.Path("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17")
E = P / "r26"
def convert(src, dst, resolution):
    d = json.loads(pathlib.Path(src).read_text())
    cams = {}
    for name, v in d.items():
        cams[name] = {
            "position": v["position"], "target": v["centre"], "up": v["Y"],
            "vfovDeg": v["fov"], "resolution": resolution, "near": 0.02, "far": 100.0,
            "yawDeg": v.get("yawDeg"), "derivedFrom": f"clinic frozen {name}",
        }
    out = {"cameras": cams, "convention": "clinic world, canonical-clinic points (build_canonical from clinic guides)"}
    pathlib.Path(dst).write_text(json.dumps(out, indent=1) + "\n")
    print("wrote", dst, list(cams.keys()))
convert(P/"r20/clinic-camera-nurse.json", E/"cameras-clinic-nurse.json", [1280,1000])
convert(P/"r21/clinic-camera-robert-adj3.json", E/"cameras-clinic-robert.json", [1280,1000])
convert(P/"r20/clinic-camera-nurse.json", E/"cameras-clinic-nurse-5120.json", [5120,4000])
convert(P/"r21/clinic-camera-robert-adj3.json", E/"cameras-clinic-robert-5120.json", [5120,4000])
