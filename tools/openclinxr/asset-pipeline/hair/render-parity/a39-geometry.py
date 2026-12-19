#!/usr/bin/env python3
"""A39 S2: independent geometric near-field obstruction reference.

Canonical tapered segments (frustum + spherical end caps, actual physical
radii) tested against rays O + t*d, t in [0, tmax]. The narrow phase is an
exact piecewise-quadratic capsule intersection (segment-parameter regimes
s<0, 0<=s<=1, s>1). Acceleration: a 3D uniform grid (5 mm cells) over
segment AABBs expanded by each segment's max radius; a near ray (tmax =
one density cell) gathers segments from the cells its AABB overlaps. Any
segment intersecting the ray has the intersection point inside both its
expanded AABB (hence inserted in that point's cell) and the ray AABB
(hence queried), so the accelerated query is exact by construction; this
is additionally validated against brute force in test_a39_geometry.py.

Exclusion conventions (explicit, never per-strand):
  gen  - exclude only the generating segment (primary convention)
  adj  - exclude generating segment and its two neighbours on the same
         child (sensitivity variant)
  none - exclude nothing (diagnostic; origin on the generating segment
         then trivially self-hits at t=0 for centreline origins)

Frames: everything here lives in the shared physical transport frame
(hair-transport-frame.ts): p_frame = R^T (p_world - originWorld). Cluster
directions are transformed the same way (free vectors: d_frame = R^T d).
Segment endpoints store centreline points; radii are canonical physical
radii (the same values the ribbon width and density deposition use).
"""
import struct

import numpy as np

CELL_M = 0.005


def load_canonical(path):
    b = open(path, "rb").read()
    assert b[:4] == b"CXRC" and struct.unpack_from("<I", b, 4)[0] == 1, "bad canonical"
    cc, npts, segs, flags = struct.unpack_from("<IIII", b, 8)
    assert len(b) == 128 + cc * npts * 5 * 4, f"canonical size {len(b)}"
    rec = np.frombuffer(b, dtype="<f4", offset=128).reshape(cc, npts, 5).copy()
    return {"childCount": int(cc), "pointsPerChild": int(npts), "segments": int(segs),
            "xyz": rec[:, :, 0:3].astype(np.float64), "radius": rec[:, :, 3].astype(np.float64)}


def transport_frame(groom_matrix_col_major):
    """Polar decomposition matching hair-transport-frame.ts (proper R)."""
    e = np.asarray(groom_matrix_col_major, dtype=np.float64).reshape(-1)
    assert e.size == 16 and np.isfinite(e).all(), "groom matrix must be 16 finite"
    m3 = np.array([[e[0], e[4], e[8]], [e[1], e[5], e[9]], [e[2], e[6], e[10]]])
    origin = e[12:15].copy()
    U, S, Vt = np.linalg.svd(m3)
    R = U @ Vt
    if np.linalg.det(R) < 0:  # proper rotation: flip smallest axis (largest index)
        U[:, -1] *= -1
        R = U @ Vt
    l2f = R.T @ m3
    # validate orthonormal/proper like the TS assert
    err = float(np.abs(R.T @ R - np.eye(3)).max())
    assert err < 1e-9 and abs(np.linalg.det(R) - 1) < 1e-9, f"frame not orthonormal/proper err={err}"
    return {"R": R, "originWorld": origin, "localToFrame": l2f, "singularValues": S,
            "detM3": float(np.linalg.det(m3))}


def world_to_frame(frame, pts):
    return (np.asarray(pts, dtype=np.float64) - frame["originWorld"]) @ frame["R"]


def dir_to_frame(frame, dirs):
    return np.asarray(dirs, dtype=np.float64) @ frame["R"]


def segment_arrays(xyz_frame, radius):
    """xyz (C,P,3) frame coords -> flat segment arrays (C*(P-1), ...)"""
    C, P, _ = xyz_frame.shape
    A = xyz_frame[:, :-1].reshape(-1, 3)
    B = xyz_frame[:, 1:].reshape(-1, 3)
    rA = radius[:, :-1].reshape(-1)
    rB = radius[:, 1:].reshape(-1)
    child = np.repeat(np.arange(C), P - 1)
    seg = np.tile(np.arange(P - 1), C)
    return {"A": A, "B": B, "rA": rA, "rB": rB, "child": child, "seg": seg,
            "globalId": child * (P - 1) + seg}


