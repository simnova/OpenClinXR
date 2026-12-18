"""Grow a short haircut on one adult's own head: sideburns, room around the ears, tapered sides and nape.

    mise exec -- python3 short_cut.py <ignored legacy groom dir> <actor.glb> <cut> <out dir>

`<cut>` is a key of CUTS. The outline is placed from the actor's eyes and ears. The head frame now
comes from Hairbox avatar intake on the actor GLB itself (see `generate.py` in the sibling hairbox
directory, which is the single production entry point and finishes the groom); the first CLI
argument is accepted for compatibility and no longer read, so no previously baked donor groom is
needed or loaded. Ship a groom from this CLI with
`ship_strand_hair.py <out dir> <actor.glb> '#colour' --smooth 0 --clearance 0.0004 --frizz <as printed>`.
"""
import json
import pathlib
import sys

import numpy as np
from scipy.spatial import Delaunay, cKDTree

from ship_strand_hair import Glb, closest, head_of, short_head_surface

# Lengths in metres. lift: degrees off the skin at the root. sweep: sideways comb of the top front. curl: coil radius.
CUTS = {
    "side-swept": dict(top=0.038, side=0.011, nape=0.006, burn=0.005, lift=34, sweep=1.1, curl=0.0, frizz=0.0012, clump=0.3),
    "crop": dict(top=0.024, side=0.008, nape=0.005, burn=0.004, lift=40, sweep=0.45, curl=0.0, frizz=0.0012, clump=0.35),
    "coils": dict(top=0.016, side=0.009, nape=0.005, burn=0.004, lift=72, sweep=0.0, curl=0.0016, frizz=0.0016, clump=0.3),
}
# Shared ear-to-nape taper (A10), one correction for all three short cuts. The
# outline centre finishes 0.25 ear heights below the ear bottom; length and
# child density fade to the anatomical boundary with the ranges below, blended
# in over `neck_smooth_deg` azimuth instead of the former step at 108 deg.
# A15 adds one per-child width rule over the same outline/blend: a child's
# weighted guide root near the posterior boundary gets finer than the authored
# 0.19 mm base width, reaching the 0.18 floor (0.0342 mm effective) at the
# boundary and full width 18 mm inside it or anywhere anterior to the blend.
# A16 adds one dimensionless frontal constraint over the same outline: the six
# eye-relative forehead offsets are scaled by frontScale from the actor's own
# cranial vault (measured on the original head surface), so a head whose
# eye-to-crown vault is under 106.5 mm does not inherit the adult 71 mm frontal
# offset at 73.7% of its vault. Ear-relative rows from 63 deg onward are
# untouched, and every shipped adult vault (>=107.05 mm) resolves to 1.0.
TAPER = {
    "centre_below_ear_bottom_ear_heights": 0.25,
    "neck_smooth_deg": [94.0, 128.0],
    "length_posterior_fade_m": [0.002, 0.044],
    "density_neck_fade_m": [0.0, 0.024],
    "boundary_anchor_band_m": 0.0012,
    "lift_edge_floor": 0.70,
    "width_rule": ("per-child anatomical width (A15): "
                   "root = w0*guides[g0] + w1*guides[g1] + (1-w0-w1)*guides[g2]; "
                   "azimuth = degrees(atan2(abs(root.x), root.z)); "
                   "gap = max(0, root.y - interpolatedOutlineY(azimuth)); "
                   "neck = smoothstep(94, 128, azimuth); "
                   "fine = 0.18 + 0.82*smoothstep(0, 0.018, gap); "
                   "widthScale = 1 + neck*(fine-1)"),
    "width_neck_smooth_deg": [94.0, 128.0],
    "width_gap_m": [0.0, 0.018],
    "width_min_scale": 0.18,
    "width_base_m": 0.00019,
    "width_min_effective_m": 0.0000342,
    "frontal_rule": ("per-actor cranial constraint (A16): "
                     "vault = max(original head skin Y) - eye_y; "
                     "frontScale = min(1.0, (2/3)*vault/0.071); "
                     "the six eye-relative outline offsets at 0,14,28,40,50,58 deg are "
                     "multiplied by frontScale; ear-relative rows from 63 deg onward unchanged"),
    "frontal_reference_offset_m": 0.071,
    "frontal_vault_fraction": 2 / 3,
    "frontal_angles_deg": [0, 14, 28, 40, 50, 58],
    "surface": "opt-in short surface: base head skin plus contiguous posterior upper neck "
               "(all-vertex head+neck weight > 0.5, azimuth >= 102 deg, within 32 mm below "
               "the outline), used for growth, clearance and finishing",
}
POINTS, CHILDREN = 10, 40000
LODS = [(CHILDREN, 9, 1.0, 0.6), (14000, 6, 2.8, 2.0), (4500, 4, 8.5, float("inf"))]


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def landmarks(glb, triangles, head_to_model):
    to_groom, eyes = np.linalg.inv(head_to_model), []
    for mesh in glb.json["meshes"]:
        if "eye" in mesh["name"] and "lash" not in mesh["name"] and "brow" not in mesh["name"]:
            for prim in mesh["primitives"]:
                p = glb.accessor(prim["attributes"]["POSITION"])
                eyes.append((np.c_[p, np.ones(len(p))] @ to_groom.T)[:, :3])
    v = triangles.reshape(-1, 3)
    side = np.abs(v[:, 0])
    ear = v[side > side.max() - 0.012]
    return float(np.concatenate(eyes)[:, 1].mean()), ear.min(0), np.minimum(ear.max(0), [1, -0.012, 1])


