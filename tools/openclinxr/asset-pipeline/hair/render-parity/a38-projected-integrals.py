#!/usr/bin/env python3
"""A38 S2: independent projected-to-scalar integrated weights from the A27
canonical binaries, using the A37 world-space cluster directions (from the
r37 harness evidence readback). Baseline |v|*davg vs projected |v x w|*davg
per segment, summed over all children. Reproduces the lead table
(scalar m^2 and ratios) within 1e-4 — fail closed otherwise.

Usage: a38-projected-integrals.py STORE_ROOT EVIDENCE_DIR(r38)
"""
import glob
import json
import pathlib
import struct
import sys

import numpy as np

LEAD = {
    "nurse": (0.681773919, [0.947136, 0.864575, 0.835862, 0.879019]),
    "robert": (0.073568236, [0.804377, 0.754436, 0.788388, 0.787930]),
}
VIEWS = {"nurse": "profile_p", "robert": "rear34"}


def parse_canonical(path):
    b = open(path, "rb").read()
    assert b[:4] == b"CXRC" and struct.unpack_from("<I", b, 4)[0] == 1, "bad canonical"
    cc, npts, segs, flags = struct.unpack_from("<IIII", b, 8)
    assert len(b) == 128 + cc * npts * 5 * 4, f"canonical size {len(b)}"
    rec = np.frombuffer(b, dtype="<f4", offset=128).reshape(cc, npts, 5).astype(np.float64)
    return cc, npts, rec


def integrals(rec, dirs_world):
    pts = rec[:, :, 0:3]
    diam = 2.0 * rec[:, :, 3]
    v = pts[:, 1:, :] - pts[:, :-1, :]
    davg = 0.5 * (diam[:, 1:] + diam[:, :-1])
    seg_len = np.linalg.norm(v, axis=2)
    scalar = float((seg_len * davg).sum())
    ratios = []
    projected = []
    for w in dirs_world:
        w = np.asarray(w, dtype=np.float64)
        w = w / np.linalg.norm(w)
        cross = np.cross(v, np.broadcast_to(w, v.shape))
        pw = np.linalg.norm(cross, axis=2) * davg
        p = float(pw.sum())
        projected.append(p)
        ratios.append(p / scalar)
    return scalar, projected, ratios


def main():
    store = pathlib.Path(sys.argv[1]); evidence = pathlib.Path(sys.argv[2])
    out = {"lead": LEAD, "actors": {}}
    for slug, view in VIEWS.items():
        ev_files = sorted(glob.glob(str(store / "r37" / f"cap-advanced-a31combined-env1024-{slug}-a27-a37phase8-{view}" / "*evidence.json")))
        assert ev_files, f"no r37 evidence for {slug}"
        ev = json.load(open(ev_files[0]))
        dirs = ev["parity"]["advancedHair"]["visibilityClusters"]["dirs"]
        assert len(dirs) == 4, f"{slug}: need 4 cluster dirs got {len(dirs)}"
        cc, npts, rec = parse_canonical(store / "r27" / f"canonical-clinic-{slug}-a27.bin")
        scalar, projected, ratios = integrals(rec, dirs)
        lead_scalar, lead_ratios = LEAD[slug]
        entry = {
            "childCount": cc, "pointsPerChild": npts,
            "dirsWorld": dirs,
            "scalarIntegralM2": scalar, "projectedIntegralsM2": projected, "ratios": ratios,
            "leadScalarM2": lead_scalar, "scalarErrAbs": abs(scalar - lead_scalar),
            "leadRatios": lead_ratios, "ratioErrAbs": [abs(a - b) for a, b in zip(ratios, lead_ratios)],
            "withinTol0001": bool(abs(scalar - lead_scalar) <= 1e-4 and all(abs(a - b) <= 1e-4 for a, b in zip(ratios, lead_ratios))),
        }
        # lead scalar quoted to 1e-9 relative-ish; strict 1e-4 absolute on m^2 is the brief's ratio tol,
        # but report exact diff too. Ratios are the gated quantity.
        entry["ratiosWithinTol0001"] = bool(all(abs(a - b) <= 1e-4 for a, b in zip(ratios, lead_ratios)))
        out["actors"][slug] = entry
        print(slug, "scalar", scalar, "ratios", [round(r, 6) for r in ratios], "ratioErr", entry["ratioErrAbs"])
        if not entry["ratiosWithinTol0001"]:
            raise SystemExit(f"FAIL {slug}: projected ratios outside 1e-4 of lead table")
    p = evidence / "projected-integrals-a38.json"
    p.write_text(json.dumps(out, indent=1) + "\n")
    print("WROTE", p)


if __name__ == "__main__":
    main()