def _quad_interval(a, b, c):
    """Solve a t^2 + b t + c <= 0; return (lo, hi) arrays (lo<=hi), inf-safe."""
    lo = np.full_like(a, -np.inf)
    hi = np.full_like(a, np.inf)
    disc = b * b - 4 * a * c
    ok = disc >= 0
    # quadratic
    aq = ok & (np.abs(a) > 1e-300)
    sq = np.sqrt(np.maximum(disc, 0.0))
    t1 = np.where(aq, (-b - sq) / np.where(aq, 2 * a, 1.0), 0.0)
    t2 = np.where(aq, (-b + sq) / np.where(aq, 2 * a, 1.0), 0.0)
    lo_q, hi_q = np.minimum(t1, t2), np.maximum(t1, t2)
    # linear fallback a~0
    al = ok & ~aq & (np.abs(b) > 0)
    root = np.where(al, -c / np.where(al, b, 1.0), 0.0)
    lo_l = np.where(al & (b > 0), root, np.where(al, -np.inf, lo_q))
    hi_l = np.where(al & (b > 0), np.inf, np.where(al, root, hi_q))
    lo = np.where(aq, lo_q, lo_l)
    hi = np.where(aq, hi_q, hi_l)
    # constant case: disc<0 -> empty (unless a<0 and c<=0 everywhere: handled
    # by caller regimes; discs here are generically >=0 when intersecting)
    empty = ~ok
    lo = np.where(empty, np.inf, lo)
    hi = np.where(empty, -np.inf, hi)
    return lo, hi


def first_hit_pairs(O, d, A, B, rA, rB, tmax):
    """Earliest capsule hit time in [0,tmax] for rays O(q,3) dir d vs segs.

    O: (Q,3), A/B/rA/rB: (S,...). Returns (Q,S) float64, inf = no hit.
    Exact piecewise formulation in the segment parameter s(t).
    """
    Q = O.shape[0]
    S = A.shape[0]
    if Q == 0 or S == 0:
        return np.full((Q, S), np.inf)
    d = np.asarray(d, dtype=np.float64)
    dn = np.linalg.norm(d)
    assert dn > 0, "zero ray dir"
    d = d / dn
    u = B - A                                   # (S,3)
    L2 = np.einsum("si,si->s", u, u)            # (S,)
    du = u @ d                                  # (S,)
    w0 = O[:, None, :] - A[None, :, :]          # (Q,S,3)
    best = np.full((Q, S), np.inf)
    safeL2 = np.where(L2 > 0, L2, 1.0)
    # ---- middle regime: s(t) in [0,1], distance to axis line vs r(s(t))
    s0 = np.einsum("qsi,si->qs", w0, u) / safeL2[None, :]
    s1 = (du / safeL2)[None, :]
    c0 = w0 - s0[:, :, None] * u[None, :, :]
    c1 = d[None, None, :] - s1[:, :, None] * u[None, :, :]
    dr = (rB - rA)[None, :]
    r0 = rA[None, :] + dr * s0
    r1 = dr * s1
    qa = np.einsum("qsi,qsi->qs", c1, c1) - r1 * r1
    qb = 2 * np.einsum("qsi,qsi->qs", c0, c1) - 2 * r0 * r1
    qc = np.einsum("qsi,qsi->qs", c0, c0) - r0 * r0
    lo, hi = _quad_interval(qa, qb, qc)
    # s(t) in [0,1] domain for t
    with np.errstate(divide="ignore", invalid="ignore"):
        t_s0 = np.where(np.abs(s1) > 1e-15, -s0 / np.where(np.abs(s1) > 1e-15, s1, 1.0), np.where(s0 >= 0, -np.inf, np.inf))
        t_s1 = np.where(np.abs(s1) > 1e-15, (1.0 - s0) / np.where(np.abs(s1) > 1e-15, s1, 1.0), np.where(s0 <= 1, np.inf, -np.inf))
    dom_lo = np.maximum(lo, np.minimum(t_s0, t_s1))
    dom_hi = np.minimum(hi, np.maximum(t_s0, t_s1))
    cand = np.where((dom_lo <= dom_hi) & (dom_hi >= 0) & (dom_lo <= tmax),
                    np.maximum(dom_lo, 0.0), np.inf)
    cand = np.where(cand <= tmax, cand, np.inf)
    best = np.minimum(best, cand)
    # ---- endpoint sphere A: s(t) <= 0 domain, |w0 + t d| <= rA
    qaA = np.full((Q, S), float(d @ d))
    qbA = 2 * np.einsum("qsi,i->qs", w0, d)
    qcA = np.einsum("qsi,qsi->qs", w0, w0) - (rA[None, :] ** 2)
    loA, hiA = _quad_interval(qaA, qbA, qcA)
    domA_hi = np.minimum(hiA, np.where(s1 > 0, t_s0, np.where(s1 < 0, np.inf, np.where(s0 <= 0, np.inf, -np.inf))))
    candA = np.where((loA <= domA_hi) & (domA_hi >= 0) & (np.maximum(loA, 0.0) <= tmax),
                     np.maximum(loA, 0.0), np.inf)
    best = np.minimum(best, np.where(candA <= tmax, candA, np.inf))
    # ---- endpoint sphere B: s(t) >= 1 domain, |w1 + t d| <= rB
    w1 = O[:, None, :] - B[None, :, :]
    qbB = 2 * np.einsum("qsi,i->qs", w1, d)
    qcB = np.einsum("qsi,qsi->qs", w1, w1) - (rB[None, :] ** 2)
    loB, hiB = _quad_interval(qaA, qbB, qcB)
    domB_lo = np.maximum(loB, np.where(s1 > 0, t_s1, np.where(s1 < 0, -np.inf, np.where(s0 >= 1, -np.inf, np.inf))))
    candB = np.where((domB_lo <= hiB) & (hiB >= 0) & (np.maximum(domB_lo, 0.0) <= tmax),
                     np.maximum(domB_lo, 0.0), np.inf)
    best = np.minimum(best, np.where(candB <= tmax, candB, np.inf))
    # degenerate segments (L2==0) are points: endpoint spheres already cover
    # them via A==B with rA (rB regime identical point) - keep as computed.
    return best


