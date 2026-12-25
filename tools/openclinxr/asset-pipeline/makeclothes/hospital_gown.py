"""Hospital gown from two library garments worn together in one cloth (J1-2/K1-1).

  mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py \\
      --glb IN_BAKE.glb --out OUT.glb [--top-mhclo FILE.mhclo] [--skirt-mhclo FILE.mhclo]

The hand-built cage (bake_mpfb_gown_inspect.py, F3c) read as cardboard: a
flat yoke off the shoulders, a step at each sleeve. The orchestrator's
first shape -- one joined mesh (fitted library top + crudegown skirt) --
was tried four ways on F41 (hem-loop join, hem-following join, and
below-chest / waist / hip plane joins): the hem joins pass bind (e) only
marginally and leave a sawtooth band at the waist; the plane joins leave
a clean seam but fail bind check (e) on the crudegown front-panel drape
verts (52 mm off the body vs a tight top's 13 mm torso p95). Per the
brief's fallback this builder therefore shipped TWO garments in the same
cloth (J1: fitted library top over the crudegown skirt cut at the knee,
skirt extending one overlap above the top's hem). One light-blue
material on both meshes.

K1-1 drape (orchestrator grade of J1: the top followed the waist and its
hem stepped at the hip, reading as a scrub top over a pencil skirt): a
hospital gown has no waist. After the MakeClothes fit and before the
refit, `gown_drape_profile` pools both pieces' torso vertices below the
armpit (upperarm01 joint height, this body's skeleton) and builds ONE
outline per direction around the torso axis (spine03/spine04 midpoint):
the running maximum radius from the chest down, smoothed in angle and
height, plus a slight flare. `apply_gown_drape` puts every moved vertex
on that shared outline (top torso vertices only -- sleeves excluded by
their arm weights; the whole skirt, which is one tube below the hip).
Two-piece on that outline (the first K1 attempt) still showed the top
hem as a faint line/step at the sides, because the hem is a boundary
edge sitting proud of the skirt. The shared outline makes the overlap
needless, so the shipped form is ONE CLOSED SURFACE: the skirt is
clipped at the top's mean hem height, both pieces are draped onto the
shared outline, and the top hem loop is stitched to the skirt's top
loop (`stitch_gown_loops`). No overlap, no hem edge, no line -- and the
stitch band interpolates weights between the torso-weighted top and the
hip-weighted skirt, so motion bends one surface.

No bespoke body numbers: both pieces are the MakeClothes library fits
(garment_swap.fitted_library_mesh: library_fit on this body's hm08,
weights barycentric from this body's skin). The only planes are derived
from this body's own skeleton/geometry: the skirt is clipped at the knee
joint (lowerleg01 world height) and at the top's own lowest point plus
SKIRT_OVERLAP_M; the drape axis/armpit come from the skeleton above.
Both pieces are named with the garment table's hospital-gown library
prefix (openclinxr_real_garment_hospital_gown...top / ...skirt), so
garment_refit ORDER ("gown", loose: no tighten) and cast_bind_check
(first-party by that prefix) classify the gown as itself on every body.
Trousers under the gown are replaced by the skirt; any declared
upper-layer marker is deleted (node+mesh removal with index remap,
skeleton remapped too). Every other mesh (body, hair, eyes, teeth,
brows, lashes, footwear) keeps its input accessors.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cast_bind_check import LIB, LIBRARY, node_world  # noqa: E402
from garment_refit import Surface, near, top4  # noqa: E402
from garment_swap import append_attr, fitted_library_mesh  # noqa: E402
from glb_index_io import append_index_arrays, read_glb, write_glb  # noqa: E402

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py"
MATERIAL_NAME = "openclinxr_real_garment_hospital_gown_phenotype_L0"
# The locked clinical-gown colour the shipped gown carries (Anny builder).
GOWN_FACTOR = [0.15, 0.55, 0.82, 1.0]
# K1-1 drape constants (garment construction, not body measurements): the
# shared outline flares this much (metre of radius per metre below the
# armpit) so the hem hangs free. Measured on M67 walk frames (gown-only
# renders): at 0.03 the swinging thigh poked through the front panel
# (f2 disc, f3 slit); at 0.07 panels clear but hem-edge pokes remained
# (f0 back, f5 front); at 0.10 all six walk frames are clean and bind
# (e) passes pre-refit (median 40.4 mm on M67) and post-refit on F41,
# but F24 post-refit reads one upperarmR vertex at 40.6 mm vs segment
# p95 13.3 mm -- (e) spike at 0.10. Per brief do not loosen (e):
# 0.085 is the shipped value (hem radius +13 mm over 0.07 at the knee,
# enough for the measured hem-edge pokes, under the F24 spike).
GOWN_FLARE = 0.085
DRAPE_SECTORS = 72
DRAPE_Y_STEP_M = 0.01

UPPER_TOKENS = ("toigo_t_shirt", "crude_t_shirt_male", "male_polo_shirt",
                "fisherman_sweater", "scrub_shirt", "lab_coat", "library_gown",
                "real_garment_hospital_gown")
LOWER_TOKENS = ("female_tight_jeans_pants", "straight_leg_jeans_pants",
                "bootcut_jeans_pants", "classic_jeans_pants", "wool_pants",
                "cargo_pants", "scrub_pants", "male_trousers_1",
                "male_trousers_2", "male_trouser",
                # K1-1: the gown skirt piece (own output and the J1 name) is a
                # lower-slot piece even though its name carries the gown prefix.
                "hospital_gown_skirt", "hospital_gown_pants", "gown_pants")


def _weld(pos, uv, weights, tris):
    """Weld split corners by position (1e-5 grid, as garment_swap); first
    corner's uv/weights win. Unreferenced welded verts are dropped."""
    pos = np.asarray(pos, float)
    if not np.isfinite(pos).all():
        raise SystemExit("hospital gown: non-finite vertex positions (clip produced NaN)")
    ids = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_index=True, return_inverse=True)[2].ravel()
    tris = ids[np.asarray(tris, dtype=np.int64)]
    keep_tri = (tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])
    tris = tris[keep_tri]
    used = np.unique(tris)
    remap = -np.ones(ids.max() + 1, dtype=np.int64)
    remap[used] = np.arange(len(used))
    first = np.zeros(ids.max() + 1, dtype=np.int64)
    first[ids] = np.arange(len(pos))
    src = first[used]
    return {"pos": pos[src], "uv": np.asarray(uv, float)[src],
            "weights": np.asarray(weights, float)[src], "tris": remap[tris]}


def _lerp(a, b, t):
    return tuple(a[k] + (b[k] - a[k]) * t for k in range(len(a)))


