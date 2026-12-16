#!/usr/bin/env python3
"""M1 root-cover metric for hw2c: how much of the shipped bob's scalp the variant grows from.

Both grooms are mapped to the SKUL skull frame (centre, radii in the .cxrhair SKUL
chunk) as (azimuth, elevation) on the unit sphere and binned into 5 deg cells:

  d   = (p - c) / r                      # ellipsoid-relative, head-local metres
  az  = atan2(d.x, d.z) in [-pi, pi)     # 0 faces +Z, binned in 5 deg steps (72 bins)
  el  = asin(d.y / |d|) in [-pi/2, pi/2] # binned in 5 deg steps (36 bins)

Roots = every guide root plus every reconstructed child root. A child root is the
barycentric blend of its three guide roots at t = 0 (clump and frizz are both
scaled by t there, so they contribute nothing at the root)::

  root_child = w0 * root[g0] + w1 * root[g1] + (1 - w0 - w1) * root[g2]

Front direction: head-local +Z is the face by .cxrhair convention (BOX.md output
frame: metres, +Y up, face +Z, origin at the skull centre). It is DERIVED, not
assumed: the 16 SKUL hairline bins hold the lowest tinted root height per azimuth
bin, and the forehead hairline sits highest, so front = the centre azimuth of the
maximum hairline bin. On the nurse head that bin is within one 22.5 deg bin of +Z
(side parts shift the peak by at most one bin); the derivation is encoded in
`front_azimuth()` and every region below is measured as a wrapped distance to it.

Regions (all relative to front F, d = |wrap(az - F)|, el in degrees):

  temple      50 <= d <= 110, el > +10            # side-front above the ear
  above_ear   80 <= d <= 110, -10 <= el <= +10    # the ear band itself
  behind_ear 110 <= d <= 140, -15 <= el <= +15    # side-back at ear level
  occiput_low d >= 130 (back +/-50), el in [v7min, v7min + 30],
              where v7min is the lowest elevation-cell centre the v7 groom covers

A v7 cell counts as covered by the reference when it holds >= V7_MIN_COUNT roots
(default 3: suppresses single-strand hull-sampling noise in a 40k-child groom).
The variant covers such a cell when it holds >= 25% of v7's root count there
(the brief's density threshold). M1 per region = covered / v7 cells.

Usage:
  python3 tools/openclinxr/asset-pipeline/hair/hairbox/root_cover.py <v7.cxrhair|v7_dir> <variant.cxrhair|variant_dir>
"""
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import hair_reference_render as hrr  # noqa: E402

STEP_DEG = 5.0
N_AZ = int(360 / STEP_DEG)      # 72
N_EL = int(180 / STEP_DEG)      # 36
COVER_FRAC = 0.25               # brief's >= 25% of v7's root density
V7_MIN_COUNT = 3                # v7 cells below this are sampling noise, not scalp

TEMPLE_AZ = (50.0, 110.0)
EAR_TOP_EL = 10.0
ABOVE_EAR_AZ = (80.0, 110.0)
ABOVE_EAR_EL = (-10.0, 10.0)
BEHIND_EAR_AZ = (110.0, 140.0)
BEHIND_EAR_EL = (-15.0, 15.0)
OCCIPUT_AZ = 130.0              # back +/-50 deg
OCCIPUT_SPAN = 30.0             # lowest 30 deg of v7's elevation range

REGIONS = ("temple", "above_ear", "behind_ear", "occiput_low")


def _as_path(p):
    if os.path.isdir(p):
        return os.path.join(p, "hair.cxrhair")
    return p


def front_azimuth(bins):
    """Face direction from the SKUL hairline bins: centre azimuth of the max bin.

    The forehead hairline sits highest on the skull, so the maximum of the 16
    tint-hairline bins faces the front (+Z by convention). Returns radians in
    [-pi, pi). `bins` is the 16-value SKUL hairline array in .cxrhair order
    (bin b centre at -pi + (b + 0.5) * 2pi/16).
    """
    bins = np.asarray(bins, float)
    n = len(bins)
    b = int(np.argmax(bins))
    return -math.pi + (b + 0.5) * 2 * math.pi / n


def _az_el(roots, c, r):
    u = (np.asarray(roots, float) - c) / r
    un = u / (np.linalg.norm(u, axis=1, keepdims=True) + 1e-12)
    az = np.arctan2(un[:, 0], un[:, 2])
    el = np.arcsin(np.clip(un[:, 1], -1.0, 1.0))
    return az, el