class NearFieldIndex:
    """Uniform-grid index over a candidate segment subset (frame coords)."""

    def __init__(self, segs, cell=CELL_M):
        self.A = segs["A"]; self.B = segs["B"]; self.rA = segs["rA"]; self.rB = segs["rB"]
        self.child = segs["child"]; self.seg = segs["seg"]; self.gid = segs["globalId"]
        self.cell = float(cell)
        lo = np.minimum(self.A, self.B).min(axis=0) if len(self.A) else np.zeros(3)
        self.origin = np.floor(lo / self.cell) * self.cell
        self.cells = {}
        rmax = np.maximum(self.rA, self.rB)
        mn = np.minimum(self.A, self.B) - rmax[:, None]
        mx = np.maximum(self.A, self.B) + rmax[:, None]
        c0 = np.floor((mn - self.origin) / self.cell).astype(int)
        c1 = np.floor((mx - self.origin) / self.cell).astype(int)
        for i in range(len(self.A)):
            for ix in range(c0[i, 0], c1[i, 0] + 1):
                for iy in range(c0[i, 1], c1[i, 1] + 1):
                    for iz in range(c0[i, 2], c1[i, 2] + 1):
                        key = (ix, iy, iz)
                        lst = self.cells.get(key)
                        if lst is None:
                            self.cells[key] = [i]
                        else:
                            lst.append(i)
        for k in self.cells:
            self.cells[k] = np.asarray(self.cells[k], dtype=np.int64)

    def query_cells_for_ray(self, O, d, tmax):
        """Cell keys overlapping the ray AABB [O, O+tmax*d] (no expansion
        needed: segment insertion AABBs are radius-expanded)."""
        end = O + d * tmax
        mn = np.minimum(O, end); mx = np.maximum(O, end)
        c0 = np.floor((mn - self.origin) / self.cell).astype(int)
        c1 = np.floor((mx - self.origin) / self.cell).astype(int)
        for ix in range(c0[0], c1[0] + 1):
            for iy in range(c0[1], c1[1] + 1):
                for iz in range(c0[2], c1[2] + 1):
                    yield (ix, iy, iz)