def frontal_scale_for_vault(vault_m):
    """A16 frontScale = min(1.0, (2/3) * vault / 0.071): dimensionless cap.

    The authored 71 mm frontal offset is 2/3 of the vault only when the vault
    is 106.5 mm; taller crania keep scale 1.0, shorter crania (the pediatric
    actor, 96.36 mm -> 0.9048) pull the frontal rows down proportionally.
    """
    return float(min(1.0, (2 / 3) * float(vault_m) / 0.071))


def frontal_measurement(triangles, eye_y):
    """A16 vault record from a head surface: vault, front_scale, displacement.

    Production callers pass the ORIGINAL head surface (head_of base triangles),
    never the extended short surface, so neck triangles cannot move the vault.
    Pure measurement: consumes no RNG. JSON-safe plain floats.
    """
    vault = float(np.asarray(triangles, float)[..., 1].max() - float(eye_y))
    scale = frontal_scale_for_vault(vault)
    return {
        "rule": TAPER["frontal_rule"],
        "vault_m": vault,
        "front_scale": scale,
        "reference_offset_m": 0.071,
        "vault_fraction": 2 / 3,
        "angles_deg": list(TAPER["frontal_angles_deg"]),
        "eye_y": float(eye_y),
        "displacement_at_0deg_m": 0.071 * (1.0 - scale),
        "surface": "original head surface (head_of base triangles, not the extended short surface)",
    }


def outline(eye_y, ear_low, ear_high, front_scale=1.0):
    """Lowest hair by angle from the nose: forehead, temple, sideburn to mid-ear, over the ear, nape.

    Posterior segment (A10): above the pinna to 103 deg, descending behind it
    through 112-134 deg, then narrowing to the neck and finishing
    TAPER centre depth (0.25 ear heights) below the ear bottom at 180 deg.
    Forehead, temple and sideburn rows are unchanged at front_scale=1.0.
    A16: the six eye-relative offsets (0-58 deg) are multiplied by front_scale
    (see frontal_measurement); ear-relative rows from 63 deg are preserved.
    """
    front_scale = float(front_scale)
    if not 0.0 < front_scale <= 1.0:
        raise ValueError(f"outline: front_scale must be in (0, 1], got {front_scale!r}")
    top, low = ear_high[1], ear_low[1]
    h, c = top - low, TAPER["centre_below_ear_bottom_ear_heights"]
    return np.array([
        (0, eye_y + 0.071 * front_scale), (14, eye_y + 0.072 * front_scale),
        (28, eye_y + 0.076 * front_scale), (40, eye_y + 0.068 * front_scale),
        (50, eye_y + 0.047 * front_scale), (58, eye_y + 0.024 * front_scale),
        (63, top - 0.004), (66, top - 0.026), (79, top - 0.030), (81.5, top + 0.006),
        (94, top + 0.008), (103, top - 0.002), (112, top - 0.012), (122, low + 0.40 * h),
        (134, low + 0.16 * h), (146, low + 0.02 * h), (160, low - 0.09 * h),
        (172, low - 0.19 * h), (180, low - c * h)]).T