def roots_of(cx):
    """Guide roots + reconstructed child roots (barycentric at t = 0), head-local."""
    G = np.asarray(cx["guides"], float)
    groots = G[:, 0, :]
    parts = []
    for (g0, g1, g2, w0, w1, _seed, _ls) in cx["children"]:
        w2 = 1.0 - w0 - w1
        parts.append(G[int(g0), 0] * w0 + G[int(g1), 0] * w1 + G[int(g2), 0] * w2)
    return np.vstack([groots, np.asarray(parts)])


def cell_counts(az, el, step_deg=STEP_DEG):
    """Map (az, el) radians to 5 deg cell counts: {(iaz, iel): n}."""
    step = math.radians(step_deg)
    naz = int(round(2 * math.pi / step))
    nel = int(round(math.pi / step))
    iaz = np.floor((az + math.pi) / step).astype(int).clip(0, naz - 1)
    iel = np.floor((el + math.pi / 2) / step).astype(int).clip(0, nel - 1)
    from collections import Counter
    return Counter(zip(iaz.tolist(), iel.tolist())), naz, nel


def cell_centre_deg(key, step_deg=STEP_DEG):
    iaz, iel = key
    step = float(step_deg)
    return -180.0 + (iaz + 0.5) * step, -90.0 + (iel + 0.5) * step


def _wrap_dist_deg(az_deg, front_deg):
    return abs((az_deg - front_deg + 180.0) % 360.0 - 180.0)


def region_of(az_deg, el_deg, front_deg, v7min_el):
    """Region names for one cell centre. A cell can sit in two regions (e.g. a low
    behind-ear cell is also in the occiput_low band); each region is scored alone."""
    d = _wrap_dist_deg(az_deg, front_deg)
    out = []
    if TEMPLE_AZ[0] <= d <= TEMPLE_AZ[1] and el_deg > EAR_TOP_EL:
        out.append("temple")
    if ABOVE_EAR_AZ[0] <= d <= ABOVE_EAR_AZ[1] and ABOVE_EAR_EL[0] <= el_deg <= ABOVE_EAR_EL[1]:
        out.append("above_ear")
    if BEHIND_EAR_AZ[0] <= d <= BEHIND_EAR_AZ[1] and BEHIND_EAR_EL[0] <= el_deg <= BEHIND_EAR_EL[1]:
        out.append("behind_ear")
    if d >= OCCIPUT_AZ and v7min_el <= el_deg <= v7min_el + OCCIPUT_SPAN:
        out.append("occiput_low")
    return out


def m1(v7_path, var_path, step_deg=STEP_DEG, v7_min_count=V7_MIN_COUNT, cover_frac=COVER_FRAC):
    """Share of v7's covered cells per region that the variant covers at density."""
    v7 = hrr.load_cxrhair(_as_path(v7_path))
    var = hrr.load_cxrhair(_as_path(var_path))
    front = math.degrees(front_azimuth(v7["skull"]["hairline"]))
    out = {"front_deg": round(front, 2)}
    counts = {}
    for name, cx in (("v7", v7), ("var", var)):
        c = np.asarray(cx["skull"]["c"], float)
        r = np.asarray(cx["skull"]["r"], float)
        az, el = _az_el(roots_of(cx), c, r)
        cnt, _, _ = cell_counts(az, el, step_deg)
        counts[name] = cnt
    v7cov = {k: v for k, v in counts["v7"].items() if v >= v7_min_count}
    v7min_el = min(cell_centre_deg(k, step_deg)[1] for k in v7cov)
    out["v7_cells"] = len(v7cov)
    out["v7_min_el"] = round(v7min_el, 2)
    out["regions"] = {}
    for region in REGIONS:
        cells = [k for k in v7cov
                 if region in region_of(*cell_centre_deg(k, step_deg), front, v7min_el)]
        covered = sum(1 for k in cells if counts["var"].get(k, 0) >= cover_frac * v7cov[k])
        out["regions"][region] = {
            "v7_cells": len(cells),
            "covered": covered,
            "share": round(covered / max(len(cells), 1), 4),
        }
    return out


def main():
    import json as _j
    if len(sys.argv) < 3 or sys.argv[1] in ("-h", "--help"):
        sys.exit(__doc__.strip().splitlines()[-1].replace("Usage:\n  ", "usage: "))
    rep = m1(sys.argv[1], sys.argv[2])
    print(_j.dumps(rep, indent=1))
    cells = " ".join(f"{r}={rep['regions'][r]['share']:.3f}"
                     f"({rep['regions'][r]['covered']}/{rep['regions'][r]['v7_cells']})"
                     for r in REGIONS)
    print(f"M1 front={rep['front_deg']:.1f}deg v7cells={rep['v7_cells']} {cells}")


if __name__ == "__main__":
    main()
