#!/usr/bin/env python3
"""compare-dynamic.py — stdlib-only two-phase motion A/B comparison (realism-lighting/).

Reuses the pinned visual-lab comparator for PNG decode + pixel metrics (read-only
import, no fork): full-frame metrics plus DYNAMIC fractional ROIs registered to
the fixed 1792x1792 eye geometry and LABELED APPROXIMATE.

ROI derivation (current review-local/floor-live.json, recorded per run via
viewsSha256; NOT world anchors): camera at y=1.53 looking down ~22.7 deg from
z=2.15; the main actor projects to roughly left-eye pixels x~917+/-170,
y~348..1224 (fractions of 1792: actor column ~[0.21,0.30] full-canvas, mirrored
~[0.70,0.79] in the right eye; feet line ~0.68). Floor ROIs stay below the feet
line and/or outside the actor columns so the actor silhouette is excluded; body
ROIs cover the torso as a report-only geometry witness (a hand shadow may fall
on the clothing, so body ROIs are never a gate).

No thresholds, no pass/fail invention: exit 0 always with a JSON report plus a
one-line verdict of BIT_EXACT (0 differing pixels) or MEASURED_DELTA. The
run-dynamic-proof.sh gate applies the ROI rule (motion A/B floor delta vs the
motion A/A floor and the initial-phase convergence control).

Usage:
  python3 compare-dynamic.py --a A.motion.png --b B.motion.png --out report.json [--self-test]
"""
import argparse
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VISUAL_LAB = HERE.parent / "visual-lab"

# Approximate fractional ROIs on the FULL canvas (x0,y0,x1,y1 as fractions).
# Canvas is normal SBS: left eye x in [0,0.5), right eye x in [0.5,1).
DYNAMIC_ROIS = {
    # near-camera floor band below every actor projection (silhouette excluded by depth)
    "floor-strip": (0.02, 0.80, 0.98, 0.98),
    # left-eye floor west/east of the actor column (key light sits at -x: east side carries cast shadows)
    "floor-west-L": (0.02, 0.66, 0.18, 0.97),
    "floor-east-L": (0.33, 0.66, 0.48, 0.97),
    # right-eye mirrors
    "floor-west-R": (0.52, 0.66, 0.68, 0.97),
    "floor-east-R": (0.82, 0.66, 0.98, 0.97),
    # torso witnesses (report-only: clothing may carry a lagging hand shadow)
    "body-center-L": (0.20, 0.25, 0.31, 0.60),
    "body-center-R": (0.70, 0.25, 0.81, 0.60),
}

FLOOR_ROIS = ("floor-strip", "floor-west-L", "floor-east-L", "floor-west-R", "floor-east-R")
BODY_ROIS = ("body-center-L", "body-center-R")


def _load_pinned():
    path = VISUAL_LAB / "compare-shots.py"
    spec = importlib.util.spec_from_file_location("ward_compare_shots_pinned", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load pinned comparator: {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def compare(a_path, b_path):
    cs = _load_pinned()
    wa, ha, cha, pa = cs.decode_png(a_path)
    wb, hb, chb, pb = cs.decode_png(b_path)
    if (wa, ha, cha) != (wb, hb, chb):
        raise ValueError(f"geometry mismatch: {wa}x{ha}x{cha} vs {wb}x{hb}x{chb}")
    rep = {
        "scope": "ward-dynamic-shadow-compare",
        "a": a_path,
        "b": b_path,
        "geometry": {"width": wa, "height": hb, "channels": cha},
        "sha256": {"a": hashlib.sha256(pa).hexdigest(), "b": hashlib.sha256(pb).hexdigest()},
        "full": cs.full_metrics(pa, pb, wa, ha, cha),
        "roi": {name: cs.roi_metrics(pa, pb, wa, ha, cha, r) for name, r in DYNAMIC_ROIS.items()},
        "roiNote": "APPROXIMATE fractional rects on fixed 1792 SBS geometry derived from the stamped views file, not world anchors",
        "floorRois": list(FLOOR_ROIS),
        "bodyRois": list(BODY_ROIS),
    }
    rep["verdict"] = "BIT_EXACT" if rep["full"]["pixelsDiffer"] == 0 else "MEASURED_DELTA"
    return rep


def self_test():
    import os
    import tempfile
    cs = _load_pinned()
    # A/A must be bit-exact.
    w, h = 64, 48
    n = w * h
    wall = bytes([164, 163, 161, 255]) * n
    d = tempfile.mkdtemp(prefix="dynamic-compare-selftest-")
    pa, pr = os.path.join(d, "a.png"), os.path.join(d, "repeat.png")
    open(pa, "wb").write(cs.encode_png_rgba(w, h, wall))
    open(pr, "wb").write(cs.encode_png_rgba(w, h, wall))
    rep_aa = compare(pa, pr)
    assert rep_aa["verdict"] == "BIT_EXACT", rep_aa["verdict"]
    # Motion-like pair: identical "body" top band, shifted "shadow" floor band.
    px_a = bytearray(wall)
    px_b = bytearray(wall)
    for y in range(int(h * 0.85), h):
        for x in range(w):
            o = (y * w + x) * 4
            shade = 130 if x < w // 2 else 164  # shadow slab on the west half
            px_b[o:o + 3] = bytes([shade, shade, shade])
    pb = os.path.join(d, "b.png")
    open(pb, "wb").write(cs.encode_png_rgba(w, h, bytes(px_b)))
    rep = compare(pa, pb)
    assert rep["verdict"] == "MEASURED_DELTA", rep["verdict"]
    floor_hit = max(rep["roi"][k]["fracDiffer"] for k in FLOOR_ROIS)
    body_hit = max(rep["roi"][k]["fracDiffer"] for k in BODY_ROIS)
    assert floor_hit > 0, rep["roi"]
    assert body_hit == 0, rep["roi"]  # top-band body ROIs untouched by the floor edit
    assert floor_hit > body_hit, (floor_hit, body_hit)
    print(json.dumps({"selfTest": "ok", "floorMaxFrac": floor_hit, "bodyMaxFrac": body_hit, "dir": d}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--a", default=None)
    ap.add_argument("--b", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--self-test", action="store_true")
    ns = ap.parse_args()
    if ns.self_test:
        self_test()
        return 0
    if not ns.a or not ns.b or not ns.out:
        ap.error("--a --b --out required (or --self-test)")
    rep = compare(ns.a, ns.b)
    open(ns.out, "w").write(json.dumps(rep, indent=1) + "\n")
    f = rep["full"]
    fl = max(rep["roi"][k]["fracDiffer"] for k in FLOOR_ROIS)
    print(f'verdict={rep["verdict"]} pixelsDiffer={f["pixelsDiffer"]}/{f["pixelsTotal"]} '
          f'Rmax={f["perChannel"]["R"]["maxAbs"]} floorMaxFrac={fl:.6f}')
    return 0


if __name__ == "__main__":
    sys.exit(main())