def clip_y_band(pos, uv, weights, tris, y_lo, y_hi):
    """Clip every triangle to y_lo <= y <= y_hi (Sutherland-Hodgman on the
    triangle polygon, attributes lerped at crossings), then weld."""
    pos = np.asarray(pos, float)

    def attrs(i):
        return (tuple(pos[i]), tuple(uv[i]), tuple(weights[i]))

    out_tris, out_attrs = [], []

    def _lerp3(a, b, t):
        return (_lerp(a[0], b[0], t), _lerp(a[1], b[1], t), _lerp(a[2], b[2], t))

    def clip(current, threshold, keep_above):
        def inside(p):
            return p[0][1] >= threshold if keep_above else p[0][1] <= threshold

        def crossing(prv, cur):
            dy = cur[0][1] - prv[0][1]
            t = (threshold - prv[0][1]) / dy if abs(dy) > 1e-12 else 0.5
            return _lerp3(prv, cur, min(1.0, max(0.0, t)))

        new = []
        for i in range(len(current)):
            cur, prv = current[i], current[i - 1]
            ci, pi = inside(cur), inside(prv)
            if ci:
                if not pi:
                    new.append(crossing(prv, cur))
                new.append(cur)
            elif pi:
                new.append(crossing(prv, cur))
        return new

    for tri in tris:
        current = [attrs(int(i)) for i in tri]
        current = clip(current, y_lo, True)
        if len(current) >= 3:
            current = clip(current, y_hi, False)
        if len(current) < 3:
            continue
        ids = []
        for p in current:
            out_attrs.append(p)
            ids.append(len(out_attrs) - 1)
        for k in range(1, len(ids) - 1):
            out_tris.append((ids[0], ids[k], ids[k + 1]))
    if not out_tris:
        raise SystemExit(f"skirt clip to [{y_lo:.3f}, {y_hi:.3f}] m left no triangles")
    P = np.array([p[0] for p in out_attrs])
    U = np.array([p[1] for p in out_attrs])
    W = np.array([p[2] for p in out_attrs])
    return _weld(P, U, W, np.array(out_tris))


def gown_drape_profile(pooled, axis_xz, armpit_y, flare=GOWN_FLARE,
                       sectors=DRAPE_SECTORS, y_step=DRAPE_Y_STEP_M):
    """K1-1 shared gown outline: per direction around the torso axis, the cloth's
    distance from the axis never decreases going down from the armpit.

    `pooled` is a list of (positions, move_mask) pieces (both gown pieces);
    only masked vertices below `armpit_y` pool into the outline. Returns a
    profile dict consumed by apply_gown_drape: for each of `sectors` angle
    bands and each height band from the armpit down, the running-maximum
    radius seen at or above that band, smoothed in angle (circular
    [1,2,1]/4) and in height -- both preserve the running-max monotonicity.
    Pure function of its inputs (no body numbers: axis/armpit are the caller's
    skeleton values)."""
    axis_xz = np.asarray(axis_xz, float)
    pts = []
    for pos, mask in pooled:
        pos = np.asarray(pos, float)
        sel = np.asarray(mask, bool) & (pos[:, 1] < armpit_y)
        if sel.any():
            pts.append(pos[sel])
    if not pts:
        raise SystemExit("gown drape: no cloth below the armpit to pool")
    allp = np.concatenate(pts)
    y_bot = float(allp[:, 1].min())
    n_levels = max(1, int(np.ceil((armpit_y - y_bot) / y_step)))
    levels = armpit_y - y_step * np.arange(n_levels + 1)  # descending band tops
    rel = allp[:, :3] - np.array([axis_xz[0], 0.0, axis_xz[1]])
    theta = np.arctan2(rel[:, 2], rel[:, 0])
    radius = np.hypot(rel[:, 0], rel[:, 2])
    sec = np.floor((theta + np.pi) / (2 * np.pi) * sectors).astype(int) % sectors
    band = np.clip(np.floor((armpit_y - allp[:, 1]) / y_step).astype(int), 0, n_levels)
    raw = np.full((sectors, n_levels + 1), -np.inf)
    np.maximum.at(raw, (sec, band), radius)
    prof = np.maximum.accumulate(raw, axis=1)  # running max from the chest down
    # sectors whose first cloth sits below the top band: backfill from their
    # first finite band so every (sector, level) has an outline value
    populated = np.isfinite(raw).any(1)
    if not populated.any():
        raise SystemExit("gown drape: pooled cloth has no vertices below the armpit")
    for s in range(sectors):
        finite = np.flatnonzero(np.isfinite(prof[s]))
        if len(finite) and finite[0] > 0:
            prof[s, :finite[0]] = prof[s, finite[0]]
    if not populated.all():
        # sectors with no cloth at all (sparse pieces): interpolate the
        # outline circularly from the populated neighbours, never from zero
        src = np.flatnonzero(populated)
        ext_src = np.concatenate([src - sectors, src, src + sectors])
        ext_vals = np.concatenate([prof[populated]] * 3)
        empty = np.flatnonzero(~populated)
        for lv in range(prof.shape[1]):
            prof[empty, lv] = np.interp(empty, ext_src, ext_vals[:, lv])
    for _ in range(2):  # angle smoothing (circular): averages of monotone sequences stay monotone
        prof = 0.5 * prof + 0.25 * (np.roll(prof, 1, axis=0) + np.roll(prof, -1, axis=0))
    pad = np.concatenate([prof[:, :1], prof, prof[:, -1:]], axis=1)  # height smoothing, edge-clamped
    prof = 0.25 * (pad[:, :-2] + 2 * pad[:, 1:-1] + pad[:, 2:])
    return {"axis_xz": axis_xz, "armpit_y": float(armpit_y), "levels": levels,
            "prof": prof, "flare": float(flare), "sectors": int(sectors), "y_step": float(y_step)}


