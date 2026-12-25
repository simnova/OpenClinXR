#!/usr/bin/env python3
"""#272 — deterministic garment-region coverage measurement for the clothing consume step.

Pure-numpy geometry predicates shared by:
  - `body_param_stage.py` (Blender factory gate: reject a fitted garment that cannot
    cover the body region it claims, and fall back to a body-derived cover shell), and
  - the evidence test `garment-covers-its-region.test.ts` (proves the predicate on the
    shipped library GLBs: the 392-triangle cargo trousers do NOT cover the legs while
    the 9,384-triangle scrub shirt DOES cover the torso).

Why this instrument (issue-272 diagnosis, measured):
  `ClothesService.fit_clothes_to_human` never alters garment topology — it only repositions
  each garment vertex to a weighted sum of three body vertices plus the mhclo offset. The
  392-triangle trouser is therefore the source asset's own geometry (a sparse, partially
  open shell), not something the fit "emitted". Sparse shells leave the skin visible through
  the gaps between triangles ("translucent legs"); dense shells that sit coincident with the
  body z-fight ("translucent torso patch"). Both are the same class: a garment whose geometry
  does not present a surface over the body region it claims.

Coverage is measured with the instrument the §6s research names for "does this garment hide
the body region": outward-normal rays from the body surface, hit-tested against the garment
within a small band. Nearest-surface distance is NOT used — it is fooled by large triangles
bridging gaps (measured: the 392-tri trouser scores 96% "within 2 cm" while 26% of leg rays
pass through bare skin). Shell continuity (position-merged boundary edges) is the second
term: a closed shell over the region is structurally covering, an open one is judged by the
raycast.

claimScope: coverage of a body region by a garment surface — factory gate + evidence predicate.
notEvidenceFor: garment quality/aesthetics, clinical wardrobe, Quest readiness, cloth physics,
               animation deformation quality (a sparse shell may cover statically and tear
               under motion; the stage fallback replaces it regardless when below threshold).
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import deque
from pathlib import Path

import numpy as np

# Default standoff the factory applies so fitted garments sit OUTSIDE the skin
# (the coincident fit z-fights; measured median fit distance ≈ 0.7 mm).
CLOTH_STANDOFF_M = 0.015
# Ray tolerance: garments sit ≤ ~1.5 cm from the body; a generous band keeps the
# verdict hit-or-miss rather than distance-sensitive.
RAY_TOLERANCE_M = 0.06
COVERAGE_THRESHOLD = 0.90
ADHERENCE_THRESHOLD = 0.90
ADHERENCE_BAND_M = 0.03
# issue-285 — signed-clearance poke-through measurement (see signed_clearance_report).
# A body vertex "pokes" the garment when it renders IN FRONT of it: signed clearance
# (distance to the garment surface along the body's outward normal, positive = garment
# outside the skin) below this threshold is a poke — negative means the garment is
# behind the body surface, sub-epsilon positive means the surfaces are coincident and
# z-fight. Coverage answers "is garment surface out along this normal"; this answers
# "is the garment OUTSIDE the body at this point" — the §6e gap the 0.9974-coverage
# shell exposed.
POKE_EPSILON_M = 0.002
# issue-285 body-part hiding: a body face is hidden (assigned an invisible material)
# when its signed clearance to the garment is below this. Slightly above the poke
# epsilon so the z-fight band AND the near-coincident fold strip are both covered; the
# garment gate guarantees the garment overlies the region, so hiding a face that is a
# few mm behind it is harmless (it was never visible).
HIDE_EPSILON_M = 0.005
# Search radius for "garment nearby": the standoff is 1.5 cm and the coverage ray
# tolerance is 6 cm; an 8 cm band separates "garment surface in front/behind" from
# "no garment within reach" without classifying a far-away (ballooned) surface as a poke.
SIGNED_SEARCH_M = RAY_TOLERANCE_M + 0.02
# Fixed histogram edges for signed clearance (metres), covering the poke region dense
# and the positive region coarse.
HISTOGRAM_EDGES_M = (-0.02, -0.005, -0.002, -0.0005, 0.0, 0.002, 0.005, 0.015, 0.03, 0.06)


def _as_np(value) -> np.ndarray:
    return np.asarray(value, dtype=float)


def weld_by_position(verts, faces, ndigits: int = 5):
    """Merge vertices at coincident positions; remap faces. Position identity, not index
    identity — index connectivity lies on exports that split every face (§8q)."""
    v = _as_np(verts)
    f = np.asarray(faces, dtype=np.int64)
    uniq, inv = np.unique(np.round(v, ndigits), axis=0, return_inverse=True)
    return uniq, inv[f]


def boundary_edge_count(verts, faces) -> int:
    """Position-merged open edges of a mesh. 0 = closed shell over its surface."""
    v, f = weld_by_position(verts, faces)
    edge_count: dict[tuple[int, int], int] = {}
    for tri in f:
        for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
            e = (int(min(a, b)), int(max(a, b)))
            edge_count[e] = edge_count.get(e, 0) + 1
    return sum(1 for c in edge_count.values() if c == 1)


def median_longest_edge(verts, faces) -> float:
    """Median longest triangle edge (metres) of a mesh.

    F3c-6 sparse-fit discriminator: a trouser whose facets are longer than
    the leg can bend around leaves skin between facets (the documented
    392-tri cargo defect, #220). Measured on production fits (store f3c):
    cargo median longest edge 104 mm; every covering library lower
    (wool/scrub/tight/classic/straight/bootcut/mindfront/elvs) <= 44 mm."""
    v = np.asarray(verts, dtype=float)
    f = np.asarray(faces)
    if len(f) == 0:
        return 0.0
    tri = v[f]
    e = np.stack([
        np.linalg.norm(tri[:, 0] - tri[:, 1], axis=1),
        np.linalg.norm(tri[:, 1] - tri[:, 2], axis=1),
        np.linalg.norm(tri[:, 2] - tri[:, 0], axis=1),
    ], axis=1)
    return float(np.median(e.max(axis=1)))


def boundary_interior_count(verts, faces, band_lo, band_hi, height_axis=2, rim_m=0.05) -> int:
    """Boundary edges whose midpoint height lies strictly inside the band.

    F3c-6 mesh rule for a library lower: a real trouser's boundary edges are
    its waist and ankle OPENINGS (midpoint within rim_m of band_hi / band_lo);
    a sparse open fit (the 392-tri cargo) has boundary edges from holes cut
    through the leg band itself. Position-merged like boundary_edge_count.
    Rule on the mesh, never on the garment's name."""
    v, f = weld_by_position(verts, faces)
    v = np.asarray(v, dtype=float)
    edge_count: dict[tuple[int, int], int] = {}
    for tri in f:
        for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
            e = (int(min(a, b)), int(max(a, b)))
            edge_count[e] = edge_count.get(e, 0) + 1
    interior = 0
    for (a, b), c in edge_count.items():
        if c != 1:
            continue
        mid = 0.5 * (v[a][height_axis] + v[b][height_axis])
        if band_lo + rim_m < mid < band_hi - rim_m:
            interior += 1
    return interior


def _orient_outward(v, f) -> np.ndarray:
    """Flood-fill consistent winding, then flip globally to outward via signed volume.

    The GLB exports here have arbitrary per-face winding (trimesh recomputed normals
    came back inward for this same body), so we cannot trust any single face's winding.
    This produces a globally consistent, outward-pointing face-normal set."""
    v = _as_np(v)
    f = np.asarray(f, dtype=np.int64)
    face_count = len(f)
    # face -> edge -> [neighbor faces]
    edge_to_faces: dict[tuple[int, int], list[int]] = {}
    for fi, tri in enumerate(f):
        for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
            e = (int(min(a, b)), int(max(a, b)))
            edge_to_faces.setdefault(e, []).append(fi)

    adj: dict[int, list[tuple[int, bool]]] = {i: [] for i in range(face_count)}
    for e, fis in edge_to_faces.items():
        if len(fis) < 2:
            continue
        for i in range(len(fis)):
            for j in range(i + 1, len(fis)):
                a, b = fis[i], fis[j]
                # same direction along the shared edge => windings disagree => flip needed
                def _dir(tri_idx):
                    tri = f[tri_idx]
                    for k in range(3):
                        if (int(tri[k]), int(tri[(k + 1) % 3])) == e:
                            return 1
                        if (int(tri[(k + 1) % 3]), int(tri[k])) == e:
                            return -1
                    return 0

                same = _dir(a) == _dir(b)
                adj[a].append((b, same))
                adj[b].append((a, same))

    orient = np.zeros(face_count, dtype=bool)  # True = flipped
    seen = np.zeros(face_count, dtype=bool)
    for start in range(face_count):
        if seen[start]:
            continue
        seen[start] = True
        queue = deque([start])
        while queue:
            cur = queue.popleft()
            for nxt, same in adj[cur]:
                if seen[nxt]:
                    continue
                seen[nxt] = True
                orient[nxt] = orient[cur] ^ same
                queue.append(nxt)

    f2 = f.copy()
    f2[orient] = f2[orient][:, ::-1]

    v0 = v[f2[:, 0]]
    v1 = v[f2[:, 1]]
    v2 = v[f2[:, 2]]
    cross = np.cross(v1 - v0, v2 - v0)
    signed_volume = float(np.sum(np.sum(v0 * cross, axis=1))) / 6.0

    # Flip globally to outward. Signed volume is the primary signal; for meshes with
    # open boundaries (the factory strips MH helpers after the fit) it is still dominated
    # by the intact surface, and the "away from the mesh centroid" fraction acts as a
    # tiebreaker: a standing humanoid's centroid is inside, so >50% of a correct
    # orientation points away from it.
    if signed_volume < 0.0:
        f2 = f2[:, ::-1]
        cross = -cross
    cents = v[f2].mean(axis=1)
    centroid = cents.mean(axis=0)
    away = np.sum(cross * (cents - centroid), axis=1) > 0.0
    if away.mean() < 0.5:
        f2 = f2[:, ::-1]
        cross = -cross

    normals = np.cross(v[f2[:, 1]] - v[f2[:, 0]], v[f2[:, 2]] - v[f2[:, 0]])
    normals /= (np.linalg.norm(normals, axis=1, keepdims=True) + 1e-12)
    return normals


def _ray_tri_hits(origins, dirs, tri_verts, max_t: float) -> np.ndarray:
    """Min hit distance per ray against the triangle soup (Möller–Trumbore, vectorized).
    Returns inf for rays that miss within max_t."""
    origins = np.asarray(origins, dtype=float)
    dirs = np.asarray(dirs, dtype=float)
    tri_verts = np.asarray(tri_verts, dtype=float)
    best = np.full(len(origins), np.inf)
    ray_block = 256
    tri_block = 512
    for r0 in range(0, len(origins), ray_block):
        r1 = min(r0 + ray_block, len(origins))
        o = origins[r0:r1]
        d = dirs[r0:r1]
        local_best = np.full(r1 - r0, np.inf)
        for t0 in range(0, len(tri_verts), tri_block):
            t1 = min(t0 + tri_block, len(tri_verts))
            tris = tri_verts[t0:t1]  # (T,3,3)
            v0 = tris[:, 0][None, :, :]
            v1 = tris[:, 1][None, :, :]
            v2 = tris[:, 2][None, :, :]
            e1 = v1 - v0
            e2 = v2 - v0
            p = np.cross(d[:, None, :], np.broadcast_to(e2, (r1 - r0, t1 - t0, 3)))
            det = np.sum(e1 * p, axis=2)
            inv = 1.0 / (det + 1e-12)
            s = o[:, None, :] - v0
            u = np.sum(s * p, axis=2) * inv
            q = np.cross(s, e1)
            vv = np.sum(d[:, None, :] * q, axis=2) * inv
            t = np.sum(e2 * q, axis=2) * inv
            # Two-sided test: a coincident garment (median fit distance ~0.7 mm, half its
            # surface behind the body surface) is hit on its BACK face by body-outward rays,
            # and it still hides the skin. `det` may be negative; |det| guards degenerates.
            hit = (
                (np.abs(det) > 1e-10)
                & (u >= 0.0)
                & (vv >= 0.0)
                & (u + vv <= 1.0)
                & (t > 1e-6)
                & (t <= max_t)
            )
            with np.errstate(invalid="ignore"):
                local_best = np.minimum(local_best, np.where(hit, t, np.inf).min(axis=1))
        best[r0:r1] = local_best
    return best


def _ray_tri_arghits(origins, dirs, tri_verts, max_t: float) -> tuple[np.ndarray, np.ndarray]:
    """Min hit distance and triangle index per ray. Index -1 and t=inf on miss."""
    origins = np.asarray(origins, dtype=float)
    dirs = np.asarray(dirs, dtype=float)
    tri_verts = np.asarray(tri_verts, dtype=float)
    best = np.full(len(origins), np.inf)
    arg = np.full(len(origins), -1, dtype=np.int64)
    if len(origins) == 0 or len(tri_verts) == 0:
        return best, arg
    ray_block = 256
    tri_block = 512
    for r0 in range(0, len(origins), ray_block):
        r1 = min(r0 + ray_block, len(origins))
        o = origins[r0:r1]
        d = dirs[r0:r1]
        local_best = np.full(r1 - r0, np.inf)
        local_arg = np.full(r1 - r0, -1, dtype=np.int64)
        for t0 in range(0, len(tri_verts), tri_block):
            t1 = min(t0 + tri_block, len(tri_verts))
            tris = tri_verts[t0:t1]
            v0 = tris[:, 0][None, :, :]
            v1 = tris[:, 1][None, :, :]
            v2 = tris[:, 2][None, :, :]
            e1 = v1 - v0
            e2 = v2 - v0
            p = np.cross(d[:, None, :], np.broadcast_to(e2, (r1 - r0, t1 - t0, 3)))
            det = np.sum(e1 * p, axis=2)
            inv = 1.0 / (det + 1e-12)
            s = o[:, None, :] - v0
            u = np.sum(s * p, axis=2) * inv
            q = np.cross(s, e1)
            vv = np.sum(d[:, None, :] * q, axis=2) * inv
            t = np.sum(e2 * q, axis=2) * inv
            hit = (
                (np.abs(det) > 1e-10)
                & (u >= 0.0)
                & (vv >= 0.0)
                & (u + vv <= 1.0)
                & (t > 1e-6)
                & (t <= max_t)
            )
            with np.errstate(invalid="ignore"):
                t_hit = np.where(hit, t, np.inf)
                col_best = t_hit.min(axis=1)
                col_arg = t_hit.argmin(axis=1)
            better = col_best < local_best
            local_best = np.where(better, col_best, local_best)
            local_arg = np.where(better, col_arg + t0, local_arg)
        best[r0:r1] = local_best
        arg[r0:r1] = local_arg
    return best, arg


def _lateral_footprint(
    garment_verts,
    band_lo: float,
    band_hi: float,
    *,
    height_axis: int = 1,
    lateral_axis: int = 0,
    n_slices: int = 24,
) -> np.ndarray:
    """Per-slice lateral half-extent of the garment over the band.

    issue-283: the body region a garment CLAIMS is bounded laterally by the
    garment's own silhouette — a torso garment claims the body surface it wraps,
    not the arms that hang through its vertical extent. This returns, for each
    height slice of the band, the garment's max |lateral| in that slice (falling
    back to the garment's global max for empty slices)."""
    gv = _as_np(garment_verts)
    foot = np.zeros(n_slices)
    if band_hi <= band_lo or len(gv) == 0:
        return foot
    fallback = float(np.abs(gv[:, lateral_axis]).max())
    edges = np.linspace(band_lo, band_hi, n_slices + 1)
    for k in range(n_slices):
        m = (gv[:, height_axis] >= edges[k]) & (gv[:, height_axis] < edges[k + 1])
        foot[k] = float(np.abs(gv[m, lateral_axis]).max()) if m.sum() else fallback
    return foot


def outward_raycast_coverage(
    body_verts,
    body_faces,
    garment_verts,
    garment_faces,
    band_lo: float,
    band_hi: float,
    *,
    tol: float = RAY_TOLERANCE_M,
    max_rays: int = 2048,
    height_axis: int = 1,
    lateral_axis: int = 0,
) -> tuple[float, int, int]:
    """Fraction of the body region's outward rays that hit the garment within `tol`.

    Returns (coverage_fraction, region_face_count, sampled_face_count).

    The region is the body surface the garment CLAIMS: the faces whose centroid
    height is inside the band AND whose centroid lateral coordinate is inside the
    garment's own per-slice lateral footprint (issue-283). Without the lateral
    bound the region includes the arms, which hang through every torso band and
    which no shirt without sleeves claims — a closed shell then read 14-35%
    coverage while its true claim covers >= 0.9.

    `height_axis` is the axis the region band runs along. Exported GLBs are Y-up
    (height along Y, index 1 — the default, used by the evidence module), while the
    factory stage measures the Z-up Blender scene (height along Z, index 2). The band
    values passed in must be in the caller's frame; this parameter keeps the predicate
    frame-consistent (issue-277, measured on the first gate run). The lateral axis is
    X (index 0) in both frames — the body is symmetric about the X=0 plane."""
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    gv = _as_np(garment_verts)
    gf = np.asarray(garment_faces, dtype=np.int64)

    tri_verts = v[f]
    cents = tri_verts.mean(axis=1)
    sel = (cents[:, height_axis] > band_lo) & (cents[:, height_axis] < band_hi)
    if sel.any() and band_hi > band_lo:
        footprint = _lateral_footprint(gv, band_lo, band_hi, height_axis=height_axis, lateral_axis=lateral_axis)
        lat = np.abs(cents[:, lateral_axis])
        slice_k = np.clip(
            ((cents[:, height_axis] - band_lo) / (band_hi - band_lo) * len(footprint)).astype(np.int64),
            0,
            len(footprint) - 1,
        )
        sel = sel & (lat <= footprint[slice_k])
    idx = np.where(sel)[0]
    region_count = int(sel.sum())
    if len(idx) == 0:
        return 0.0, region_count, 0
    if len(idx) > max_rays:
        step = math.ceil(len(idx) / max_rays)
        idx = idx[::step]

    normals = _orient_outward(v, f)
    origins = cents[idx] + normals[idx] * 5e-4
    dirs = normals[idx]
    garment_tris = gv[gf]
    hits = _ray_tri_hits(origins, dirs, garment_tris, max_t=tol)
    covered = int(np.isfinite(hits).sum())
    return covered / len(idx), region_count, len(idx)


def _closest_points_on_triangles(pts, tri_verts):
    """Vectorized closest point on triangle (Ericson) + squared distance.

    pts: (T,3) points (one per candidate triangle), tri_verts: (T,3,3).
    Returns (closest (T,3), dist2 (T,))."""
    a = tri_verts[:, 0]
    b = tri_verts[:, 1]
    c = tri_verts[:, 2]
    ab = b - a
    ac = c - a
    ap = pts - a
    d1 = np.sum(ab * ap, axis=1)
    d2 = np.sum(ac * ap, axis=1)
    bp = pts - b
    d3 = np.sum(ab * bp, axis=1)
    d4 = np.sum(ac * bp, axis=1)
    cp = pts - c
    d5 = np.sum(ab * cp, axis=1)
    d6 = np.sum(ac * cp, axis=1)

    # region: A
    q = np.broadcast_to(a, pts.shape).copy()
    # region: edge AB (vc <= 0, d1 >= 0, d3 <= 0)
    vc = d1 * d4 - d3 * d2
    m = (vc <= 0.0) & (d1 >= 0.0) & (d3 <= 0.0)
    t = np.where(m, d1 / np.maximum(d1 - d3, 1e-12), 0.0)
    q = np.where(m[:, None], a + ab * t[:, None], q)
    # region: B
    m = (d3 >= 0.0) & (d4 <= d3)
    q = np.where(m[:, None], b, q)
    # region: edge BC (va <= 0, d4-d3 >= 0, d5-d6 >= 0)
    va = d3 * d6 - d5 * d4
    m = (va <= 0.0) & ((d4 - d3) >= 0.0) & ((d5 - d6) >= 0.0)
    w = np.where(m, (d4 - d3) / np.maximum((d4 - d3) + (d5 - d6), 1e-12), 0.0)
    q = np.where(m[:, None], b + w[:, None] * (c - b), q)
    # region: C
    m = (d6 >= 0.0) & (d5 <= d6)
    q = np.where(m[:, None], c, q)
    # region: edge AC (vb <= 0, d2 >= 0, d6 <= 0)
    vb = d5 * d2 - d1 * d6
    m = (vb <= 0.0) & (d2 >= 0.0) & (d6 <= 0.0)
    w = np.where(m, d2 / np.maximum(d2 - d6, 1e-12), 0.0)
    q = np.where(m[:, None], a + ac * w[:, None], q)
    # region: interior
    denom = va + vb + vc
    m = denom > 1e-12
    vv = np.where(m, vb / np.maximum(denom, 1e-12), 0.0)
    ww = np.where(m, vc / np.maximum(denom, 1e-12), 0.0)
    q = np.where(m[:, None], a + ab * vv[:, None] + ac * ww[:, None], q)

    delta = pts - q
    d2q = np.sum(delta * delta, axis=1)
    return q, d2q


def _region_signed_clearance_samples(
    body_verts,
    body_faces,
    garment_verts,
    garment_faces,
    band_lo: float,
    band_hi: float,
    *,
    max_search_m: float = SIGNED_SEARCH_M,
    height_axis: int = 1,
    lateral_axis: int = 0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Shared engine for signed-clearance measurements and the body-hide mask.

    Returns (clearance_per_sample, region_fidx, face_verts, sample_normals).
    clearance_per_sample[i] is the signed clearance for sample i = the i-th vertex of
    the region_fidx[i//3]-th body face; NaN = no garment surface within max_search_m.
    See signed_clearance_report for the sign convention (BODY normal, not garment).
    """
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    gv = _as_np(garment_verts)
    gf = np.asarray(garment_faces, dtype=np.int64)

    tri_verts = v[f]
    cents = tri_verts.mean(axis=1)
    sel = (cents[:, height_axis] > band_lo) & (cents[:, height_axis] < band_hi)
    if sel.any() and band_hi > band_lo:
        footprint = _lateral_footprint(gv, band_lo, band_hi, height_axis=height_axis, lateral_axis=lateral_axis)
        lat = np.abs(cents[:, lateral_axis])
        slice_k = np.clip(
            ((cents[:, height_axis] - band_lo) / (band_hi - band_lo) * len(footprint)).astype(np.int64),
            0,
            len(footprint) - 1,
        )
        sel = sel & (lat <= footprint[slice_k])
    fidx = np.where(sel)[0]
    if len(fidx) == 0:
        return np.array([], dtype=float), fidx, np.zeros((0, 3, 3), dtype=float), np.zeros((0, 3), dtype=float)

    # Weld the garment: the GLB exporter duplicates every boundary vertex (the female
    # upper shell exports as 34,572 verts / 11,524 tris = 3 verts/tri), so nearest
    # queries run against the true surface, not the split soup. Garment NORMALS are
    # deliberately NOT used for the sign — the exported scrub shirt welds to a
    # degenerate orientation (signed volume ≈ 0, away_fraction 0.16, measured), so a
    # sign based on garment normals flips randomly. The sign comes from the BODY's
    # outward normal at the sample point instead (body flood-filled signed volumes are
    # positive and sane: 0.056 / 0.069 m³, measured).
    gw, gfw = weld_by_position(gv, gf)

    # triangle list + per-welded-vertex incident triangles (pure-numpy adjacency)
    tri_list = gw[gfw]  # (T,3,3)
    vert_to_tris: list[list[int]] = [[] for _ in range(len(gw))]
    for ti in range(len(gfw)):
        for vi in gfw[ti]:
            vert_to_tris[int(vi)].append(ti)

    # uniform grid over garment verts (cell 1 cm) — the same spatial-hash pattern the
    # file already uses in adherence_fraction / cloth_offset; no scipy dependency.
    cell = 0.01
    grid: dict[tuple[int, int, int], list[int]] = {}
    for i, p in enumerate(gw):
        key = (int(math.floor(p[0] / cell)), int(math.floor(p[1] / cell)), int(math.floor(p[2] / cell)))
        grid.setdefault(key, []).append(i)

    face_verts = v[f[fidx]]  # (F, 3, 3)
    pts = face_verts.reshape(-1, 3)  # (N, 3)
    body_normals = _orient_outward(v, f)[fidx]  # (F, 3) — body face normals
    sample_normals = np.repeat(body_normals, 3, axis=0)  # (N, 3) per (face, vertex)
    n = len(pts)
    max_cells = int(math.ceil(max_search_m / cell)) + 1

    clearance = np.full(n, np.nan)
    for block in range(0, n, 512):
        bl = pts[block : block + 512]
        bnorm = sample_normals[block : block + 512]
        nb = len(bl)
        cand_v: list[list[int]] = [[] for _ in range(nb)]
        for bi, p in enumerate(bl):
            cx, cy, cz = (
                int(math.floor(p[0] / cell)),
                int(math.floor(p[1] / cell)),
                int(math.floor(p[2] / cell)),
            )
            seen: set[int] = set()
            for r in range(0, max_cells + 1):
                found_any = False
                for dx in range(-r, r + 1):
                    for dy in range(-r, r + 1):
                        for dz in range(-r, r + 1):
                            if max(abs(dx), abs(dy), abs(dz)) != r:
                                continue
                            for j in grid.get((cx + dx, cy + dy, cz + dz), ()):
                                if j not in seen:
                                    seen.add(j)
                                    found_any = True
                if r >= 1 and found_any:
                    break
            cand_v[bi] = list(seen)
        # flatten candidates
        counts = np.array([len(c) for c in cand_v], dtype=np.int64)
        if counts.sum() == 0:
            continue
        offsets = np.concatenate(([0], np.cumsum(counts)))
        flat_c = np.concatenate([np.asarray(c, dtype=np.int64) for c in cand_v])
        # nearest garment VERTEX per body point (candidate set only)
        delta = gw[flat_c] - np.repeat(bl, counts, axis=0)
        d2v = np.sum(delta * delta, axis=1)
        # exact point-to-surface via triangles incident to the k nearest vertices
        k = 6
        best_s = np.full(nb, np.inf)
        # for each body point, its candidate triangle ids
        for bi in range(nb):
            lo, hi = int(offsets[bi]), int(offsets[bi + 1])
            if lo == hi:
                continue
            sub = np.argsort(d2v[lo:hi])[:k]
            tris: set[int] = set()
            for vi in flat_c[lo:hi][sub]:
                tris.update(vert_to_tris[int(vi)])
            if not tris:
                continue
            tarr = np.asarray(sorted(tris), dtype=np.int64)
            p3 = np.broadcast_to(bl[bi][None, :], (len(tarr), 3)).copy()
            q, d2q = _closest_points_on_triangles(p3, tri_list[tarr])
            best_j = int(np.argmin(d2q))
            if d2q[best_j] <= max_search_m * max_search_m:
                # signed distance along the BODY's outward normal: negative = the body
                # surface is OUTSIDE the garment at this point (renders in front = poke),
                # positive = garment in front of the skin, ~0 = coincident (z-fight).
                best_s[bi] = -np.dot(p3[best_j] - q[best_j], bnorm[bi])
        clearance[block : block + nb] = best_s

    return clearance, fidx, face_verts, sample_normals


def grade_front_camera_origin(
    points,
    *,
    height_axis: int = 2,
    depth_axis: int = 1,
) -> np.ndarray:
    """Blender-space camera origin matching model-vetting front framing.

    candidate-capture.ts uses PerspectiveCamera(35°) and
    candidate-capture-geometry.ts frameCameraForBounds: radius = max(size, 0.5),
    distance = radius * 2.35, eyeHeight = max(0.12 * height, 0.25), camera at
    (center.x, center.y + eyeHeight, center.z + distance) in Y-up +Z-forward
    three.js / glTF. Blender create_human is Z-up −Y-forward; the exporter maps
    (bx, by, bz) → glTF (bx, bz, −by). Invert that mapping after framing.

    HB-07 attempt-2 probe: axis-aligned depth_axis=1 rays sit 4.8° off the
    capture camera at the child's collar, enough that the parallel behind-test
    hits the shirt back panel while the camera ray hits only MASK faces.
    """
    p = _as_np(points)
    if len(p) == 0:
        origin = np.zeros(3)
        origin[depth_axis] = -1.0
        return origin
    # capture Y-up +Z-forward from Blender Z-up −Y-forward
    cap = np.empty_like(p)
    lateral = 0 if 0 not in (height_axis, depth_axis) else (1 if height_axis != 1 and depth_axis != 1 else 2)
    cap[:, 0] = p[:, lateral]
    cap[:, 1] = p[:, height_axis]
    cap[:, 2] = -p[:, depth_axis]
    mn = cap.min(axis=0)
    mx = cap.max(axis=0)
    size = mx - mn
    # candidate-capture.ts scales height to 2.2 m BEFORE framing; the 0.25 m
    # eyeHeight floor is applied in that scaled space (child 1.27 m hits the
    # floor unscaled and would put the camera 10 cm too high).
    scale = 2.2 / max(float(size[1]), 0.001)
    size_s = size * scale
    center_s = ((mn + mx) * 0.5) * scale
    # feet-on-ground: capture min.y = 0 ⇒ center.y = size.y/2 after translate
    center_s = np.array([0.0, float(size_s[1]) * 0.5, 0.0])
    radius = float(max(size_s[0], size_s[1], size_s[2], 0.5))
    distance = radius * 2.35
    eye_height = max(float(size_s[1]) * 0.12, 0.25)
    cam_s = np.array([center_s[0], center_s[1] + eye_height, center_s[2] + distance])
    # invert feet-on-ground + scale: capture = export * scale + (-center.xz, -min.y, …)
    trans = np.array([-((mn[0] + mx[0]) * 0.5) * scale, -mn[1] * scale, -((mn[2] + mx[2]) * 0.5) * scale])
    cam_cap = (cam_s - trans) / scale
    origin = np.zeros(3)
    origin[lateral] = cam_cap[0]
    origin[height_axis] = cam_cap[1]
    origin[depth_axis] = -cam_cap[2]
    return origin


def grade_front_camera_frame(
    points,
    *,
    height_axis: int = 2,
    depth_axis: int = 1,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Blender-space (origin, look_at, up) matching frameCameraForBounds.

    lookAt in capture space is (center.x, center.y + 0.08 H, center.z).
    up is capture +Y → Blender height_axis.
    """
    origin = grade_front_camera_origin(points, height_axis=height_axis, depth_axis=depth_axis)
    p = _as_np(points)
    if len(p) == 0:
        look = origin.copy()
        look[depth_axis] = origin[depth_axis] + 1.0
        up = np.zeros(3)
        up[height_axis] = 1.0
        return origin, look, up
    lateral = 0 if 0 not in (height_axis, depth_axis) else (1 if height_axis != 1 and depth_axis != 1 else 2)
    cap = np.empty_like(p)
    cap[:, 0] = p[:, lateral]
    cap[:, 1] = p[:, height_axis]
    cap[:, 2] = -p[:, depth_axis]
    mn = cap.min(axis=0)
    mx = cap.max(axis=0)
    size = mx - mn
    scale = 2.2 / max(float(size[1]), 0.001)
    size_s = size * scale
    center_s = np.array([0.0, float(size_s[1]) * 0.5, 0.0])
    look_s = np.array([center_s[0], center_s[1] + float(size_s[1]) * 0.08, center_s[2]])
    trans = np.array(
        [-((mn[0] + mx[0]) * 0.5) * scale, -mn[1] * scale, -((mn[2] + mx[2]) * 0.5) * scale]
    )
    look_cap = (look_s - trans) / scale
    look = np.zeros(3)
    look[lateral] = look_cap[0]
    look[height_axis] = look_cap[1]
    look[depth_axis] = -look_cap[2]
    up = np.zeros(3)
    up[height_axis] = 1.0
    return origin, look, up


def screen_space_hidden_first_hits(
    body_verts,
    body_faces,
    hidden_fidx: np.ndarray,
    occluder_verts,
    occluder_faces,
    *,
    height_axis: int = 2,
    depth_axis: int = 1,
    resolution: int = 4096,
    fov_deg: float = 35.0,
    max_t: float = 20.0,
) -> np.ndarray:
    """HB-07 attempt 3 — un-hide hidden faces that are the FIRST hit of a
    capture-camera pixel ray (screen-space), not centroid rays.

    Attempt-3 probe: sleeve hem bg pixels are almost all miss (empty opening);
    neckline is mixed miss + hidden_upper MASK prim4. Centroid rays never hit
    those sleeve pixels. A pixel whose first GLB hit is a hidden face currently
    renders the capture clear colour; un-hiding it fills the pixel with skin.

    Attempt-5 probe (live attempt-4 GLB): remaining see-through is prim4
    face 79 (sleeve-L, 3 px) and face 190 (sleeve-R, 4 px). The 1024 bbox
    grid had 4.00×3.99 px spacing; 6 samples fell in each face's NDC
    triangle, but the first-hit occluder (visible body) won on most of
    those samples (1.5 mm closer). Capture-aligned 4096 pixel centres are
    the same rule at the instrument's sample locations.
    """
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    fidx = np.asarray(hidden_fidx, dtype=np.int64)
    out = np.zeros(len(fidx), dtype=bool)
    if len(fidx) == 0:
        return out
    aabb_pts = [v]
    ov = _as_np(occluder_verts)
    of = np.asarray(occluder_faces, dtype=np.int64)
    if len(ov):
        aabb_pts.append(ov)
    origin, look, up = grade_front_camera_frame(
        np.concatenate(aabb_pts, axis=0), height_axis=height_axis, depth_axis=depth_axis
    )
    forward = look - origin
    fn = np.linalg.norm(forward) + 1e-12
    forward = forward / fn
    right = np.cross(forward, up)
    rn = np.linalg.norm(right) + 1e-12
    right = right / rn
    up_w = np.cross(right, forward)
    un = np.linalg.norm(up_w) + 1e-12
    up_w = up_w / un
    tan_half = math.tan(math.radians(fov_deg) * 0.5)
    hidden_tris = v[f[fidx]]
    occ_tris = ov[of] if len(ov) and len(of) else np.zeros((0, 3, 3))
    # Project hidden verts to NDC to bound the raster (not centroid rays —
    # every pixel whose centre sits in that bbox is unprojected).
    hv = hidden_tris.reshape(-1, 3)
    rel = hv - origin[None, :]
    zc = rel @ forward
    xc = rel @ right
    yc = rel @ up_w
    zc = np.maximum(zc, 1e-6)
    ndc_x = xc / (zc * tan_half)
    ndc_y = yc / (zc * tan_half)
    x0 = max(-1.0, float(ndc_x.min()) - 0.02)
    x1 = min(1.0, float(ndc_x.max()) + 0.02)
    y0 = max(-1.0, float(ndc_y.min()) - 0.02)
    y1 = min(1.0, float(ndc_y.max()) + 0.02)
    # Capture pixel centres: ndc = ((i+0.5)/R)*2-1. A bbox linspace at
    # resolution 1024 was 4 px and missed the remaining sleeve centres.
    i0 = max(0, int(math.floor((x0 + 1.0) * 0.5 * resolution)))
    i1 = min(resolution - 1, int(math.ceil((x1 + 1.0) * 0.5 * resolution)))
    j0 = max(0, int(math.floor((y0 + 1.0) * 0.5 * resolution)))
    j1 = min(resolution - 1, int(math.ceil((y1 + 1.0) * 0.5 * resolution)))
    xs = ((np.arange(i0, i1 + 1, dtype=float) + 0.5) / resolution) * 2.0 - 1.0
    ys = ((np.arange(j0, j1 + 1, dtype=float) + 0.5) / resolution) * 2.0 - 1.0
    if len(xs) == 0 or len(ys) == 0:
        return out
    grid_x, grid_y = np.meshgrid(xs, ys)
    ndc = np.stack([grid_x.ravel(), grid_y.ravel()], axis=1)
    dirs = forward[None, :] + ndc[:, 0:1] * tan_half * right[None, :] + ndc[:, 1:2] * tan_half * up_w[None, :]
    dirs = dirs / (np.linalg.norm(dirs, axis=1, keepdims=True) + 1e-12)
    origins = np.broadcast_to(origin[None, :], (len(dirs), 3)).copy()
    t_h, i_h = _ray_tri_arghits(origins, dirs, hidden_tris, max_t)
    hit_h = np.isfinite(t_h)
    if not hit_h.any():
        return out
    o2 = origins[hit_h]
    d2 = dirs[hit_h]
    t2 = t_h[hit_h]
    i2 = i_h[hit_h]
    if len(occ_tris):
        t_o = _ray_tri_hits(o2, d2, occ_tris, max_t)
        first = t2 < t_o
    else:
        first = np.ones(len(t2), dtype=bool)
    for idx in np.unique(i2[first]):
        if idx >= 0:
            out[int(idx)] = True
    return out


def render_hole_columns(
    body_verts,
    body_faces,
    region_fidx: np.ndarray,
    garment_verts,
    garment_faces,
    *,
    height_axis: int = 1,
    depth_axis: int = 2,
    max_t: float = 0.5,
    camera_origin=None,
) -> np.ndarray:
    """HB-07 — viewer-ray render holes behind hidden body faces.

    A discarded (alpha-0 hide-mask) body face renders as the capture background
    wherever the viewer ray through its centroid meets NO garment surface in
    front and the first non-hidden surface behind it is bare SKIN rather than
    cloth (measured 2026-09-11 on mpfb-peds-patient-child: 323 clean
    hidden-first skin-behind columns, 186 collar + 137 sleeve, gaps 8-92 mm at
    p50 75 mm — the round-7 refinement un-hides these because its behind test
    casts against the OUTER-facing garment subset only, and an open collar/hem
    ring has no outer-facing cloth behind its own discarded ring).

    When camera_origin is set (Blender-space, from grade_front_camera_origin),
    each centroid shoots toward that camera and opposite — the isolated-grade
    front rays — instead of a parallel depth_axis column. Attempt 2 probe:
    parallel depth_axis=1 is 4.8° off those rays at the child collar.

    Returns a boolean per region face: True = the centroid column is a render
    hole (hidden-first, visible-behind is skin, no garment surface behind the
    skin within max_t). Columns whose visible-behind is the garment itself, or
    that have garment behind the skin, are NOT holes — un-hiding those is the
    round-7 sawtooth fix and must keep working.
    """
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    gv = _as_np(garment_verts)
    gf = np.asarray(garment_faces, dtype=np.int64)
    fidx = np.asarray(region_fidx, dtype=np.int64)
    if len(fidx) == 0:
        return np.zeros(0, dtype=bool)
    gw, gfw = weld_by_position(gv, gf)
    garment_tris = gw[gfw]
    body_tris = v[f]
    cents = body_tris[fidx].mean(axis=1)
    n = len(fidx)
    cam = None if camera_origin is None else np.asarray(camera_origin, dtype=float).reshape(3)
    hole = np.zeros(n, dtype=bool)
    for block in range(0, n, 256):
        bl = cents[block : block + 256]
        nb = len(bl)
        if cam is not None:
            dirs = cam[None, :] - bl
            nrm = np.linalg.norm(dirs, axis=1, keepdims=True) + 1e-12
            dirs = dirs / nrm
            back_dirs = -dirs
        else:
            view = np.zeros(3)
            view[depth_axis] = -1.0
            back = np.zeros(3)
            back[depth_axis] = 1.0
            dirs = np.tile(view, (nb, 1))
            back_dirs = np.tile(back, (nb, 1))
        origins = bl + dirs * 1e-4
        front = _ray_tri_hits(origins, dirs, garment_tris, max_t)
        covered = np.isfinite(front)
        back_origins = bl + back_dirs * 1e-4
        behind = _ray_tri_hits(back_origins, back_dirs, garment_tris, max_t)
        hole[block : block + nb] = ~covered & ~np.isfinite(behind)
    return hole


def body_hide_mask(
    body_verts,
    body_faces,
    garment_verts,
    garment_faces,
    band_lo: float,
    band_hi: float,
    *,
    hide_epsilon_m: float = HIDE_EPSILON_M,
    max_search_m: float = SIGNED_SEARCH_M,
    height_axis: int = 1,
    lateral_axis: int = 0,
) -> dict:
    """issue-285 — the body-part-hiding fix (what the §6s research named).

    A body-derived cover shell offset along vertex normals SELF-INTERSECTS at the
    concave hip/waist crease (measured: 34.5% of the female upper's claim region is
    within 3 mm of the shell surface, exactly at the flanks / hem / neck the pixels
    show skin through). NO outward offset fixes this — offsetting a concave/undercut
    surface folds regardless of direction or magnitude, and a magnitude that clears
    every vertex balloons the garment (#121). The industry answer is to hide the body
    under the garment (body-part hiding / alpha mask), which has no such failure mode.

    Returns a per-body-face boolean mask: faces to HIDE (assign an invisible material)
    because they poke through or z-fight the garment. A face is hidden when any of its
    three vertex samples has signed clearance < hide_epsilon_m (negative = renders in
    front of the garment; sub-epsilon = coincident / z-fight). Faces with no garment
    surface within max_search_m are NOT hidden (the garment is not there).

    Deterministic, pure numpy, winding-free — the Blender stage consumes this mask to
    paint material regions, and the evidence test asserts the mask covers the pokes on
    the shipped GLBs.
    """
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    clearance, fidx, _face_verts, _normals = _region_signed_clearance_samples(
        body_verts, body_faces, garment_verts, garment_faces, band_lo, band_hi,
        max_search_m=max_search_m, height_axis=height_axis, lateral_axis=lateral_axis,
    )
    n_faces = len(f)
    mask = np.zeros(n_faces, dtype=bool)
    region_mask = np.zeros(n_faces, dtype=bool)
    if len(fidx) == 0 or len(clearance) == 0:
        return {
            "hideMask": mask,
            "hiddenFaceCount": 0,
            "regionFaceCount": 0,
            "regionBandY": [band_lo, band_hi],
            "hideEpsilonMeters": hide_epsilon_m,
        }
    region_mask[fidx] = True
    per_face = clearance.reshape(len(fidx), 3).min(axis=1)  # NaN-safe (NaN < eps = False)
    hide = per_face < hide_epsilon_m
    mask[fidx[hide]] = True
    return {
        "hideMask": mask,
        "hiddenFaceCount": int(hide.sum()),
        "regionFaceCount": int(len(fidx)),
        "regionBandY": [band_lo, band_hi],
        "hideEpsilonMeters": hide_epsilon_m,
    }


# phys-neck-h5 C2 second/third disjuncts need reference directions.
# NECKLINE_TQ_AXIS: unit vector from the model toward the three_quarter
# capture camera (h5/tq-axis-probe.ts through the instrument's loadScene:
# camPos (3.7224, 1.3640, 3.7224), axis (0.707008, 0.016714, 0.707008) —
# IDENTICAL for physician and nurse, so one constant serves both bodies).
# Provenance: producer frameCameraForBounds(view="three_quarter") in
# apps/arena/model-vetting-studio/src/candidate-capture-geometry.ts
# (camera at center + (0.72d, eyeHeight, 0.72d)); direction is invariant
# under loadScene's uniform scale + translation, hence usable in GLB space.
NECKLINE_TQ_AXIS = (0.707008, 0.016714, 0.707008)
# phys-neck Route B (h4) — un-hide the scrub-shirt V opening on the SHIPPED bytes.
# Origin offset: below the measured median garment fit distance (~0.7 mm,
# module docstring / CLOTH_STANDOFF_M comment) so a covered region still
# registers its garment hit, and above the _ray_tri_hits self-hit guard
# (t > 1e-6) so the source face's own plane never counts.
NECKLINE_ORIGIN_EPS_M = 0.0001
# Front-centre strip: |x| < k * shirt half-width. k = 0.25 (the central half
# of the shirt half-width): the recorded physician hidden set spans the
# central V (h2 1-component bbox) while the shirt hem corners are excluded
# from the floor measurement.
NECKLINE_CENTRE_FRACTION = 0.25
# Occluder search: the scene is one body plus its garments; a 10 m band is
# effectively unbounded (whole-figure rays) while staying finite for the
# vectorized intersector.
NECKLINE_RAY_MAX_M = 10.0


# Neck column the V opens onto: skin verts up to this far below the shirt top
# (the collar/neck column on both bodies spans shoulder line to jaw; the 10 cm
# band stays below the jaw on the measured bodies — physician shirt top
# 1.4883 m, nurse 1.5251 m, jaw/teeth band above 1.51/1.55 m).
NECKLINE_NECK_BAND_M = 0.10
# H6 C1: per-tri sample spread off the shared edges (super-ceo-cap17 h6
# ruling). The single centroid ray can graze an overhang (chin/collar fold)
# while the camera sees other points of the same tri (h5 residual: all
# hidden_upper prim #1 top-of-V strip). 5% inset clears the shared edge so a
# neighbour's edge does not self-occlude; NOT tuned to a residual.
NECKLINE_SAMPLE_INSET = 0.05


# kevin-collar S3 — grading-camera positions for the opening-edge pass.
# Replica of frameCameraForBounds in
# apps/arena/model-vetting-studio/src/candidate-capture-geometry.ts, evaluated
# on the candidate file's own POSITION bounds: no body-specific constants.
# Direction from a surface point toward these positions is invariant under
# loadScene's uniform scale + translation (same argument as NECKLINE_TQ_AXIS),
# hence usable in GLB space.
EDGE_KNOWN_VIEWS = ("front", "side", "three_quarter")


def grading_camera_positions(all_verts_list, views=("front", "three_quarter")):
    """Camera positions of the grading instrument in GLB coordinates.

    all_verts_list: every mesh POSITION array of the candidate file.
    views: subset of EDGE_KNOWN_VIEWS. Returns {view: (3,) float array}.
    Pure numpy, deterministic, body-independent.
    """
    for v in views:
        if v not in EDGE_KNOWN_VIEWS:
            raise ValueError(f"grading_camera_positions: unknown view {v!r}; want one of {EDGE_KNOWN_VIEWS}")
    stacked = np.concatenate([np.asarray(v, dtype=float).reshape(-1, 3) for v in all_verts_list], axis=0)
    lo = stacked.min(axis=0)
    hi = stacked.max(axis=0)
    center = (lo + hi) * 0.5
    size = hi - lo
    radius = float(max(size[0], size[1], size[2], 0.5))
    distance = radius * 2.35
    eye_height = max(float(size[1]) * 0.12, 0.25)
    out = {}
    if "front" in views:
        out["front"] = np.array([center[0], center[1] + eye_height, center[2] + distance])
    if "side" in views:
        out["side"] = np.array([center[0] + distance, center[1] + eye_height, center[2]])
    if "three_quarter" in views:
        out["three_quarter"] = np.array(
            [center[0] + distance * 0.72, center[1] + eye_height, center[2] + distance * 0.72]
        )
    return out


def uncovered_edge_hidden_triangles(
    hidden_verts,
    hidden_faces,
    base_uncovered,
    floor_y,
    shirt_verts,
    shirt_faces,
    visible_body_verts_faces,
    cam_positions,
    lab_coat_verts=None,
    lab_coat_faces=None,
    *,
    origin_eps_m: float = NECKLINE_ORIGIN_EPS_M,
    sample_inset: float = NECKLINE_SAMPLE_INSET,
) -> dict:
    """kevin-collar S3 — opening-edge triangles the fixed axes graze.

    Candidates: in-band (centroid above floor_y, the SAME band the base
    neckline pass uses, so foot/lower exclusion still follows from height)
    triangles the base pass kept. A candidate is uncovered when ANY of the
    7 sample points (3 inset vertices, 3 edge midpoints, centroid — the same
    set as the base pass) has a clear ray toward ANY grading-camera position:
    no occluder hit (shirt, lab coat when present, every visible body prim;
    the hidden prim itself is never an occluder) closer than the camera.
    Cameras sit outside the model, so a clear ray means the triangle shows
    through a garment opening from a grading view.

    Pure numpy, deterministic (no randomness; input-order stable).
    """
    hv = _as_np(hidden_verts)
    hf = np.asarray(hidden_faces, dtype=np.int64).reshape(-1, 3)
    base = np.asarray(base_uncovered, dtype=bool).reshape(-1)
    if len(hf) == 0:
        raise ValueError("uncovered_edge_hidden_triangles: no hidden faces")
    if base.shape != (len(hf),):
        raise ValueError("uncovered_edge_hidden_triangles: base_uncovered length mismatch")
    if not cam_positions:
        raise ValueError("uncovered_edge_hidden_triangles: no camera positions")

    tri = hv[hf]  # (T,3,3)
    centroids = tri.mean(axis=1)
    in_band = centroids[:, 1] > float(floor_y)
    candidate = in_band & ~base

    v0, v1, v2 = tri[:, 0], tri[:, 1], tri[:, 2]
    inset = float(sample_inset)
    s0 = v0 + inset * (centroids - v0)
    s1 = v1 + inset * (centroids - v1)
    s2 = v2 + inset * (centroids - v2)
    m01 = (v0 + v1) * 0.5
    m12 = (v1 + v2) * 0.5
    m20 = (v2 + v0) * 0.5
    samples = np.stack([s0, s1, s2, m01, m12, m20, centroids], axis=1)  # (T,7,3)

    occluder_blocks = [np.asarray(shirt_verts, dtype=float)[np.asarray(shirt_faces, dtype=np.int64).reshape(-1, 3)]]
    if lab_coat_verts is not None and lab_coat_faces is not None:
        occluder_blocks.append(
            np.asarray(lab_coat_verts, dtype=float)[np.asarray(lab_coat_faces, dtype=np.int64).reshape(-1, 3)]
        )
    for body_verts, body_faces in visible_body_verts_faces:
        occluder_blocks.append(
            np.asarray(body_verts, dtype=float)[np.asarray(body_faces, dtype=np.int64).reshape(-1, 3)]
        )
    occluders = np.concatenate(occluder_blocks, axis=0) if len(occluder_blocks) > 1 else occluder_blocks[0]

    edge = np.zeros(len(hf), dtype=bool)
    per_view_clear = {}
    flat = samples.reshape(-1, 3)
    for name, campos in cam_positions.items():
        campos = np.asarray(campos, dtype=float).reshape(3)
        to_cam = campos[None, :] - flat
        dist = np.linalg.norm(to_cam, axis=1)
        dist = np.where(dist < 1e-9, 1e-9, dist)
        dirs = to_cam / dist[:, None]
        origins = flat + dirs * float(origin_eps_m)
        max_t = float(dist.max())
        hits = _ray_tri_hits(origins, dirs, occluders, max_t)
        clear = (hits > dist).reshape(-1, 7).any(axis=1)
        per_view_clear[str(name)] = int((candidate & clear).sum())
        edge = edge | (candidate & clear)

    return {
        "uncovered": edge,
        "uncoveredCount": int(edge.sum()),
        "triangleCount": int(len(hf)),
        "candidateCount": int(candidate.sum()),
        "perViewClearCount": per_view_clear,
        "samplePointsPerTri": 7,
        "sampleInset": float(sample_inset),
        "info": {
            "floorYM": float(floor_y),
            "originEpsM": float(origin_eps_m),
            "occluderTriangles": int(len(occluders)),
            "cameras": {str(k): [float(x) for x in np.asarray(v, dtype=float).reshape(3)] for k, v in cam_positions.items()},
        },
    }


def uncovered_neckline_hidden_triangles(
    hidden_verts,
    hidden_faces,
    hidden_normals,
    shirt_verts,
    shirt_faces,
    visible_body_verts_faces,
    lab_coat_verts=None,
    lab_coat_faces=None,
    *,
    eyelash_zc: float,
    teeth_zc: float,
    neck_band_m: float = NECKLINE_NECK_BAND_M,
    centre_fraction: float = NECKLINE_CENTRE_FRACTION,
    origin_eps_m: float = NECKLINE_ORIGIN_EPS_M,
    ray_max_m: float = NECKLINE_RAY_MAX_M,
) -> dict:
    """phys-neck Route B — which openclinxr_hidden_* triangles are uncovered skin.

    Scope (phys-neck-h5 C1): EVERY openclinxr_hidden_* primitive (upper,
    orphan, any variant) — the caller passes each hidden prim; the V band
    expression admits only neckline triangles, so lower/foot exclusion follows
    from height, never from a prefix list.

    A hidden triangle is UNCOVERED when (a) its centroid sits above the
    scrub shirt's lowest front-centre vertex (the V band) and (b) ANY of the
    per-tri 7-point sample set passes one of: (1) a ray from the sample along
    the triangle's OWN outward normal hits none of the occluders (scrub
    shirt, lab coat when present, visible body); (2) [h5 C2] the normal
    points frontward (normal . front > 0) AND the front-axis ray from the
    sample is clear; (3) [h5 C2 tq fallback] the normal points toward the
    three_quarter camera (normal . tq > 0) AND the tq-axis ray
    (NECKLINE_TQ_AXIS, measured through the instrument) from the sample is
    clear. The 7 samples [h6 C1] are the 3 vertices each inset 5% toward the
    centroid (p = v + 0.05*(c - v), NECKLINE_SAMPLE_INSET, off the shared
    edges so a neighbour's edge does not self-occlude), the 3 edge midpoints,
    and the centroid; the band test stays on the CENTROID (expression
    UNCHANGED). Disjuncts (2)-(3) cover V triangles whose own-normal ray
    grazes a neighbour (chin, collar fold) while a flatter view is clear;
    the sample set covers tris where only the centroid ray grazes.

    Direction (not global +Z): the normal is the area-weighted vertex-normal
    mean (the NORMAL attribute is authored outward, so no winding trust is
    needed). A global +Z ray from the nape would pass through the V and
    wrongly un-hide the back of the neck (h4 ruling V1).

    Front (+z vs -z) is measured from the body, not assumed: the eyelash and
    fitted-teeth meshes sit on the face, so front = the side of the neck-skin
    depth centroid they fall on. The two witnesses must agree.

    Pure numpy, deterministic (no randomness; input-order stable).
    """
    hv = _as_np(hidden_verts)
    hf = np.asarray(hidden_faces, dtype=np.int64).reshape(-1, 3)
    hn = _as_np(hidden_normals)
    sv = _as_np(shirt_verts)
    sf = np.asarray(shirt_faces, dtype=np.int64).reshape(-1, 3)

    if len(hf) == 0:
        raise ValueError("uncovered_neckline_hidden_triangles: no hidden faces")
    if len(sf) == 0:
        raise ValueError("uncovered_neckline_hidden_triangles: no shirt faces")

    # Front direction, measured from the body: the neck column just below the
    # shirt top (median z: robust to the jaw front entering the band top).
    skin_all = np.concatenate(
        [_as_np(body_verts) for body_verts, _body_faces in visible_body_verts_faces]
    )
    shirt_top = float(sv[:, 1].max())
    neck_sel = (skin_all[:, 1] >= shirt_top - neck_band_m) & (skin_all[:, 1] <= shirt_top)
    if not bool(neck_sel.any()):
        raise ValueError("uncovered_neckline_hidden_triangles: empty neck column")
    neck_zc = float(np.median(skin_all[neck_sel, 2]))
    neck_n = int(neck_sel.sum())
    witness = {"eyelash": float(eyelash_zc), "teeth": float(teeth_zc), "neckSkin": neck_zc}
    signs = {
        "eyelash": 1 if witness["eyelash"] > neck_zc else (-1 if witness["eyelash"] < neck_zc else 0),
        "teeth": 1 if witness["teeth"] > neck_zc else (-1 if witness["teeth"] < neck_zc else 0),
    }
    if signs["eyelash"] == 0 or signs["teeth"] == 0 or signs["eyelash"] != signs["teeth"]:
        raise ValueError(f"uncovered_neckline_hidden_triangles: facial witnesses disagree {witness}")
    front_sign = signs["eyelash"]

    # V band floor: lowest front-centre shirt vertex. Front-centre is an
    # expression over the shirt's own verts: |x| < k * shirt half-width and
    # in front of the shirt depth centroid. glTF is Y-up; front uses the
    # measured sign above.
    half_width = float(np.abs(sv[:, 0]).max())
    depth_centroid = float(sv[:, 2].mean())
    if front_sign > 0:
        frontward = sv[:, 2] > depth_centroid
    else:
        frontward = sv[:, 2] < depth_centroid
    strip = (np.abs(sv[:, 0]) < centre_fraction * half_width) & frontward
    if not bool(strip.any()):
        raise ValueError("uncovered_neckline_hidden_triangles: empty front-centre strip")
    floor_y = float(sv[strip, 1].min())

    # Per-triangle outward normals from the authored vertex normals.
    tri = hv[hf]  # (T,3,3)
    centroids = tri.mean(axis=1)
    corner_normals = hn[hf]  # (T,3,3)
    face_normals = corner_normals.sum(axis=1)
    lengths = np.linalg.norm(face_normals, axis=1)
    degenerate = lengths < 1e-12
    face_normals = face_normals / np.where(degenerate[:, None], 1.0, lengths[:, None])

    in_band = centroids[:, 1] > floor_y

    # H6 C1: per-tri 7-point sample set — 3 inset vertices, 3 edge
    # midpoints, centroid. Band test stays on the centroid above.
    v0, v1, v2 = tri[:, 0], tri[:, 1], tri[:, 2]
    inset = float(NECKLINE_SAMPLE_INSET)
    s0 = v0 + inset * (centroids - v0)
    s1 = v1 + inset * (centroids - v1)
    s2 = v2 + inset * (centroids - v2)
    m01 = (v0 + v1) * 0.5
    m12 = (v1 + v2) * 0.5
    m20 = (v2 + v0) * 0.5
    samples = np.stack([s0, s1, s2, m01, m12, m20, centroids], axis=1)  # (T,7,3)
    flat = samples.reshape(-1, 3)
    nflat = np.repeat(face_normals, 7, axis=0)

    # Occluders: shirt + lab coat (when present) + every visible body prim.
    occluder_blocks = [sv[sf]]
    if lab_coat_verts is not None and lab_coat_faces is not None:
        occluder_blocks.append(
            _as_np(lab_coat_verts)[np.asarray(lab_coat_faces, dtype=np.int64).reshape(-1, 3)]
        )
    for body_verts, body_faces in visible_body_verts_faces:
        occluder_blocks.append(
            _as_np(body_verts)[np.asarray(body_faces, dtype=np.int64).reshape(-1, 3)]
        )
    occluders = np.concatenate(occluder_blocks, axis=0) if len(occluder_blocks) > 1 else occluder_blocks[0]

    origins = flat + nflat * origin_eps_m
    hits = _ray_tri_hits(origins, nflat, occluders, ray_max_m)
    own_clear = (~np.isfinite(hits)).reshape(-1, 7).any(axis=1)

    # H5 C2 second disjunct: the V opening faces front, so a frontward-facing
    # triangle whose own-normal ray grazes a neighbour is still uncovered
    # skin when the straight-front ray from ANY sample is clear. Front is
    # the measured sign (not global +Z): front axis = (0, 0, front_sign).
    front_axis = np.array([0.0, 0.0, float(front_sign)])
    front_facing = face_normals[:, 2] * float(front_sign) > 0.0
    front_origins = flat + front_axis[None, :] * origin_eps_m
    front_dirs = np.broadcast_to(front_axis[None, :], flat.shape).copy()
    front_hits = _ray_tri_hits(front_origins, front_dirs, occluders, ray_max_m)
    front_clear_any = (~np.isfinite(front_hits)).reshape(-1, 7).any(axis=1)

    # H5 C2 tq fallback: same test along the three_quarter view axis
    # (constant measured through the instrument; body-independent).
    tq_axis = np.array([float(c) for c in NECKLINE_TQ_AXIS])
    tq_axis = tq_axis / (np.linalg.norm(tq_axis) + 1e-12)
    tq_facing = face_normals @ tq_axis > 0.0
    tq_origins = flat + tq_axis[None, :] * origin_eps_m
    tq_dirs = np.broadcast_to(tq_axis[None, :], flat.shape).copy()
    tq_hits = _ray_tri_hits(tq_origins, tq_dirs, occluders, ray_max_m)
    tq_clear_any = (~np.isfinite(tq_hits)).reshape(-1, 7).any(axis=1)

    uncovered = (
        in_band
        & (own_clear | (front_facing & front_clear_any) | (tq_facing & tq_clear_any))
        & ~degenerate
    )
    return {
        "uncovered": uncovered,
        "uncoveredCount": int(uncovered.sum()),
        "triangleCount": int(len(hf)),
        "inBandCount": int(in_band.sum()),
        "ownClearCount": int((in_band & own_clear).sum()),
        "frontFacingCount": int((in_band & front_facing).sum()),
        "frontClearCount": int((in_band & front_facing & front_clear_any).sum()),
        "tqFacingCount": int((in_band & tq_facing).sum()),
        "tqClearCount": int((in_band & tq_facing & tq_clear_any).sum()),
        "tqOnlyCount": int((in_band & ~own_clear & ~(front_facing & front_clear_any) & (tq_facing & tq_clear_any)).sum()),
        "degenerateCount": int(degenerate.sum()),
        "samplePointsPerTri": 7,
        "sampleInset": float(NECKLINE_SAMPLE_INSET),
        "info": {
            "frontSign": int(front_sign),
            "eyelashZc": witness["eyelash"],
            "teethZc": witness["teeth"],
            "neckSkinZc": witness["neckSkin"],
            "neckSkinN": neck_n,
            "neckBandM": float(neck_band_m),
            "shirtTopM": shirt_top,
            "shirtHalfWidthM": half_width,
            "shirtDepthCentroidM": depth_centroid,
            "shirtFrontCentreFloorM": floor_y,
            "centreFraction": float(centre_fraction),
            "originEpsM": float(origin_eps_m),
            "rayMaxM": float(ray_max_m),
            "occluderTriangles": int(len(occluders)),
        },
    }


# kevin-collar S6 — opening band filter (generalized; no body-specific input).
#
# The openings-spec moved set can reach far beyond the garment openings (the
# edge pass moves kept in-band triangles with a clear ray to a grading
# camera, wherever they sit). The band keeps the moved tris near a garment
# opening boundary loop and drops the rest. Loops come from the moved set's
# own boundary geometry; selection thresholds come from the garment's own
# verts (shirt top = max shirt y, half-width = max |shirt x|); distances are
# metres from tri centroid to the nearest loop segment. No camera input.
OPENING_BAND_LATERAL_FRACTION = 2.0 / 3.0
OPENING_BAND_TOP_MARGIN_M = 0.03


def moved_set_boundary_loops(moved_verts, moved_faces) -> list:
    """Boundary loops of the moved set (position-welded), each with its edge
    list, welded points and centroid. Deterministic (input-order stable)."""
    v = _as_np(moved_verts)
    f = np.asarray(moved_faces, dtype=np.int64).reshape(-1, 3)
    uw, inv = weld_by_position(v, f)
    edge_count: dict[tuple[int, int], int] = {}
    for tri in inv:
        for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
            e = (int(min(a, b)), int(max(a, b)))
            edge_count[e] = edge_count.get(e, 0) + 1
    bedges = [e for e, c in edge_count.items() if c == 1]
    parent: dict[int, int] = {}

    def find(a):
        while parent.get(a, a) != a:
            a = parent[a] = parent.get(parent[a], parent[a])
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    for a, b in bedges:
        union(a, b)
    comp: dict[int, list] = {}
    for a, b in bedges:
        comp.setdefault(find(a), []).append((a, b))
    loops = []
    for edges in comp.values():
        vs = set()
        for a, b in edges:
            vs.add(a)
            vs.add(b)
        pts = uw[list(vs)]
        loops.append({"edges": edges, "welded": uw, "points": pts, "centroid": pts.mean(axis=0)})
    return loops


def select_opening_loops(loops, *, shirt_top_m: float, shirt_half_width_m: float) -> dict:
    """Pick the collar/V loop and the two sleeve-hem loops from the moved-set
    boundary loops. Collar: longest loop central (|cx| < 2/3 half-width) near
    the shirt top (cy > top - 3 cm). Sleeves: longest loops each side at or
    beyond ±2/3 half-width (+x = sleeveR, -x = sleeveL by world x-sign).
    Every threshold derives from the garment's own verts. Refuses loudly when
    a category has no loop."""
    lat = OPENING_BAND_LATERAL_FRACTION * float(shirt_half_width_m)
    top = float(shirt_top_m) - OPENING_BAND_TOP_MARGIN_M
    collar_cand = [l for l in loops if abs(float(l["centroid"][0])) < lat and float(l["centroid"][1]) > top]
    sleeve_r_cand = [l for l in loops if float(l["centroid"][0]) >= lat]
    sleeve_l_cand = [l for l in loops if float(l["centroid"][0]) <= -lat]
    missing = []
    if not collar_cand:
        missing.append("collar")
    if not sleeve_r_cand:
        missing.append("sleeveR")
    if not sleeve_l_cand:
        missing.append("sleeveL")
    if missing:
        raise ValueError(
            "select_opening_loops: no boundary loop for %s "
            "(loops=%d lateral=%.4f top=%.4f)" % (",".join(missing), len(loops), lat, top)
        )
    collar_cand.sort(key=lambda l: -len(l["edges"]))
    sleeve_r_cand.sort(key=lambda l: -len(l["edges"]))
    sleeve_l_cand.sort(key=lambda l: -len(l["edges"]))
    return {"collar": collar_cand[0], "sleeveR": sleeve_r_cand[0], "sleeveL": sleeve_l_cand[0]}


def opening_loop_distances(moved_verts, moved_faces, loops: dict) -> np.ndarray:
    """Per-tri centroid distance (metres) to the nearest opening-loop segment."""
    v = _as_np(moved_verts)
    f = np.asarray(moved_faces, dtype=np.int64).reshape(-1, 3)
    centroids = v[f].mean(axis=1)
    segs = []
    for loop in loops.values():
        uw = _as_np(loop["welded"])
        for a, b in loop["edges"]:
            segs.append((uw[int(a)], uw[int(b)]))
    out = np.empty(len(f), dtype=float)
    for i, c in enumerate(centroids):
        best = float("inf")
        for a, b in segs:
            ab = b - a
            denom = float(ab @ ab)
            t = 0.0 if denom < 1e-18 else float(np.clip((c - a) @ ab / denom, 0.0, 1.0))
            d = float(np.linalg.norm(c - (a + t * ab)))
            if d < best:
                best = d
        out[i] = best
    return out


def hide_mesh_median_edge(prims_verts_faces) -> float:
    """Median edge length (metres) over the given hidden prims' authored
    POSITION/indices. The caller passes the hidden prims that contributed
    moved tris."""
    elens = []
    for verts, faces in prims_verts_faces:
        vv = _as_np(verts)
        ff = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
        e = np.concatenate([vv[ff[:, 0]] - vv[ff[:, 1]], vv[ff[:, 1]] - vv[ff[:, 2]], vv[ff[:, 2]] - vv[ff[:, 0]]], axis=0)
        elens.append(np.linalg.norm(e, axis=1))
    return float(np.median(np.concatenate(elens)))


def _poking_face_count(
    body_verts,
    body_faces,
    garment_verts,
    garment_faces,
    band_lo: float,
    band_hi: float,
    *,
    poke_epsilon_m: float = POKE_EPSILON_M,
    max_search_m: float = SIGNED_SEARCH_M,
    height_axis: int = 1,
    lateral_axis: int = 0,
) -> int:
    """Number of region body faces with ANY vertex sample whose signed clearance is
    below the poke epsilon — the faces that render in front of or z-fight the garment.
    The hide mask must cover every one of them (issue-285 contract)."""
    clearance, fidx, _face_verts, _normals = _region_signed_clearance_samples(
        body_verts, body_faces, garment_verts, garment_faces, band_lo, band_hi,
        max_search_m=max_search_m, height_axis=height_axis, lateral_axis=lateral_axis,
    )
    if len(fidx) == 0 or len(clearance) == 0:
        return 0
    per_face = clearance.reshape(len(fidx), 3).min(axis=1)
    return int((per_face < poke_epsilon_m).sum())


def signed_clearance_report(
    body_verts,
    body_faces,
    garment_verts,
    garment_faces,
    band_lo: float,
    band_hi: float,
    *,
    poke_epsilon_m: float = POKE_EPSILON_M,
    max_search_m: float = SIGNED_SEARCH_M,
    height_axis: int = 1,
    lateral_axis: int = 0,
    coverage_number: float | None = None,
) -> dict:
    """issue-285 — per-region body vertex SIGNED clearance to the garment.

    The defect this measures: `outward_raycast_coverage` answers "is there garment
    surface out along this normal?" — a face whose body vertex sits 1 mm PROUD of the
    shell still has garment within RAY_TOLERANCE_M along its normal and counts as
    covered. This answers the question coverage cannot: "is the garment OUTSIDE the
    body at this point?" (the §6e gap, and what the §6s research consult said the
    industry measures instead — skin offset, not coverage).

    Region: body faces whose centroid height is inside the band AND whose centroid
    lateral coordinate is inside the garment's own per-slice lateral footprint — the
    same region `outward_raycast_coverage` claims (pass the FULL garment extent to
    include the garment's own edges; the coverage gate trims 2 cm to dodge them).

    For every (region face, vertex) sample, the signed distance is the projection of
    the body-vertex-to-nearest-garment-surface vector onto the BODY's outward face
    normal (negative = the body surface is OUTSIDE the garment there = renders in
    front = poke-through; positive = garment in front of the skin; ~0 = coincident
    surfaces that z-fight). The sign uses the body normal, NEVER the garment normal:
    exported garments weld to degenerate orientations (measured: the 9,384-tri scrub
    shirt has signed volume ≈ 0.00002 m³ and 16% away-from-centroid normals), so a
    garment-normal sign flips at random. The body's flood-filled signed volume is
    positive and sane (0.056 / 0.069 m³, measured) and its orientation is trusted.
    The nearest-surface distance itself is winding-free (position-welded garment).

    Poking samples: clearance < poke_epsilon_m (negative OR sub-epsilon coincidence).
    Counts are reported as counts AND as a fraction of the sampled vertices — one
    poking vertex is visible, and a 0.9974 average hides it — plus the worst
    (most negative) clearance and a fixed signed-clearance histogram.

    claimScope: body-vertex poke-through of an existing garment surface, on shipped
    library GLBs, against the region the garment claims.
    notEvidenceFor: garment aesthetics, cloth physics/deformation, Quest readiness.
    """
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)

    clearance, fidx, _face_verts, _normals = _region_signed_clearance_samples(
        body_verts, body_faces, garment_verts, garment_faces, band_lo, band_hi,
        max_search_m=max_search_m, height_axis=height_axis, lateral_axis=lateral_axis,
    )
    region_faces = int(len(fidx))
    n = int(len(clearance))
    if n == 0:
        return {
            "regionBandY": [band_lo, band_hi],
            "regionFaceCount": region_faces,
            "sampledVertexCount": 0,
            "pokeCount": 0,
            "pokeFraction": 0.0,
            "distinctPokingVertexCount": 0,
            "worstClearanceMeters": None,
            "noGarmentNearbyCount": 0,
            "histogram": [],
            "pokeEpsilonMeters": poke_epsilon_m,
            "maxSearchMeters": max_search_m,
            "coverageNumber": coverage_number,
            "region": "empty",
        }

    no_nearby = ~np.isfinite(clearance)
    valid = np.isfinite(clearance)
    poke = valid & (clearance < poke_epsilon_m)
    poke_count = int(poke.sum())
    distinct_poke = int(np.unique(f[fidx][poke.reshape(region_faces, 3).any(axis=1)]).size) if poke_count else 0
    worst = float(np.min(clearance[valid])) if valid.any() else None

    hist: list[dict] = []
    edges = [None, *HISTOGRAM_EDGES_M, None]
    for k in range(len(edges) - 1):
        lo = edges[k]
        hi = edges[k + 1]
        if lo is None:
            m = valid & (clearance < hi)
            label = f"<{hi:g}"
        elif hi is None:
            m = valid & (clearance >= lo)
            label = f">={lo:g}"
        else:
            m = valid & (clearance >= lo) & (clearance < hi)
            label = f"[{lo:g},{hi:g})"
        hist.append({"bucket": label, "count": int(m.sum())})

    return {
        "regionBandY": [band_lo, band_hi],
        "regionFaceCount": region_faces,
        "sampledVertexCount": n,
        "pokeCount": poke_count,
        "pokeFraction": round(poke_count / max(n, 1), 6),
        "distinctPokingVertexCount": distinct_poke,
        "worstClearanceMeters": round(worst, 6) if worst is not None else None,
        "noGarmentNearbyCount": int(no_nearby.sum()),
        "histogram": hist,
        "pokeEpsilonMeters": poke_epsilon_m,
        "maxSearchMeters": max_search_m,
        "coverageNumber": coverage_number,
        "region": "band_plus_garment_lateral_footprint",
    }


def adherence_fraction(
    garment_verts,
    body_verts,
    *,
    band: float = ADHERENCE_BAND_M,
) -> float:
    """Coarse guard: fraction of garment vertices near the body (voxel grid).

    Cell size = `band`, and a vertex counts as near when a body vertex occupies the same
    or an adjacent cell — so the effective acceptance radius is roughly 2×band. This is a
    deliberately coarse balloon-rejection guard; the raycast and boundary terms carry the
    coverage verdict. All shipped garments sit ≤ 1.5 cm from the body and pass at 1.0."""
    gv = _as_np(garment_verts)
    bv = _as_np(body_verts)
    cell = band
    grid: dict[tuple[int, int, int], bool] = {}
    for p in bv[:: max(1, len(bv) // 200_000)]:
        key = (int(math.floor(p[0] / cell)), int(math.floor(p[1] / cell)), int(math.floor(p[2] / cell)))
        grid[key] = True
    near = 0
    for p in gv:
        kx, ky, kz = int(math.floor(p[0] / cell)), int(math.floor(p[1] / cell)), int(math.floor(p[2] / cell))
        found = False
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    if (kx + dx, ky + dy, kz + dz) in grid:
                        found = True
                        break
                if found:
                    break
            if found:
                break
        if found:
            near += 1
    return near / max(len(gv), 1)


def coverage_report(
    body_verts,
    body_faces,
    garment_verts,
    garment_faces,
    band_lo: float,
    band_hi: float,
    *,
    tol: float = RAY_TOLERANCE_M,
    coverage_threshold: float = COVERAGE_THRESHOLD,
    max_rays: int = 2048,
    garment_label: str = "",
    height_axis: int = 1,
    lateral_axis: int = 0,
) -> dict:
    """Verdict for "does this garment cover the body region it claims".

    `height_axis` — see outward_raycast_coverage. Default 1 (Y-up exported GLBs, the
    evidence module's frame); the factory stage passes 2 for its Z-up scene.
    `lateral_axis` — the body's bilateral symmetry axis (X in both frames).

    The region is the body surface the garment claims: the band's vertical extent
    intersected with the garment's own per-slice lateral footprint (issue-283).
    This excludes the arms — which hang through any torso band and which a shirt
    without sleeves does not claim — from the region a closed shell would otherwise
    be credited for.

    A garment covers when it either (a) is a closed shell (no position-merged open edges)
    that adheres to the body, or (b) overlies at least `coverage_threshold` of the region's
    outward surface. The sparse 392-triangle trouser fails both (open shell, low coverage);
    the dense closed scrub shirt passes on (a) and, against the corrected region, also on
    (b) (measured 0.927 for the heavy-male scrub shirt on the shipped GLB, issue-283)."""
    coverage, region_count, sampled = outward_raycast_coverage(
        body_verts, body_faces, garment_verts, garment_faces, band_lo, band_hi, tol=tol, max_rays=max_rays, height_axis=height_axis, lateral_axis=lateral_axis
    )
    boundary = boundary_edge_count(garment_verts, garment_faces)
    adherence = adherence_fraction(garment_verts, body_verts)

    closure_ok = boundary == 0
    coverage_ok = coverage >= coverage_threshold
    adheres = adherence >= ADHERENCE_THRESHOLD
    covers = adheres and (closure_ok or coverage_ok)

    return {
        "garmentLabel": garment_label,
        "regionBandY": [band_lo, band_hi],
        "regionFaceCount": int(region_count),
        "sampledFaceCount": int(sampled),
        "outwardRaycastCoverage": round(float(coverage), 4),
        "garmentBoundaryEdges": int(boundary),
        "garmentAdherence": round(float(adherence), 4),
        "rayToleranceMeters": tol,
        "coverageThreshold": coverage_threshold,
        "verdict": "covers" if covers else "does_not_cover",
        "reason": (
            "closed_shell_adherent"
            if covers and closure_ok
            else "outward_surface_present"
            if covers
            else "open_shell_and_sparse_surface"
        ),
    }


def build_cover_shell(
    body_verts,
    body_faces,
    band_lo: float,
    band_hi: float,
    *,
    standoff: float = CLOTH_STANDOFF_M,
    label: str = "procedural_lower_cover_shell",
    height_axis: int = 1,
    exclude_faces=None,
) -> dict:
    """Deterministic fallback garment: the body's own region surface, offset outward.

    The shell is the body surface the garment claims, displaced by `standoff` along the
    body's outward vertex normals. It covers the region by construction — the rays that
    sample the region's outward surface hit the offset shell at ~standoff. This is what
    the factory ships when a library fit cannot cover (D2: procedural clothing, no LLM).

    `height_axis` — see outward_raycast_coverage (1 = Y-up exported GLBs; the factory
    stage passes 2 for its Z-up scene). `exclude_faces` — optional per-face boolean
    mask (aligned with `body_faces`, order preserved through the position weld): faces
    to leave out of the shell. The stage passes the arm/forearm/hand-dominant body
    faces so a torso top claims the torso, not the hanging arms down to the hands
    (#295: the "blue mitten" was the band selection wrapping the arms and hands).
    """
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    # The GLB/OBJ exports split every face (per-face vertex duplication), so build the
    # shell on the position-welded body: adjacent faces must share welded vertices for
    # the shell to be a connected surface rather than a triangle soup.
    v, f = weld_by_position(v, f)
    tri_verts = v[f]
    cents = tri_verts.mean(axis=1)
    sel = (cents[:, height_axis] > band_lo) & (cents[:, height_axis] < band_hi)
    if exclude_faces is not None:
        sel = sel & ~np.asarray(exclude_faces, dtype=bool)
    fidx = np.where(sel)[0]
    if len(fidx) == 0:
        raise ValueError("build_cover_shell: empty region band")

    normals = _orient_outward(v, f)
    # vertex normals: area-weighted average of incident face normals
    vert_norm = np.zeros_like(v)
    vert_area = np.zeros(len(v))
    tri_area = np.linalg.norm(np.cross(tri_verts[:, 1] - tri_verts[:, 0], tri_verts[:, 2] - tri_verts[:, 0]), axis=1) * 0.5
    for fi in fidx:
        for vi in f[fi]:
            vert_norm[vi] += normals[fi] * tri_area[fi]
            vert_area[vi] += tri_area[fi]
    for vi in np.where(vert_area > 1e-12)[0]:
        vert_norm[vi] /= vert_area[vi]
    vn = vert_norm / (np.linalg.norm(vert_norm, axis=1, keepdims=True) + 1e-12)

    region_verts = set(int(vi) for tri in f[fidx] for vi in tri)
    region_verts = sorted(region_verts)
    index_map = {old: new for new, old in enumerate(region_verts)}
    new_v = np.array([v[old] + vn[old] * standoff for old in region_verts], dtype=float)
    new_f = np.array([[index_map[int(vi)] for vi in tri] for tri in f[fidx]], dtype=np.int64)

    return {
        "label": label,
        "bandY": [band_lo, band_hi],
        "standoffMeters": standoff,
        "position": new_v.reshape(-1).tolist(),
        "indices": new_f.reshape(-1).tolist(),
        "vertexCount": len(new_v),
        "faceCount": len(new_f),
        "boundaryEdges": boundary_edge_count(new_v, new_f),
    }


def cloth_offset(
    garment_verts,
    body_verts,
    body_faces,
    standoff: float = CLOTH_STANDOFF_M,
) -> np.ndarray:
    """Move every garment vertex to `standoff` OUTSIDE the body surface (deterministic).

    The library fit places garments coincident with the skin (measured median ≈ 0.7 mm;
    half the surface behind the body surface), which z-fights in the render — the
    "translucent torso patch". This pushes each vertex out along the body's outward
    surface normal at its nearest body vertex, to a uniform air gap. The garment's own
    topology is unchanged (D9: deterministic component, no LLM)."""
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    gv = _as_np(garment_verts)

    face_normals = _orient_outward(v, f)
    tri_verts = v[f]
    tri_area = (
        0.5 * np.linalg.norm(
            np.cross(tri_verts[:, 1] - tri_verts[:, 0], tri_verts[:, 2] - tri_verts[:, 0]),
            axis=1,
        )
    )
    vert_norm = np.zeros_like(v)
    vert_w = np.zeros(len(v))
    for k in range(3):
        np.add.at(vert_norm, f[:, k], face_normals * tri_area[:, None])
        np.add.at(vert_w, f[:, k], tri_area)
    nz = vert_w > 1e-12
    vert_norm[nz] /= vert_w[nz, None]
    vn = vert_norm / (np.linalg.norm(vert_norm, axis=1, keepdims=True) + 1e-12)

    cell = 0.02
    grid: dict[tuple[int, int, int], list[int]] = {}
    for i, p in enumerate(v):
        key = (int(math.floor(p[0] / cell)), int(math.floor(p[1] / cell)), int(math.floor(p[2] / cell)))
        grid.setdefault(key, []).append(i)

    out = gv.copy()
    for i, p in enumerate(gv):
        cx, cy, cz = (
            int(math.floor(p[0] / cell)),
            int(math.floor(p[1] / cell)),
            int(math.floor(p[2] / cell)),
        )
        best_i: int | None = None
        best_d2 = np.inf
        for dx in (-2, -1, 0, 1, 2):
            for dy in (-2, -1, 0, 1, 2):
                for dz in (-2, -1, 0, 1, 2):
                    for j in grid.get((cx + dx, cy + dy, cz + dz), ()):
                        d2 = float(np.dot(v[j] - p, v[j] - p))
                        if d2 < best_d2:
                            best_d2 = d2
                            best_i = j
        if best_i is None:
            best_i = int(np.argmin(np.sum((v - p) ** 2, axis=1)))
        out[i] = v[best_i] + vn[best_i] * standoff
    return out


def cloth_outward_offset(
    garment_verts,
    body_verts,
    body_faces,
    gap: float = CLOTH_STANDOFF_M,
) -> np.ndarray:
    """#504 — push every garment vertex `gap` FURTHER OUT along the body's outward normal.

    The additive sibling of `cloth_offset`. `cloth_offset` SNAPS each garment vertex to
    `nearest_body_vertex + normal * standoff`, which flattens an open garment whose own
    silhouette already stands off the body (a lab coat's open-front hem sits ~11 cm out;
    snapping it to 1.5 cm collapses the flare). This instead ADDS `gap` to each vertex's
    existing position along the body normal at its nearest body vertex, so the over-garment
    separates from an under-garment that shares its z_depth while keeping its fitted shape.
    Same deterministic normal field + grid nearest-neighbour as `cloth_offset`; topology
    unchanged (D9).
    """
    v = _as_np(body_verts)
    f = np.asarray(body_faces, dtype=np.int64)
    gv = _as_np(garment_verts)

    face_normals = _orient_outward(v, f)
    tri_verts = v[f]
    tri_area = (
        0.5 * np.linalg.norm(
            np.cross(tri_verts[:, 1] - tri_verts[:, 0], tri_verts[:, 2] - tri_verts[:, 0]),
            axis=1,
        )
    )
    vert_norm = np.zeros_like(v)
    vert_w = np.zeros(len(v))
    for k in range(3):
        np.add.at(vert_norm, f[:, k], face_normals * tri_area[:, None])
        np.add.at(vert_w, f[:, k], tri_area)
    nz = vert_w > 1e-12
    vert_norm[nz] /= vert_w[nz, None]
    vn = vert_norm / (np.linalg.norm(vert_norm, axis=1, keepdims=True) + 1e-12)

    cell = 0.02
    grid: dict[tuple[int, int, int], list[int]] = {}
    for i, p in enumerate(v):
        key = (int(math.floor(p[0] / cell)), int(math.floor(p[1] / cell)), int(math.floor(p[2] / cell)))
        grid.setdefault(key, []).append(i)

    out = gv.copy()
    for i, p in enumerate(gv):
        cx, cy, cz = (
            int(math.floor(p[0] / cell)),
            int(math.floor(p[1] / cell)),
            int(math.floor(p[2] / cell)),
        )
        best_i: int | None = None
        best_d2 = np.inf
        for dx in (-2, -1, 0, 1, 2):
            for dy in (-2, -1, 0, 1, 2):
                for dz in (-2, -1, 0, 1, 2):
                    for j in grid.get((cx + dx, cy + dy, cz + dz), ()):
                        d2 = float(np.dot(v[j] - p, v[j] - p))
                        if d2 < best_d2:
                            best_d2 = d2
                            best_i = j
        if best_i is None:
            best_i = int(np.argmin(np.sum((v - p) ** 2, axis=1)))
        out[i] = p + vn[best_i] * gap
    return out


def _load_mesh_json(path: str) -> tuple[np.ndarray, np.ndarray]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    pos = np.asarray(data["position"], dtype=float).reshape(-1, 3)
    idx = np.asarray(data["indices"], dtype=np.int64).reshape(-1, 3)
    return pos, idx


def _write_mesh_json(path: str, position, indices, label: str) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "label": label,
        "position": np.asarray(position, dtype=float).reshape(-1).tolist(),
        "indices": np.asarray(indices, dtype=np.int64).reshape(-1).tolist(),
    }
    Path(path).write_text(json.dumps(payload) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    # Accept both `garment_coverage.py --mode coverage-report …` and
    # `garment_coverage.py coverage-report …` (subparsers are positional).
    if argv and argv[0] == "--mode":
        argv = argv[1:]
    p = argparse.ArgumentParser(description="garment region coverage predicate")
    sub = p.add_subparsers(dest="mode", required=True)

    rep = sub.add_parser("coverage-report")
    rep.add_argument("--body", required=True, help="body mesh JSON {position, indices}")
    rep.add_argument("--garment", required=True, help="garment mesh JSON {position, indices}")
    rep.add_argument("--band-lo", type=float, required=True)
    rep.add_argument("--band-hi", type=float, required=True)
    rep.add_argument("--tol", type=float, default=RAY_TOLERANCE_M)
    rep.add_argument("--threshold", type=float, default=COVERAGE_THRESHOLD)
    rep.add_argument("--max-rays", type=int, default=2048)
    rep.add_argument("--label", default="garment")
    rep.add_argument("--out", required=True)

    sh = sub.add_parser("cover-shell")
    sh.add_argument("--body", required=True)
    sh.add_argument("--band-lo", type=float, required=True)
    sh.add_argument("--band-hi", type=float, required=True)
    sh.add_argument("--standoff", type=float, default=CLOTH_STANDOFF_M)
    sh.add_argument("--label", default="procedural_lower_cover_shell")
    sh.add_argument("--out", required=True, help="report JSON")
    sh.add_argument("--garment-out", required=True, help="shell mesh JSON")

    sc = sub.add_parser("signed-clearance")
    sc.add_argument("--body", required=True, help="body mesh JSON {position, indices}")
    sc.add_argument("--garment", required=True, help="garment mesh JSON {position, indices}")
    sc.add_argument("--band-lo", type=float, required=True)
    sc.add_argument("--band-hi", type=float, required=True)
    sc.add_argument("--epsilon", type=float, default=POKE_EPSILON_M)
    sc.add_argument("--max-search", type=float, default=SIGNED_SEARCH_M)
    sc.add_argument("--label", default="garment")
    sc.add_argument("--out", required=True)

    hm = sub.add_parser("body-hide-mask")
    hm.add_argument("--body", required=True, help="body mesh JSON {position, indices}")
    hm.add_argument("--garment", required=True, help="garment mesh JSON {position, indices}")
    hm.add_argument("--band-lo", type=float, required=True)
    hm.add_argument("--band-hi", type=float, required=True)
    hm.add_argument("--epsilon", type=float, default=HIDE_EPSILON_M)
    hm.add_argument("--max-search", type=float, default=SIGNED_SEARCH_M)
    hm.add_argument("--label", default="garment")
    hm.add_argument("--out", required=True)

    args = p.parse_args(argv)

    if args.mode == "coverage-report":
        bv, bf = _load_mesh_json(args.body)
        gv, gf = _load_mesh_json(args.garment)
        report = coverage_report(
            bv, bf, gv, gf,
            args.band_lo, args.band_hi,
            tol=args.tol,
            coverage_threshold=args.threshold,
            max_rays=args.max_rays,
            garment_label=args.label,
        )
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report))
        return 0

    if args.mode == "cover-shell":
        bv, bf = _load_mesh_json(args.body)
        shell = build_cover_shell(
            bv, bf, args.band_lo, args.band_hi,
            standoff=args.standoff,
            label=args.label,
        )
        _write_mesh_json(args.garment_out, shell["position"], shell["indices"], shell["label"])
        report = {
            "label": shell["label"],
            "bandY": shell["bandY"],
            "standoffMeters": shell["standoffMeters"],
            "vertexCount": shell["vertexCount"],
            "faceCount": shell["faceCount"],
            "boundaryEdges": shell["boundaryEdges"],
        }
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report))
        return 0

    if args.mode == "signed-clearance":
        bv, bf = _load_mesh_json(args.body)
        gv, gf = _load_mesh_json(args.garment)
        report = signed_clearance_report(
            bv, bf, gv, gf,
            args.band_lo, args.band_hi,
            poke_epsilon_m=args.epsilon,
            max_search_m=args.max_search,
        )
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report))
        return 0

    if args.mode == "body-hide-mask":
        bv, bf = _load_mesh_json(args.body)
        gv, gf = _load_mesh_json(args.garment)
        report = body_hide_mask(
            bv, bf, gv, gf,
            args.band_lo, args.band_hi,
            hide_epsilon_m=args.epsilon,
            max_search_m=args.max_search,
        )
        # compact the mask: emit indices, not a 26k-array, for the evidence test
        report["hiddenFaceIndices"] = [
            int(i) for i in np.where(np.asarray(report["hideMask"], dtype=bool))[0]
        ]
        del report["hideMask"]
        report["pokingFaceCount"] = int(
            _poking_face_count(bv, bf, gv, gf, args.band_lo, args.band_hi, max_search_m=args.max_search)
        )
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report))
        return 0

    return 2


if __name__ == "__main__":
    sys.exit(main())