def weighted_child_roots(guide_roots, children):
    """Each child's actual root: its three guides blended by the stored weights.

    Children are the seven-element tuples (g0, g1, g2, w0, w1, seed, length_scale);
    the third weight is the implicit 1-w0-w1, exactly as the renderer rebuilds
    a child at t=0. This is the root the width rule must see, not the primary
    guide's root.
    """
    roots = np.asarray(guide_roots, float)
    if roots.ndim != 2 or roots.shape[1] != 3:
        raise ValueError("weighted_child_roots: guide_roots must be (guides, 3)")
    if len(children) == 0:
        return np.empty((0, 3))
    idx = np.array([[int(c[0]), int(c[1]), int(c[2])] for c in children], dtype=np.int64)
    w0 = np.array([float(c[3]) for c in children])
    w1 = np.array([float(c[4]) for c in children])
    w = np.c_[w0, w1, 1.0 - w0 - w1]
    return np.einsum("ij,ijk->ik", w, roots[idx])


def width_scales_for_roots(child_roots, line, taper=None):
    """A15 anatomical width scale per child root (see TAPER['width_rule']).

    `line` is an outline() result ((angles, heights) pair). Full width (1.0)
    anywhere anterior to the 94-128 deg neck blend and at >=18 mm inside the
    outline; the 0.18 floor only at the posterior boundary itself.
    """
    taper = TAPER if taper is None else taper
    roots = np.asarray(child_roots, float)
    if roots.ndim != 2 or roots.shape[1] != 3:
        raise ValueError("width_scales_for_roots: child_roots must be (children, 3)")
    if len(roots) == 0:
        return np.empty(0)
    azimuth = np.degrees(np.arctan2(np.abs(roots[:, 0]), roots[:, 2]))
    gap = np.maximum(0.0, roots[:, 1] - np.interp(azimuth, line[0], line[1]))
    neck_lo, neck_hi = taper.get("width_neck_smooth_deg", taper["neck_smooth_deg"])
    neck = smoothstep(float(neck_lo), float(neck_hi), azimuth)
    gap_lo, gap_hi = taper["width_gap_m"]
    fine_min = float(taper["width_min_scale"])
    fine = fine_min + (1.0 - fine_min) * smoothstep(float(gap_lo), float(gap_hi), gap)
    return 1.0 + neck * (fine - 1.0)


def child_width_scales(guide_roots, children, line):
    """A15 width scale per child, from its weighted guide root."""
    return width_scales_for_roots(weighted_child_roots(guide_roots, children), line)


def width_distribution(child_roots, widths):
    """JSON-safe width-scale summary by anatomical azimuth band, for manifests."""
    roots = np.asarray(child_roots, float)
    w = np.asarray(widths, float)
    azimuth = np.degrees(np.arctan2(np.abs(roots[:, 0]), roots[:, 2])) if len(roots) else np.empty(0)

    def summary(mask):
        vals = w[mask]
        if len(vals) == 0:
            return {"count": 0, "min": None, "median": None, "mean": None, "max": None}
        return {"count": int(len(vals)), "min": float(vals.min()),
                "median": float(np.median(vals)), "mean": float(vals.mean()),
                "max": float(vals.max())}

    lo, hi = TAPER["width_neck_smooth_deg"]
    return {
        "rule": TAPER["width_rule"],
        "width_min_scale": TAPER["width_min_scale"],
        "width_gap_m": list(TAPER["width_gap_m"]),
        "width_neck_smooth_deg": list(TAPER["width_neck_smooth_deg"]),
        "base_width_m": TAPER["width_base_m"],
        "min_effective_width_m": TAPER["width_min_effective_m"],
        "overall": summary(np.ones(len(w), bool)),
        "full_width_fraction": float(np.mean(w >= 1.0 - 1e-12)) if len(w) else 0.0,
        "bands": {
            "anterior_lt_94deg": summary(azimuth < lo),
            "transition_94_128deg": summary((azimuth >= lo) & (azimuth < hi)),
            "posterior_ge_128deg": summary(azimuth >= hi),
        },
    }


