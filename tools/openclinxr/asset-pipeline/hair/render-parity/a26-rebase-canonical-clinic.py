#!/usr/bin/env python3
"""Rebase canonical bind-world points into clinic world: S = M_clinic @ inv(M_bind).
M_bind from canonical manifest groomMatrixWorldColumnMajor; M_clinic from clinic
capsules export groomMatrixWorld. Header/radii/bodyOcc preserved.
"""
import json, pathlib, struct
import numpy as np
E = pathlib.Path("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r26")
for slug in ["nurse", "robert"]:
    man = json.loads((E/f"canonical-clinic-{slug}.json").read_text())
    M_bind = np.array(man["groomMatrixWorldColumnMajor"], dtype=np.float64).reshape(4,4,order="F")
    caps = json.loads((E/f"clinic-{slug}-advanced/capsules-clinic.json").read_text())
    M_clinic = np.array(caps["groomMatrixWorld"], dtype=np.float64).reshape(4,4,order="F")
    S = M_clinic @ np.linalg.inv(M_bind)
    buf = bytearray((E/f"canonical-clinic-{slug}.bin").read_bytes())
    rec = np.frombuffer(bytes(buf), dtype="<f4", offset=128).reshape(-1,5).copy()
    pts = rec[:,:3].astype(np.float64)
    hom = np.concatenate([pts, np.ones((len(pts),1))], axis=1)
    out = (S @ hom.T).T[:,:3]
    rec[:,:3] = out.astype(np.float32)
    (E/f"canonical-clinicworld-{slug}.bin").write_bytes(bytes(buf[:128]) + rec.astype("<f4").tobytes())
    print(slug, "S translation", S[:3,3].round(3), "mean", out.mean(axis=0).round(3), "->", E/f"canonical-clinicworld-{slug}.bin")
