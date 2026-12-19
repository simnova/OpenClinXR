#!/usr/bin/env python3
"""A39 S2 synthetic validation of the geometric near-field reference:
empty/isolated fibres, perpendicular blockers inside/outside 5 mm, parallel
disjoint/overlapping, tapered blocker, tangency (recorded separately),
multiple blockers, centreline self-hit vs generating-segment exclusion,
adjacent-segment exclusion sensitivity, joint rigid motion invariance, and
accelerated-vs-brute-force equivalence on a random scene."""
import importlib.util
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).parent


def load_geo():
    spec = importlib.util.spec_from_file_location("a39geo", HERE / "a39-geometry.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def segset(A, B, rA, rB, child=None, seg=None):
    A = np.asarray(A, float); B = np.asarray(B, float)
    n = len(A)
    return {"A": A, "B": B, "rA": np.asarray(rA, float), "rB": np.asarray(rB, float),
            "child": np.arange(n) if child is None else np.asarray(child),
            "seg": np.zeros(n, int) if seg is None else np.asarray(seg),
            "globalId": np.arange(n) if child is None else np.asarray(child) * 1000 + np.asarray(seg)}


def hit1(geo, segs, O, d, tmax=0.005, exclude="none", gc=None, gs=None):
    m = geo.first_hit_pairs(np.asarray([O], float), np.asarray(d, float),
                            segs["A"], segs["B"], segs["rA"], segs["rB"], tmax)
    return m[0].min() if m.shape[1] else np.inf


MM = 0.001


def test_empty_neighbourhood():
    geo = load_geo()
    assert np.isinf(hit1(geo, segset([], [], [], []), (0, 0, 0), (1, 0, 0)))


def test_isolated_generating_fibre_excluded():
    geo = load_geo()
    # generating segment along z through the origin; ray along +x from its centre
    segs = segset([(0, 0, -10 * MM)], [(0, 0, 10 * MM)], [5e-5], [5e-5], child=[7], seg=[3])
    assert hit1(geo, segs, (0, 0, 0), (1, 0, 0), exclude="none") == 0.0
    idx = geo.NearFieldIndex(segs)
    h = geo.first_hits(idx, np.array([[0.0, 0, 0]]), np.array([1.0, 0, 0]),
                       np.array([7]), np.array([3]), exclude="gen")[0]
    assert np.isinf(h)


def test_perpendicular_blocker_inside_and_outside():
    geo = load_geo()
    r = 5e-5
    inside = segset([(2 * MM, 0, -10 * MM)], [(2 * MM, 0, 10 * MM)], [r], [r])
    h = hit1(geo, inside, (0, 0, 0), (1, 0, 0))
    assert abs(h - (2 * MM - r)) < 1e-9, h
    outside = segset([(6 * MM, 0, -10 * MM)], [(6 * MM, 0, 10 * MM)], [r], [r])
    assert np.isinf(hit1(geo, outside, (0, 0, 0), (1, 0, 0), tmax=5 * MM))
    h2 = hit1(geo, outside, (0, 0, 0), (1, 0, 0), tmax=10 * MM)
    assert abs(h2 - (6 * MM - r)) < 1e-9, h2


def test_parallel_disjoint_and_overlapping():
    geo = load_geo()
    r = 5e-5
    disjoint = segset([(2 * MM, 1 * MM, 0)], [(8 * MM, 1 * MM, 0)], [r], [r])
    assert np.isinf(hit1(geo, disjoint, (0, 0, 0), (1, 0, 0)))
    overlap = segset([(3 * MM, 0, 0)], [(8 * MM, 0, 0)], [r], [r])
    h = hit1(geo, overlap, (0, 0, 0), (1, 0, 0))
    assert abs(h - (3 * MM - r)) < 1e-9, h


def test_tapered_blocker():
    geo = load_geo()
    # ray crosses the axis at s=0.5 where r = (0.02+0.10)/2 mm = 0.06 mm
    segs = segset([(2 * MM, 0, -10 * MM)], [(2 * MM, 0, 10 * MM)], [0.02 * MM], [0.10 * MM])
    h = hit1(geo, segs, (0, 0, 0), (1, 0, 0))
    assert abs(h - (2 * MM - 0.06 * MM)) < 2e-9, h


def test_tangency_recorded_separately():
    geo = load_geo()
    r = 5e-5
    # ray exactly tangent: axis offset == r (ambiguous case, tolerance loose)
    segs = segset([(2 * MM, r, -10 * MM)], [(2 * MM, r, 10 * MM)], [r], [r])
    h = hit1(geo, segs, (0, 0, 0), (1, 0, 0))
    # tangency may resolve as a hit at ~2 mm or miss at float precision;
    # either is recorded as ambiguous - assert it is within 1e-6 of 2mm or inf
    assert np.isinf(h) or abs(h - 2 * MM) < 1e-6, h


def test_multiple_blockers_nearest():
    geo = load_geo()
    r = 5e-5
    segs = segset([(3 * MM, 0, -10 * MM), (1.5 * MM, 0, -10 * MM)],
                  [(3 * MM, 0, 10 * MM), (1.5 * MM, 0, 10 * MM)], [r, r], [r, r])
    h = hit1(geo, segs, (0, 0, 0), (1, 0, 0))
    assert abs(h - (1.5 * MM - r)) < 1e-9, h


def test_adjacent_segment_sensitivity():
    geo = load_geo()
    r = 5e-5
    # generating seg 3 along z at x=0; adjacent seg 4 is a perpendicular
    # blocker at x=2mm on the same child - excluded in adj mode only
    segs = segset([(0, 0, -10 * MM), (2 * MM, 0, -10 * MM)],
                  [(0, 0, 10 * MM), (2 * MM, 0, 10 * MM)], [r, r], [r, r],
                  child=[7, 7], seg=[3, 4])
    idx = geo.NearFieldIndex(segs)
    O = np.array([[0.0, 0, 0]])
    hg = geo.first_hits(idx, O, np.array([1.0, 0, 0]), np.array([7]), np.array([3]), exclude="gen")[0]
    ha = geo.first_hits(idx, O, np.array([1.0, 0, 0]), np.array([7]), np.array([3]), exclude="adj")[0]
    assert abs(hg - (2 * MM - r)) < 1e-9 and np.isinf(ha)


def test_rigid_motion_invariance():
    geo = load_geo()
    rng = np.random.default_rng(7)
    # random proper rotation via QR
    Qm, _ = np.linalg.qr(rng.normal(size=(3, 3)))
    if np.linalg.det(Qm) < 0:
        Qm[:, 0] *= -1
    tr = rng.normal(scale=0.1, size=3)
    r = 5e-5
    A = np.array([(2 * MM, 0, -10 * MM), (3 * MM, 1 * MM, 0), (-1 * MM, 0, 4 * MM)])
    B = np.array([(2 * MM, 0, 10 * MM), (3 * MM, 1 * MM, 8 * MM), (-1 * MM, 0, 12 * MM)])
    O = np.array([[0.0, 0, 0]])
    d = np.array([1.0, 0, 0])
    h0 = geo.first_hit_pairs(O, d, A, B, np.full(3, r), np.full(3, r), 0.005)[0]
    A2 = A @ Qm.T + tr; B2 = B @ Qm.T + tr; O2 = O @ Qm.T + tr; d2 = Qm @ d
    h1 = geo.first_hit_pairs(O2, d2, A2, B2, np.full(3, r), np.full(3, r), 0.005)[0]
    assert np.allclose(h0, h1, atol=1e-12, rtol=0, equal_nan=True), (h0, h1)


def test_index_matches_brute_force():
    geo = load_geo()
    rng = np.random.default_rng(11)
    nseg = 1500
    A = rng.uniform(-0.02, 0.02, size=(nseg, 3))
    B = A + rng.normal(scale=0.004, size=(nseg, 3))
    rA = rng.uniform(2e-5, 6.5e-5, size=nseg)
    rB = rA * rng.uniform(0.5, 1.0, size=nseg)
    child = rng.integers(0, 40000, size=nseg)
    seg = rng.integers(0, 31, size=nseg)
    segs = {"A": A, "B": B, "rA": rA, "rB": rB, "child": child, "seg": seg,
            "globalId": child * 31 + seg}
    idx = geo.NearFieldIndex(segs, cell=0.005)
    nq = 400
    O = rng.uniform(-0.01, 0.01, size=(nq, 3))
    gc = rng.integers(0, 40000, size=nq)
    gs = rng.integers(0, 31, size=nq)
    # plant some origins exactly on segments to exercise exclusion
    for i in range(0, nq, 40):
        j = int(rng.integers(0, nseg))
        O[i] = 0.5 * (A[j] + B[j]); gc[i] = child[j]; gs[i] = seg[j]
    for dvec in ([1.0, 0.2, -0.3], [0.1, 1.0, 0.4], [-0.7, 0.3, 1.0]):
        d = np.asarray(dvec, float); d = d / np.linalg.norm(d)
        for mode in ("gen", "adj"):
            ha = geo.first_hits(idx, O, d, gc, gs, tmax=0.005, exclude=mode)
            hb = geo.brute_first_hits(segs, O, d, gc, gs, tmax=0.005, exclude=mode)
            diff = np.abs(np.where(np.isinf(ha) & np.isinf(hb), 0.0, ha - hb))
            disagree = float((diff > 1e-9).mean())
            assert disagree <= 0.001, (dvec, mode, disagree, diff.max())


if __name__ == "__main__":
    failures = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as exc:  # noqa: BLE001 - runner reports and exits nonzero
                failures += 1
                print(f"FAIL {name}: {exc!r}")
    print(f"{failures} failure(s)")
    sys.exit(1 if failures else 0)