def scalp(triangles, line, count, rng):
    """Even samples of the outward head skin above the neck, whether each grows hair, and its distance to the edge."""
    a, b, c = triangles.transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    area = np.linalg.norm(normal, axis=1)
    pick = rng.choice(len(a), count, p=area / area.sum())
    r = rng.random((count, 2))
    r[r.sum(1) > 1] = 1 - r[r.sum(1) > 1]
    p = a[pick] + r[:, :1] * (b - a)[pick] + r[:, 1:] * (c - a)[pick]
    n = normal[pick] / area[pick][:, None]
    out = np.einsum("ij,ij->i", n, p / np.linalg.norm(p, axis=1)[:, None]) > 0.2
    p, n = p[out], n[out]
    angle = np.degrees(np.arctan2(np.abs(p[:, 0]), p[:, 2]))
    grows = p[:, 1] > np.interp(angle, *line)
    # The pinna protrusion never grows hair, whatever the outline says.
    v = triangles.reshape(-1, 3)
    side = np.abs(v[:, 0])
    ear_v = v[side > side.max() - 0.012]
    pinna = ((np.abs(p[:, 0]) > side.max() - 0.008) & (p[:, 2] > -0.034) & (p[:, 2] < 0.020)
             & (p[:, 1] < ear_v[:, 1].max() + 0.002) & (p[:, 1] > ear_v[:, 1].min() - 0.004))
    grows &= ~pinna
    bare = cKDTree(p[~grows]).query(p)[0]
    edge = bare[grows]
    # Posterior edge distance is also measured to dense on-surface anchors
    # straddling the intended outline, so a sampling surface that ends early
    # cannot read as deep interior.
    gap = p[:, 1] - np.interp(angle, *line)
    anchors = p[(np.abs(gap) < TAPER["boundary_anchor_band_m"]) & (angle > 95)]
    if len(anchors):
        dist = cKDTree(anchors).query(p[grows])[0]
        posterior = angle[grows] > 95
        edge[posterior] = np.minimum(edge[posterior], dist[posterior])
    return p[grows], n[grows], edge


def thin(p, spacing, rng):
    """Poisson-disk choice with a spacing per point."""
    tree, free, keep = cKDTree(p), np.ones(len(p), bool), []
    for i in rng.permutation(len(p)):
        if free[i]:
            keep.append(i)
            free[tree.query_ball_point(p[i], spacing[i])] = False
    return np.array(keep)


def flat(p):
    """Azimuthal map around the crown, so neighbours on the head stay neighbours in the plane."""
    d = p / np.linalg.norm(p, axis=1)[:, None]
    u = np.array([0, 0.94, -0.34])
    e = np.array([1.0, 0, 0])
    f = np.cross(u, e)
    r = np.arccos(np.clip(d @ u, -1, 1))
    q = np.c_[d @ e, d @ f]
    return q / np.maximum(np.linalg.norm(q, axis=1), 1e-9)[:, None] * r[:, None]


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=1), 1e-9)[:, None]


# A21 crown core (generate-8): one shared, actor-independent whorl field for
# the short family. The legacy comb projects roots away from a fixed airborne
# reference point, a radial field whose divergence (1/r) sends neighbouring
# strands apart fastest exactly at the whorl, opening radial scalp streaks.
# The fitted whorl is that same anatomical reference projected onto the
# actor's own scalp triangles. At the centre every root combs along one
# coherent crossing stream (the anatomical posterior tangent direction,
# groom -Z projected on the root tangent plane), so neighbours stay parallel
# through the centre instead of opposing each other. The comb angle (from
# that crossing direction, in each root's tangent plane) then blends in two
# stages, both angle interpolations wrapped to (-pi, pi]: crossing -> the
# tangential vortex around the whorl by the core radius (a vortex field is
# divergence-free, so strand spacing is preserved instead of dilating), then
# vortex -> the ORIGINAL outer comb (radial from the reference plus its
# exp-decayed swirl) by the outer radius, verbatim beyond it. Angle
# interpolation is unit by construction, so it cannot cancel where crossing
# and vortex are antipodal; the only branch line is inside the core disc
# (where the vortex angle wraps), shrinking to nothing at both the centre
# and the core radius. No RNG is consumed, so guide sampling, turn/lift
# noise draws, children, widths and lengths are exactly as before; only
# roots within the outer radius comb differently.
WHORL_REFERENCE = [0.010, 0.088, -0.048]
CROWN = {
    "whorl_reference_m": list(WHORL_REFERENCE),
    "core_full_m": 0.008,
    "outer_full_m": 0.030,
    "crossing_direction": "anatomical posterior tangent direction: groom -Z projected "
                          "onto each root's tangent plane (one coherent stream through the centre)",
    "rule": ("fitted whorl = closest scalp-triangle point to whorl_reference_m; "
             "comb angle from the crossing direction blends crossing -> tangential vortex "
             "around the fitted whorl over 0..core_full_m, then vortex -> original outer comb "
             "(tangent-projected radial from whorl_reference_m plus 0.45*exp(-r/0.03) swirl) "
             "over core_full_m..outer_full_m, verbatim beyond; wrapped angle interpolation, "
             "unit by construction; no RNG consumed"),
}