def apply_gown_drape(pos, profile, mask, offset_m=0.0):
    """Put the masked vertices below the armpit on the shared outline (bilinear
    in angle/height over the profile, plus flare and a piece offset). Vertices
    above the armpit and unmasked vertices are returned byte-identical."""
    pos = np.asarray(pos, float)
    out = pos.copy()
    move = np.asarray(mask, bool) & (pos[:, 1] < profile["armpit_y"])
    if not move.any():
        return out
    axis = profile["axis_xz"]
    prof = profile["prof"]
    sectors, y_step = profile["sectors"], profile["y_step"]
    p = pos[move]
    rel = p - np.array([axis[0], 0.0, axis[1]])
    theta = np.arctan2(rel[:, 2], rel[:, 0])
    sec_cont = (theta + np.pi) / (2 * np.pi) * sectors - 0.5  # sector centres at integers
    lev_cont = np.clip((profile["armpit_y"] - p[:, 1]) / y_step, 0, prof.shape[1] - 1)
    s0 = np.floor(sec_cont).astype(int)
    sf = sec_cont - s0
    l0 = np.floor(lev_cont).astype(int)
    lf = lev_cont - l0
    l1 = np.minimum(l0 + 1, prof.shape[1] - 1)
    s0m, s1m = s0 % sectors, (s0 + 1) % sectors
    target = ((1 - sf) * (1 - lf) * prof[s0m, l0] + (1 - sf) * lf * prof[s0m, l1]
              + sf * (1 - lf) * prof[s1m, l0] + sf * lf * prof[s1m, l1])
    target = target + profile["flare"] * (profile["armpit_y"] - p[:, 1]) + offset_m
    r0 = np.maximum(np.hypot(rel[:, 0], rel[:, 2]), 1e-12)
    scale = target / r0
    q = p.copy()
    q[:, 0] = axis[0] + rel[:, 0] * scale
    q[:, 2] = axis[1] + rel[:, 2] * scale
    out[move] = q
    return out


def _boundary_loops(tris):
    """Ordered vertex loops of a mesh's boundary edges (count==1 edges),
    walked as cycles. Returns a list of index lists."""
    tris = np.asarray(tris)
    edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    edges = np.sort(edges, axis=1)
    uniq, counts = np.unique(edges, axis=0, return_counts=True)
    boundary = uniq[counts == 1]
    # Edge-based tracing (K1 measured: on F24's clipped top the boundary
    # graph has a junction -- cut loop touching an inner-surface loop at a
    # welded vertex -- where a vertex walk cycles forever. Consuming edges
    # monotonically always terminates and traces through junctions.)
    adj = {}
    for eid, (a, b) in enumerate(boundary):
        adj.setdefault(int(a), []).append((eid, int(b)))
        adj.setdefault(int(b), []).append((eid, int(a)))
    used = set()
    loops = []
    for eid0, (a0, b0) in enumerate(boundary):
        if eid0 in used:
            continue
        a0, b0 = int(a0), int(b0)
        used.add(eid0)
        # K3 (reviews/K1 FIX 1): BOTH ends of the start edge belong to the
        # ring. Starting from [a0] alone dropped b0 (the walk appended only
        # each NEXT edge's far end), so every ring came back one vertex
        # short and stitch_gown_loops left that vertex's two hem edges
        # open -- a notch in the joined seam (measured on the synthetic
        # stitch in k3/work/probe_before.py: loops 23/17 for 24/18 rings).
        loop, cur, prev_eid = [a0, b0], b0, eid0
        while cur != a0:
            nxt_e = next(((e, o) for e, o in adj[cur] if e != prev_eid and e not in used), None)
            if nxt_e is None:
                break
            used.add(nxt_e[0])
            prev_eid, cur = nxt_e
            if cur != a0:
                loop.append(cur)
        if cur == a0 and len(loop) >= 3:
            loops.append(loop)
    return loops


def boundary_loop(pos, tris, axis_xz, want_lowest):
    """One boundary loop of a piece, picked in WELDED position space (the
    fitted meshes are UV-split corners, so index-space boundary edges
    fragment at every UV seam). Near-axis loops only (torso neck/hem centre
    on the axis; sleeve hems centre a shoulder-width away): the lowest such
    loop for the top hem, the highest for the skirt top. Returns
    representative corner indices (first corner at each welded position)."""
    pos = np.asarray(pos, float)
    _, rep_first, wid = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0,
                                   return_index=True, return_inverse=True)
    wid = wid.ravel()
    wtris = wid[np.asarray(tris)]
    wtris = wtris[(wtris[:, 0] != wtris[:, 1]) & (wtris[:, 1] != wtris[:, 2]) & (wtris[:, 0] != wtris[:, 2])]
    loops = _boundary_loops(wtris)
    if not loops:
        raise SystemExit("gown stitch: a piece has no boundary loop to stitch")
    axis_xz = np.asarray(axis_xz, float)
    near_axis = []
    for lp in loops:
        c = pos[rep_first[lp]].mean(axis=0)
        if np.hypot(c[0] - axis_xz[0], c[2] - axis_xz[1]) < 0.10:
            near_axis.append(lp)
    pool = near_axis or loops
    cents = [pos[rep_first[lp]][:, 1].mean() for lp in pool]
    chosen = pool[int(np.argmin(cents) if want_lowest else np.argmax(cents))]
    # K1 measured (F24 final): the clipped top is a closed solid, so its rim
    # loop threads outer AND inner shell crossings; stitching to the mixed
    # loop zigzags the band outer->inner and the refit lift differential
    # opens it at the front. Keep only outward-facing rim vertices (the
    # visible outer surface); inner rim verts stay inside the shell unseen.
    fn = np.cross(pos[rep_first[wtris[:, 1]]] - pos[rep_first[wtris[:, 0]]],
                  pos[rep_first[wtris[:, 2]]] - pos[rep_first[wtris[:, 0]]])
    acc = np.zeros((int(wid.max()) + 1, 3))
    for k in range(3):
        np.add.at(acc, wtris[:, k], fn)
    acc /= np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
    radial = pos[rep_first[chosen]] - np.array([axis_xz[0], 0.0, axis_xz[1]])
    radial[:, 1] = 0.0
    radial /= np.maximum(np.linalg.norm(radial, axis=1, keepdims=True), 1e-12)
    outer = np.flatnonzero((acc[chosen] * radial).sum(1) > 0.3)
    # K3: only filter a MIXED outer/inner rim (closed-solid clip). A
    # single-surface rim that is (nearly) all outward is one clean loop;
    # dropping its few sideways verts would reopen the notch FIX 1 closes.
    if len(outer) >= 3 and len(outer) < 0.9 * len(chosen):
        chosen = [chosen[i] for i in outer]
    return [int(rep_first[w]) for w in chosen]


