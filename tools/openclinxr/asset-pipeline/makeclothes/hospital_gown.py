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
refit, both pieces are draped onto ONE shared outline per direction
around the torso axis (spine03/spine04 midpoint) below the armpit
(upperarm01 joint height, this body's skeleton) by `apply_gown_drape`
(top torso vertices only -- sleeves excluded by their arm weights; the
whole skirt, which is one tube below the hip). Two-piece on that outline
(the first K1 attempt) still showed the top hem as a faint line/step at
the sides, because the hem is a boundary edge sitting proud of the
skirt. The shared outline makes the overlap needless, so the shipped
form is ONE CLOSED SURFACE: the skirt is clipped at the top's mean hem
height, both pieces are draped onto the shared outline, and the top hem
loop is welded to the skirt's top loop (`stitch_gown_loops`), so motion
bends one surface. (K1-1's outline was the running-maximum cloth radius
plus flare; K6 replaced it with the lying body hull -- see the K6 note
at the end of this docstring.)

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

K6 (owner grade of K5): the gown is only offered to a patient LYING on a
bed, trolley or exam table, so it needs no walking room and no A-line. The
K1-1 running-maximum outline plus flare (0.085/m below the armpit) is gone:
measured in the lying pose (bind front +Z maps to world up under the
product's supine root basis) the K5 hem stood 122-137 mm (median, front
verts) off the thighs on F24/F41/M67 and its back panel sat 146-155 mm
behind the legs -- a stiff open cone showing the thighs from the foot of
the trolley. The shared outline is now the BODY's own hull at each height
(`gown_lying_profile`: per height band and direction around the torso
axis, the furthest upper-body skin radius) plus a small directional
clearance -- front 25 mm (the panel rests on the thighs/abdomen when
lying), sides 18 mm, back 3 mm (the back panel lies on the mattress
instead of through it) -- with NO running maximum and NO flare, so the
hem follows the legs at the knee (skirt clipped 30 mm below the knee
joint) instead of inheriting the chest/hip radius plus flare. Standing
and walking are no longer claimed for this garment (the garment-table
row and the recipe pose gate already offer it lying-only).

K6 seam: the K1-1 stitch band joined two loops that both lie on the same
outline at the same cut height, so every band triangle was a degenerate
sliver (median area 0.09 mm^2 on F41); laplacian seam smoothing across
the band then folded those slivers (431 faces at the cut with vertex
normals opposite their face normals, 402 facing inward -- the ragged
dark dashed line round the hips). The loops are now separated by 8 mm
before banding (a real surface strip) and smoothing runs within each
piece before the stitch, never across the band. (A shared-ring weld was
tried and rejected the same day: remapping the skirt ring onto the
coarser top ring leaves chord holes -- the welded single-edge oracle
counted 8 boundary components on the synthetic stitch instead of 2.)

DR1 (owner, 12-25): the fitted-hull shape above was stopped before its
proof -- the foot view still showed a torn hem, skin patches and loose
cloth between the knees, and a hem-gap number had passed on that torn
hem. The gown is now built in two stages. This tool still makes the
PATTERN: the same two library garments (scrub top outer shell + knee-cut
crudegown skirt, stitched into one surface -- the licence credits of K6
section 4 therefore still describe real geometry in the mesh), but
INFLATED roomy and clear of the body instead of projected onto the K6
lying hull (see `inflate_pattern_top` / `inflate_pattern_skirt`). The
pattern construction stays here because it is gown-specific (which
library pieces, where the hem sits, how the loops stitch); everything
that knows about drape -- posing, colliders, the cloth solver, fabric,
weight transfer, inverse pose, refusal checks -- lives in the generic
`drape_garment.py` step, which this tool calls with the gown mesh name,
the lying pose, the cotton_gown fabric, the hospital-bed support GLB and
explicit pins (neckline loop + sleeve shoulder rings). The K6 hull
helpers (`gown_lying_profile`, `apply_gown_drape`,
`upper_segment_weights`, `smooth_skirt_weights`) are retained below for
the record and their tests; the shipped path no longer calls them.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import drape_garment as dg  # noqa: E402
from cast_bind_check import LIB, LIBRARY, node_world  # noqa: E402
from garment_refit import Surface, near, top4  # noqa: E402
from garment_swap import append_attr, fitted_library_mesh  # noqa: E402
from glb_index_io import append_index_arrays, read_glb, write_glb  # noqa: E402

TOOL = "tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py"
MATERIAL_NAME = "openclinxr_real_garment_hospital_gown_phenotype_L0"
# The locked clinical-gown colour the shipped gown carries (Anny builder).
GOWN_FACTOR = [0.15, 0.55, 0.82, 1.0]
# K6 lying-clearance constants (garment construction, not body
# measurements): cloth-to-skin distance on the shared outline by
# direction around the torso axis (front = bind +Z, which maps to world
# up in the supine pose). The front panel rests on the thighs/abdomen
# when lying (25 mm), the sides clear the legs (18 mm), and the back
# panel lies on the mattress (3 mm) instead of sinking through it.
LYING_CLEARANCE_FRONT_M = 0.025
LYING_CLEARANCE_SIDE_M = 0.018
LYING_CLEARANCE_BACK_M = 0.003
DRAPE_SECTORS = 72
DRAPE_Y_STEP_M = 0.01
# DR2 B: hem at MID-SHIN -- halfway between the knee joint (lowerleg01)
# and the foot joint (ankle) of this body, computed in run(). DR1 kept
# the hem 30 mm below the knee; from the foot that left the front panel
# a short bridge over the valley with an open tunnel under it. The
# lengthening uses the crudegown skirt's own rows below the knee (the
# library gown already extends past mid-shin: measured fitted skirt
# min y 0.128 m vs knee 0.468 m on F41) -- the clip plane moves, the
# existing rows are not stretched; the usual two midpoint subdivisions
# then give clean even rows between them.
def gown_hem_bottom_y(knee_y, foot_y):
    """Mid-shin hem height (bind Y) from this body's knee/foot joints."""
    return 0.5 * (float(knee_y) + float(foot_y))
# K6: centreline panel sag into the inter-leg valley (see run()).
# Try 2 (measured on the recipe woman in the browser foot view: thigh skin
# jagged through the hem front panel): the 20 mm pull pushed front centre
# panel verts from hull+20 mm to hull+0, into the thigh front surface.
VALLEY_PULL_M = 0.0


def lying_clearance(theta):
    """Directional cloth clearance (m) at angle theta around the torso
    axis: front (sin=+1) 25 mm, sides (sin=0) 18 mm, back (sin=-1) 3 mm,
    smooth in between."""
    s = np.sin(np.asarray(theta, float))
    c = np.full(np.shape(s), LYING_CLEARANCE_SIDE_M, dtype=float)
    c = np.where(s > 0, LYING_CLEARANCE_SIDE_M + (LYING_CLEARANCE_FRONT_M - LYING_CLEARANCE_SIDE_M) * s * s, c)
    c = np.where(s < 0, LYING_CLEARANCE_SIDE_M + (LYING_CLEARANCE_BACK_M - LYING_CLEARANCE_SIDE_M) * s * s, c)
    return c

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


def gown_lying_profile(body_pos, body_mask, axis_xz, armpit_y, y_bottom,
                       sectors=DRAPE_SECTORS, y_step=DRAPE_Y_STEP_M):
    """K6 shared gown outline for a LYING patient: the body's own hull at
    each height, plus directional clearance. No running maximum, no flare.

    `body_pos`/`body_mask` are this body's skin vertices and the
    upper-body (torso/thigh-dominant) selection. Returns a profile dict
    consumed by apply_gown_drape: for each of `sectors` angle bands and
    each height band from the armpit down to `y_bottom`, the furthest
    upper-body skin radius from the torso axis IN THAT BAND (the hull of
    both legs' cross-section where the band crosses the thighs), plus
    `lying_clearance` for the sector. Bands/sectors with no skin (the
    lowest hem bands, sparse directions) are filled from the nearest
    populated band/sector -- never from zero -- then the profile is
    smoothed lightly in angle (circular) and height. Pure function of
    its inputs (axis/armpit are the caller's skeleton values)."""
    axis_xz = np.asarray(axis_xz, float)
    pos = np.asarray(body_pos, float)
    sel = np.asarray(body_mask, bool) & (pos[:, 1] < armpit_y) & (pos[:, 1] >= y_bottom - y_step)
    if not sel.any():
        raise SystemExit("gown lying profile: no upper-body skin below the armpit")
    allp = pos[sel]
    n_levels = max(1, int(np.ceil((armpit_y - y_bottom) / y_step)))
    levels = armpit_y - y_step * np.arange(n_levels + 1)  # descending band tops
    rel = allp[:, :3] - np.array([axis_xz[0], 0.0, axis_xz[1]])
    theta = np.arctan2(rel[:, 2], rel[:, 0])
    radius = np.hypot(rel[:, 0], rel[:, 2])
    sec = np.floor((theta + np.pi) / (2 * np.pi) * sectors).astype(int) % sectors
    band = np.clip(np.floor((armpit_y - allp[:, 1]) / y_step).astype(int), 0, n_levels)
    prof = np.full((sectors, n_levels + 1), -np.inf)
    np.maximum.at(prof, (sec, band), radius)
    # fill every (sector, band) from the nearest populated band in the same
    # sector (vertical), then circularly from populated sectors
    populated = np.isfinite(prof).any(1)
    if not populated.any():
        raise SystemExit("gown lying profile: no upper-body skin in any sector")
    for s in range(sectors):
        finite = np.flatnonzero(np.isfinite(prof[s]))
        if not len(finite):
            continue
        prof[s] = np.interp(np.arange(prof.shape[1]), finite, prof[s, finite])
    if not populated.all():
        src = np.flatnonzero(populated)
        ext_src = np.concatenate([src - sectors, src, src + sectors])
        ext_vals = np.concatenate([prof[populated]] * 3)
        empty = np.flatnonzero(~populated)
        for lv in range(prof.shape[1]):
            prof[empty, lv] = np.interp(empty, ext_src, ext_vals[:, lv])
    # directional clearance per sector centre (front = +Z = theta +pi/2)
    centres = -np.pi + (np.arange(sectors) + 0.5) * (2 * np.pi / sectors)
    prof = prof + lying_clearance(centres)[:, None]
    for _ in range(2):
        prof = 0.5 * prof + 0.25 * (np.roll(prof, 1, axis=0) + np.roll(prof, -1, axis=0))
    pad = np.concatenate([prof[:, :1], prof, prof[:, -1:]], axis=1)
    prof = 0.25 * (pad[:, :-2] + 2 * pad[:, 1:-1] + pad[:, 2:])
    return {"axis_xz": axis_xz, "armpit_y": float(armpit_y), "levels": levels,
            "prof": prof, "flare": 0.0, "sectors": int(sectors), "y_step": float(y_step)}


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
    """K1-1/K6: join the draped top and skirt into ONE closed surface.

    The stitch band connects the top's bottom-hem loop to the skirt's top
    loop (both lying on the shared drape outline). Loops are merged by
    angle around the torso axis: repeatedly advance whichever loop's next
    vertex has the smaller angle, emitting a triangle across the band.
    Band winding is fixed by the outward radial test, so the band faces
    the same way as the cloth. Returns (pos, tris) concatenated:
    top verts first, then skirt verts offset.

    K6 seam fix: both loops lie on the SAME outline at the SAME cut
    height, so the K1-1 band triangles were degenerate slivers (median
    area 0.09 mm^2 on F41) -- and laplacian seam smoothing ACROSS them
    folded the ring into inward-facing facets (402 inward band faces on
    F41: the ragged dark dashed line round the hips). The caller now
    smooths each piece separately BEFORE stitching, never across the
    band, so the sliver ring stays outward and shades through the
    seam-blended vertex normals (a sub-0.1 mm^2 sliver ring rasterises
    to nothing at viewing distance). Separating the loops instead was
    tried and rejected: the boundary loop's outer-vertex filter drops
    rim verts the band never connects, and only the coincident loops'
    position-welding hid those arcs (the welded oracle then counted
    extra open components at the cut)."""
    axis_xz = np.asarray(axis_xz, float)
    top_pos = np.array(top_pos, float)
    skirt_pos = np.array(skirt_pos, float)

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
    pos = np.concatenate([top_pos, skirt_pos])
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


# DR1 pattern inflation amounts (garment construction, metres): the fitted
# library pieces are pushed clear of the body so the drape solver starts
# from a roomy sheet with no cloth-body crossings. The neckline stays
# close (it is pinned in the drape) while the body of the gown hangs roomy.
PATTERN_NECK_CLEARANCE_M = 0.012
PATTERN_TORSO_CLEARANCE_M = 0.022  # DR1 v14: best foot picture of the measured set (14 mm + stiff tension rode the panel up in v15)
PATTERN_SLEEVE_CLEARANCE_M = 0.020
PATTERN_SKIRT_CLEARANCE_M = 0.014  # DR1 v14: best foot picture of the measured set (10 mm rode up in v15)
PATTERN_HEM_EXTENSION_M = 0.010


def inflate_pattern_top(pos, dense, axis_xz, joint_pos, joint_names, neck_y):
    """DR1: push the fitted top pattern roomy and clear of the body.

    Torso verts move radially out from the torso axis (12 mm at the
    neckline, tapering to 30 mm 120 mm below it); sleeve verts move out
    from their arm segment axis by 20 mm. The blend follows each vert's
    arm-weight share, so the shoulder junction stays continuous. Pure
    function of its inputs; no body measurements are baked in."""
    pos = np.asarray(pos, float)
    dense = np.asarray(dense, float)
    axis_xz = np.asarray(axis_xz, float)
    rel = pos - np.array([axis_xz[0], 0.0, axis_xz[1]])
    rad = np.hypot(rel[:, 0], rel[:, 2])
    taper = np.clip((neck_y - pos[:, 1]) / 0.12, 0.0, 1.0)
    mag = PATTERN_NECK_CLEARANCE_M + taper * (PATTERN_TORSO_CLEARANCE_M - PATTERN_NECK_CLEARANCE_M)
    direction = np.zeros_like(pos)
    ok = rad > 1e-9
    direction[ok, 0] = rel[ok, 0] / rad[ok]
    direction[ok, 2] = rel[ok, 2] / rad[ok]
    torso_off = direction * mag[:, None]
    arm_cols = [k for k, n in enumerate(joint_names)
                if n.lower().startswith(("upperarm", "lowerarm", "hand", "finger", "thumb"))]
    arm_w = dense[:, arm_cols].sum(1) if arm_cols else np.zeros(len(pos))
    arm_w = np.clip(arm_w, 0.0, 1.0)
    sleeve_off = torso_off.copy()
    segs = []
    for side in ("L", "R"):
        a = joint_pos.get(f"upperarm01.{side}")
        b = joint_pos.get(f"lowerarm01.{side}")
        if a is not None and b is not None:
            segs.append((np.asarray(a, float), np.asarray(b, float)))
    if segs:
        best_dir = np.zeros_like(pos)
        best_dist = np.full(len(pos), np.inf)
        for a, b in segs:
            ab = b - a
            tt = np.clip(((pos - a) @ ab) / max(float(ab @ ab), 1e-12), 0.0, 1.0)
            closest = a[None, :] + tt[:, None] * ab[None, :]
            delta = pos - closest
            dist = np.linalg.norm(delta, axis=1)
            better = dist < best_dist
            dn = np.where(dist[:, None] > 1e-9, delta / np.maximum(dist[:, None], 1e-12), 0.0)
            best_dir[better] = dn[better]
            best_dist[better] = dist[better]
        sleeve_off = np.where(best_dist[:, None] > 1e-9, best_dir * PATTERN_SLEEVE_CLEARANCE_M, torso_off)
    return pos + (1 - arm_w)[:, None] * torso_off + arm_w[:, None] * sleeve_off


def inflate_pattern_skirt(pos, axis_xz, amount=PATTERN_SKIRT_CLEARANCE_M):
    """DR1: push the fitted skirt pattern radially roomy from the torso axis."""
    pos = np.asarray(pos, float)
    axis_xz = np.asarray(axis_xz, float)
    rel = pos - np.array([axis_xz[0], 0.0, axis_xz[1]])
    rad = np.hypot(rel[:, 0], rel[:, 2])
    out = pos.copy()
    ok = rad > 1e-9
    out[ok, 0] += rel[ok, 0] / rad[ok] * amount
    out[ok, 2] += rel[ok, 2] / rad[ok] * amount
    return out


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
    # DR1: refuse at the START when a tool needed later is missing (K6 lost
    # 16 minutes baking before finding OPENCLINXR_BLENDER_53 unset). The
    # drape preflight covers Blender/support/pose source; the library
    # .mhclo files this pattern is built from are checked here too.
    _pre = dg.preflight(blender=getattr(a, "blender", None), pose="lying",
                        pose_source=getattr(a, "pose_source", None),
                        support_glb=getattr(a, "support_glb", None),
                        fabric=getattr(a, "fabric", "cotton_gown"))
    _drape_tool = getattr(a, "drape_tool", None)
    if _drape_tool is not None and not Path(str(_drape_tool)).is_file():
        raise SystemExit(f"drape tool file not found: {_drape_tool}")
    for _f, _what in ((a.top_mhclo, "top"), (a.skirt_mhclo, "skirt")):
        if not Path(str(_f)).is_file():
            raise SystemExit(f"hospital gown {_what} library file not found: {_f}")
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
    foot_vals = [joint_y[n] for n in ("foot.L", "foot.R") if n in joint_y]
    if not foot_vals:
        raise SystemExit("body skeleton has no foot (ankle) joint to place the mid-shin hem")
    hem_bottom_y = gown_hem_bottom_y(knee_y, float(np.mean(foot_vals)))
    skirt = clip_y_band(skirt_fit["pos"], skirt_fit["uv"], skirt_fit["dense"],
                        skirt_fit["tris"], hem_bottom_y, cut_y)
    skirt = {**skirt, "dense": skirt["weights"]}
    spos, suv, sw, stris = subdivide_once(skirt["pos"], skirt["uv"], skirt["dense"], skirt["tris"])
    # DR1: TWO subdivision levels (back to the K3 marching orders after
    # measurement): one level left the crudegown clip rim coarse and
    # zigzag (144 hem verts, rim zigzag median 2.7 mm, max 10.7 mm on
    # F41) which the browser foot view reads as fringe teeth; two levels
    # give the K6-measured rim (288 verts, median zigzag 0.2 mm). The
    # sim cost is accepted (operator time limit now 10 min/person).
    spos, suv, sw, stris = subdivide_once(spos, suv, sw, stris)
    skirt = {"pos": spos, "uv": suv, "tris": stris, "dense": sw}

    # DR1 pattern (no hull projection): inflate both fitted pieces roomy
    # and clear of the body, extend the top hem loop 10 mm down so the
    # stitch band is a real strip, smooth WITHIN each piece only (K6 seam
    # lesson), then stitch into ONE surface. The drape step settles this
    # sheet under gravity; its shape is not prescribed here.
    neck_y = float(joint_y.get("neck01", armpit_y + 0.06))
    top_pos = inflate_pattern_top(top_clipped["pos"], top_clipped["dense"], axis_xz,
                                  joint_pos, joint_names, neck_y)
    skirt_pos = inflate_pattern_skirt(skirt["pos"], axis_xz)
    skirt_dense = skirt["dense"]
    hem_loop_top = boundary_loop(top_pos, top_clipped["tris"], axis_xz, want_lowest=True)
    top_pos = top_pos.copy()
    top_pos[hem_loop_top, 1] -= PATTERN_HEM_EXTENSION_M
    top_pos = smooth_seam_band(top_pos, top_clipped["tris"], cut_y)
    skirt_pos = smooth_seam_band(skirt_pos, skirt["tris"], cut_y)
    joined_pos, joined_tris = stitch_gown_loops(
        top_pos, top_clipped["tris"], skirt_pos, skirt["tris"], axis_xz)
    joined = {"pos": joined_pos,
              "uv": np.concatenate([top_clipped["uv"], skirt["uv"]]),
              "tris": joined_tris,
              "dense": np.concatenate([top_clipped["dense"], skirt_dense])}
    # K1-1 seam shading for the PATTERN file (the drape recomputes final
    # normals from the settled shape): welded normals, stitch pairs averaged.
    top_loop_j = boundary_loop(top_pos, top_clipped["tris"], axis_xz, want_lowest=True)
    skirt_loop_j = [i + len(top_pos) for i in
                    boundary_loop(skirt_pos, skirt["tris"], axis_xz, want_lowest=False)]
    joined["normals"] = seam_blended_normals(joined_pos, joined_tris, top_loop_j, skirt_loop_j, axis_xz)
    # DR1 drape pins (indices into the joined pattern, top piece first):
    # the neckline loop (highest near-axis loop of the top) and each sleeve
    # shoulder ring (arm-dominant verts within 100 mm of the shoulder
    # joint). Cuffs and hem stay free; the shoulder rings are buried where
    # the sleeve tubes leave the torso tube.
    neck_loop = boundary_loop(top_pos, top_clipped["tris"], axis_xz, want_lowest=False)
    arm_cols_pin = [k for k, n in enumerate(joint_names)
                    if n.lower().startswith(("upperarm", "lowerarm", "hand", "finger", "thumb"))]
    arm_w_pin = top_clipped["dense"][:, arm_cols_pin].sum(1) if arm_cols_pin else np.zeros(len(top_pos))
    pins = list(int(v) for v in neck_loop)
    # DR1 v2 measured: edges just below the pinned neckline stretched
    # 1.8x as the torso cloth slid away from the single pinned ring.
    # Pin the band within 50 mm below the neck joint too (torso verts
    # only), so the neckline hold tapers into the falling cloth instead
    # of ending at one ring.
    neck_band = (top_pos[:, 1] <= neck_y + 0.02) & (top_pos[:, 1] >= neck_y - 0.05) & (arm_w_pin < 0.5)
    pins += [int(v) for v in np.flatnonzero(neck_band)]
    for side in ("L", "R"):
        a = joint_pos.get(f"upperarm01.{side}")
        b = joint_pos.get(f"lowerarm01.{side}")
        if a is not None and b is not None:
            segs.append((np.asarray(a, float), np.asarray(b, float)))
    if segs:
        best_dir = np.zeros_like(pos)
        best_dist = np.full(len(pos), np.inf)
        for a, b in segs:
            ab = b - a
            tt = np.clip(((pos - a) @ ab) / max(float(ab @ ab), 1e-12), 0.0, 1.0)
            closest = a[None, :] + tt[:, None] * ab[None, :]
            delta = pos - closest
            dist = np.linalg.norm(delta, axis=1)
            better = dist < best_dist
            dn = np.where(dist[:, None] > 1e-9, delta / np.maximum(dist[:, None], 1e-12), 0.0)
            best_dir[better] = dn[better]
            best_dist[better] = dist[better]
        sleeve_off = np.where(best_dist[:, None] > 1e-9, best_dir * PATTERN_SLEEVE_CLEARANCE_M, torso_off)
    return pos + (1 - arm_w)[:, None] * torso_off + arm_w[:, None] * sleeve_off


def inflate_pattern_skirt(pos, axis_xz, amount=PATTERN_SKIRT_CLEARANCE_M):
    """DR1: push the fitted skirt pattern radially roomy from the torso axis."""
    pos = np.asarray(pos, float)
    axis_xz = np.asarray(axis_xz, float)
    rel = pos - np.array([axis_xz[0], 0.0, axis_xz[1]])
    rad = np.hypot(rel[:, 0], rel[:, 2])
    out = pos.copy()
    ok = rad > 1e-9
    out[ok, 0] += rel[ok, 0] / rad[ok] * amount
    out[ok, 2] += rel[ok, 2] / rad[ok] * amount
    return out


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
    # DR1: refuse at the START when a tool needed later is missing (K6 lost
    # 16 minutes baking before finding OPENCLINXR_BLENDER_53 unset). The
    # drape preflight covers Blender/support/pose source; the library
    # .mhclo files this pattern is built from are checked here too.
    _pre = dg.preflight(blender=getattr(a, "blender", None), pose="lying",
                        pose_source=getattr(a, "pose_source", None),
                        support_glb=getattr(a, "support_glb", None),
                        fabric=getattr(a, "fabric", "cotton_gown"))
    _drape_tool = getattr(a, "drape_tool", None)
    if _drape_tool is not None and not Path(str(_drape_tool)).is_file():
        raise SystemExit(f"drape tool file not found: {_drape_tool}")
    for _f, _what in ((a.top_mhclo, "top"), (a.skirt_mhclo, "skirt")):
        if not Path(str(_f)).is_file():
            raise SystemExit(f"hospital gown {_what} library file not found: {_f}")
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
    foot_vals = [joint_y[n] for n in ("foot.L", "foot.R") if n in joint_y]
    if not foot_vals:
        raise SystemExit("body skeleton has no foot (ankle) joint to place the mid-shin hem")
    hem_bottom_y = gown_hem_bottom_y(knee_y, float(np.mean(foot_vals)))
    skirt = clip_y_band(skirt_fit["pos"], skirt_fit["uv"], skirt_fit["dense"],
                        skirt_fit["tris"], hem_bottom_y, cut_y)
    skirt = {**skirt, "dense": skirt["weights"]}
    spos, suv, sw, stris = subdivide_once(skirt["pos"], skirt["uv"], skirt["dense"], skirt["tris"])
    # DR1: TWO subdivision levels (back to the K3 marching orders after
    # measurement): one level left the crudegown clip rim coarse and
    # zigzag (144 hem verts, rim zigzag median 2.7 mm, max 10.7 mm on
    # F41) which the browser foot view reads as fringe teeth; two levels
    # give the K6-measured rim (288 verts, median zigzag 0.2 mm). The
    # sim cost is accepted (operator time limit now 10 min/person).
    spos, suv, sw, stris = subdivide_once(spos, suv, sw, stris)
    skirt = {"pos": spos, "uv": suv, "tris": stris, "dense": sw}

    # DR1 pattern (no hull projection): inflate both fitted pieces roomy
    # and clear of the body, extend the top hem loop 10 mm down so the
    # stitch band is a real strip, smooth WITHIN each piece only (K6 seam
    # lesson), then stitch into ONE surface. The drape step settles this
    # sheet under gravity; its shape is not prescribed here.
    neck_y = float(joint_y.get("neck01", armpit_y + 0.06))
    top_pos = inflate_pattern_top(top_clipped["pos"], top_clipped["dense"], axis_xz,
                                  joint_pos, joint_names, neck_y)
    skirt_pos = inflate_pattern_skirt(skirt["pos"], axis_xz)
    skirt_dense = skirt["dense"]
    hem_loop_top = boundary_loop(top_pos, top_clipped["tris"], axis_xz, want_lowest=True)
    top_pos = top_pos.copy()
    top_pos[hem_loop_top, 1] -= PATTERN_HEM_EXTENSION_M
    top_pos = smooth_seam_band(top_pos, top_clipped["tris"], cut_y)
    skirt_pos = smooth_seam_band(skirt_pos, skirt["tris"], cut_y)
    joined_pos, joined_tris = stitch_gown_loops(
        top_pos, top_clipped["tris"], skirt_pos, skirt["tris"], axis_xz)
    joined = {"pos": joined_pos,
              "uv": np.concatenate([top_clipped["uv"], skirt["uv"]]),
              "tris": joined_tris,
              "dense": np.concatenate([top_clipped["dense"], skirt_dense])}
    # K1-1 seam shading for the PATTERN file (the drape recomputes final
    # normals from the settled shape): welded normals, stitch pairs averaged.
    top_loop_j = boundary_loop(top_pos, top_clipped["tris"], axis_xz, want_lowest=True)
    skirt_loop_j = [i + len(top_pos) for i in
                    boundary_loop(skirt_pos, skirt["tris"], axis_xz, want_lowest=False)]
    joined["normals"] = seam_blended_normals(joined_pos, joined_tris, top_loop_j, skirt_loop_j, axis_xz)
    # DR1 drape pins (indices into the joined pattern, top piece first):
    # the neckline loop (highest near-axis loop of the top) and each sleeve
    # shoulder ring (arm-dominant verts within 100 mm of the shoulder
    # joint). Cuffs and hem stay free; the shoulder rings are buried where
    # the sleeve tubes leave the torso tube.
    neck_loop = boundary_loop(top_pos, top_clipped["tris"], axis_xz, want_lowest=False)
    arm_cols_pin = [k for k, n in enumerate(joint_names)
                    if n.lower().startswith(("upperarm", "lowerarm", "hand", "finger", "thumb"))]
    arm_w_pin = top_clipped["dense"][:, arm_cols_pin].sum(1) if arm_cols_pin else np.zeros(len(top_pos))
    pins = list(int(v) for v in neck_loop)
    # DR1 v2 measured: edges just below the pinned neckline stretched
    # 1.8x as the torso cloth slid away from the single pinned ring.
    # Pin the band within 50 mm below the neck joint too (torso verts
    # only), so the neckline hold tapers into the falling cloth instead
    # of ending at one ring.
    neck_band = (top_pos[:, 1] <= neck_y + 0.02) & (top_pos[:, 1] >= neck_y - 0.05) & (arm_w_pin < 0.5)
    pins += [int(v) for v in np.flatnonzero(neck_band)]
    # Back waist tie band (hospital gowns tie at the back waist): pin the
    # top piece's back-half verts in a 100 mm band above the cut. Without
    # an anchor the whole tube slowly slides/rotates down the legs in
    # the sim -- front panel into the inter-leg valley (skin exposed up
    # the valley in the foot view) and back cloth pooling between the
    # legs. The tie band is where a real gown is held.
    tie_band = (top_pos[:, 1] >= cut_y - 0.01) & (top_pos[:, 1] <= cut_y + 0.09) \
        & (top_pos[:, 2] < axis_xz[1] - 0.02) & (arm_w_pin < 0.5)
    pins += [int(v) for v in np.flatnonzero(tie_band)]
    for side in ("L", "R"):
        sj = joint_pos.get(f"upperarm01.{side}")
        if sj is not None:
            # DR1 (operator 12-25): least-pinned configuration that drapes
            # well (v5 by the measurements: drape checks pass, p95 stretch
            # 1.02x). Later pin schemes (45 mm disc, along-arm ring,
            # graph dilation) were tried against a single-edge stretch
            # limit the operator has since withdrawn as wrong; they are
            # gone -- the sleeve shoulder disc (100 mm, arm-dominant
            # verts) plus the neckline band above are the holds.
            near_sj = np.linalg.norm(top_pos - np.asarray(sj, float)[None, :], axis=1) < 0.10
            pins += [int(v) for v in np.flatnonzero(near_sj & (arm_w_pin >= 0.5))]

    material_idx = gown_material_index(doc)
    pattern_info = {"armpitY": round(armpit_y, 4), "axisXz": [round(float(v), 4) for v in axis_xz],
                    "neckY": round(neck_y, 4),
                    "patternClearanceM": {"neck": PATTERN_NECK_CLEARANCE_M,
                                          "torso": PATTERN_TORSO_CLEARANCE_M,
                                          "sleeve": PATTERN_SLEEVE_CLEARANCE_M,
                                          "skirt": PATTERN_SKIRT_CLEARANCE_M},
                    "hemExtensionM": PATTERN_HEM_EXTENSION_M,
                    "pinnedVerts": int(len(set(pins))),
                    "hemBottomY": round(hem_bottom_y, 4),
                    "hemY": round(hem_y, 4)}
    extras = {"sourceRecipe": f"{TOOL}#one-closed-surface-inflate-then-drape_garment",
              "garmentClass": "gown", "topMhclo": Path(str(a.top_mhclo)).name,
              "skirtMhclo": Path(str(a.skirt_mhclo)).name,
              "kneeY": round(knee_y, 4), **pattern_info}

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
    # DR1: the joined surface above is the roomy PATTERN. Write it beside
    # the output, then settle it with the generic drape step (lying pose
    # from the product source, hospital-bed support plane, cotton_gown
    # fabric, neckline+shoulder pins). A drape refusal propagates as a
    # plain DRAPE_REFUSED line and this step fails -- the Clothes row
    # shows it; no gown GLB is written on refusal.
    pattern_path = a.out.with_name(a.out.name + ".pattern.glb")
    write_glb(str(pattern_path), doc, bytes(out))
    drape_report = dg.drape_glb(
        glb=pattern_path, out=a.out, garment_mesh=gown_name, pose="lying",
        fabric=getattr(a, "fabric", "cotton_gown"),
        support_glb=getattr(a, "support_glb", None),
        support_token=getattr(a, "support_token", "mattress"),
        blender=getattr(a, "blender", None),
        pose_source=getattr(a, "pose_source", None),
        pins=sorted(set(int(v) for v in pins)),
        transfer_exclude_prefixes=("lowerleg", "foot", "toe"),
        work_dir=getattr(a, "work_dir", None))
    pattern_path.unlink(missing_ok=True)
    report = {"mode": "one-closed-surface-inflate-then-drape_garment", "gown": gown_name,
              "topVerts": int(len(top_fit["pos"])), "skirtVerts": int(len(skirt["pos"])),
              "joinedVerts": int(len(joined_pos)), "joinedTris": int(len(joined_tris)),
              "kneeY": round(knee_y, 4), "hemY": round(hem_y, 4), "pattern": pattern_info,
              "drapeSeconds": drape_report["totalSeconds"], "drapeSimSeconds": drape_report["simSeconds"],
              "drapeChecks": drape_report["checks"],
              "deleted": deleted, "material": MATERIAL_NAME,
              "topMhclo": str(a.top_mhclo), "skirtMhclo": str(a.skirt_mhclo)}
    print(f"HOSPITAL_GOWN_DRAPED {json.dumps(report)}")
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
    # DR1 drape inputs (generic step defaults live in drape_garment.py).
    _repo = Path(__file__).resolve().parents[4]
    ap.add_argument("--fabric", default="cotton_gown", choices=sorted(dg.FABRICS))
    ap.add_argument("--support-glb", type=Path,
                    default=_repo / "apps/ui-xr/public/xr-assets/medical-equipment/hospital-bed-sketchfab-ccby.glb")
    ap.add_argument("--support-token", default="mattress")
    ap.add_argument("--blender", default=None, help="Blender 5.3 binary (default: OPENCLINXR_BLENDER_53)")
    ap.add_argument("--pose-source", type=Path, default=None,
                    help="product supine-pose.ts (default: repo xr-pose source)")
    ap.add_argument("--work-dir", type=Path, default=None)
    ap.add_argument("--drape-tool", type=Path, default=None,
                    help="drape_garment.py path (recipe bind: puts the drape tool file into the compiled command so recipe stamps hash it)")
    a = ap.parse_args()
    print(a.out.name, run(a))


if __name__ == "__main__":
    main()