def fitted_whorl(triangles, reference=None):
    """The whorl on the fitted scalp: closest triangle point to the anatomical reference."""
    ref = np.array(WHORL_REFERENCE if reference is None else reference, float)
    hit, _n, _signed = closest(ref[None, :], np.asarray(triangles, float))
    return hit[0]


def _tangent_unit(v, normals):
    return unit(v - np.einsum("ij,ij->i", v, normals)[:, None] * normals)


def crown_outer_comb(roots, normals, reference=None):
    """The original (pre-A21) comb: tangent radial from the reference plus swirl."""
    ref = np.array(WHORL_REFERENCE if reference is None else reference, float)
    along = roots - ref
    radial = _tangent_unit(along, normals)
    swirl = np.cross(normals, radial) * (0.45 * np.exp(-np.linalg.norm(along, axis=1) / 0.03))[:, None]
    return radial + swirl


def _wrap_angle(a):
    return (a + np.pi) % (2 * np.pi) - np.pi


def crown_comb(roots, normals, whorl, reference=None):
    """Unit tangent comb before the front sweep and turn noise (A21 crown field).

    `whorl` is the fitted scalp whorl (see fitted_whorl); `reference` is the
    legacy airborne centre the outer comb is measured from. Angles are
    measured from the crossing (posterior) direction in each root's tangent
    plane: at the centre the comb is that crossing direction, by
    CROWN['core_full_m'] it is the tangential vortex around the whorl, and
    by CROWN['outer_full_m'] it is exactly the unit outer comb (returned
    verbatim beyond, bit-identical to the legacy field there).
    """
    roots = np.asarray(roots, float)
    normals = np.asarray(normals, float)
    whorl = np.asarray(whorl, float)
    rel = roots - whorl
    r = np.linalg.norm(rel, axis=1)
    back = np.array([0.0, 0.0, -1.0])
    # Per-root tangent basis: e1 = crossing (posterior) direction, e2 = n x e1.
    e1 = _tangent_unit(np.tile(back, (len(roots), 1)), normals)
    e2 = np.cross(normals, e1)
    radial = _tangent_unit(rel, normals)
    alpha = np.arctan2(np.einsum("ij,ij->i", radial, e2), np.einsum("ij,ij->i", radial, e1))
    outer = crown_outer_comb(roots, normals, reference)
    outer = unit(outer - np.einsum("ij,ij->i", outer, normals)[:, None] * normals)
    theta_outer = np.arctan2(np.einsum("ij,ij->i", outer, e2), np.einsum("ij,ij->i", outer, e1))
    vortex = alpha + np.pi / 2
    v = smoothstep(0.0, CROWN["core_full_m"], r)
    w = smoothstep(CROWN["core_full_m"], CROWN["outer_full_m"], r)
    theta = v * _wrap_angle(vortex) + w * _wrap_angle(theta_outer - vortex)
    comb = np.cos(theta)[:, None] * e1 + np.sin(theta)[:, None] * e2
    return np.where((w >= 1.0)[:, None], outer, comb)


def crown_record(triangles):
    """JSON-safe resolved crown record for manifests (fitted whorl per actor)."""
    rec = dict(CROWN)
    rec["whorl_fitted_m"] = [float(v) for v in fitted_whorl(triangles)]
    return rec