def stitch_gown_loops(top_pos, top_tris, skirt_pos, skirt_tris, axis_xz):
    """K1-1: join the draped top and skirt into ONE closed surface.

    The stitch band connects the top's bottom-hem loop to the skirt's top
    loop (both lying on the shared drape outline). Loops are merged by
    angle around the torso axis: repeatedly advance whichever loop's next
    vertex has the smaller angle, emitting a triangle across the band.
    Band winding is fixed by the outward radial test, so the band faces
    the same way as the cloth. Returns (pos, tris) concatenated:
    top verts first, then skirt verts offset."""
    axis_xz = np.asarray(axis_xz, float)

    def theta_of(pos, idx):
        rel = np.asarray(pos)[idx] - np.array([axis_xz[0], 0.0, axis_xz[1]])
        return np.arctan2(rel[:, 2], rel[:, 0])

    top_loop = boundary_loop(top_pos, top_tris, axis_xz, want_lowest=True)       # the hem (lowest loop)
    skirt_loop = boundary_loop(skirt_pos, skirt_tris, axis_xz, want_lowest=False)  # skirt top (highest loop)

    def sorted_loop(pos, loop, offset):
        th = theta_of(pos, loop)
        order = np.argsort(th, kind="stable")
        idx = [loop[k] + offset for k in order]
        ang = [float(th[k]) for k in order]
        return idx, ang

    a_idx, a_ang = sorted_loop(top_pos, top_loop, 0)
    b_idx, b_ang = sorted_loop(skirt_pos, skirt_loop, len(top_pos))
    n, m = len(a_idx), len(b_idx)
    # unwrap past +pi so the merge walk can wrap both loops once
    a_ext = a_idx + a_idx[:1]; a_ang_ext = a_ang + [a_ang[0] + 2 * np.pi]
    b_ext = b_idx + b_idx[:1]; b_ang_ext = b_ang + [b_ang[0] + 2 * np.pi]
    band = []
    i = j = 0
    while i < n or j < m:
        if j >= m or (i < n and a_ang_ext[i + 1] <= b_ang_ext[j + 1]):
            band.append((a_ext[i], b_ext[j], a_ext[i + 1]))
            i += 1
        else:
            band.append((a_ext[i], b_ext[j], b_ext[j + 1]))
            j += 1
    pos = np.concatenate([np.asarray(top_pos, float), np.asarray(skirt_pos, float)])
    tris = np.concatenate([np.asarray(top_tris), np.asarray(skirt_tris) + len(top_pos),
                           np.array(band)]) if band else np.concatenate(
        [np.asarray(top_tris), np.asarray(skirt_tris) + len(top_pos)])
    if band:
        b = np.array(band)
        cen = pos[b].mean(axis=1)
        radial = cen - np.array([axis_xz[0], 0.0, axis_xz[1]])
        radial[:, 1] = 0.0
        nrm = np.cross(pos[b[:, 1]] - pos[b[:, 0]], pos[b[:, 2]] - pos[b[:, 0]])
        if float((nrm * radial).sum()) < 0:  # band faces inward: flip every band triangle
            tris[len(top_tris) + len(skirt_tris):] = b[:, [0, 2, 1]]
    # drop triangles the merge may have degenerated (same vertex twice)
    t = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])]
    return pos, t


def outer_shell_tris(pos, tris, body_skin):
    """K3 (reviews/K1 FIX 1): keep only the gown top's OUTER shell triangles.

    The fitted library top is a closed solid with a full inner lining
    (measured F41: 9384 tris, 4785 facing away from the body, 4599 toward
    it, welded single edges 0). Clipping that solid at the stitch plane
    leaves a rim loop threading outer and inner crossings; stitching only
    the outer verts (K1) then leaves the whole inner rim loop open at the
    seam -- measured on the K1 F24 output with an independent welded
    single-edge oracle: a 135-vertex component at the cut height, where
    only neck/sleeves/hem may be open. Stitching the mixed loop instead
    zigzagged outer->inner and the refit lift opened it (K1 measured).
    Deleting the lining makes the top a single surface like the skirt:
    its cut rim is one clean loop the stitch band closes, and the neck
    and sleeve openings become the allowed open loops (the gown material
    is double-sided, as it already is for the single-surface skirt). A
    triangle is outer when its normal AGREES with the body normal at the
    nearest body surface point (the lining's normals point back into the
    body). Measured against the alternative away-from-hit sign test on
    the three production tops: agreement leaves 172-204 single edges in
    5-8 components (neck, two sleeves, hem, plus specks) where the sign
    test left 288-309 in 15-17 -- at the shoulder the nearest body point
    can sit around a corner, which flips the offset direction but not
    the body normal."""
    pos = np.asarray(pos, float)
    tris = np.asarray(tris)
    cents = pos[tris].mean(1)
    _, body_n, _, _, _ = near(cents, body_skin.p[body_skin.tri])
    fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    keep = (fn * body_n).sum(1) > 0
    # Coherence cleanup: the two shells are large coherent regions, but at
    # the shoulder/sleeve junction the nearest body surface can be the
    # wrong part (torso vs arm), speckling single triangles of the wrong
    # shell into the other (measured F41: isolated 3-vertex open
    # components at the shoulders after the raw sign test). Majority-vote
    # over edge-neighbour triangles removes specks; rim triangles keep a
    # same-shell majority (2 of 3 neighbours) and survive.
    edges = {}
    for ti, t in enumerate(tris):
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            edges.setdefault(tuple(sorted((int(a), int(b)))), []).append(ti)
    nbrs = [[] for _ in range(len(tris))]
    for ts in edges.values():
        if len(ts) == 2:
            nbrs[ts[0]].append(ts[1])
            nbrs[ts[1]].append(ts[0])
    for _ in range(6):
        votes = keep.astype(float).copy()
        cnt = np.ones(len(tris))
        for ti, ns in enumerate(nbrs):
            if ns:
                votes[ti] += float(keep[ns].sum())
                cnt[ti] += len(ns)
        keep = votes * 2 > cnt
    # Hole grow: a dropped OUTER triangle in a small classification hole
    # touches kept shell on two edges (measured M67: a 2-tri diamond hole
    # at the right shoulder, 4-vertex open component). A lining triangle
    # touches the outer shell on exactly one rim edge, so requiring two
    # kept edge-neighbours fills holes without readmitting the lining.
    for _ in range(len(tris)):
        grow = [ti for ti in range(len(tris))
                if not keep[ti] and sum(bool(keep[j]) for j in nbrs[ti]) >= 2]
        if not grow:
            break
        keep[grow] = True
    return tris[keep]