def _excluded_mask(index, q_local, seg_local_idx, gen_child, gen_seg, mode):
    """Boolean (Q,Slocal) exclusion mask for one cell batch."""
    if mode == "none" or gen_child is None:
        return np.zeros((len(q_local), len(seg_local_idx)), dtype=bool)
    sc = index.child[seg_local_idx][None, :]
    ss = index.seg[seg_local_idx][None, :]
    gc = gen_child[q_local][:, None]
    gs = gen_seg[q_local][:, None]
    if mode == "gen":
        return (sc == gc) & (ss == gs)
    if mode == "adj":
        return (sc == gc) & (np.abs(ss - gs) <= 1)
    raise ValueError(mode)


def first_hits(index, O, d, gen_child=None, gen_seg=None, tmax=CELL_M, exclude="gen"):
    """First-hit t in [0,tmax] per origin (rows of O) along unit-ish d."""
    O = np.asarray(O, dtype=np.float64)
    d = np.asarray(d, dtype=np.float64)
    d = d / np.linalg.norm(d)
    out = np.full(O.shape[0], np.inf)
    # group origins by queried cells
    by_cell = {}
    for qi in range(O.shape[0]):
        for key in index.query_cells_for_ray(O[qi], d, tmax):
            lst = by_cell.get(key)
            if lst is None:
                by_cell[key] = [qi]
            else:
                lst.append(qi)
    for key, qlist in by_cell.items():
        sidx = index.cells.get(key)
        if sidx is None or len(sidx) == 0:
            continue
        qarr = np.asarray(qlist, dtype=np.int64)
        # chunk queries to bound the (Q,S) matrix
        for start in range(0, len(qarr), 256):
            qc = qarr[start:start + 256]
            hits = first_hit_pairs(O[qc], d, index.A[sidx], index.B[sidx],
                                   index.rA[sidx], index.rB[sidx], tmax)
            if exclude != "none" and gen_child is not None:
                hits = np.where(_excluded_mask(index, qc, sidx, gen_child, gen_seg, exclude),
                                np.inf, hits)
            cell_best = hits.min(axis=1) if hits.shape[1] else np.full(len(qc), np.inf)
            out[qc] = np.minimum(out[qc], cell_best)
    return out


def brute_first_hits(segs, O, d, gen_child=None, gen_seg=None, tmax=CELL_M, exclude="gen"):
    """Exhaustive reference over all segments in `segs` (same narrow phase)."""
    O = np.asarray(O, dtype=np.float64)
    d = np.asarray(d, dtype=np.float64)
    d = d / np.linalg.norm(d)
    out = np.full(O.shape[0], np.inf)
    A, B, rA, rB = segs["A"], segs["B"], segs["rA"], segs["rB"]
    for start in range(0, O.shape[0], 128):
        oc = O[start:start + 128]
        hits = first_hit_pairs(oc, d, A, B, rA, rB, tmax)
        if exclude != "none" and gen_child is not None:
            sc = segs["child"][None, :]; ss = segs["seg"][None, :]
            gc = gen_child[start:start + 128][:, None]; gs = gen_seg[start:start + 128][:, None]
            if exclude == "gen":
                mask = (sc == gc) & (ss == gs)
            else:
                mask = (sc == gc) & (np.abs(ss - gs) <= 1)
            hits = np.where(mask, np.inf, hits)
        out[start:start + 128] = hits.min(axis=1) if hits.shape[1] else np.inf
    return out


def candidate_segments(segs, origins_frame, margin=0.008):
    """Segments whose radius-expanded AABB intersects the origins bbox
    expanded by `margin` (must exceed the ray length for exactness)."""
    lo = origins_frame.min(axis=0) - margin
    hi = origins_frame.max(axis=0) + margin
    rmax = np.maximum(segs["rA"], segs["rB"])
    mn = np.minimum(segs["A"], segs["B"]) - rmax[:, None]
    mx = np.maximum(segs["A"], segs["B"]) + rmax[:, None]
    keep = np.all(mx >= lo[None, :], axis=1) & np.all(mn <= hi[None, :], axis=1)
    idx = np.nonzero(keep)[0]
    sub = {k: (v[idx] if isinstance(v, np.ndarray) else v) for k, v in segs.items()}
    return sub, idx
