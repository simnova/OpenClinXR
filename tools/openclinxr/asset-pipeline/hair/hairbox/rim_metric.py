#!/usr/bin/env python3
"""Rim metrics for hw2b: geometric measurement of the front-hairline rim.

rim_lift_mm  - height above the scalp of hairline-row guide points in the first
               30 mm of arc from the root (pooled p50 / p90 over all rim guides).
rim_gap_mm   - per hairline-row root, distance to the nearest main-field strand
               point lying behind (posterior to) the root; reported as p50.

Height above the scalp uses the stored SHEL collision surface when present,
ROOT-RELATIVE: h(p) - h(root).  That is the scalp surface used by the app and
avoids measuring avatar-head shape as guide lift.  The fitted-ellipsoid result
is retained as a diagnostic; it is the fallback only for old files without a
shell.

Hairline-row vs main-field classification (works on any output, including the
prebuilt nurse-pony reference, because it uses only stored geometry):
  1. h_root = (root unit-y - hairline-bin unit-y at the root's azimuth) * r_y,
     in mm, where the hairline curve is the 16-bin tint hairline from the SKUL
     chunk (the same curve the groomer and the scalp tint use).
  2. rim candidates: h_root <= 4 mm.  This selects the actual outermost edge
     row (nominal root height ~3.3 mm on this head); rows behind it are the
     pulled-back field whose continuity to that edge is what rim_gap measures.
  3. ring test: a candidate is a hairline-ROW guide iff its nearest neighbouring
     root is <= 4.5 mm away. Ring rows are grown at 1.75-6 mm azimuthal spacing
     (hairline_density 1-2); uniform field samples sit ~7-13 mm apart at these
     guide counts. This separates dense rings from sparse field roots and also
     excludes the crown-whorl rings (h_root there is large).
  4. front rim: |azimuth| <= 100 deg (forehead + temples, the visual defect
     zone; nape rows are not graded).
  rim set = candidate & ring & front. main field = every other guide.

rim_gap strands: reconstructed LOD0 child strands (bake_hair.children_points at
24 samples over the first 15 % of arc, ~3 mm resolution near the root) whose
primary guide (g0, the largest blend weight) is NOT a rim guide. For each front-
rim root, the nearest such strand point that is posterior (p.z <= root.z + 2 mm,
head space, face = +Z) and near-scalp (ellipsoid height <= 12 mm, so the hanging
tail can never count as cover); roots with no cover candidate inside the search
are capped at 60 mm and counted in `gap_no_cover_frac` (diagnostic).

tie_pin: from the stored per-point free parameter w: every ponytail guide must
have w == 0 at the root and a continuous zero prefix (pinned root -> tie),
then a monotonic ramp to the tip.
"""
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import bake_hair as bh  # noqa: E402
import hair_reference_render as hrr  # noqa: E402

ROW_H_MAX_MM = 4.0
RING_NN_MAX_MM = 4.5
FRONT_AZ_MAX_DEG = 100.0
LIFT_WINDOW_MM = 30.0
GAP_CAP_MM = 60.0
GAP_POST_TOL_MM = 2.0
COVER_H_MAX_MM = 12.0


def _hairline_at_az(bins, az):
    n = len(bins)
    w = 2 * math.pi / n
    x = ((az + math.pi) % (2 * math.pi)) / w - 0.5
    i0 = np.floor(x).astype(int) % n
    f = x - np.floor(x)
    return bins[i0] * (1 - f) + bins[(i0 + 1) % n] * f


def _ell_height(pts, c, r):
    """Signed distance of pts above the ellipsoid surface (radial projection)."""
    u = (pts - c) / r
    nrm = np.linalg.norm(u, axis=-1, keepdims=True) + 1e-12
    s = u / nrm
    q = c + s * r
    n = s / r
    n = n / (np.linalg.norm(n, axis=-1, keepdims=True) + 1e-12)
    return np.einsum("...i,...i->...", pts - q, n)


