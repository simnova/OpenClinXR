#!/usr/bin/env python3
"""Export the GNM V4 HEAD mesh as a compact 16-target glTF 2.0 binary (.glb).

Pure Python + NumPy -- no Blender. Run with the GNM venv python::

    /Users/patrick/intentmeans-openclinxr-seed/pilot-runs/openclinxr-gnm-trial-01/venv/bin/python \
        tools/openclinxr/asset-pipeline/gnm-head/export_compact_16_glb.py \
        [--output /path/to/gnm_head_compact_16.glb]

Method (real GNM deltas, not synthetic offsets):

* Base mesh: the 17,821-vertex GNM V4 HEAD template (glTF space: +Y up,
  metres, face toward +Z, +X is the subject's left) with GNM triangles and
  area-weighted vertex normals.
* Fourteen of the 16 canonical targets are derived from the GNM expression
  basis (383 components; tongue components 350-381 and pupils 382 are never
  used) by regional PCA: the SVD of the candidate basis restricted to the
  target's anatomical vertex groups (+ a spatial sub-mask, e.g. inner- vs
  outer-brow, lip corners, upper lid). The principal component whose
  symmetrised displacement best aligns (cosine) with the target's anatomical
  direction field is selected and sign-oriented. If no component aligns, a
  least-squares projection of the direction field onto the candidate basis
  is used instead. The selected direction is symmetrised with GNM
  ``mirror_indices``, tapered by a mesh-smoothed spatial mask (region +
  ~3-ring falloff), explicitly zeroed on every tongue-group vertex
  (strictly zero tongue protrusion), and scaled so its maximum vertex
  displacement equals the target amplitude.
* ``jaw_drop`` and ``eyes_close`` instead use a closed-form constrained
  ridge solve over the GNM expression basis: anatomical constraint vertices
  with target displacements (and zero-displacement pins) are chosen, then
  min |A c - t|^2 + lambda |c|^2 is solved for basis coefficients c, the
  FULL basis displacement c.B is evaluated and symmetrised. No per-vertex
  hand edits, no spatial taper, and the TARGET_SPECS amplitude does NOT
  rescale these two solves. For ``jaw_drop`` the lower lip (central), chin
  and lower teeth/gums share one rigid jaw displacement with the upper lip
  and upper teeth pinned to zero; uniquely for this target the tongue is
  NOT zeroed and rides with the jaw through the basis (gated to no forward
  motion: tongue delta z <= 0.1 mm). Every other target, including
  ``eyes_close``, keeps strictly zero tongue motion. ``eyes_close``
  constraints meet the lid-margin loops (upper lid travels most), pin the
  brows, cheeks and out-of-orbital skin to zero, and add a +Z term so the
  closed lids stay in front of the eyeballs. The exported deltas are
  checked against geometric gates (midline lip gap, lid apertures, brow /
  eyeball / teeth / tongue bounds, lid penetration); a real export that
  misses a gate raises instead of writing the GLB.
* The .glb carries one mesh and no material: POSITION, NORMAL, COLOR_0 (flat
  review colours per GNM vertex group), uint32 indices and 16 morph
  targets (POSITION deltas with min/max), plus
  ``mesh.extras.targetNames`` in the canonical order so Three.js GLTFLoader
  populates ``morphTargetDictionary`` with all 16 names. Real exports also
  store measurement vertex indices in ``mesh.extras.openclinxrGnmMeasure``
  (a separate key; ``targetNames`` is unchanged) so the geometric gates can
  be re-measured from the GLB alone without loading GNM.

claimScope: asset export only (real GNM-derived morph deltas on the HEAD mesh).
notEvidenceFor: clinical affect, validated expression quality, Quest readiness.
"""

from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path

import numpy as np

CANONICAL_TARGET_NAMES = [
    "brow_inner_raise",
    "brow_outer_raise",
    "brow_lower",
    "upper_lid_raise",
    "lid_tighten",
    "eyes_close",
    "cheek_raise",
    "nose_wrinkle_upper_lip_raise",
    "lip_corner_pull",
    "lip_corner_depress",
    "lip_press",
    "lip_funnel_pucker",
    "jaw_drop",
    "lower_lip_depress",
    "lip_stretch",
    "chin_raise",
]

DEFAULT_OUTPUT = (
    "/Users/patrick/intentmeans-openclinxr-seed/pilot-runs/"
    "openclinxr-gnm-trial-01/samples/gnm_head_compact_16.glb"
)
EXPECTED_VERTEX_COUNT = 17821

# GNM V4 HEAD expression_basis blocks (383 components total):
#   0-99 left_eye_region, 100-199 right_eye_region,
#   200-349 lower_face_region, 350-381 tongue_*, 382 pupils_000.
_EYE_BASIS = tuple(range(0, 200))
_LOWER_BASIS = tuple(range(200, 350))
_BASIS_KINDS = {"eye": _EYE_BASIS, "lower": _LOWER_BASIS, "both": _EYE_BASIS + _LOWER_BASIS}

# (name, anatomical vertex groups, basis kind, amplitude_m (max displacement), submask kind)
# Amplitudes are authored maxima in metres at influence 1.0, in the range of the
# GNM basis magnitudes themselves (lower-face PC maxima ~8 mm).
TARGET_SPECS = [
    ("brow_inner_raise", ("left_brow_region", "right_brow_region", "middle_brow_region"), "eye", 0.004, "inner_brow"),
    ("brow_outer_raise", ("left_brow_region", "right_brow_region", "middle_brow_region"), "eye", 0.004, "outer_brow"),
    ("brow_lower", ("left_brow_region", "right_brow_region", "middle_brow_region"), "eye", 0.004, "all"),
    ("upper_lid_raise", ("left_orbital_region", "right_orbital_region"), "eye", 0.003, "upper_lid"),
    ("lid_tighten", ("left_orbital_region", "right_orbital_region"), "eye", 0.003, "all"),
    ("eyes_close", ("left_orbital_region", "right_orbital_region", "eye_sockets"), "eye", 0.004, "all"),
    ("cheek_raise", ("left_cheek_region", "right_cheek_region", "left_infraorbital_region", "right_infraorbital_region", "left_zygomatic_region", "right_zygomatic_region"), "both", 0.005, "all"),
    ("nose_wrinkle_upper_lip_raise", ("nose_region", "upper_lip_region", "upper_lip"), "lower", 0.004, "all"),
    ("lip_corner_pull", ("upper_lip_region", "lower_lip_region", "upper_lip", "lower_lip"), "lower", 0.006, "corner"),
    ("lip_corner_depress", ("upper_lip_region", "lower_lip_region", "upper_lip", "lower_lip"), "lower", 0.005, "corner_strong"),
    ("lip_press", ("upper_lip_region", "lower_lip_region", "upper_lip", "lower_lip"), "lower", 0.003, "all"),
    ("lip_funnel_pucker", ("upper_lip_region", "lower_lip_region", "upper_lip", "lower_lip"), "lower", 0.006, "center_lip"),
    ("jaw_drop", ("lower_lip_region", "lower_lip", "chin_region", "left_parotid_region", "right_parotid_region"), "lower", 0.012, "jaw"),
    ("lower_lip_depress", ("lower_lip_region", "lower_lip"), "lower", 0.004, "all"),
    ("lip_stretch", ("upper_lip_region", "lower_lip_region", "upper_lip", "lower_lip"), "lower", 0.005, "corner"),
    ("chin_raise", ("chin_region",), "lower", 0.004, "all"),
]

assert [s[0] for s in TARGET_SPECS] == CANONICAL_TARGET_NAMES

# Constrained-ridge targets (jaw_drop, eyes_close). The ridge alpha is
# lambda * n_constraints * 1e-6 (the probe scaling); weights and targets are
# per-constraint-vertex values in the solve functions below. The TARGET_SPECS
# amplitude is intentionally not applied to these two solves.
_JAW_RIDGE_LAMBDA = 0.01
_JAW_TARGET_DY_M = -0.016  # shared rigid jaw displacement, lower lip/chin/teeth
_JAW_TARGET_DZ_M = -0.004
_JAW_UPPER_LIP_WEIGHT = 10.0
_JAW_BROW_WEIGHT = 30.0
_EYES_RIDGE_LAMBDA = 0.001
_EYES_MARGIN_WEIGHT = 30.0
_EYES_BROW_WEIGHT = 10.0
_EYES_CHEEK_WEIGHT = 3.0
_EYES_SKIN_OUT_WEIGHT = 0.3
_EYES_UPPER_TRAVEL = 0.85  # fraction of the gap the upper lid travels
_EYES_LOWER_TRAVEL = 0.12
_EYES_UPPER_DZ_M = 0.0035  # +Z keeps the closed lid in front of the eyeball
_EYES_LOWER_DZ_M = 0.0025