def smooth_skirt_weights(weights, tris, passes=20):
    """K3 gown-walk fix: graph-smooth skirt skin weights over the skirt mesh.

    upper_segment_weights takes each vertex's weights from its NEAREST
    upper-body triangle, which switches wholesale between the left and
    right thigh along the skirt's front/back centreline (measured on the
    K1 F41/M67 persons: adjacent centreline verts carry disjoint L/R
    thigh weights, dw=2.0, and in walk frames the edge between them
    stretches to 250-340mm -- the sharp step in the back outline of the
    walk tiles). Averaging weights over mesh neighbours (0.5 self +
    0.5 neighbour mean, `passes` rounds) blends that switch over a few
    edges (~60mm), so centreline panel verts carry a L/R blend and stay
    with the pelvis instead of tearing between the thighs. Pure function
    of (weights, tris)."""
    w = np.asarray(weights, float).copy()
    tris = np.asarray(tris)
    e = np.unique(np.sort(np.concatenate(
        [tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1), axis=0)
    if not len(e):
        return w
    for _ in range(passes):
        acc = np.zeros_like(w)
        deg = np.zeros(len(w))
        np.add.at(acc, e[:, 0], w[e[:, 1]])
        np.add.at(acc, e[:, 1], w[e[:, 0]])
        np.add.at(deg, e[:, 0], 1)
        np.add.at(deg, e[:, 1], 1)
        w = 0.5 * w + 0.5 * acc / np.maximum(deg, 1)[:, None]
    return w / np.maximum(w.sum(1, keepdims=True), 1e-12)


def pelvis_segment_weights(pos, body_skin, joint_names):
    """K3 gown-walk: barycentric body weights from the nearest PELVIS/TORSO
    triangle (pelvis/spine/chest-dominant skin only). Used at the skirt's
    front/back centreline, where panel cloth bridges between the legs
    from the hips -- weighting it to either thigh tears the panel in
    stride (measured F41 back-hem notch at walk f5)."""
    torso_cols = [k for k, n in enumerate(joint_names)
                  if n.lower().startswith(("pelvis", "spine", "chest"))]
    torso_vert = body_skin.w[:, torso_cols].sum(1) >= 0.5 if torso_cols else np.ones(len(body_skin.p), bool)
    tri = body_skin.tri[torso_vert[body_skin.tri].all(1)]
    if not len(tri):
        raise SystemExit("gown pelvis weights: no pelvis/torso triangles on this body")
    _, _, _, t, bary = near(np.asarray(pos, float), body_skin.p[tri])
    w = np.einsum("ij,ijk->ik", bary, body_skin.w[tri[t]])
    return w / np.maximum(w.sum(1, keepdims=True), 1e-12)


def upper_segment_weights(pos, body_skin, joint_names):
    """K1-1 skirt weights: barycentric body weights from the nearest UPPER-body
    triangle (torso/thigh; shin/foot-dominant triangles excluded).

    The library skirt fit weights each panel vertex by its bind-nearest skin
    -- the shin front far below a wide front panel -- so in a walk swing the
    thigh flexes through panel triangles whose shin-weighted corners stay
    behind (M67 walk frames: skin slit/disc through the front panel). The
    skirt is clipped at the knee, so every skirt vertex hangs over torso or
    thigh skin; weighting it from that skin makes the panel follow the thigh
    it covers. Positions unchanged."""
    lower_cols = [k for k, n in enumerate(joint_names)
                  if n.lower().startswith(("lowerleg", "foot", "toe"))]
    upper_vert = body_skin.w[:, lower_cols].sum(1) < 0.5 if lower_cols else np.ones(len(body_skin.p), bool)
    tri = body_skin.tri[upper_vert[body_skin.tri].all(1)]
    if not len(tri):
        raise SystemExit("gown skirt weights: no upper-body triangles on this body")
    _, _, _, t, bary = near(np.asarray(pos, float), body_skin.p[tri])
    w = np.einsum("ij,ijk->ik", bary, body_skin.w[tri[t]])
    return w / np.maximum(w.sum(1, keepdims=True), 1e-12)


def subdivide_once(pos, uv, weights, tris):
    """Midpoint subdivision (K1-1): the crudegown skirt is coarse (~360 verts
    clipped); its top ring chords sag inside the shared outline arc at the
    stitch, grooving a visible seam line (measured F24 front). One level
    quarters the sag and lets walk panels follow the thigh more closely.
    Original vertices keep their exact positions/uv/weights; midpoints lerp."""
    pos = np.asarray(pos, float); uv = np.asarray(uv, float); weights = np.asarray(weights, float)
    tris = np.asarray(tris)
    cache = {}
    new_pos = list(pos); new_uv = list(uv); new_w = list(weights)
    def mid(a, b):
        key = (min(a, b), max(a, b))
        if key not in cache:
            cache[key] = len(new_pos)
            new_pos.append(0.5 * (pos[a] + pos[b]))
            new_uv.append(0.5 * (uv[a] + uv[b]))
            new_w.append(0.5 * (weights[a] + weights[b]))
        return cache[key]
    out = []
    for a, b, c in tris:
        ab, bc, ca = mid(int(a), int(b)), mid(int(b), int(c)), mid(int(c), int(a))
        out += [(a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca)]
    return (np.array(new_pos), np.array(new_uv), np.array(new_w), np.array(out))


def smooth_seam_band(pos, tris, cut_y, band_m=0.025, passes=2):
    """K1-1: laplacian-smooth only the stitch band (vertices within band_m of
    the cut plane) over the joined mesh graph, so the triangulation density
    change at the seam (dense top vs coarse skirt) shades as one surface
    instead of a line (measured F24 front). Vertices outside the band are
    byte-identical."""
    pos = np.asarray(pos, float)
    out = pos.copy()
    near = np.abs(out[:, 1] - cut_y) < band_m
    if not near.any():
        return out
    e = np.unique(np.sort(np.concatenate(
        [tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1), axis=0)
    for _ in range(passes):
        acc = np.zeros_like(out); deg = np.zeros(len(out))
        np.add.at(acc, e[:, 0], out[e[:, 1]]); np.add.at(acc, e[:, 1], out[e[:, 0]])
        np.add.at(deg, e[:, 0], 1); np.add.at(deg, e[:, 1], 1)
        mean = acc / np.maximum(deg, 1)[:, None]
        out[near] = 0.5 * out[near] + 0.5 * mean[near]
    return out


def seam_blended_normals(pos, tris, top_loop, skirt_loop, axis_xz):
    """Welded-position normals for the joined mesh with seam pairs averaged.
    `top_loop`/`skirt_loop` are vertex indices into the JOINED pos array."""
    fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    wid = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_inverse=True)[1].ravel()
    acc = np.zeros((int(wid.max()) + 1, 3))
    for k in range(3):
        np.add.at(acc, wid[tris[:, k]], fn)
    acc /= np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
    normals = acc[wid]
    axis_xz = np.asarray(axis_xz, float)

    def theta(idx):
        rel = pos[idx] - np.array([axis_xz[0], 0.0, axis_xz[1]])
        return np.arctan2(rel[:, 2], rel[:, 0])

    if len(top_loop) and len(skirt_loop):
        ta, sa = theta(top_loop), theta(skirt_loop)
        # nearest skirt vertex per top vertex (circular angle distance)
        d = np.abs((ta[:, None] - sa[None, :] + np.pi) % (2 * np.pi) - np.pi)
        nearest = np.asarray(skirt_loop)[d.argmin(1)]
        avg = normals[top_loop] + normals[nearest]
        avg /= np.maximum(np.linalg.norm(avg, axis=1, keepdims=True), 1e-12)
        normals[top_loop] = avg
        normals[nearest] = avg
    return normals


def delete_meshes(doc: dict, mesh_indices: list[int]) -> dict:
    """Remove meshes and their nodes, remapping every node/mesh index.
    Refuses if a deleted node is a skin joint (it never is for garments)."""
    doomed_mesh = set(mesh_indices)
    joint_nodes = {j for s in doc.get("skins", []) for j in s.get("joints", [])}
    doomed_nodes = {i for i, n in enumerate(doc["nodes"]) if n.get("mesh") in doomed_mesh}
    if doomed_nodes & joint_nodes:
        raise SystemExit(f"refusing to delete skin-joint nodes {sorted(doomed_nodes & joint_nodes)}")
    node_map, mesh_map = {}, {}
    for i in range(len(doc["nodes"])):
        if i not in doomed_nodes:
            node_map[i] = len(node_map)
    for i in range(len(doc["meshes"])):
        if i not in doomed_mesh:
            mesh_map[i] = len(mesh_map)
    nodes = []
    for i, n in enumerate(doc["nodes"]):
        if i in doomed_nodes:
            continue
        n = dict(n)
        if "mesh" in n:
            n["mesh"] = mesh_map[n["mesh"]]
        if "children" in n:
            n["children"] = [node_map[c] for c in n["children"] if c not in doomed_nodes]
        nodes.append(n)
    doc["nodes"] = nodes
    doc["meshes"] = [m for i, m in enumerate(doc["meshes"]) if i not in doomed_mesh]
    for scene in doc.get("scenes", []):
        if "nodes" in scene:
            scene["nodes"] = [node_map[i] for i in scene["nodes"] if i not in doomed_nodes]
    for skin in doc.get("skins", []):
        skin["joints"] = [node_map[j] for j in skin["joints"]]
        # K1 (reviews/J1 FIX 1): the skin's skeleton root node remaps too --
        # leaving it written pointed past the surviving nodes when a node
        # before it was deleted.
        if "skeleton" in skin:
            if skin["skeleton"] in doomed_nodes:
                raise SystemExit(f"refusing to delete the skeleton root node {skin['skeleton']}")
            skin["skeleton"] = node_map[skin["skeleton"]]
    for anim in doc.get("animations", []):
        channels = []
        for ch in anim.get("channels", []):
            node = ch.get("target", {}).get("node")
            if node in doomed_nodes:
                continue
            if node is not None:
                ch["target"]["node"] = node_map[node]
            channels.append(ch)
        anim["channels"] = channels
    return {"deletedMeshes": sorted(doomed_mesh), "deletedNodes": sorted(doomed_nodes)}


def gown_material_index(doc: dict) -> int:
    for i, m in enumerate(doc.get("materials", [])):
        if m.get("name") == MATERIAL_NAME:
            return i
    doc.setdefault("materials", []).append({
        "name": MATERIAL_NAME,
        "pbrMetallicRoughness": {"baseColorFactor": GOWN_FACTOR, "roughnessFactor": 0.78, "metallicFactor": 0},
        "doubleSided": True,
    })
    return len(doc["materials"]) - 1


def _write_primitive(doc, out, prim, fit, material_idx):
    """Append one fitted mesh's accessors and point prim at them."""
    # recompute smooth normals over the welded fit when tris were clipped
    pos, tris = fit["pos"], fit["tris"]
    if "normals" in fit and len(fit["normals"]) == len(pos):
        normals = fit["normals"]
    else:
        # K1-1: accumulate per WELDED position (the joined mesh carries
        # UV-split corners; per-corner normals would seam at every UV split
        # and across the stitch band). Same result on already-welded fits.
        fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        wid = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_inverse=True)[1].ravel()
        acc = np.zeros((int(wid.max()) + 1, 3))
        for k in range(3):
            np.add.at(acc, wid[tris[:, k]], fn)
        normals = (acc / np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12))[wid]
    w = fit.get("dense")
    if w is None:
        # sparse j4/w4 back to dense for a uniform top4 finish
        nj = int(fit["j4"].max()) + 1 if len(fit["j4"]) else 1
        # caller passes dense for clipped fits; fitted_library_mesh fits carry dense
        raise SystemExit("internal: fit carries no dense weights")
    w = top4(w / np.maximum(w.sum(1, keepdims=True), 1e-12))
    order = np.argsort(-w, axis=1)[:, :4]
    j4 = order.astype("<u2")
    w4 = (np.take_along_axis(w, order, 1) / np.maximum(np.take_along_axis(w, order, 1).sum(1, keepdims=True), 1e-12)).astype("<f4")
    prim["attributes"] = {
        "POSITION": append_attr(doc, out, pos.astype("<f4"), 5126, "VEC3"),
        "NORMAL": append_attr(doc, out, normals.astype("<f4"), 5126, "VEC3"),
        "TEXCOORD_0": append_attr(doc, out, fit["uv"].astype("<f4"), 5126, "VEC2"),
        "JOINTS_0": append_attr(doc, out, j4, 5123, "VEC4"),
        "WEIGHTS_0": append_attr(doc, out, w4, 5126, "VEC4"),
    }
    flat = tris.ravel()
    prim["indices"] = append_index_arrays(doc, out, {"i": flat}, 5123 if flat.max() < 65536 else 5125)["i"]
    prim["material"] = material_idx
    prim.pop("targets", None)


def garment_slots(doc: dict):
    """(upper, lower, declared) mesh indices of a bake GLB by garment-table
    library tokens. Footwear/hair/eyes/body are never garment slots."""
    names = [m.get("name", "").lower() for m in doc["meshes"]]
    # K1 (reviews/J1 FIX 1): the gown skirt piece carries the hospital-gown
    # prefix (an UPPER token) but is the lower piece -- classify it lower
    # first, or a second run on this tool's own output sees two uppers.
    lower = [i for i, n in enumerate(names) if any(t in n for t in LOWER_TOKENS)]
    upper = [i for i, n in enumerate(names) if i not in lower
             and any(t in n for t in UPPER_TOKENS) and "declared" not in n]
    declared = [i for i, n in enumerate(names) if "declared" in n and "upper" in n]
    return upper, lower, declared


def run(a) -> dict:
    doc, blob = read_glb(str(a.glb))
    out = bytearray(blob)
    bodies = [m for m in doc["meshes"] if m.get("name", "").endswith("_body")]
    if len(bodies) != 1:
        raise SystemExit(f"expected exactly one mesh ending in _body, found {len(bodies)}")
    body = bodies[0]
    subject = body["name"][: -len("_body")].removeprefix("mpfb_")
    upper, lower, declared = garment_slots(doc)
    if len(upper) != 1:
        raise SystemExit(
            f"hospital gown needs exactly one upper garment mesh to host the top, found "
            f"{[doc['meshes'][i]['name'] for i in upper]}")
    if len(lower) > 1:
        raise SystemExit(f"hospital gown needs at most one lower garment mesh, found "
                         f"{[doc['meshes'][i]['name'] for i in lower]}")

    node = next(n for n in doc["nodes"] if "mesh" in n and doc["meshes"][n["mesh"]] is body)
    joints = doc["skins"][node["skin"]]["joints"]
    body_skin = node["skin"]
    world, _, _ = node_world(doc)
    joint_pos = {doc["nodes"][j].get("name", ""): world[j][:3, 3].astype(float) for j in joints}
    joint_y = {n: float(p[1]) for n, p in joint_pos.items()}
    knee_vals = [joint_y[n] for n in ("lowerleg01.L", "lowerleg01.R") if n in joint_y]
    if not knee_vals:
        raise SystemExit("body skeleton has no lowerleg01 (knee) joint to cut the skirt at")
    knee_y = float(np.mean(knee_vals))
    # K1-1 drape frame from this body's skeleton: armpit at the upperarm01
    # (shoulder) joints, torso axis through the spine03/spine04 midpoint.
    armpit_vals = [joint_y[n] for n in ("upperarm01.L", "upperarm01.R") if n in joint_y]
    spine_vals = [joint_pos[n] for n in ("spine03", "spine04") if n in joint_pos]
    if not armpit_vals or len(spine_vals) != 2:
        raise SystemExit("body skeleton lacks upperarm01/spine03/spine04 for the gown drape frame")
    armpit_y = float(np.mean(armpit_vals))
    axis_xz = np.mean(spine_vals, axis=0)[[0, 2]]

    top_fit = fitted_library_mesh(doc, blob, body, joints, a.top_mhclo)
    skirt_fit = fitted_library_mesh(doc, blob, body, joints, a.skirt_mhclo)
    # K1-1 one closed surface. The library top is a CLOSED solid (no hem
    # boundary loop exists -- its hem is an underside facing), so both
    # pieces are CUT at one hem plane: the top keeps y>=cut, the skirt
    # y<=cut (its old J1 overlap above the hem is needless once both pieces
    # share one outline). After draping, both cut loops lie on the same
    # outline at the same height, and stitch_gown_loops zips them.
    joint_names = [doc["nodes"][j].get("name", "") for j in joints]
    torso_cols = [k for k, n in enumerate(joint_names)
                  if n.startswith(("spine", "chest", "neck", "clavicle", "pelvis"))]
    torso_full = top_fit["dense"][:, torso_cols].sum(1) >= 0.5
    hem_y = float(np.percentile(top_fit["pos"][torso_full][:, 1], 2))
    cut_y = hem_y + 0.015
    # K3 (reviews/K1 FIX 1): outer shell only for the top (see
    # outer_shell_tris) -- the closed solid's inner lining rim at the cut
    # cannot be stitched shut and measured as a whole open seam loop.
    body_surface = Surface(doc, blob, body["primitives"], len(joints))
    top_outer_tris = outer_shell_tris(top_fit["pos"], top_fit["tris"], body_surface)
    top_clipped = clip_y_band(top_fit["pos"], top_fit["uv"], top_fit["dense"],
                              top_outer_tris, cut_y, float(top_fit["pos"][:, 1].max()) + 0.1)
    top_clipped = {**top_clipped, "dense": top_clipped["weights"]}
    skirt = clip_y_band(skirt_fit["pos"], skirt_fit["uv"], skirt_fit["dense"],
                        skirt_fit["tris"], knee_y, cut_y)
    skirt = {**skirt, "dense": skirt["weights"]}
    spos, suv, sw, stris = subdivide_once(skirt["pos"], skirt["uv"], skirt["dense"], skirt["tris"])
    # K3 gown-walk: subdivide a second time. The crudegown skirt's back/
    # front centreline edges are 30-75mm long even after one subdivision;
    # a weight switch across one such edge stretches it to a visible
    # outline step in stride (measured F41 back hem notch at f5). Halving
    # the edges again distributes the same strain over shorter edges.
    spos, suv, sw, stris = subdivide_once(spos, suv, sw, stris)
    skirt = {"pos": spos, "uv": suv, "tris": stris, "dense": sw}

    # K1-1: drape both pieces onto ONE shared outline before any refit.
    # Top: torso-weighted vertices only (sleeves keep their shape). Skirt:
    # every vertex (one tube below the hip). Normals recompute in
    # _write_primitive from the joined positions.
    top_mask = top_clipped["dense"][:, torso_cols].sum(1) >= 0.5
    skirt_mask = np.ones(len(skirt["pos"]), bool)
    profile = gown_drape_profile(
        [(top_clipped["pos"], top_mask), (skirt["pos"], skirt_mask)], axis_xz, armpit_y)
    top_pos = apply_gown_drape(top_clipped["pos"], profile, top_mask, 0.0)
    skirt_pos = apply_gown_drape(skirt["pos"], profile, skirt_mask, 0.0)
    # K1-1 motion fix (measured M67 walk: swing thigh through the front
    # panel): skirt panel vertices take torso/thigh skin weights (see
    # upper_segment_weights), so the panel follows the thigh it covers.
    # Blend zone at the seam (measured F24 final: full thigh weights at the
    # seam loop let the refit check pose pull the skirt side away from the
    # torso-weighted top loop, opening a skin gap at the waist): keep the
    # library weights at the seam, blend to upper-segment weights over
    # 30-100 mm below the cut.
    upper_w = upper_segment_weights(skirt_pos, body_surface, joint_names)
    blend_a = np.clip((cut_y - 0.03 - skirt_pos[:, 1]) / 0.07, 0.0, 1.0)[:, None]
    skirt_dense = (1 - blend_a) * skirt["dense"] + blend_a * upper_w
    # K3 gown-walk steps: graph-smooth the blended skirt weights (see
    # smooth_skirt_weights), then restore the seam blend zone exactly --
    # seam verts keep the K1 blend (library at the cut), smoothing takes
    # over below it. Mix is by the same blend_a, so the field is
    # continuous from the cut down.
    skirt_smooth = smooth_skirt_weights(skirt_dense, skirt["tris"])
    skirt_dense = (1 - blend_a) * skirt_dense + blend_a * skirt_smooth
    # K3 gown-walk centreline: front/back centre panel verts (small |x|
    # offset from the torso axis relative to their radius) take pelvis
    # weights instead of either thigh's -- the cloth there bridges the
    # legs from the hips in stride. Smoothing alone (even 20 passes over
    # a twice-subdivided skirt) still left a back-hem notch at F41 f5.
    rel = skirt_pos - np.array([axis_xz[0], 0.0, axis_xz[1]])
    rad = np.maximum(np.hypot(rel[:, 0], rel[:, 2]), 1e-9)
    # Fade the pelvis blend out at the hem itself: hem-corner verts keep
    # the smoothed thigh blend (they ARE the front/back silhouette
    # corners in side view), mid-skirt centre verts take pelvis weights.
    hem_fade = np.clip((skirt_pos[:, 1] - knee_y) / 0.10, 0, 1)[:, None]
    centre = np.clip(1 - np.abs(rel[:, 0]) / rad / 0.18, 0, 1)[:, None] * blend_a * hem_fade
    pelvis_w = pelvis_segment_weights(skirt_pos, body_surface, joint_names)
    skirt = {**skirt, "dense": (1 - centre) * skirt_dense + centre * pelvis_w}
    joined_pos, joined_tris = stitch_gown_loops(
        top_pos, top_clipped["tris"], skirt_pos, skirt["tris"], axis_xz)
    joined_pos = smooth_seam_band(joined_pos, joined_tris, cut_y)
    joined = {"pos": joined_pos,
              "uv": np.concatenate([top_clipped["uv"], skirt["uv"]]),
              "tris": joined_tris,
              "dense": np.concatenate([top_clipped["dense"], skirt["dense"]])}
    # K1-1 seam shading (measured F24 front line): welded normals with the
    # stitch-loop pairs averaged, so the cut shades as one surface.
    top_loop_j = boundary_loop(top_pos, top_clipped["tris"], axis_xz, want_lowest=True)
    skirt_loop_j = [i + len(top_pos) for i in
                    boundary_loop(skirt_pos, skirt["tris"], axis_xz, want_lowest=False)]
    joined["normals"] = seam_blended_normals(joined_pos, joined_tris, top_loop_j, skirt_loop_j, axis_xz)

    material_idx = gown_material_index(doc)
    drape_info = {"armpitY": round(armpit_y, 4), "axisXz": [round(float(v), 4) for v in axis_xz],
                  "flare": GOWN_FLARE, "profileLevels": int(len(profile["levels"])),
                  "topMovedVerts": int((top_mask & (top_pos[:, 1] < armpit_y)).sum()),
                  "hemY": round(hem_y, 4)}
    extras = {"sourceRecipe": f"{TOOL}#one-closed-surface-draped",
              "garmentClass": "gown", "topMhclo": Path(str(a.top_mhclo)).name,
              "skirtMhclo": Path(str(a.skirt_mhclo)).name,
              "kneeY": round(knee_y, 4), **drape_info}

    host = doc["meshes"][upper[0]]
    if len(host["primitives"]) != 1:
        raise SystemExit(f"host upper mesh {host['name']!r} has {len(host['primitives'])} primitives, expected 1")
    _write_primitive(doc, out, host["primitives"][0], joined, material_idx)
    host["name"] = f"{a.top_library}_mpfb_{subject}_mesh"
    host["extras"] = extras
    for n in doc["nodes"]:
        if n.get("mesh") == upper[0]:
            n["name"] = host["name"]
    gown_name = host["name"]

    # The trousers the skirt replaced (and any declared upper marker) are
    # deleted outright: the joined gown lives in the host slot alone.
    doomed = list(lower) + list(declared)
    deleted = delete_meshes(doc, doomed) if doomed else {"deletedMeshes": [], "deletedNodes": []}

    while len(out) % 4:
        out.append(0)
    doc["buffers"][0]["byteLength"] = len(out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    write_glb(str(a.out), doc, bytes(out))
    report = {"mode": "one-closed-surface-draped", "gown": gown_name,
              "topVerts": int(len(top_fit["pos"])), "skirtVerts": int(len(skirt["pos"])),
              "joinedVerts": int(len(joined_pos)), "joinedTris": int(len(joined_tris)),
              "kneeY": round(knee_y, 4), "hemY": round(hem_y, 4), "drape": drape_info,
              "deleted": deleted, "material": MATERIAL_NAME,
              "topMhclo": str(a.top_mhclo), "skirtMhclo": str(a.skirt_mhclo)}
    print(f"HOSPITAL_GOWN_ONE_SURFACE {json.dumps(report)}")
    from glb_index_io import decode
    back, back_blob = read_glb(str(a.out))
    for want in (gown_name,):
        mesh = next(m for m in back["meshes"] if m.get("name") == want)
        for ai in mesh["primitives"][0]["attributes"].values():
            decode(back, back_blob, ai)
        decode(back, back_blob, mesh["primitives"][0]["indices"])
    print(f"re-read {a.out.name}: gown accessors decode, meshes={[m.get('name') for m in back['meshes']]}")
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="hospital gown: fitted library top over a knee-cut crudegown skirt, one cloth")
    ap.add_argument("--glb", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--top-mhclo", type=Path, default=Path(LIB) / (LIBRARY["scrub_shirt"] + ".mhclo"))
    ap.add_argument("--skirt-mhclo", type=Path, default=Path(LIB) / (LIBRARY["gown"] + ".mhclo"))
    # K1 (reviews/J1 FIX 1): the joined gown carries the garment table's
    # hospital-gown library name exactly, so the table row, garment_refit
    # ORDER ("gown", loose) and cast_bind_check (first-party by that
    # prefix) all classify it as the gown. --skirt-library is accepted for
    # CLI compatibility with the J1 two-piece invocation and ignored.
    ap.add_argument("--top-library", default="openclinxr_real_garment_hospital_gown",
                    help="mesh library name for the joined gown (garment-table hospital_gown row)")
    ap.add_argument("--skirt-library", default=None,
                    help="ignored (J1 two-piece compatibility); the gown is one joined surface")
    a = ap.parse_args()
    print(a.out.name, run(a))


if __name__ == "__main__":
    main()