def classify(cx):
    """Return dict with rim/Main masks and per-guide diagnostics."""
    g = cx["guides"]
    c, r = np.asarray(cx["skull"]["c"], float), np.asarray(cx["skull"]["r"], float)
    bins = np.asarray(cx["skull"]["hairline"], float)
    roots = g[:, 0, :]
    u = (roots - c) / r
    az = np.arctan2(u[:, 0], u[:, 2])
    hl = _hairline_at_az(bins, az)
    h_root = (u[:, 1] - hl) * r[1] * 1000.0
    from scipy.spatial import cKDTree
    d_nn, _ = cKDTree(roots).query(roots, k=2)
    d_nn = d_nn[:, 1] * 1000.0
    cand = h_root <= ROW_H_MAX_MM
    ring = d_nn <= RING_NN_MAX_MM * 1000.0 / 1000.0
    front = np.abs(np.degrees(az)) <= FRONT_AZ_MAX_DEG
    rim = cand & ring & front
    return {"rim": rim, "main": ~rim, "h_root": h_root, "d_nn": d_nn, "az": az,
            "cand": cand, "ring": ring, "front": front}


def _interp_height(curve, c, r, s_mm, kgrid=None):
    """Root-relative heights (mm) at fixed arc positions s_mm (1D array).

    Ellipsoid heights via radial projection, differenced against the root's own
    height (cancels the locally-smooth mesh-vs-ellipsoid offset). If kgrid (the
    SHEL head shell) is given, shell heights are sampled the same way for
    cross-check: (|u| - k(u)) * mean(r), root-relative."""
    seg = np.linalg.norm(np.diff(curve, axis=0), axis=1)
    s = np.r_[0.0, np.cumsum(seg)] * 1000.0
    h = _ell_height(curve, c, r) * 1000.0
    h = h - h[0]
    out = np.interp(np.asarray(s_mm, float), s, h)
    sh = None
    if kgrid is not None:
        u = (curve - c) / r
        un = u / (np.linalg.norm(u, axis=1, keepdims=True) + 1e-12)
        kk = hrr.shell_kat(np.ascontiguousarray(kgrid),
                            np.ascontiguousarray(un))
        hs = (np.linalg.norm(u, axis=1) - kk) * float(np.mean(r)) * 1000.0
        hs = hs - hs[0]
        sh = np.interp(np.asarray(s_mm, float), s, hs)
    return out, sh


def rim_lift(cx, cls):
    """Root-relative heights of rim guides at fixed arcs 6..30 mm from the root."""
    g = cx["guides"]
    c, r = np.asarray(cx["skull"]["c"], float), np.asarray(cx["skull"]["r"], float)
    kgrid = cx["skull"].get("k")
    rim_idx = np.nonzero(cls["rim"])[0]
    ss = np.array([6.0, 12.0, 18.0, 24.0, 30.0])
    vals, sh_vals, abs_vals = [], [], []
    for gi in rim_idx:
        curve = g[gi]
        h, sh = _interp_height(curve, c, r, ss, kgrid)
        vals.append(h)
        if sh is not None:
            sh_vals.append(sh)
        abs_vals.append(_ell_height(curve, c, r) * 1000.0)
    vals = np.concatenate(vals) if vals else np.array([np.nan])
    primary = np.concatenate(sh_vals) if sh_vals else vals
    out = {"rim_lift_p50": float(np.nanmedian(primary)),
            "rim_lift_p90": float(np.nanpercentile(primary, 90)),
            "rim_lift_n": int(np.isfinite(primary).sum()), "rim_guides": int(rim_idx.size),
            "rim_lift_ellipsoid_p50": float(np.nanmedian(vals)),
            "rim_lift_ellipsoid_p90": float(np.nanpercentile(vals, 90))}
    if sh_vals:
        out["rim_lift_shell_p50"] = out["rim_lift_p50"]
        out["rim_lift_shell_p90"] = out["rim_lift_p90"]
    if abs_vals:
        abs_vals = np.concatenate(abs_vals)
        out["rim_lift_abs_p50"] = float(np.nanmedian(abs_vals))
        out["rim_lift_abs_p90"] = float(np.nanpercentile(abs_vals, 90))
    return out