# Geometric gates at weight 1.0 (metres unless noted).
_LIP_GAP_MIN_M = 0.010
_JAW_MOVE_MIN_DOWN_M = 0.008
_JAW_AGREE_MAX_M = 0.003
_UPPER_LIP_MEAN_ABS_DY_MAX_M = 0.001
_UPPER_TEETH_MAX_M = 0.0001
_LID_APERTURE_MIN_M = -0.0005
_LID_APERTURE_MAX_M = 0.0015
_BROW_MAX_M = 0.001
_TONGUE_JAW_MAX_DZ_M = 0.0001  # no forward tongue motion (within 0.1 mm)
_MIDLINE_HALF_WIDTH_M = 0.0004


# ---------------------------------------------------------------------------
# Mesh helpers (pure NumPy)
# ---------------------------------------------------------------------------

def compute_vertex_normals(positions: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    """Area-weighted vertex normals from triangle positions."""
    pos = np.asarray(positions, dtype=np.float64)
    tris = np.asarray(triangles, dtype=np.int64).reshape(-1, 3)
    faces = pos[tris]
    face_normals = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
    vert_normals = np.zeros_like(pos)
    np.add.at(vert_normals, tris.reshape(-1), np.repeat(face_normals, 3, axis=0))
    lengths = np.linalg.norm(vert_normals, axis=1, keepdims=True)
    lengths[lengths == 0.0] = 1.0
    return vert_normals / lengths


def _edge_index(triangles: np.ndarray, nverts: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Undirected mesh edges as directed (src, dst) pairs plus per-vertex degree."""
    tris = np.asarray(triangles, dtype=np.int64).reshape(-1, 3)
    edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]], axis=0)
    edges = np.unique(np.sort(edges, axis=1), axis=0)
    src = np.concatenate([edges[:, 0], edges[:, 1]])
    dst = np.concatenate([edges[:, 1], edges[:, 0]])
    degree = np.zeros(nverts, dtype=np.float64)
    np.add.at(degree, src, 1.0)
    return src, dst, degree


def _neighbor_mean(values: np.ndarray, src: np.ndarray, dst: np.ndarray, degree: np.ndarray) -> np.ndarray:
    """Mean of neighbour values per vertex (values: (N,) or (N,3))."""
    out = np.zeros_like(values, dtype=np.float64)
    if values.ndim == 1:
        np.add.at(out, src, values[dst])
    else:
        for c in range(values.shape[1]):
            np.add.at(out[:, c], src, values[dst, c])
    safe = np.where(degree > 0, degree, 1.0)
    if values.ndim == 1:
        return out / safe
    return out / safe[:, None]


def _smooth_weights(weights, src, dst, degree, iterations: int = 3) -> np.ndarray:
    """Spread a spatial mask over ~3 mesh rings, keeping its peak at the input peak."""
    w = np.asarray(weights, dtype=np.float64).copy()
    peak = float(w.max()) if w.size else 0.0
    if peak <= 0.0:
        return w
    for _ in range(iterations):
        w = 0.55 * w + 0.45 * _neighbor_mean(w, src, dst, degree)
    return w * (peak / float(w.max()))


def _symmetrize(delta: np.ndarray, mirror_indices: np.ndarray) -> np.ndarray:
    """Average a displacement field with its mirror image (X flipped)."""
    mirrored = np.asarray(delta, dtype=np.float64)[mirror_indices] * np.array([-1.0, 1.0, 1.0])
    return 0.5 * (np.asarray(delta, dtype=np.float64) + mirrored)


# ---------------------------------------------------------------------------
# Group helpers, geometric measures and the constrained ridge solve
# (used by the jaw_drop / eyes_close targets, the export gates and the tests)
# ---------------------------------------------------------------------------

def _mask(group_masks: dict, name: str) -> np.ndarray:
    if name not in group_masks:
        raise ValueError(f"missing GNM vertex group {name!r}")
    return np.asarray(group_masks[name]) > 0.5


def _mask_union(group_masks: dict, names) -> np.ndarray:
    out = None
    for name in names:
        m = _mask(group_masks, name)
        out = m if out is None else (out | m)
    return out


def midline_lip_indices(positions, group_masks, half_width_m: float = _MIDLINE_HALF_WIDTH_M):
    """Upper/lower lip vertex ids in the midline strip |x| < half_width_m."""
    pos = np.asarray(positions, dtype=np.float64)
    strip = np.abs(pos[:, 0]) < float(half_width_m)
    upper = np.nonzero(_mask(group_masks, "upper_lip") & strip)[0]
    lower = np.nonzero(_mask(group_masks, "lower_lip") & strip)[0]
    if len(upper) == 0 or len(lower) == 0:
        raise ValueError("midline strip contains no upper_lip/lower_lip vertices")
    return upper, lower


def lip_gap_from_indices(positions, upper_ids, lower_ids) -> float:
    """Gap (m): lowest upper-lip y minus highest lower-lip y at the given ids."""
    pos = np.asarray(positions, dtype=np.float64)
    return float(pos[np.asarray(upper_ids), 1].min() - pos[np.asarray(lower_ids), 1].max())


def midline_lip_gap(positions, group_masks, half_width_m: float = _MIDLINE_HALF_WIDTH_M) -> float:
    """Midline lip gap (m); negative means the lips overlap at neutral pose."""
    upper, lower = midline_lip_indices(positions, group_masks, half_width_m)
    return lip_gap_from_indices(positions, upper, lower)


def lid_aperture(positions, upper_centre_idx: int, lower_centre_idx: int) -> float:
    """Vertical distance (m) between lid-margin centres at the eye centre."""
    pos = np.asarray(positions, dtype=np.float64)
    return float(pos[int(upper_centre_idx), 1] - pos[int(lower_centre_idx), 1])


def _boundary_loops(positions, triangles, skin_mask: np.ndarray):
    """Ordered boundary loops of the skin_exterior triangles, deterministic."""
    tris_all = np.asarray(triangles, dtype=np.int64).reshape(-1, 3)
    skin_tris = tris_all[skin_mask[tris_all].all(axis=1)] if len(tris_all) else tris_all
    if len(skin_tris) == 0:
        return []
    edges = np.concatenate(
        [skin_tris[:, [0, 1]], skin_tris[:, [1, 2]], skin_tris[:, [2, 0]]], axis=0
    )
    uniq, counts = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
    boundary = uniq[counts == 1]
    adjacency: dict[int, list[int]] = {}
    for a, b in boundary:
        adjacency.setdefault(int(a), []).append(int(b))
        adjacency.setdefault(int(b), []).append(int(a))
    for key in adjacency:
        adjacency[key] = sorted(set(adjacency[key]))
    loops = []
    seen: set[int] = set()
    for start in sorted(adjacency):
        if start in seen:
            continue
        component = []
        stack = [start]
        seen.add(start)
        while stack:
            cur = stack.pop()
            component.append(cur)
            for nb in adjacency[cur]:
                if nb not in seen:
                    seen.add(nb)
                    stack.append(nb)
        # Walk the (degree-2) cycle deterministically from its smallest id.
        first = min(component)
        ordered = [first]
        prev, cur = -1, first
        for _ in range(len(component) - 1):
            nxts = [n for n in adjacency[cur] if n != prev]
            if not nxts:
                break
            nxt = nxts[0]
            ordered.append(nxt)
            prev, cur = cur, nxt
        if len(ordered) == len(component) and first in adjacency[ordered[-1]]:
            loops.append(np.array(ordered, dtype=np.int64))
    return loops


def _split_lid_chains(positions, loop: np.ndarray):
    """Split an ordered lid loop at its x-extremes (the canthi) into chains."""
    pos = np.asarray(positions, dtype=np.float64)
    xs = pos[np.asarray(loop), 0]
    i_min, i_max = int(np.argmin(xs)), int(np.argmax(xs))
    if i_min == i_max:
        raise ValueError("lid loop has a single x-extreme vertex")
    n = len(loop)

    def arc(a: int, b: int) -> np.ndarray:
        out = []
        i = a
        while True:
            out.append(int(loop[i]))
            if i == b:
                break
            i = (i + 1) % n
        return np.array(out, dtype=np.int64)

    arc1, arc2 = arc(i_min, i_max), arc(i_max, i_min)
    if float(pos[arc1, 1].mean()) > float(pos[arc2, 1].mean()):
        return arc1, arc2  # upper, lower
    return arc2, arc1


def _eye_centre(positions, group_masks, side: str) -> np.ndarray:
    mask = _mask(group_masks, f"{side}_eye")
    idx = np.nonzero(mask)[0]
    if len(idx) == 0:
        raise ValueError(f"eye group {side}_eye is empty")
    return np.asarray(positions, dtype=np.float64)[idx].mean(axis=0)


def lid_loop_info(positions, triangles, group_masks) -> dict:
    """Per-eye lid loop, upper/lower chains and margin-centre vertices.

    The loop is the skin_exterior boundary component whose centroid is
    nearest the eye-group centroid (40 vertices per eye on GNM V4 HEAD);
    the centre vertices are the chain interiors nearest the eye centre x.
    """
    pos = np.asarray(positions, dtype=np.float64)
    loops = _boundary_loops(pos, triangles, _mask(group_masks, "skin_exterior"))
    if not loops:
        raise ValueError("no skin_exterior boundary loops found")
    info = {}
    for side in ("left", "right"):
        centre = _eye_centre(pos, group_masks, side)

        def loop_key(loop, centre=centre):
            return (
                float(np.linalg.norm(pos[loop].mean(axis=0) - centre)),
                int(len(loop)),
                int(loop.min()),
            )

        loop = min(loops, key=loop_key)
        upper_chain, lower_chain = _split_lid_chains(pos, loop)

        def centre_vertex(chain):
            interior = chain[1:-1] if len(chain) > 2 else chain
            pick = interior[np.argmin(np.abs(pos[interior, 0] - centre[0]))]
            return int(pick)

        info[side] = {
            "loop": loop,
            "upper_chain": upper_chain,
            "lower_chain": lower_chain,
            "upper_centre": centre_vertex(upper_chain),
            "lower_centre": centre_vertex(lower_chain),
            "eye_centre": centre,
        }
    return info


def lid_margin_centre_indices(positions, triangles, group_masks) -> dict:
    """{side: (upper_centre_idx, lower_centre_idx)} derived from the groups."""
    info = lid_loop_info(positions, triangles, group_masks)
    return {side: (d["upper_centre"], d["lower_centre"]) for side, d in info.items()}


def lid_apertures(positions, triangles, group_masks) -> dict:
    """Per-eye lid aperture (m) at the eye centre, from the neutral groups."""
    centres = lid_margin_centre_indices(positions, triangles, group_masks)
    return {side: lid_aperture(positions, u, l) for side, (u, l) in centres.items()}


def eye_lid_penetration(positions, group_masks, delta, weight: float = 1.0) -> dict:
    """Worst lid penetration (m) per eye: eyeball z minus nearest lid-skin z.

    For every eye_exteriors vertex on a side, the posed position is compared
    with the nearest posed lid-skin vertex (skin_exterior in the side orbital
    region) in XY; a positive value means the eyeball protrudes through the
    lid surface at that XY. Sampling at the eyeball vertices is the dense
    form of the grid-over-the-opening measure.
    """
    pos = np.asarray(positions, dtype=np.float64)
    posed = pos + float(weight) * np.asarray(delta, dtype=np.float64)
    out = {}
    for side in ("left", "right"):
        centre = _eye_centre(pos, group_masks, side)
        side_sign = 1.0 if centre[0] >= 0 else -1.0
        ball = np.nonzero(
            _mask(group_masks, "eye_exteriors") & (np.sign(pos[:, 0]) == side_sign)
        )[0]
        lid = np.nonzero(
            _mask(group_masks, "skin_exterior")
            & _mask(group_masks, f"{side}_orbital_region")
        )[0]
        if len(ball) == 0 or len(lid) == 0:
            raise ValueError(f"penetration measure: empty ball/lid set for {side} eye")
        dxy = posed[ball][:, None, :2] - posed[lid][None, :, :2]
        nearest = np.argmin(np.sum(dxy * dxy, axis=2), axis=1)
        pen = posed[ball, 2] - posed[lid[nearest], 2]
        out[side] = float(pen.max())
    return out


def _ridge_coefficients(basis_block, ids, targets, weights, ridge_alpha: float) -> np.ndarray:
    """Solve min sum_i w_i |A_i c - t_i|^2 + ridge_alpha |c|^2 for c."""
    block = np.asarray(basis_block, dtype=np.float64)
    ids = np.asarray(ids, dtype=np.int64).reshape(-1)
    targets = np.asarray(targets, dtype=np.float64)
    weights = np.asarray(weights, dtype=np.float64).reshape(-1)
    if block.ndim != 3 or block.shape[2] != 3:
        raise ValueError(f"basis_block must have shape (K, N, 3), got {block.shape}")
    if len(ids) == 0 or targets.shape != (len(ids), 3) or weights.shape != (len(ids),):
        raise ValueError("ridge constraint ids/targets/weights shapes disagree")
    if not (np.all(np.isfinite(targets)) and np.all(np.isfinite(weights))):
        raise ValueError("ridge targets/weights must be finite")
    k = block.shape[0]
    mat = block[:, ids, :].transpose(1, 2, 0).reshape(-1, k)
    row_w = np.repeat(np.sqrt(np.clip(weights, 0.0, None)), 3)
    weighted = mat * row_w[:, None]
    lhs = weighted.T @ weighted + float(ridge_alpha) * np.eye(k)
    rhs = weighted.T @ (targets.reshape(-1) * row_w)
    return np.linalg.solve(lhs, rhs)


def _ridge_delta(basis_block, ids, targets, weights, ridge_alpha, mirror_indices):
    """Full-basis displacement from the constrained ridge solve, symmetrised."""
    block = np.asarray(basis_block, dtype=np.float64)
    coeffs = _ridge_coefficients(block, ids, targets, weights, ridge_alpha)
    delta = np.tensordot(coeffs, block, axes=1)
    return _symmetrize(delta, mirror_indices), coeffs


def _anchors(positions: np.ndarray, group_masks: dict) -> dict:
    def centroid_y(names):
        mask = np.zeros(len(positions), dtype=bool)
        for n in names:
            if n in group_masks:
                mask |= np.asarray(group_masks[n]) > 0.5
        idx = np.nonzero(mask)[0]
        return float(positions[idx, 1].mean()) if len(idx) else 0.0

    return {
        "eye_y": centroid_y(["left_eye", "right_eye"]),
        "mouth_y": centroid_y(["upper_lip", "lower_lip"]),
    }


def _submask_weight(kind: str, verts: np.ndarray, anchors: dict) -> np.ndarray:
    """Spatial sub-mask in [0, 1] for a target, evaluated on the given vertices."""
    x, y = verts[:, 0], verts[:, 1]
    ax = np.abs(x)
    if kind == "all":
        return np.ones(len(verts), dtype=np.float64)
    if kind == "inner_brow":
        return np.clip(np.exp(-((x / 0.030) ** 2)), 0.08, 1.0)
    if kind == "outer_brow":
        return 0.08 + 0.92 * np.clip((ax - 0.012) / 0.035, 0.0, 1.0)
    if kind == "upper_lid":
        return np.clip((y - anchors["eye_y"]) / 0.010, 0.05, 1.0)
    if kind == "corner":
        return np.clip((ax - 0.006) / 0.016, 0.08, 1.0)
    if kind == "corner_strong":
        return np.clip((ax - 0.010) / 0.014, 0.05, 1.0)
    if kind == "center_lip":
        return np.clip(1.0 - ax / 0.050, 0.35, 1.0)
    if kind == "jaw":
        return np.clip((anchors["mouth_y"] - y) / 0.045, 0.15, 1.0)
    raise ValueError(f"unknown submask kind: {kind!r}")


def _desired_direction(name: str, verts: np.ndarray, anchors: dict) -> np.ndarray:
    """Unit anatomical direction field (glTF: +X subject-left, +Y up, +Z forward)."""
    x, y, _z = verts[:, 0], verts[:, 1], verts[:, 2]
    sign_x = np.sign(x)
    sign_x[sign_x == 0] = 1.0
    field = np.zeros((len(verts), 3), dtype=np.float64)
    if name in ("brow_inner_raise", "brow_outer_raise"):
        field[:, 1] = 1.0
        field[:, 2] = 0.15
    elif name == "brow_lower":
        field[:, 1] = -1.0
        field[:, 2] = -0.30
    elif name == "upper_lid_raise":
        field[:, 1] = 1.0
        field[:, 2] = 0.25
    elif name in ("lid_tighten", "eyes_close"):
        # Lids move toward the eye fissure (upper lid down, lower lid up), pressed back.
        field[:, 1] = -np.sign(y - anchors["eye_y"])
        field[:, 2] = -0.35
        if name == "eyes_close":
            field[:, 2] = -0.15
    elif name == "cheek_raise":
        field[:, 1] = 1.0
        field[:, 2] = 0.40
    elif name == "nose_wrinkle_upper_lip_raise":
        field[:, 1] = 1.0
        field[:, 2] = -0.30
    elif name == "lip_corner_pull":
        field[:, 0] = sign_x * 0.80
        field[:, 1] = 0.50
        field[:, 2] = 0.20
    elif name == "lip_corner_depress":
        field[:, 0] = sign_x * 0.30
        field[:, 1] = -0.90
    elif name == "lip_press":
        field[:, 1] = -np.sign(y - anchors["mouth_y"])
        field[:, 2] = -0.20
    elif name == "lip_funnel_pucker":
        # Lips travel inward toward the mouth centre and forward (+Z protrusion).
        field[:, 0] = -sign_x * 0.40
        field[:, 1] = -np.sign(y - anchors["mouth_y"]) * 0.30
        field[:, 2] = 1.0
    elif name == "jaw_drop":
        field[:, 1] = -1.0
        field[:, 2] = 0.10
    elif name == "lower_lip_depress":
        field[:, 1] = -1.0
    elif name == "lip_stretch":
        field[:, 0] = sign_x * 1.0
        field[:, 1] = 0.10
    elif name == "chin_raise":
        field[:, 1] = 1.0
        field[:, 2] = 0.25
    else:
        raise ValueError(f"no direction field for target: {name!r}")
    norms = np.linalg.norm(field, axis=1, keepdims=True)
    norms[norms == 0.0] = 1.0
    return field / norms


# ---------------------------------------------------------------------------
# Constrained-ridge morph derivation (jaw_drop, eyes_close only)
# ---------------------------------------------------------------------------

_BROW_GROUPS = ("left_brow_region", "right_brow_region", "middle_brow_region")
_CHEEK_GROUPS = (
    "left_cheek_region", "right_cheek_region",
    "left_infraorbital_region", "right_infraorbital_region",
    "left_zygomatic_region", "right_zygomatic_region",
)


def _group_ids(group_masks, name: str) -> np.ndarray:
    return np.nonzero(_mask(group_masks, name))[0]


def _mean_dy(delta: np.ndarray, ids) -> float:
    return float(np.asarray(delta)[np.asarray(ids), 1].mean())


def _max_magnitude(delta: np.ndarray, ids) -> float:
    ids = np.asarray(ids)
    if len(ids) == 0:
        return 0.0
    return float(np.linalg.norm(np.asarray(delta)[ids], axis=1).max())


def _jaw_measures(positions, group_masks, delta) -> dict:
    pos = np.asarray(positions, dtype=np.float64)
    d = np.asarray(delta, dtype=np.float64)
    posed = pos + d
    upper_mid, lower_mid = midline_lip_indices(pos, group_masks)
    ll_central = np.nonzero(
        _mask(group_masks, "lower_lip") & (np.abs(pos[:, 0]) < 0.012)
    )[0]
    tongue_ids = _group_ids(group_masks, "tongue")
    return {
        "lip_gap_m": lip_gap_from_indices(posed, upper_mid, lower_mid),
        "lip_gap_neutral_m": lip_gap_from_indices(pos, upper_mid, lower_mid),
        "lower_lip_centre_dy_m": _mean_dy(d, ll_central),
        "chin_dy_m": _mean_dy(d, _group_ids(group_masks, "chin_region")),
        "lower_teeth_dy_m": _mean_dy(d, _group_ids(group_masks, "lower_teeth_and_gums")),
        "upper_lip_mean_abs_dy_m": float(
            np.abs(d[_group_ids(group_masks, "upper_lip"), 1]).mean()
        ),
        "upper_teeth_max_m": _max_magnitude(d, _group_ids(group_masks, "upper_teeth_and_gums")),
        "tongue_mean_m": [float(x) for x in d[tongue_ids].mean(axis=0)],
        "tongue_max_dz_m": float(d[tongue_ids, 2].max()),
        "tongue_max_magnitude_m": _max_magnitude(d, tongue_ids),
        "brow_max_m": _max_magnitude(d, np.nonzero(_mask_union(group_masks, _BROW_GROUPS))[0]),
        "eyes_max_m": _max_magnitude(d, _group_ids(group_masks, "eyes")),
    }


def _eyes_measures(positions, triangles, group_masks, delta) -> dict:
    pos = np.asarray(positions, dtype=np.float64)
    d = np.asarray(delta, dtype=np.float64)
    posed = pos + d
    centres = lid_margin_centre_indices(pos, triangles, group_masks)
    pen1 = eye_lid_penetration(pos, group_masks, d, 1.0)
    pen05 = eye_lid_penetration(pos, group_masks, d, 0.5)
    return {
        "lid_apertures_m": {s: lid_aperture(posed, u, l) for s, (u, l) in centres.items()},
        "lid_apertures_neutral_m": {s: lid_aperture(pos, u, l) for s, (u, l) in centres.items()},
        "brow_max_m": _max_magnitude(d, np.nonzero(_mask_union(group_masks, _BROW_GROUPS))[0]),
        "cheek_max_m": _max_magnitude(d, np.nonzero(_mask_union(group_masks, _CHEEK_GROUPS))[0]),
        "eyes_max_m": _max_magnitude(d, _group_ids(group_masks, "eyes")),
        "tongue_max_magnitude_m": _max_magnitude(d, _group_ids(group_masks, "tongue")),
        "lid_penetration_m": pen1,
        "lid_penetration_half_m": pen05,
        "lid_penetration_max_m": float(max(pen1.values())),
    }


def _compute_jaw_drop_delta(positions, basis, group_masks, mirror_indices):
    """Ridge jaw_drop: one rigid jaw displacement, upper lip/teeth pinned.

    The tongue is deliberately not constrained or zeroed here: the lower-face
    basis rides it with the jaw (checked by the caller/export gate).
    """
    verts = np.asarray(positions, dtype=np.float64)
    block = np.asarray(np.asarray(basis)[list(_LOWER_BASIS)], dtype=np.float64)
    upper_lip = _group_ids(group_masks, "upper_lip")
    upper_teeth = _group_ids(group_masks, "upper_teeth_and_gums")[::6]
    brow = np.nonzero(_mask_union(group_masks, _BROW_GROUPS))[0]
    lower_central = np.nonzero(
        _mask(group_masks, "lower_lip") & (np.abs(verts[:, 0]) < 0.012)
    )[0]
    chin = _group_ids(group_masks, "chin_region")
    lower_teeth = _group_ids(group_masks, "lower_teeth_and_gums")[::6]
    moving = np.concatenate([lower_central, chin, lower_teeth])
    ids = np.concatenate([upper_lip, upper_teeth, brow, moving])
    targets = np.zeros((len(ids), 3), dtype=np.float64)
    targets[len(ids) - len(moving):, 1] = _JAW_TARGET_DY_M
    targets[len(ids) - len(moving):, 2] = _JAW_TARGET_DZ_M
    weights = np.concatenate([
        np.full(len(upper_lip), _JAW_UPPER_LIP_WEIGHT),
        np.full(len(upper_teeth), 1.0),
        np.full(len(brow), _JAW_BROW_WEIGHT),
        np.ones(len(moving)),
    ])
    alpha = _JAW_RIDGE_LAMBDA * len(ids) * 1e-6
    delta, coeffs = _ridge_delta(block, ids, targets, weights, alpha, mirror_indices)
    info = {
        "ridge_lambda": _JAW_RIDGE_LAMBDA,
        "ridge_alpha": float(alpha),
        "coeff_max": float(np.abs(coeffs).max()) if len(coeffs) else 0.0,
        "constraint_vertices": int(len(ids)),
        "moving_constraint_vertices": int(len(moving)),
        **_jaw_measures(verts, group_masks, delta),
    }
    return delta, info


def _compute_eyes_close_delta(positions, triangles, basis, group_masks, mirror_indices):
    """Ridge eyes_close: meet the lid margins, pin brow/cheek/outside skin.

    Upper-lid margin vertices travel _EYES_UPPER_TRAVEL of the way to the
    lower chain (interpolated at the same x), lower-lid vertices
    _EYES_LOWER_TRAVEL toward the upper chain; both get a small +Z target
    so the closed lids stay in front of the eyeballs. Canthi stay pinned.
    """
    verts = np.asarray(positions, dtype=np.float64)
    block = np.asarray(np.asarray(basis)[list(_EYE_BASIS)], dtype=np.float64)
    loop_info = lid_loop_info(verts, triangles, group_masks)
    ids: list[int] = []
    targets: list[list[float]] = []
    weights: list[float] = []
    for side in ("left", "right"):
        upper_chain = loop_info[side]["upper_chain"]
        lower_chain = loop_info[side]["lower_chain"]
        upper_i, lower_i = upper_chain[1:-1], lower_chain[1:-1]
        lower_sorted = lower_i[np.argsort(verts[lower_i, 0])]
        upper_sorted = upper_i[np.argsort(verts[upper_i, 0])]
        lower_y_at_upper = np.interp(
            verts[upper_i, 0], verts[lower_sorted, 0], verts[lower_sorted, 1]
        )
        upper_y_at_lower = np.interp(
            verts[lower_i, 0], verts[upper_sorted, 0], verts[upper_sorted, 1]
        )
        for i, y in zip(upper_i, lower_y_at_upper):
            ids.append(int(i))
            targets.append([0.0, float(y - verts[i, 1]) * _EYES_UPPER_TRAVEL, _EYES_UPPER_DZ_M])
            weights.append(_EYES_MARGIN_WEIGHT)
        for i, y in zip(lower_i, upper_y_at_lower):
            ids.append(int(i))
            targets.append([0.0, float(y - verts[i, 1]) * _EYES_LOWER_TRAVEL, _EYES_LOWER_DZ_M])
            weights.append(_EYES_MARGIN_WEIGHT)
        for i in (int(upper_chain[0]), int(upper_chain[-1])):
            ids.append(i)
            targets.append([0.0, 0.0, 0.0])
            weights.append(_EYES_BROW_WEIGHT)
    brow = np.nonzero(_mask_union(group_masks, _BROW_GROUPS))[0]
    cheek = np.nonzero(_mask_union(group_masks, _CHEEK_GROUPS))[0]
    orbital = np.nonzero(_mask_union(group_masks, ("left_orbital_region", "right_orbital_region")))[0]
    sockets = _group_ids(group_masks, "eye_sockets")
    support = np.nonzero(np.linalg.norm(block, axis=2).max(axis=0) > 0)[0]
    skin_out = np.setdiff1d(
        np.intersect1d(support, _group_ids(group_masks, "skin_exterior")),
        np.union1d(np.union1d(orbital, sockets), np.union1d(brow, cheek)),
    )
    for arr, weight in ((brow, _EYES_BROW_WEIGHT), (cheek, _EYES_CHEEK_WEIGHT), (skin_out, _EYES_SKIN_OUT_WEIGHT)):
        for i in arr:
            ids.append(int(i))
            targets.append([0.0, 0.0, 0.0])
            weights.append(float(weight))
    ids_arr = np.array(ids, dtype=np.int64)
    alpha = _EYES_RIDGE_LAMBDA * len(ids_arr) * 1e-6
    delta, coeffs = _ridge_delta(
        block, ids_arr, np.array(targets, dtype=np.float64), np.array(weights), alpha, mirror_indices
    )
    info = {
        "ridge_lambda": _EYES_RIDGE_LAMBDA,
        "ridge_alpha": float(alpha),
        "coeff_max": float(np.abs(coeffs).max()) if len(coeffs) else 0.0,
        "constraint_vertices": int(len(ids_arr)),
        "moving_constraint_vertices": int(
            sum(len(loop_info[s]["upper_chain"][1:-1]) + len(loop_info[s]["lower_chain"][1:-1]) for s in ("left", "right"))
        ),
        **_eyes_measures(verts, triangles, group_masks, delta),
    }
    return delta, info


# ---------------------------------------------------------------------------
# Regional-PCA morph derivation
# ---------------------------------------------------------------------------

def _compute_one_target(spec, verts, basis, group_masks, mirror, src, dst, degree, tongue_mask, anchors, triangles=None):
    name, groups, basis_kind, amplitude, submask_kind = spec
    if name in ("jaw_drop", "eyes_close"):
        # Constrained ridge solves; TARGET_SPECS amplitude is NOT applied.
        if name == "jaw_drop":
            delta, info = _compute_jaw_drop_delta(verts, basis, group_masks, mirror)
            if info["tongue_max_dz_m"] > _TONGUE_JAW_MAX_DZ_M:
                raise ValueError(
                    f"jaw_drop: tongue would move forward (max dz "
                    f"{info['tongue_max_dz_m'] * 1000:.3f} mm > 0.1 mm); refusing"
                )
        else:
            if triangles is None:
                raise ValueError("eyes_close: ridge solve needs mesh triangles for the lid loops")
            delta, info = _compute_eyes_close_delta(verts, triangles, basis, group_masks, mirror)
            delta[tongue_mask] = 0.0  # strictly zero tongue, as every non-jaw target
            info["tongue_max_magnitude_m"] = _max_magnitude(delta, np.nonzero(tongue_mask)[0])
        magnitudes = np.linalg.norm(delta, axis=1)
        peak = float(magnitudes.max()) if magnitudes.size else 0.0
        if not np.isfinite(peak) or peak <= 0.0:
            raise ValueError(f"target {name}: derived delta is zero/non-finite (peak={peak})")
        diag = {
            "name": name,
            "method": "constrained_ridge",
            "pc_index": -1,
            "cosine_with_desired_direction": None,
            "basis_kind": basis_kind,
            "groups": list(groups),
            "amplitude_applied": False,
            "target_amplitude_m_ignored": float(amplitude),
            "core_vertices": int(info["moving_constraint_vertices"]),
            "support_vertices": int((magnitudes > 1e-9).sum()),
            "nonzero_vertices": int((magnitudes > 1e-9).sum()),
            "max_magnitude_m": round(float(magnitudes.max()), 6),
            "tongue_max_magnitude_m": round(float(info["tongue_max_magnitude_m"]), 9),
            "weighted_centroid": [
                round(float(x), 5)
                for x in (verts * magnitudes[:, None]).sum(axis=0) / max(float(magnitudes.sum()), 1e-12)
            ],
        }
        diag.update(info)
        return delta, diag
    basis_idx = np.array(_BASIS_KINDS[basis_kind], dtype=np.int64)
    nverts = len(verts)

    region = np.zeros(nverts, dtype=bool)
    for gname in groups:
        if gname not in group_masks:
            raise ValueError(f"target {name}: missing GNM vertex group {gname!r}")
        region |= np.asarray(group_masks[gname]) > 0.5
    region &= ~tongue_mask

    sub_full = np.zeros(nverts, dtype=np.float64)
    region_idx = np.nonzero(region)[0]
    sub_full[region_idx] = _submask_weight(submask_kind, verts[region_idx], anchors)
    core_idx = np.nonzero(region & (sub_full > 0.03))[0]
    if len(core_idx) == 0:
        raise ValueError(f"target {name}: empty anatomical region")

    # Spatial support: smoothed mask (region + falloff), tongue always excluded.
    weights = _smooth_weights(sub_full, src, dst, degree, iterations=3)
    weights = 0.5 * (weights + weights[mirror])
    weights[tongue_mask] = 0.0
    support_idx = np.nonzero(weights > 1e-3)[0]
    support_idx = np.union1d(support_idx, mirror[support_idx])
    support_idx = support_idx[~tongue_mask[support_idx]]

    desired_core = _desired_direction(name, verts[core_idx], anchors)
    core_weight = sub_full[core_idx]

    # Regional PCA: SVD of the candidate basis restricted to the core region.
    core_basis = np.asarray(basis[np.ix_(basis_idx, core_idx)], dtype=np.float64)  # (K, n_core, 3)
    k_core = core_basis.shape[0]
    mat_core = core_basis.transpose(1, 2, 0).reshape(-1, k_core)
    row_weight = np.repeat(np.sqrt(np.clip(core_weight, 0.0, 1.0)), 3)
    _u, _s, vt = np.linalg.svd(mat_core * row_weight[:, None], full_matrices=False)

    support_basis = np.asarray(basis[np.ix_(basis_idx, support_idx)], dtype=np.float64)
    mat_support = support_basis.transpose(1, 2, 0).reshape(-1, k_core)

    desired_flat = (desired_core * core_weight[:, None]).reshape(-1)
    desired_norm = float(np.linalg.norm(desired_flat))

    best = None  # (|cos|, cos, pc_index, delta_support_flat)
    for pc in range(min(24, vt.shape[0])):
        delta_support = mat_support @ vt[pc]
        full = np.zeros((nverts, 3), dtype=np.float64)
        full[support_idx] = delta_support.reshape(len(support_idx), 3)
        full = _symmetrize(full, mirror)
        core_flat = full[core_idx].reshape(-1)
        denom = float(np.linalg.norm(core_flat)) * desired_norm
        cos = float(core_flat @ desired_flat / denom) if denom > 0 else 0.0
        if best is None or abs(cos) > best[0]:
            best = (abs(cos), cos, pc, delta_support)

    if best is not None and best[0] >= 0.20:
        method = "regional_pca"
        pc_index = int(best[2])
        cosine = float(best[1])
        delta_support = best[3] * (1.0 if best[1] >= 0 else -1.0)
    else:
        # Fallback: least-squares projection of the direction field onto the basis.
        coeffs, *_ = np.linalg.lstsq(mat_core, desired_core.reshape(-1), rcond=None)
        delta_support = mat_support @ coeffs
        method = "basis_projection_fallback"
        pc_index = -1
        full = np.zeros((nverts, 3), dtype=np.float64)
        full[support_idx] = delta_support.reshape(len(support_idx), 3)
        full = _symmetrize(full, mirror)
        core_flat = full[core_idx].reshape(-1)
        denom = float(np.linalg.norm(core_flat)) * desired_norm
        cosine = float(core_flat @ desired_flat / denom) if denom > 0 else 0.0

    delta = np.zeros((nverts, 3), dtype=np.float64)
    delta[support_idx] = delta_support.reshape(len(support_idx), 3)
    delta = _symmetrize(delta, mirror)
    delta *= weights[:, None]
    delta[support_idx] = 0.75 * delta[support_idx] + 0.25 * _neighbor_mean(delta, src, dst, degree)[support_idx]
    delta = _symmetrize(delta, mirror)
    delta *= weights[:, None]
    delta[tongue_mask] = 0.0

    magnitudes = np.linalg.norm(delta, axis=1)
    peak = float(magnitudes.max()) if magnitudes.size else 0.0
    if not np.isfinite(peak) or peak <= 0.0:
        raise ValueError(f"target {name}: derived delta is zero/non-finite (peak={peak})")
    delta *= amplitude / peak
    magnitudes = np.linalg.norm(delta, axis=1)

    diag = {
        "name": name,
        "method": method,
        "pc_index": pc_index,
        "cosine_with_desired_direction": round(float(abs(cosine)), 4),
        "basis_kind": basis_kind,
        "groups": list(groups),
        "core_vertices": int(len(core_idx)),
        "support_vertices": int(len(support_idx)),
        "nonzero_vertices": int((magnitudes > 1e-9).sum()),
        "max_magnitude_m": round(float(magnitudes.max()), 6),
        "tongue_max_magnitude_m": round(float(magnitudes[tongue_mask].max(initial=0.0)), 9),
        "weighted_centroid": [
            round(float(x), 5)
            for x in (verts * magnitudes[:, None]).sum(axis=0) / max(float(magnitudes.sum()), 1e-12)
        ],
    }
    if diag["tongue_max_magnitude_m"] != 0.0:
        raise ValueError(f"target {name}: tongue vertices moved: {diag}")
    return delta, diag


def compute_compact_16_deltas(positions, triangles, expression_basis, group_masks, mirror_indices):
    """Derive the 16 canonical morph deltas from a GNM model-shaped input.

    Returns (deltas, diagnostics): deltas is a list of (N, 3) float64 arrays in
    canonical order; diagnostics is a list of per-target dicts.
    """
    verts = np.asarray(positions, dtype=np.float64)
    if verts.ndim != 2 or verts.shape[1] != 3:
        raise ValueError(f"positions must have shape (N, 3), got {verts.shape}")
    basis = np.asarray(expression_basis)
    if basis.ndim != 3 or basis.shape[1] != len(verts) or basis.shape[2] != 3:
        raise ValueError(f"expression_basis must have shape (K, {len(verts)}, 3), got {basis.shape}")
    if basis.shape[0] <= 349:
        raise ValueError(f"expression_basis needs the eye+lower blocks (>{350} rows), got {basis.shape[0]}")
    mirror = np.asarray(mirror_indices, dtype=np.int64).reshape(-1)
    if len(mirror) != len(verts):
        raise ValueError(f"mirror_indices length {len(mirror)} != vertex count {len(verts)}")
    tongue_mask = (
        np.asarray(group_masks["tongue"]) > 0.5
        if "tongue" in group_masks
        else np.zeros(len(verts), dtype=bool)
    )
    src, dst, degree = _edge_index(np.asarray(triangles), len(verts))
    anchors = _anchors(verts, group_masks)

    deltas, diagnostics = [], []
    for spec in TARGET_SPECS:
        delta, diag = _compute_one_target(
            spec, verts, basis, group_masks, mirror, src, dst, degree, tongue_mask, anchors,
            triangles=triangles,
        )
        deltas.append(delta)
        diagnostics.append(diag)
    return deltas, diagnostics


# ---------------------------------------------------------------------------
# glTF 2.0 binary (.glb) builder / parser (pure stdlib + NumPy)
# ---------------------------------------------------------------------------

def _align4(length: int) -> int:
    return (length + 3) & ~3


def build_glb(positions, normals, indices, morph_deltas, target_names=None, measure_indices=None, vertex_colors=None) -> bytes:
    """Build a valid glTF 2.0 binary with POSITION/NORMAL/indices + morph targets.

    morph_deltas: sequence of (N, 3) POSITION displacement arrays, each required
    to be finite and non-zero. target_names defaults to the canonical 16 and is
    written to ``mesh.extras.targetNames`` in order. measure_indices, when
    given, is stored under the separate ``mesh.extras.openclinxrGnmMeasure``
    key (targetNames is left intact) so gates can be re-measured from the
    GLB alone. vertex_colors, when given, is an (N, 3) linear-RGB array in
    [0, 1] written as ``COLOR_0``.
    """
    names = list(CANONICAL_TARGET_NAMES if target_names is None else target_names)
    if len(set(names)) != len(names) or any(not isinstance(n, str) or not n for n in names):
        raise ValueError(f"target_names must be unique non-empty strings: {names!r}")
    if any("tongue" in n.lower() for n in names):
        raise ValueError(f"tongue targets are forbidden in the compact GNM set: {names!r}")

    pos = np.asarray(positions, dtype=np.float64)
    if pos.ndim != 2 or pos.shape[1] != 3 or len(pos) == 0 or not np.all(np.isfinite(pos)):
        raise ValueError(f"positions must be a finite (N, 3) array with N>0, got {pos.shape}")
    nverts = len(pos)

    nrm = np.asarray(normals, dtype=np.float64)
    if nrm.shape != pos.shape or not np.all(np.isfinite(nrm)):
        raise ValueError(f"normals must be finite with shape {pos.shape}, got {nrm.shape}")
    nlen = np.linalg.norm(nrm, axis=1, keepdims=True)
    if float(nlen.min()) <= 0.0:
        raise ValueError("normals contain a zero-length row")
    nrm = nrm / nlen

    idx = np.asarray(indices, dtype=np.int64)
    if idx.ndim != 2 or idx.shape[1] != 3 or len(idx) == 0:
        raise ValueError(f"indices must have shape (M, 3) with M>0, got {idx.shape}")
    if int(idx.min()) < 0 or int(idx.max()) >= nverts:
        raise ValueError(f"indices out of range [0, {nverts}): min={idx.min()} max={idx.max()}")

    deltas = [np.asarray(d, dtype=np.float64) for d in morph_deltas]
    if len(deltas) != len(names):
        raise ValueError(f"expected {len(names)} morph deltas, got {len(deltas)}")
    for nm, d in zip(names, deltas):
        if d.shape != pos.shape or not np.all(np.isfinite(d)):
            raise ValueError(f"morph delta {nm!r} must be finite with shape {pos.shape}, got {d.shape}")
        if float(np.linalg.norm(d, axis=1).max()) <= 0.0:
            raise ValueError(f"morph delta {nm!r} is all-zero; compact targets must be non-zero")

    measure_extras = None
    if measure_indices is not None:
        if not isinstance(measure_indices, dict) or not measure_indices:
            raise ValueError("measure_indices must be a non-empty dict when given")
        measure_extras = {}
        for key, value in measure_indices.items():
            if not isinstance(key, str) or not key:
                raise ValueError(f"measure_indices keys must be non-empty strings: {key!r}")
            if isinstance(value, (int, np.integer)):
                values = [int(value)]
                single = True
            else:
                values = [int(v) for v in value]
                single = False
            if not values or any(v < 0 or v >= nverts for v in values):
                raise ValueError(f"measure_indices {key!r} must be vertex ids in [0, {nverts})")
            measure_extras[key] = values[0] if single else values

    binary = bytearray()
    buffer_views: list[dict] = []
    accessors: list[dict] = []

    def add_accessor(array_f32_or_u32, component_type, acc_type):
        offset = _align4(len(binary))
        if offset > len(binary):
            binary.extend(b"\x00" * (offset - len(binary)))
        raw = array_f32_or_u32.tobytes(order="C")
        view_index = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(raw)})
        binary.extend(raw)
        acc = {
            "bufferView": view_index,
            "componentType": component_type,
            "count": int(array_f32_or_u32.size // (3 if acc_type == "VEC3" else 1)),
            "type": acc_type,
        }
        if acc_type == "VEC3":
            flat = np.asarray(array_f32_or_u32, dtype=np.float64).reshape(-1, 3)
            acc["min"] = [float(v) for v in flat.min(axis=0)]
            acc["max"] = [float(v) for v in flat.max(axis=0)]
        else:
            acc["min"] = [int(array_f32_or_u32.min())]
            acc["max"] = [int(array_f32_or_u32.max())]
        accessors.append(acc)
        return len(accessors) - 1

    pos_acc = add_accessor(pos.astype("<f4"), 5126, "VEC3")
    nrm_acc = add_accessor(nrm.astype("<f4"), 5126, "VEC3")
    idx_acc = add_accessor(idx.astype("<u4").reshape(-1), 5125, "SCALAR")
    target_accs = [add_accessor(d.astype("<f4"), 5126, "VEC3") for d in deltas]
    attributes = {"POSITION": pos_acc, "NORMAL": nrm_acc}
    if vertex_colors is not None:
        colors = np.asarray(vertex_colors, dtype=np.float64)
        if colors.shape != pos.shape or not np.all((colors >= 0.0) & (colors <= 1.0)):
            raise ValueError(f"vertex_colors must be in [0, 1] with shape {pos.shape}, got {colors.shape}")
        attributes["COLOR_0"] = add_accessor(colors.astype("<f4"), 5126, "VEC3")

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "openclinxr export_compact_16_glb.py (GNM V4 HEAD, regional PCA)",
        },
        "scene": 0,
        "scenes": [{"nodes": [0], "name": "gnm_head_compact_16"}],
        "nodes": [{"mesh": 0, "name": "gnm_head"}],
        "meshes": [
            {
                "name": "gnm_head_compact_16",
                "weights": [0.0] * len(names),
                "extras": (
                    {"targetNames": names}
                    if measure_extras is None
                    else {"targetNames": names, "openclinxrGnmMeasure": measure_extras}
                ),
                "primitives": [
                    {
                        "attributes": attributes,
                        "indices": idx_acc,
                        "mode": 4,
                        "targets": [{"POSITION": a} for a in target_accs],
                    }
                ],
            }
        ],
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": _align4(len(binary))}],
    }

    bin_padded = bytes(binary) + b"\x00" * (_align4(len(binary)) - len(binary))
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_padded = json_bytes + b" " * (_align4(len(json_bytes)) - len(json_bytes))
    total = 12 + 8 + len(json_padded) + 8 + len(bin_padded)
    header = struct.pack("<4sII", b"glTF", 2, total)
    json_chunk = struct.pack("<I4s", len(json_padded), b"JSON") + json_padded
    bin_chunk = struct.pack("<I4s", len(bin_padded), b"BIN\x00") + bin_padded
    return header + json_chunk + bin_chunk


def parse_glb(data: bytes):
    """Parse and structurally validate a GLB; returns (gltf_dict, binary_chunk_bytes)."""
    if len(data) < 20 or data[:4] != b"glTF":
        raise ValueError("not a GLB file (bad magic)")
    version, total = struct.unpack_from("<II", data, 4)
    if version != 2:
        raise ValueError(f"GLB version {version} unsupported (expected 2)")
    if total != len(data):
        raise ValueError(f"GLB header length {total} != file length {len(data)}")
    json_len, json_type = struct.unpack_from("<I4s", data, 12)
    if json_type != b"JSON":
        raise ValueError(f"first chunk is not JSON: {json_type!r}")
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    off = 20 + json_len
    if off + 8 > len(data):
        raise ValueError("truncated GLB: missing BIN chunk header")
    bin_len, bin_type = struct.unpack_from("<I4s", data, off)
    if bin_type != b"BIN\x00":
        raise ValueError(f"expected BIN chunk, got {bin_type!r}")
    return gltf, data[off + 8 : off + 8 + bin_len]


def accessor_array(gltf: dict, buf: bytes, index: int) -> np.ndarray:
    """Read an accessor back as a float64/int64 NumPy array ((count, ncomp) or (count,))."""
    acc = gltf["accessors"][index]
    view = gltf["bufferViews"][acc["bufferView"]]
    dtype = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[acc["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    offset = int(view.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    arr = np.frombuffer(buf, dtype=dtype, count=int(acc["count"]) * ncomp, offset=offset)
    if ncomp > 1:
        return arr.reshape(int(acc["count"]), ncomp).astype(np.float64)
    return arr.copy()


# ---------------------------------------------------------------------------
# Real GNM export
# ---------------------------------------------------------------------------

def load_gnm_head_model():
    """Load GNM V4 HEAD via the GNM venv (never called by the unit tests)."""
    from gnm.shape import gnm_numpy

    model = gnm_numpy.GNM.from_remote(
        version=gnm_numpy.GNMMajorVersion.V4,
        variant=gnm_numpy.GNMVariant.HEAD,
    )
    group_masks = {
        str(name): np.asarray(model.vertex_group(str(name)), dtype=np.float32)
        for name in model.vertex_group_names
    }
    return {
        "positions": np.asarray(model.template_vertex_positions, dtype=np.float64),
        "triangles": np.asarray(model.triangles, dtype=np.int64),
        "expression_basis": np.asarray(model.expression_basis),
        "group_masks": group_masks,
        "mirror_indices": np.asarray(model.mirror_indices, dtype=np.int64),
        "expression_names": [str(n) for n in model.expression_names],
    }


# Linear RGB per GNM vertex group, later rows win. Flat review colours: they
# make an open mouth and a closed eye readable, and are not a skin texture.
_REGION_COLORS = (
    ("mouth_sock", (0.10, 0.015, 0.015)),
    ("upper_lip", (0.42, 0.13, 0.11)),
    ("lower_lip", (0.42, 0.13, 0.11)),
    ("gums", (0.40, 0.10, 0.10)),
    ("teeth", (0.80, 0.76, 0.66)),
    ("tongue", (0.36, 0.08, 0.08)),
    ("eyes", (0.80, 0.80, 0.78)),
)
_SKIN_COLOR = (0.48, 0.27, 0.18)
_IRIS_COLOR = (0.10, 0.05, 0.025)
_PUPIL_COLOR = (0.005, 0.005, 0.005)


def anatomical_vertex_colors(positions, group_masks) -> np.ndarray:
    """(N, 3) linear-RGB vertex colours from the GNM vertex groups.

    The outer eye shell covers the iris and pupil, so iris and pupil are
    coloured on every eye layer by radius from the pupil group's centre, with
    the radii read from the iris and pupil groups.
    """
    pos = np.asarray(positions, dtype=np.float64)
    colors = np.tile(np.asarray(_SKIN_COLOR), (len(pos), 1))
    for name, rgb in _REGION_COLORS:
        colors[_mask(group_masks, name)] = rgb
    irises, pupils = _mask(group_masks, "irises"), _mask(group_masks, "pupils")
    for side in ("left_eye", "right_eye"):
        eye = _mask(group_masks, side)
        centre = pos[eye & pupils].mean(axis=0)
        radius = np.linalg.norm(pos[:, :2] - centre[:2], axis=1)
        front = eye & (pos[:, 2] > pos[eye, 2].mean())
        colors[front & (radius <= radius[eye & irises].max())] = _IRIS_COLOR
        colors[front & (radius <= radius[eye & pupils].max())] = _PUPIL_COLOR
    return colors


def measurement_indices(positions, triangles, group_masks) -> dict:
    """Vertex ids for re-measuring the geometric gates from a GLB alone.

    Keys: upper/lower lip midline strips, per-eye lid-margin centres, lower
    teeth, upper teeth, chin, brow regions, eyes and tongue. All derived
    from the GNM groups (no hard-coded ids); centres are scalars, the rest
    are id lists in ascending order.
    """
    pos = np.asarray(positions, dtype=np.float64)
    upper_mid, lower_mid = midline_lip_indices(pos, group_masks)
    centres = lid_margin_centre_indices(pos, triangles, group_masks)

    def ids_of(mask):
        return [int(i) for i in np.nonzero(mask)[0]]

    return {
        "upper_lip_midline": [int(i) for i in upper_mid],
        "lower_lip_midline": [int(i) for i in lower_mid],
        "left_upper_lid_margin_centre": int(centres["left"][0]),
        "left_lower_lid_margin_centre": int(centres["left"][1]),
        "right_upper_lid_margin_centre": int(centres["right"][0]),
        "right_lower_lid_margin_centre": int(centres["right"][1]),
        "lower_teeth_and_gums": ids_of(_mask(group_masks, "lower_teeth_and_gums")),
        "upper_teeth_and_gums": ids_of(_mask(group_masks, "upper_teeth_and_gums")),
        "chin_region": ids_of(_mask(group_masks, "chin_region")),
        "brow_regions": ids_of(_mask_union(group_masks, _BROW_GROUPS)),
        "eyes": ids_of(_mask(group_masks, "eyes")),
        "tongue": ids_of(_mask(group_masks, "tongue")),
    }


def _geometric_gate_measures(positions, triangles, group_masks, deltas_by_name) -> dict:
    return {
        "jaw_drop": _jaw_measures(positions, group_masks, deltas_by_name["jaw_drop"]),
        "eyes_close": _eyes_measures(positions, triangles, group_masks, deltas_by_name["eyes_close"]),
    }


def _check_geometric_gates(measures: dict) -> None:
    """Raise RuntimeError listing every missed geometric gate (metres)."""
    failures: list[str] = []

    def mm(x) -> str:
        return f"{float(x) * 1000:.2f} mm"

    jaw = measures["jaw_drop"]
    if jaw["lip_gap_m"] < _LIP_GAP_MIN_M:
        failures.append(f"jaw_drop lip gap {mm(jaw['lip_gap_m'])} < {mm(_LIP_GAP_MIN_M)}")
    downs = {
        "lower-lip centre": jaw["lower_lip_centre_dy_m"],
        "chin": jaw["chin_dy_m"],
        "lower teeth/gums": jaw["lower_teeth_dy_m"],
    }
    for label, dy in downs.items():
        if dy > -_JAW_MOVE_MIN_DOWN_M:
            failures.append(f"jaw_drop {label} moves down only {mm(-dy)} < {mm(_JAW_MOVE_MIN_DOWN_M)}")
    spread = max(downs.values()) - min(downs.values())
    if spread > _JAW_AGREE_MAX_M:
        failures.append(f"jaw_drop lower moves disagree by {mm(spread)} > {mm(_JAW_AGREE_MAX_M)}")
    if jaw["upper_lip_mean_abs_dy_m"] > _UPPER_LIP_MEAN_ABS_DY_MAX_M:
        failures.append(f"jaw_drop upper-lip mean |dy| {mm(jaw['upper_lip_mean_abs_dy_m'])} > {mm(_UPPER_LIP_MEAN_ABS_DY_MAX_M)}")
    if jaw["upper_teeth_max_m"] > _UPPER_TEETH_MAX_M:
        failures.append(f"jaw_drop upper-teeth max motion {mm(jaw['upper_teeth_max_m'])} > {mm(_UPPER_TEETH_MAX_M)}")
    if jaw["tongue_mean_m"][1] > -_JAW_MOVE_MIN_DOWN_M:
        failures.append(f"jaw_drop tongue does not ride with the jaw (mean dy {mm(jaw['tongue_mean_m'][1])})")
    if jaw["tongue_max_dz_m"] > _TONGUE_JAW_MAX_DZ_M:
        failures.append(f"jaw_drop tongue max dz {mm(jaw['tongue_max_dz_m'])} > {mm(_TONGUE_JAW_MAX_DZ_M)}")
    if jaw["brow_max_m"] > _BROW_MAX_M:
        failures.append(f"jaw_drop brow max {mm(jaw['brow_max_m'])} > {mm(_BROW_MAX_M)}")
    if jaw["eyes_max_m"] > 0.0:
        failures.append(f"jaw_drop eyeballs move {mm(jaw['eyes_max_m'])} != 0")

    eyes = measures["eyes_close"]
    for side, aperture in eyes["lid_apertures_m"].items():
        if not (_LID_APERTURE_MIN_M <= aperture <= _LID_APERTURE_MAX_M):
            failures.append(
                f"eyes_close {side} lid aperture {mm(aperture)} outside "
                f"[{mm(_LID_APERTURE_MIN_M)}, {mm(_LID_APERTURE_MAX_M)}]"
            )
    if eyes["brow_max_m"] > _BROW_MAX_M:
        failures.append(f"eyes_close brow max {mm(eyes['brow_max_m'])} > {mm(_BROW_MAX_M)}")
    if eyes["eyes_max_m"] > 0.0:
        failures.append(f"eyes_close eyeballs move {mm(eyes['eyes_max_m'])} != 0")
    if eyes["lid_penetration_max_m"] > 0.0:
        failures.append(f"eyes_close lid penetration {mm(eyes['lid_penetration_max_m'])} > 0 mm")
    if eyes["tongue_max_magnitude_m"] > 0.0:
        failures.append(f"eyes_close tongue moves {mm(eyes['tongue_max_magnitude_m'])} != 0")
    if failures:
        raise RuntimeError("geometric gates failed: " + "; ".join(failures))


def export_compact_16(output_path: str = DEFAULT_OUTPUT) -> dict:
    """Run the full GNM -> compact-16 GLB export; returns a summary dict."""
    model = load_gnm_head_model()
    verts = model["positions"]
    if len(verts) != EXPECTED_VERTEX_COUNT:
        raise RuntimeError(
            f"expected the {EXPECTED_VERTEX_COUNT}-vertex GNM V4 HEAD mesh, got {len(verts)}"
        )
    deltas, diagnostics = compute_compact_16_deltas(
        verts,
        model["triangles"],
        model["expression_basis"],
        model["group_masks"],
        model["mirror_indices"],
    )
    deltas_by_name = dict(zip(CANONICAL_TARGET_NAMES, deltas))
    gate_measures = _geometric_gate_measures(
        verts, model["triangles"], model["group_masks"], deltas_by_name
    )
    _check_geometric_gates(gate_measures)  # raise before writing anything
    measure_idx = measurement_indices(verts, model["triangles"], model["group_masks"])
    normals = compute_vertex_normals(verts, model["triangles"])
    glb = build_glb(
        verts, normals, model["triangles"], deltas, CANONICAL_TARGET_NAMES,
        measure_indices=measure_idx,
        vertex_colors=anatomical_vertex_colors(verts, model["group_masks"]),
    )
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(glb)
    return {
        "output": str(out),
        "bytes": len(glb),
        "vertex_count": int(len(verts)),
        "triangle_count": int(len(model["triangles"])),
        "target_names": list(CANONICAL_TARGET_NAMES),
        "geometric_measures": gate_measures,
        "measure_index_counts": {
            k: (1 if isinstance(v, int) else len(v)) for k, v in measure_idx.items()
        },
        "targets": diagnostics,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help="output .glb path")
    args = parser.parse_args(argv)
    summary = export_compact_16(args.output)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
