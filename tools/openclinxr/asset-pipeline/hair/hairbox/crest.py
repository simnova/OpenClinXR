#!/usr/bin/env python3
"""M3 crest metric for hw2c: does the front hairline stand up as a spiky crest?

Share of hairline-row guide points in the first 15 mm of arc whose direction is
more than 45 degrees from the local scalp tangent plane.

Hairline-row guides are the rim set from `rim_metric.classify`: roots within
4 mm above the SKUL tint hairline whose nearest root neighbour is within
4.5 mm (dense ring rows, not the sparse field) and whose azimuth is within
+/-100 deg of the front (the forehead/temple defect zone, not the nape).

Stored guides are resampled to P points over their full length (a 60 cm
ponytail keeps ~30 mm per span), so sub-15 mm detail is recovered by linear
interpolation: each rim guide is sampled every 3 mm over 0..15 mm of arc and
each 3 mm subsegment votes once. The scalp normal is the SHEL head shell
normal where the groom baked one (the same surface `rim_metric` grades lift
against) and the SKUL ellipsoid radial normal otherwise. Angle from the
tangent plane = asin(|dir . normal|); a crest point exceeds 45 degrees.

Usage:
  python3 tools/openclinxr/asset-pipeline/hair/hairbox/crest.py <groom.cxrhair|groom_dir>
"""
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import hair_reference_render as hrr  # noqa: E402
import rim_metric as rm  # noqa: E402

WINDOW_MM = 15.0
STEP_MM = 3.0
CREST_DEG = 45.0


def _ell_normals(pts, c, r):
    u = (np.asarray(pts, float) - c) / r
    n = (u / r) / (np.linalg.norm(u / r, axis=1, keepdims=True) + 1e-12)
    return n


def _scalp_normals(cx, pts):
    """SHEL shell normals where baked, else the SKUL ellipsoid normals."""
    k = cx["skull"].get("k")
    if k is None:
        c = np.asarray(cx["skull"]["c"], float)
        r = np.asarray(cx["skull"]["r"], float)
        return _ell_normals(pts, c, r)
    c = np.asarray(cx["skull"]["c"], float)
    r = np.asarray(cx["skull"]["r"], float)
    u = (np.asarray(pts, float) - c) / r
    un = u / (np.linalg.norm(u, axis=1, keepdims=True) + 1e-12)
    n = hrr.shell_normals(np.ascontiguousarray(k), np.ascontiguousarray(un), r)
    return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)


def _resample_window(curve, window_mm=WINDOW_MM, step_mm=STEP_MM):
    """Points every step_mm over 0..window_mm of arc (linear interpolation)."""
    seg = np.linalg.norm(np.diff(np.asarray(curve, float), axis=0), axis=1)
    s = np.r_[0.0, np.cumsum(seg)] * 1000.0
    total = float(s[-1])
    if total < 1e-9:
        return np.asarray(curve[:1], float)
    out = []
    for t in np.arange(0.0, window_mm + 0.5 * step_mm, step_mm):
        t = min(float(t), total)
        j = int(np.searchsorted(s, t, side="right")) - 1
        j = max(0, min(j, len(curve) - 2))
        span = max(s[j + 1] - s[j], 1e-12)
        f = (t - s[j]) / span
        out.append(np.asarray(curve[j]) * (1 - f) + np.asarray(curve[j + 1]) * f)
    return np.array(out)


def crest_of_cx(cx, cls=None):
    """Crest share over the rim (hairline-row) guides of a loaded groom."""
    cls = rim_metric_classify(cx) if cls is None else cls
    rim_idx = np.nonzero(cls["rim"])[0]
    total, crest = 0, 0
    for gi in rim_idx:
        pts = _resample_window(cx["guides"][gi])
        if len(pts) < 2:
            continue
        nrm = _scalp_normals(cx, pts[:-1])
        d = np.diff(pts, axis=0)
        ln = np.linalg.norm(d, axis=1, keepdims=True)
        ok = (ln[:, 0] > 1e-12)
        ang = np.degrees(np.arcsin(np.clip(np.abs((d[ok] / ln[ok] * nrm[ok]).sum(axis=1)), 0.0, 1.0)))
        total += int(ok.sum())
        crest += int((ang > CREST_DEG).sum())
    return {"rim_guides": int(rim_idx.size), "points": int(total),
            "crest_points": int(crest),
            "crest_share": round(float(crest) / max(total, 1), 4)}


def rim_metric_classify(cx):
    return rm.classify(cx)


def m3(path):
    p = path if not os.path.isdir(path) else os.path.join(path, "hair.cxrhair")
    return crest_of_cx(hrr.load_cxrhair(p))


def main():
    import json as _j
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        sys.exit("usage: crest.py <groom.cxrhair|groom_dir>")
    rep = m3(sys.argv[1])
    print(_j.dumps(rep, indent=1))
    print(f"M3 crest_share={rep['crest_share']:.4f} "
          f"({rep['crest_points']}/{rep['points']} pts over {rep['rim_guides']} rim guides)")


if __name__ == "__main__":
    main()
