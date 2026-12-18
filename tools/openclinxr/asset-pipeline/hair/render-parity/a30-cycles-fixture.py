#!/usr/bin/env python3
"""A30 S2 fixture: sparse vs dense straight-fibre canonicals (CXRC v1).

Validates the first-event transport control before any region attribution:
- sparse fibres are widely separated, so secondary fibre-to-fibre scattering
  is negligible and full vs first-event must agree (within seed noise);
- dense fibres are closely packed, so secondary scattering is present and
  full must exceed first-event.
If first-event broke direct lighting or shadow occlusion, the sparse case
would disagree strongly; if it failed to suppress secondary hits, the dense
case would not separate.

Usage: a30-cycles-fixture.py OUT_DIR
Writes sparse.bin, dense.bin, cameras.json (512x512 fixture camera).
"""
import json, struct, sys
from pathlib import Path
import numpy as np

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/a30-fixture")
OUT.mkdir(parents=True, exist_ok=True)
NPTS = 10
BASE_R = 63.5e-6


def write_canonical(path, xs):
    n = len(xs)
    header = bytearray(128)
    struct.pack_into("<4sIIIII", header, 0, b"CXRC", 1, n, NPTS, NPTS - 1, 0)
    struct.pack_into("<fffff", header, 24, 2 * BASE_R, 0.3, 1.0, 0.0, 0.0)
    rec = np.empty((n, NPTS, 5), dtype="<f4")
    ts = np.linspace(0, 1, NPTS)
    for i, x in enumerate(xs):
        rec[i, :, 0] = x
        rec[i, :, 1] = -0.1 + 0.2 * ts
        rec[i, :, 2] = 0.0
        rec[i, :, 3] = BASE_R * ((1 - ts) + ts * 0.3)
        rec[i, :, 4] = 1.0
    path.write_bytes(bytes(header) + rec.tobytes())
    return {"path": str(path), "childCount": n, "pointsPerChild": NPTS,
            "spacingM": float(xs[1] - xs[0]) if n > 1 else None}


sparse = write_canonical(OUT / "sparse.bin", list(np.arange(-0.11, 0.111, 0.02)))
dense = write_canonical(OUT / "dense.bin", list(np.arange(-0.024, 0.0241, 0.0008)))


def write_volume(path, spacing, extent=0.024, depth_layers=None):
    """Vertical fibres on a 3D grid (x-z plane layers), y in [-0.06,0.06]."""
    xs = list(np.arange(-extent, extent + 1e-9, spacing))
    zs = depth_layers if depth_layers is not None else list(np.arange(-extent, extent + 1e-9, spacing))
    positions = [(x, z) for z in zs for x in xs]
    n = len(positions)
    header = bytearray(128)
    struct.pack_into("<4sIIIII", header, 0, b"CXRC", 1, n, NPTS, NPTS - 1, 0)
    struct.pack_into("<fffff", header, 24, 2 * BASE_R, 0.3, 1.0, 0.0, 0.0)
    rec = np.empty((n, NPTS, 5), dtype="<f4")
    ts = np.linspace(0, 1, NPTS)
    for i, (x, z) in enumerate(positions):
        rec[i, :, 0] = x
        rec[i, :, 1] = -0.06 + 0.12 * ts
        rec[i, :, 2] = z
        rec[i, :, 3] = BASE_R * ((1 - ts) + ts * 0.3)
        rec[i, :, 4] = 1.0
    path.write_bytes(bytes(header) + rec.tobytes())
    return {"path": str(path), "childCount": n, "pointsPerChild": NPTS, "spacingM": spacing}


vol_dense = write_volume(OUT / "vol-dense.bin", 0.0008, extent=0.012)
vol_sparse = write_volume(OUT / "vol-sparse.bin", 0.008, extent=0.012)
cams = {"cameras": {"fixture": {
    "position": [0.0, 0.0, 0.45], "target": [0.0, 0.0, 0.0], "up": [0, 1, 0],
    "vfovDeg": 35.0, "resolution": [512, 512], "near": 0.02, "far": 100.0}}}
(OUT / "cameras.json").write_text(json.dumps(cams, indent=1) + "\n")
(OUT / "fixture.json").write_text(json.dumps({"sparse": sparse, "dense": dense, "vol-dense": vol_dense, "vol-sparse": vol_sparse}, indent=1) + "\n")
print(json.dumps({"sparse": sparse, "dense": dense, "vol-dense": vol_dense, "vol-sparse": vol_sparse}, indent=1))