def rim_gap(cx, cls):
    """Median rim-root to nearest posterior main-field strand point."""
    from scipy.spatial import cKDTree
    guides, kids = cx["guides"], cx["children"]
    c, r = np.asarray(cx["skull"]["c"], float), np.asarray(cx["skull"]["r"], float)
    rim_idx = np.nonzero(cls["rim"])[0]
    main_g = set(np.nonzero(cls["main"])[0].tolist())
    use = [k for k in kids if int(k[0]) in main_g]
    if not use or not rim_idx.size:
        return {"rim_gap_p50": float("nan"), "gap_no_cover_frac": float("nan"),
                "gap_n": 0, "gap_strands": 0}
    ts = np.linspace(0.0, 0.15, 24)
    P = bh.children_points(guides, use, ts, cx["clump"], cx["frizz"]).reshape(-1, 3)
    h = _ell_height(P, c, r) * 1000.0
    P = P[h <= COVER_H_MAX_MM]
    if not len(P):
        return {"rim_gap_p50": float("nan"), "gap_no_cover_frac": 1.0,
                "gap_n": int(rim_idx.size), "gap_strands": len(use)}
    tree = cKDTree(P)
    roots = guides[rim_idx][:, 0, :]
    gaps, nocover = [], 0
    for root in roots:
        d, j = tree.query(root, k=min(12, len(P)))
        d = np.atleast_1d(d)
        j = np.atleast_1d(j)
        best = None
        for dd, jj in zip(d, j):
            pj = P[jj]
            if pj[2] <= root[2] + GAP_POST_TOL_MM / 1000.0:
                best = float(dd) * 1000.0
                break
        if best is None:
            nocover += 1
            gaps.append(GAP_CAP_MM)
        else:
            gaps.append(best)
    gaps = np.asarray(gaps)
    return {"rim_gap_p50": float(np.median(gaps)), "gap_no_cover_frac": float(nocover / max(len(gaps), 1)),
            "gap_n": int(len(gaps)), "gap_strands": len(use)}


def tie_pin(cx):
    """Check the root->tie pin invariant from the stored free parameter."""
    w = np.asarray(cx.get("free"), float)
    G, P = w.shape
    first_free, nonmono, bad_root = [], 0, 0
    for gi in range(G):
        row = w[gi]
        if row[0] > 1e-9:
            bad_root += 1
        nz = np.nonzero(row > 1e-9)[0]
        ff = int(nz[0]) if nz.size else P
        first_free.append(ff)
        if ff > 0 and np.any(row[:ff] > 1e-9):
            bad_root += 1
        if nz.size and np.any(np.diff(row[ff:]) < -1e-9):
            nonmono += 1
    first_free = np.asarray(first_free)
    return {"tie_guides": int(G), "tie_w0_bad": int(bad_root),
            "tie_first_free_min": int(first_free.min()), "tie_first_free_med": float(np.median(first_free)),
            "tie_nonmono": int(nonmono),
            "tie_pins": bool(bad_root == 0 and nonmono == 0)}


def measure(path):
    cx = hrr.load_cxrhair(path)
    cls = classify(cx)
    out = {"guides": int(cx["guides"].shape[0])}
    out.update({k: (v.tolist() if isinstance(v, np.ndarray) else v) for k, v in cls.items()
                if k in ("rim", "main")})
    diag = {"rim_cand": int(cls["cand"].sum()), "rim_ring": int(cls["ring"].sum()),
            "rim_front": int(cls["front"].sum()), "rim_final": int(cls["rim"].sum()),
            "h_root_rim_med": float(np.median(cls["h_root"][cls["rim"]])) if cls["rim"].any() else float("nan"),
            "h_root_main_med": float(np.median(cls["h_root"][cls["main"]])) if cls["main"].any() else float("nan")}
    out.update(rim_lift(cx, cls))
    out.update(rim_gap(cx, cls))
    out.update(tie_pin(cx))
    out["diag"] = diag
    return out


if __name__ == "__main__":
    import json as _j
    for p in sys.argv[1:]:
        r = measure(p)
        d = r.pop("diag")
        sh = f"(shell {r.get('rim_lift_shell_p50', float('nan')):.2f}/{r.get('rim_lift_shell_p90', float('nan')):.2f}) " if "rim_lift_shell_p50" in r else ""
        print(f"{p}: guides={r['guides']} rim={r['rim_guides']} lift_pts={r['rim_lift_n']} "
              f"lift_p50={r['rim_lift_p50']:.2f} lift_p90={r['rim_lift_p90']:.2f} {sh}"
              f"gap_p50={r['rim_gap_p50']:.2f} nocover={r['gap_no_cover_frac']:.3f} "
              f"tie_pins={r['tie_pins']} (w0bad={r['tie_w0_bad']} nonmono={r['tie_nonmono']} "
              f"firstfree {r['tie_first_free_min']}/{r['tie_first_free_med']})")
        print(f"   diag: {d}")