def lengths(p, edge, cut, line, ear_top, ear_low):
    up = smoothstep(ear_top + 0.004, ear_top + 0.062, p[:, 1])
    down = smoothstep(ear_top, ear_low, p[:, 1])
    angle = np.degrees(np.arctan2(np.abs(p[:, 0]), p[:, 2]))
    low = np.where(angle < 84, cut["side"] + (cut["burn"] - cut["side"]) * smoothstep(ear_top + 0.012, ear_top - 0.012, p[:, 1]),
                   cut["side"] + (cut["nape"] - cut["side"]) * down)
    soft = 0.4 + 0.6 * smoothstep(0, 0.011, edge)
    # The neck fades out over two fingers, blended in by azimuth (no 108 deg step).
    neck_w = smoothstep(TAPER["neck_smooth_deg"][0], TAPER["neck_smooth_deg"][1], angle)
    fade = smoothstep(TAPER["length_posterior_fade_m"][0], TAPER["length_posterior_fade_m"][1], edge)
    soft *= (1 - neck_w) + neck_w * (0.28 + 0.72 * fade)
    return (low + (cut["top"] - low) * up) * soft


def waves(p, rng, octave):
    """Smooth random field in [-1, 1], one value per point."""
    k = rng.normal(size=(10, 3)) * octave
    return np.sin(p @ k.T + rng.random(10) * 6.28).sum(1) / 4


def grow(roots, normals, length, cut, triangles, rng, edge=None):
    # A21: coherent crown core around the fitted whorl (see CROWN); the outer
    # comb, front sweep, turn and lift below are the legacy field verbatim.
    whorl = fitted_whorl(triangles)
    front = smoothstep(0.0, 0.075, roots[:, 2]) * smoothstep(0.035, 0.065, roots[:, 1])
    comb = crown_comb(roots, normals, whorl) + cut["sweep"] * front[:, None] * np.array([1.0, 0.1, -0.25])
    turn = np.radians(16 * waves(roots, rng, 70) + rng.normal(0, 6, len(roots)))
    comb = unit(comb - np.einsum("ij,ij->i", comb, normals)[:, None] * normals)
    comb = comb * np.cos(turn)[:, None] + np.cross(normals, comb) * np.sin(turn)[:, None]
    lift = cut["lift"] * (1 + 0.35 * front) * (1 + 0.22 * waves(roots, rng, 110)) + rng.normal(0, 4, len(roots))
    # Short hair at the edges lies flatter, coupled to length and to edge distance.
    lift = np.radians(np.clip(lift, 8, 85)) * (0.45 + 0.55 * smoothstep(0.004, 0.014, length))
    if edge is not None:
        lift *= TAPER["lift_edge_floor"] + (1 - TAPER["lift_edge_floor"]) * smoothstep(0.0, 0.010, edge)
    points, p, n = [roots], roots, normals
    phase = rng.random(len(roots)) * 6.28
    for i in range(1, POINTS):
        s = i / (POINTS - 1)
        a = lift * (1 - 0.8 * s)
        comb = unit(comb - np.einsum("ij,ij->i", comb, n)[:, None] * n)
        p = p + (comb * np.cos(a)[:, None] + n * np.sin(a)[:, None]) * (length / (POINTS - 1))[:, None]
        hit, n, signed = closest(p, triangles)
        low = np.minimum(0.0005 + 0.0025 * s, 0.0006 + length * 0.12)
        under = signed < low
        p = np.where(under[:, None], hit + n * low[:, None], p)
        coil = cut["curl"] * s * (np.cos(phase + 9 * s)[:, None] * comb + np.sin(phase + 9 * s)[:, None] * np.cross(n, comb))
        points.append(p + coil)
    return np.stack(points, 1)


def bake_lods():
    """The static short-cut LOD table in bake_hair.write_cxrhair form (source 0 = children)."""
    return [[0, k, seg, wide, far, 1.0] for k, seg, wide, far in LODS]  # 1.0 dynamics: not simulated


def build_crop(glb, triangles, head_to_model, cut, rng, line=None, frontal=None):
    """Grow one short cut and return (guide points, children, info, child_widths).

    `glb` is a ship_strand_hair.Glb, `triangles` its head-skin triangles in groom space (as from
    head_of), `head_to_model` the head-local-to-glb matrix, `cut` a CUTS entry and `rng` an explicit
    numpy Generator. No donor groom is read. Children are bake_hair tuples
    (g0, g1, g2, w0, w1, seed, length_scale) with the legacy 0.999999 weight scale preserved;
    `child_widths` is the separate A15 per-child width-scale array for
    bake_hair.write_cxrhair(child_widths=...), computed from each child's
    weighted guide root against this actor's outline (no RNG is consumed).

    A16: production callers pass the ONE resolved outline (`line`, built from
    the original head surface landmarks and scaled by `frontal`) so extended
    surface selection, growth and width calculation all consume the identical
    outline. Without `line`, the outline is resolved here from `triangles`
    via frontal_measurement (legacy direct-call path).
    """
    eye_y, ear_low, ear_high = landmarks(glb, triangles, head_to_model)
    if line is None:
        frontal = frontal_measurement(triangles, eye_y)
        line = outline(eye_y, ear_low, ear_high, frontal["front_scale"])
    else:
        line = np.asarray(line, float)
        if line.shape != (2, 19):
            raise ValueError(f"build_crop: resolved outline must have shape (2, 19), got {line.shape}")
        frontal = frontal if frontal is not None else frontal_measurement(triangles, eye_y)
    p, n, edge = scalp(triangles, line, 900000, rng)
    few = rng.choice(len(p), 60000, replace=False)
    guide = few[thin(p[few], np.interp(edge[few], [0, 0.004, 0.014], [0.0028, 0.0038, 0.0056]), rng)]
    roots, length = p[guide], lengths(p[guide], edge[guide], cut, line, ear_high[1], ear_low[1])
    points = grow(roots, n[guide], length, cut, triangles, rng, edge[guide])

    tri = Delaunay(flat(roots))
    # Fewer hairs at the very edge, and a slow fade down the neck, blended by azimuth.
    neck_w = smoothstep(TAPER["neck_smooth_deg"][0], TAPER["neck_smooth_deg"][1],
                        np.degrees(np.arctan2(np.abs(p[:, 0]), p[:, 2])))
    neck_share = 0.04 + 0.96 * smoothstep(*TAPER["density_neck_fade_m"], edge) ** 1.5
    side_share = 0.22 + 0.78 * smoothstep(0, 0.010, edge)
    share = side_share * (1 - neck_w) + neck_share * neck_w
    pick = rng.permutation(np.flatnonzero(rng.random(len(p)) < share))
    where = tri.find_simplex(flat(p[pick]))
    corners = tri.simplices[where]
    span = np.max([np.linalg.norm(roots[corners[:, i]] - roots[corners[:, j]], axis=1) for i, j in ((0, 1), (1, 2), (2, 0))], axis=0)
    ok = (where >= 0) & (span < 0.026)
    pick, where, corners = pick[ok][:CHILDREN], where[ok][:CHILDREN], corners[ok][:CHILDREN]
    if len(pick) < CHILDREN:
        raise SystemExit(f"only {len(pick)} strands fit")
    bald = cKDTree(p[pick]).query(p[edge > 0.012])[0].max()
    if bald > 0.007:
        raise SystemExit(f"a bald spot of {bald * 1000:.1f} mm inside the hair")
    t = tri.transform[where]
    w = np.einsum("ijk,ik->ij", t[:, :2], flat(p[pick]) - t[:, 2])
    w = np.clip(np.c_[w, 1 - w.sum(1)], 0, 1)
    w /= w.sum(1, keepdims=True)
    order = np.argsort(-w, axis=1)  # clumping pulls towards the first guide: make it the nearest
    w, corners = np.take_along_axis(w, order, 1), np.take_along_axis(corners, order, 1)

    seeds = rng.integers(0, 2**32, CHILDREN, dtype=np.uint32)
    lens = 0.72 + 0.28 * rng.random(CHILDREN) ** 0.6
    w2 = w[:, :2] * 0.999999
    children = [(int(corners[i, 0]), int(corners[i, 1]), int(corners[i, 2]),
                 float(w2[i, 0]), float(w2[i, 1]), int(seeds[i]), float(lens[i]))
                for i in range(CHILDREN)]
    # A15: per-child width scales from the weighted guide roots. Pure function
    # of the finished children and this outline; consumes no RNG, so guides,
    # children, seeds and weights above are exactly as before.
    child_roots = weighted_child_roots(roots, children)
    widths = width_scales_for_roots(child_roots, line)
    info = {"eye_y": float(eye_y), "ear_low": [float(v) for v in ear_low],
            "ear_high": [float(v) for v in ear_high], "guides": int(len(roots)),
            "children": int(len(pick)), "bald_mm": float(bald * 1000),
            "taper": dict(TAPER),
            "crown": crown_record(triangles),
            "width_distribution": width_distribution(child_roots, widths),
            "frontal": frontal,
            "outline_frontal": [[float(a), float(y)] for a, y in line.T if a <= 58],
            "outline_posterior": [[float(a), float(y)] for a, y in line.T if a >= 94],
            "ear_height_m": float(ear_high[1] - ear_low[1])}
    return points, children, info, widths


def main():
    _source, actor, cut_name, out = (pathlib.Path(a) for a in sys.argv[1:5])
    if str(cut_name) not in CUTS:
        raise SystemExit(f"unknown cut {cut_name!r}: expected one of {sorted(CUTS)}")
    cut, rng = CUTS[str(cut_name)], np.random.default_rng(7)
    if "child" in actor.name:
        raise SystemExit("strand hair is for adults only")
    # Head frame from Hairbox intake on the actor itself; the legacy groom-dir argument is not read.
    hairbox_dir = pathlib.Path(__file__).resolve().parent.parent / "hairbox"
    sys.path.insert(0, str(hairbox_dir))
    import avatar as av_mod
    import bake_hair as bh
    import hair_groom as hg

    head = av_mod.intake(str(actor))
    radii = np.array(head.radii, float)
    head_to_model = np.eye(4)
    head_to_model[:3, :3] = head.R.T
    head_to_model[:3, 3] = head.centre @ head.R
    head_to_model = np.round(head_to_model, 6)  # as hairbox._attach records it (used by generate.py)
    glb = Glb(actor)
    _, _, base_triangles = head_of(glb, head_to_model)
    _eye, _low, _high = landmarks(glb, base_triangles, head_to_model)
    # A16: vault on the original surface; ONE resolved outline feeds surface
    # selection, growth and widths. (The "child" shipping guard above is kept.)
    _frontal = frontal_measurement(base_triangles, _eye)
    _line = outline(_eye, _low, _high, _frontal["front_scale"])
    _, _, triangles, surface_info = short_head_surface(glb, head_to_model, _line)
    points, children, info, widths = build_crop(glb, triangles, head_to_model, cut, rng,
                                                line=_line, frontal=_frontal)
    info["surface"] = surface_info
    # SKUL/SHEL from the intake head: the legacy 0.92 radius correction is preserved (see
    # generate.py, which shares this construction); a hairline of -2 tells the renderer to shade
    # the scalp from the roots themselves.
    shell = hg.build_shell(head.head_vertices, head.head_triangles, radii, (0.0, 0.0, 0.0), inset=0.001)
    skull = hg.ShellSkull(radii * 0.92, (0.0, 0.0, 0.0), shell.k)
    out.mkdir(parents=True, exist_ok=True)
    bh.write_cxrhair(out / "hair.cxrhair", points, children, bake_lods(), 0.00019, 0.3,
                     cut["clump"], cut["frizz"], skull=(skull, np.full(16, -2.0), 0.9),
                     child_widths=widths)
    manifest = {"request": {"description": f"short_cut.py {cut_name}, grown on the actor's own head",
                            "avatar": str(actor)},
                "attach": {"head_local_to_glb": head_to_model.round(6).tolist()},
                "cut": str(cut_name), "info": info}
    (out / "manifest.json").write_text(json.dumps(manifest))
    print(json.dumps({"guides": info["guides"], "bytes": (out / "hair.cxrhair").stat().st_size,
                      "frizz": cut["frizz"], "eye": round(info["eye_y"], 4),
                      "earTop": round(info["ear_high"][1], 4)}))


if __name__ == "__main__":
    main()
