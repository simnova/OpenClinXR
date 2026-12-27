"""Hand clearance: measure depth against body surfaces, lift hands out.

Surfaces come from the resting pose itself, so the check is per person:
thigh/shin capsules and pelvis ellipsoid from pose-settle segments, the pad
plane when lying (derived from the lowest body segment, or an explicit
support.pad_top_y), and chest/spine ellipsoids always. Trunk surfaces are
not static: each ellipsoid/capsule carries a driver bone (the nearest
spine/root bone to its rest centre, or the capsule's proximal joint) and is
re-posed by that bone's world delta every frame, so hands are measured
against the moving chest even when spine bones are allowed to move (PHY5
skipped chest/spine then, and a hand moved into the chest was left there).
Hand sample points are the wrist, finger roots, middles and fingertips of
every finger (PHY5 sampled roots only). When lying, thigh capsules are
expanded by blanket_offset: there is no blanket mesh in our GLBs, the
operator demo's hand sank into a blanket over the legs, and 20 mm is the
blanket proxy.

Correction per frame: move the worst hand point along the surface normal by
adjusting only that side's allowed arm bones (numeric Jacobian, damped
least squares). If that does not clear within a few iterations, scale that
side's arm deltas toward the resting pose (largest scale that clears); the
resting pose itself clears by construction of the check tolerance.
"""

from __future__ import annotations

import time

import numpy as np

from rig import RestingPose, Skeleton, fk_with_deltas, person_frame

WRIST_LIMIT_DEG = 95.0
CORRECTION_BUDGET_S = 1.5

HAND_POINTS = {
    side: [f"wrist.{side}"] + [f"finger{fi}-{jj}.{side}" for fi in range(1, 6) for jj in (1, 2, 3)]
    for side in ("L", "R")
}
ARM_BONES = {
    "L": ["clavicle.L", "shoulder01.L", "upperarm01.L", "lowerarm01.L", "lowerarm02.L", "wrist.L"],
    "R": ["clavicle.R", "shoulder01.R", "upperarm01.R", "lowerarm01.R", "lowerarm02.R", "wrist.R"],
}
LEG_CAPSULES = [  # (segment name, proximal joint, distal joint, fallback radius)
    ("thighL", "upperleg01.L", "lowerleg01.L", 0.085),
    ("thighR", "upperleg01.R", "lowerleg01.R", 0.085),
    ("shinL", "lowerleg01.L", "foot.L", 0.060),
    ("shinR", "lowerleg01.R", "foot.R", 0.060),
]


def _capsule_depth(p, a, b, radius):
    ab = b - a
    t = float(np.clip(((p - a) @ ab) / max(float(ab @ ab), 1e-12), 0, 1))
    closest = a + t * ab
    d = p - closest
    dist = float(np.linalg.norm(d))
    normal = d / dist if dist > 1e-9 else np.array([0.0, 1.0, 0.0])
    return radius - dist, normal  # >0 means inside


def _ellipsoid_depth(p, seg):
    axes = np.asarray(seg["axes"], float)  # rows are the ellipsoid axes
    half = np.asarray(seg["size"], float) / 2.0
    v = axes @ (p - np.asarray(seg["center"], float))
    q = float(np.sum((v / np.maximum(half, 1e-6)) ** 2))
    if q >= 1.0:
        # Outside: approximate distance to the surface along the gradient.
        grad_local = v / np.maximum(half**2, 1e-9)
        normal = axes.T @ grad_local
        n = float(np.linalg.norm(normal)) or 1.0
        return -float(np.linalg.norm(p - seg["center"])) * (np.sqrt(q) - 1) / np.sqrt(q), normal / n
    grad_local = v / np.maximum(half**2, 1e-9)
    normal = axes.T @ grad_local
    n = float(np.linalg.norm(normal)) or 1.0
    depth = (1.0 - np.sqrt(q)) * float(np.min(half))
    return depth, normal / n


def build_surfaces(skel, pose: RestingPose, rest_world, posture: str, allowed: set[str]):
    surfaces: list[dict] = []
    blanket = 0.02 if posture == "lying" else 0.0
    seg_caps = [s for s in pose.segments if s.get("kind") == "capsule"]
    used: set[int] = set()
    rest_pos = {n["name"]: rest_world[i][:3, 3] for i, n in enumerate(skel.nodes)}
    for seg_name, prox, dist, radius in LEG_CAPSULES:
        added = False
        for si, seg in enumerate(seg_caps):
            if seg.get("name") == seg_name and si not in used:
                used.add(si)
                surfaces.append(
                    {
                        "name": seg_name,
                        "kind": "capsule",
                        "driver": prox,
                        "a": np.asarray(seg["p0"], float),
                        "b": np.asarray(seg["p1"], float),
                        "radius": float(seg["radius"]) + blanket,
                    }
                )
                added = True
        if not added and prox in rest_pos and dist in rest_pos:
            surfaces.append(
                {
                    "name": seg_name,
                    "kind": "capsule",
                    "driver": prox,
                    "a": rest_pos[prox],
                    "b": rest_pos[dist],
                    "radius": radius + blanket,
                }
            )
    # Trunk ellipsoids are always checked (PHY7): each gets the nearest
    # spine/root/pelvis bone as its driver so it moves with the trunk.
    driver_candidates = [
        n
        for n in (
            "root",
            "spine01",
            "spine02",
            "spine03",
            "spine04",
            "spine05",
            "neck01",
            "neck02",
            "pelvis.L",
            "pelvis.R",
        )
        if n in rest_pos
    ]
    for seg in pose.segments:
        if seg.get("kind") != "ellipsoid":
            continue
        name = str(seg.get("name", ""))
        if not name.startswith(("pelvis", "spine", "chest")):
            continue
        center = np.asarray(seg["center"], float)
        driver = min(
            driver_candidates,
            key=lambda n: float(np.linalg.norm(rest_pos[n] - center)),
            default=None,
        )
        surfaces.append({"name": name, "kind": "ellipsoid", "seg": seg, "driver": driver})
    pad_y = pose.support.get("pad_top_y")
    pad_source = "support.pad_top_y"
    if pad_y is None and posture == "lying":
        bottoms = []
        for seg in pose.segments:
            if seg.get("kind") == "capsule" and seg.get("name", "").startswith(("thigh", "shin", "foot", "pelvis")):
                bottoms.append(min(float(seg["p0"][1]), float(seg["p1"][1])) - float(seg["radius"]))
            elif seg.get("kind") == "ellipsoid" and str(seg.get("name", "")).startswith("pelvis"):
                c = np.asarray(seg["center"], float)
                axes = np.asarray(seg["axes"], float)
                half = np.asarray(seg["size"], float) / 2.0
                half_y = float(np.max(np.abs(axes[:, 1]) * half))
                bottoms.append(float(c[1]) - half_y)
        if bottoms:
            pad_y = min(bottoms)
            pad_source = "derived: lowest pelvis/thigh/shin/foot segment bottom"
    if posture == "lying" and pad_y is not None:
        surfaces.append({"name": "pad", "kind": "plane", "y": float(pad_y), "source": pad_source})
    # Hand-vs-other-hand / other-arm clearance (PHY8): each side's hand
    # points are also measured against the OTHER side's upper arm, forearm
    # and hand segment, re-posed every frame from the full FK in
    # _moved_surfaces (a_bone/b_bone). "side" restricts the surface to
    # that side's hand points only -- a hand is never measured against
    # its own arm/hand segments.
    for side, other in (("L", "R"), ("R", "L")):

        def _other_seg(a_name, b_name, radius, name):
            if a_name in rest_pos and b_name in rest_pos:
                surfaces.append(
                    {
                        "name": name,
                        "kind": "capsule",
                        "side": side,
                        "a_bone": a_name,
                        "b_bone": b_name,
                        "a": rest_pos[a_name].copy(),
                        "b": rest_pos[b_name].copy(),
                        "radius": radius,
                    }
                )

        _other_seg(f"upperarm01.{other}", f"lowerarm01.{other}", 0.055, f"other-upperarm.{other}")
        _other_seg(f"lowerarm01.{other}", f"wrist.{other}", 0.045, f"other-forearm.{other}")
        hand_end = next(
            (
                n
                for n in (f"finger3-3.{other}", f"finger3-2.{other}", f"finger3-1.{other}", f"finger2-3.{other}")
                if n in rest_pos
            ),
            None,
        )
        if hand_end:
            _other_seg(f"wrist.{other}", hand_end, 0.025, f"other-hand.{other}")
    return surfaces


def surface_info(surfaces: list[dict]) -> list[dict]:
    out = []
    for s in surfaces:
        if s["kind"] == "capsule":
            out.append({"name": s["name"], "kind": "capsule", "radius_m": round(s["radius"], 4)})
        elif s["kind"] == "plane":
            out.append({"name": s["name"], "kind": "plane", "y_m": round(s["y"], 4), "source": s.get("source", "")})
        else:
            out.append({"name": s["name"], "kind": "ellipsoid"})
    return out


def worst_depth(point: np.ndarray, surfaces: list[dict]) -> tuple[float, np.ndarray, str]:
    """(depth_m, outward_normal, surface_name); depth > 0 means penetrating."""
    best = (-1e9, np.array([0.0, 1.0, 0.0]), "")
    for s in surfaces:
        if s["kind"] == "capsule":
            depth, normal = _capsule_depth(point, s["a"], s["b"], s["radius"])
        elif s["kind"] == "plane":
            depth, normal = s["y"] - float(point[1]), np.array([0.0, 1.0, 0.0])
        else:
            depth, normal = _ellipsoid_depth(point, s["seg"])
        if depth > best[0]:
            best = (depth, normal, s["name"])
    return best


def _depth_matrix(points: np.ndarray, surfaces: list[dict]) -> np.ndarray:
    """[n_points, n_surfaces] depths (positive = penetrating), vectorised.

    Formulas match _capsule_depth/_ellipsoid_depth/plane exactly."""
    blocks = []
    caps = [s for s in surfaces if s["kind"] == "capsule"]
    if caps:
        a = np.stack([np.asarray(s["a"], float) for s in caps])
        b = np.stack([np.asarray(s["b"], float) for s in caps])
        r = np.array([s["radius"] for s in caps])
        ab = b - a
        denom = np.maximum(np.sum(ab * ab, axis=1), 1e-12)
        rel = points[:, None, :] - a[None, :, :]
        t = np.clip(np.einsum("nci,ci->nc", rel, ab) / denom[None, :], 0.0, 1.0)
        closest = a[None, :, :] + t[:, :, None] * ab[None, :, :]
        dist = np.linalg.norm(points[:, None, :] - closest, axis=2)
        blocks.append(r[None, :] - dist)
    ells = [s for s in surfaces if s["kind"] == "ellipsoid"]
    if ells:
        centers = np.stack([np.asarray(s["seg"]["center"], float) for s in ells])
        axes = np.stack([np.asarray(s["seg"]["axes"], float) for s in ells])
        half = np.stack([np.asarray(s["seg"]["size"], float) / 2.0 for s in ells])
        rel = points[:, None, :] - centers[None, :, :]
        v = np.einsum("eij,nej->nei", axes, rel)
        q = np.sum((v / np.maximum(half, 1e-6)[None, :, :]) ** 2, axis=2)
        sqrtq = np.sqrt(q)
        dist_c = np.linalg.norm(rel, axis=2)
        min_half = np.min(half, axis=1)[None, :]
        outside = -dist_c * (sqrtq - 1.0) / np.maximum(sqrtq, 1e-12)
        inside = (1.0 - sqrtq) * min_half
        blocks.append(np.where(q >= 1.0, outside, inside))
    planes = [s for s in surfaces if s["kind"] == "plane"]
    if planes:
        ys = np.array([s["y"] for s in planes])
        blocks.append(ys[None, :] - points[:, 1:2])
    return np.concatenate(blocks, axis=1) if blocks else np.zeros((len(points), 0))


def _surface_order(surfaces: list[dict]) -> list[dict]:
    """Order _depth_matrix columns correspond to (capsules, ellipsoids, planes)."""
    return (
        [s for s in surfaces if s["kind"] == "capsule"]
        + [s for s in surfaces if s["kind"] == "ellipsoid"]
        + [s for s in surfaces if s["kind"] == "plane"]
    )


def hand_depths(
    positions: dict[str, np.ndarray], surfaces: list[dict]
) -> dict[str, tuple[float, np.ndarray, str, str]]:
    """Per side: (worst depth, normal, surface, point_name) over that hand's points."""
    ordered = _surface_order(surfaces)
    out = {}
    # One combined depth matrix for both hands (was one per side).
    all_names: list[tuple[str, str]] = []
    for side, names in HAND_POINTS.items():
        for n in names:
            if n in positions:
                all_names.append((side, n))
    if not all_names or not ordered:
        for side in HAND_POINTS:
            out[side] = (-1e9, np.array([0.0, 1.0, 0.0]), "", "")
        return out
    pts = np.stack([np.asarray(positions[n], float) for _s, n in all_names])
    mat = _depth_matrix(pts, surfaces)
    for side in HAND_POINTS:
        rows = [i for i, (sd, _n) in enumerate(all_names) if sd == side]
        if not rows:
            out[side] = (-1e9, np.array([0.0, 1.0, 0.0]), "", "")
            continue
        cols = [ci for ci, s in enumerate(ordered) if s.get("side") in (None, side)]
        if not cols:
            out[side] = (-1e9, np.array([0.0, 1.0, 0.0]), "", "")
            continue
        sub = mat[np.ix_(rows, cols)]
        flat = int(np.argmax(sub))
        ri, si = divmod(flat, sub.shape[1])
        pi = rows[ri]
        surf = ordered[cols[si]]
        _d, normal, _s = worst_depth(pts[pi], [surf])
        out[side] = (float(sub[ri, si]), normal, surf["name"], all_names[pi][1])
    return out


def _tracked(skel: Skeleton, surfaces=None) -> set[str]:
    names: set[str] = set()
    for side_names in HAND_POINTS.values():
        names.update(side_names)
    for s in surfaces or []:
        if s.get("driver"):
            names.add(s["driver"])
        for key in ("a_bone", "b_bone"):
            if s.get(key):
                names.add(s[key])
    return names


def _fk_points(skel, pose, rest_world, deltas, surfaces=None):
    got = fk_with_deltas(skel, pose, rest_world, deltas, _tracked(skel, surfaces))
    return {name: pos for name, (_rot, pos) in got.items()}


def _moved_surfaces(surfaces, got, rest_world, skel, deltas=None):
    """Surfaces re-posed from this frame's full posed skeleton.

    Surfaces are ALWAYS taken from `got` (FK of the full posed skeleton
    this frame): a surface whose driver bone has no track delta this
    frame but whose parent moved is still re-posed by the driver's
    posed world matrix (PHY8 review fix -- previously such a surface
    stayed at its resting pose). Segment surfaces (a_bone/b_bone, the
    other-arm/hand capsules) take their endpoints directly from `got`.
    Only a surface whose driver/endpoints are not in `got` at all falls
    back to its resting placement."""
    out = []
    for s in surfaces:
        if s.get("a_bone") and s.get("b_bone") and s["a_bone"] in got and s["b_bone"] in got:
            s2 = dict(s)
            s2["a"] = np.array(got[s["a_bone"]][1], float)
            s2["b"] = np.array(got[s["b_bone"]][1], float)
            out.append(s2)
            continue
        driver = s.get("driver")
        if not driver or driver not in got or driver not in skel.name2idx:
            out.append(s)
            continue
        idx = skel.name2idx[driver]
        r_rest = rest_world[idx][:3, :3]
        p_rest = rest_world[idx][:3, 3]
        r_cur, p_cur = got[driver]
        rd = r_cur @ r_rest.T
        s2 = dict(s)
        if s["kind"] == "capsule":
            s2["a"] = p_cur + rd @ (np.asarray(s["a"], float) - p_rest)
            s2["b"] = p_cur + rd @ (np.asarray(s["b"], float) - p_rest)
        elif s["kind"] == "ellipsoid":
            seg = dict(s["seg"])
            seg["center"] = p_cur + rd @ (np.asarray(seg["center"], float) - p_rest)
            seg["axes"] = (rd @ np.asarray(seg["axes"], float).T).T
            s2["seg"] = seg
        out.append(s2)
    return out


def _depths_now(skel, pose, rest_world, deltas, surfaces):
    """(per-side hand depths, positions) with driver-moved surfaces."""
    got = fk_with_deltas(skel, pose, rest_world, deltas, _tracked(skel, surfaces))
    pos = {name: p for name, (_r, p) in got.items()}
    dyn = _moved_surfaces(surfaces, got, rest_world, skel, deltas)
    return hand_depths(pos, dyn), pos


SPINE_BONES = ["spine05", "spine04", "spine03", "spine02", "spine01"]


def _adjustable_bones(deltas, side, allowed) -> list[str]:
    """Arm bones of this side; if the arm itself may not move (e.g. a trunk
    lean carries the hand), fall back to the allowed spine bones that carry it."""
    arm = [b for b in ARM_BONES[side] if b in allowed and b in deltas]
    if arm:
        return arm
    return [b for b in SPINE_BONES if b in allowed and b in deltas]


def _lift_side(skel, pose, rest_world, deltas, side, surfaces, allowed, max_iter=6) -> bool:
    """Jacobian lift of one side's worst hand point along its surface normal."""
    adjustable = _adjustable_bones(deltas, side, allowed)
    if not adjustable:
        return False
    for _ in range(max_iter):
        depths_now, positions = _depths_now(skel, pose, rest_world, deltas, surfaces)
        depth, normal, _surf, point_name = depths_now[side]
        if depth <= 0.0005:
            return True
        if point_name not in positions:
            return False
        base = positions[point_name]
        cols = []
        for bone in adjustable:
            for axis in range(3):
                trial = {k: v.copy() for k, v in deltas.items()}
                trial[bone] = trial[bone].copy()
                trial[bone][axis] += 1e-4
                p2 = _fk_points(skel, pose, rest_world, trial, surfaces)
                if point_name in p2:
                    cols.append((p2[point_name] - base) / 1e-4)
                else:
                    cols.append(np.zeros(3))
        jac = np.stack(cols, axis=1)  # 3 x (3*n_bones)
        want = normal * (depth + 0.003)
        lam = 1e-4
        step = jac.T @ np.linalg.solve(jac @ jac.T + lam * np.eye(3), want)
        max_step = 0.06
        for j, bone in enumerate(adjustable):
            inc = step[3 * j : 3 * j + 3]
            n = float(np.linalg.norm(inc))
            if n > max_step:
                inc = inc * (max_step / n)
            deltas[bone] = deltas[bone] + inc
            # The clearance lift must respect the 95-degree wrist limit
            # (PHY8 review fix): cap the wrist delta magnitude.
            if bone.startswith("wrist."):
                wn = float(np.linalg.norm(deltas[bone]))
                wrist_lim = np.radians(WRIST_LIMIT_DEG)
                if wn > wrist_lim:
                    deltas[bone] = deltas[bone] * (wrist_lim / wn)
    return _depths_now(skel, pose, rest_world, deltas, surfaces)[0][side][0] <= 0.0005


def _scale_side(skel, pose, rest_world, deltas, side, surfaces, allowed=None) -> None:
    """Largest scale <=1 on this side's adjustable deltas that clears (bisection)."""
    bones = _adjustable_bones(deltas, side, allowed or set(deltas))
    if not bones:
        return
    original = {b: deltas[b].copy() for b in bones}

    def depth_at(scale: float) -> float:
        trial = dict(deltas)
        for b in bones:
            trial[b] = original[b] * scale
        return _depths_now(skel, pose, rest_world, trial, surfaces)[0][side][0]

    if depth_at(0.0) > 0.0005:
        return  # resting pose already fails this surface definition; leave frame alone
    lo, hi = 0.0, 1.0
    for _ in range(10):
        mid = 0.5 * (lo + hi)
        if depth_at(mid) <= 0.0005:
            lo = mid
        else:
            hi = mid
    for b in bones:
        deltas[b] = original[b] * lo


def _required_scale(
    skel, pose, rest_world, deltas, side, surfaces, bones_side, clear_depth: float = 0.0005
) -> float | None:
    """First ladder scale on bones_side whose hand depth clears, else None.

    The exact largest clearing scale is not needed (the slope-limited
    envelope smooths the sequence anyway), so we try a coarse ladder and
    take the first clearing rung -- typically one or two evaluations for
    the few-mm penetrations of calculated movements. `clear_depth` is the
    caller's clearance bar (baseline-relative in correct_tracks: the rest
    pose's own depth when it already penetrates)."""
    if not bones_side:
        return 1.0
    original = {b: deltas[b].copy() for b in bones_side}

    def depth_at(scale: float) -> float:
        trial = dict(deltas)
        for b in bones_side:
            trial[b] = original[b] * scale
        return _depths_now(skel, pose, rest_world, trial, surfaces)[0][side][0]

    for scale in (0.85, 0.7, 0.55, 0.4, 0.25, 0.1, 0.0):
        if depth_at(scale) <= clear_depth:
            return scale
    return None  # no rung clears on these bones; a wider stage must handle it


# --- Smoothness (PHY8): per-frame steps <=10 deg, step change <=3 deg -----
# Internal targets use margins (9.5 deg / 2.5 deg) so rounding to the
# 4-decimal track output cannot cross the bars. "Step change" between
# neighbouring frames is measured both as the vector difference of
# successive step rotvecs and (reported by callers) the scalar step
# difference; the vector form is stricter and is what we enforce.

STEP_LIMIT_DEG = 9.5
STEP_CHANGE_LIMIT_DEG = 2.5


def _step_rotvecs(arr: np.ndarray) -> np.ndarray:
    """Step rotvecs v_f = log(R_f @ R_{f-1}^T) for rotvec rows arr [F,3]."""
    from rig import mats_to_rotvecs_batch, rotvecs_to_mats_batch

    if len(arr) < 2:
        return np.zeros((0, 3))
    mats = rotvecs_to_mats_batch(np.asarray(arr, float))
    rel = mats[1:] @ np.transpose(mats[:-1], (0, 2, 1))
    return mats_to_rotvecs_batch(rel)


def _track_step_stats(flat: dict, bones) -> tuple[float, float]:
    """(max step deg, max step-change deg) over all bones, vector form.

    Step-change includes the virtual zero steps before frame 0 and
    after the last frame (both are exact rest): the first step out of
    rest and the step into the final rest frame therefore also meet
    the step-change bar, not just the 10 deg step bar (PHY8)."""
    worst_step = 0.0
    worst_change = 0.0
    for b in bones:
        arr = np.asarray(flat[b], float)
        if len(arr) < 2:
            continue
        steps = _step_rotvecs(arr)
        degs = np.degrees(np.linalg.norm(steps, axis=1))
        if len(degs):
            worst_step = max(worst_step, float(np.max(degs)))
            worst_change = max(worst_change, float(degs[0]), float(degs[-1]))
        if len(steps) > 1:
            chg = np.degrees(np.linalg.norm(steps[1:] - steps[:-1], axis=1))
            worst_change = max(worst_change, float(np.max(chg)))
    return worst_step, worst_change


def _steps_ok(flat, bones) -> bool:
    ms, mc = _track_step_stats(flat, bones)
    return ms <= STEP_LIMIT_DEG and mc <= STEP_CHANGE_LIMIT_DEG


def _project_step(v: np.ndarray, ref_step: np.ndarray, max_mag_rad: float) -> np.ndarray:
    """Clamp a step rotvec to max magnitude and to within
    STEP_CHANGE_LIMIT of the reference (previous) step rotvec."""
    lim = np.radians(STEP_CHANGE_LIMIT_DEG)
    v = np.array(v, float)
    n = float(np.linalg.norm(v))
    if n > max_mag_rad and n > 1e-12:
        v = v * (max_mag_rad / n)
    diff = v - ref_step
    dn = float(np.linalg.norm(diff))
    if dn > lim and dn > 1e-12:
        v = ref_step + diff * (lim / dn)
    n = float(np.linalg.norm(v))
    if n > max_mag_rad and n > 1e-12:
        v = v * (max_mag_rad / n)
    return v


def _clamp_trajectory(flat: dict, bones) -> dict:
    """Spread step/step-change violations over a window of frames by
    iterated quaternion blur (PHY8), endpoints (frame 0 / last, exact
    rest) fixed. Only called when the stats above are violated.
    (An alternating forward/backward greedy clamp was tried first and
    oscillated on blend-boundary sequences -- measured: it amplified
    a 9.5deg/10deg sequence to 47deg steps. Blur is contractive and
    converges to a feasible sequence near the input.)"""
    out = {b: np.array(flat[b], float) for b in bones}
    for b in bones:
        arr = out[b]
        if len(arr) < 3:
            continue
        ms, mc = _track_step_stats({b: arr}, [b])
        if ms <= STEP_LIMIT_DEG and mc <= STEP_CHANGE_LIMIT_DEG:
            continue
        arr[0] = 0.0
        arr[-1] = 0.0
        # Quaternions (xyzw), sign-aligned along the sequence.
        ang = np.linalg.norm(arr, axis=1)
        scale = np.where(ang > 1e-12, np.sin(ang / 2) / np.maximum(ang, 1e-12), 0.0)
        quats = np.column_stack([arr * scale[:, None], np.cos(ang / 2)])
        # Windowed binomial [1,4,6,4,1] blur (PHY8): only frames within
        # +-8 of a violating step/change are blurred (window edges are
        # anchors). Global blur was tried first: it diffuses over the
        # whole clip for hundreds of iterations while a local cusp
        # slowly rounds out, erasing legitimate oscillation (measured:
        # f41 lying wave swings 6 -> 1). Windowed blur converges on
        # the violation and leaves the rest of the clip untouched.
        n_q = len(quats)
        radius = 8
        prev_bad = None
        stall = 0
        for _it in range(600):
            # --- locate violations from current quats -> rotvecs ---
            qq = quats.copy()
            neg = qq[:, 3] < 0
            qq[neg] *= -1
            sin_half = np.linalg.norm(qq[:, :3], axis=1)
            ang2 = 2.0 * np.arctan2(sin_half, np.clip(qq[:, 3], -1, 1))
            sc = np.where(sin_half > 1e-9, ang2 / np.maximum(sin_half, 1e-12), 0.0)
            arr = qq[:, :3] * sc[:, None]
            arr[0] = 0.0
            arr[-1] = 0.0
            steps = _step_rotvecs(arr)
            if not len(steps):
                break
            step_deg = np.degrees(np.linalg.norm(steps, axis=1))
            bad_frames: set[int] = set()
            for i, sd in enumerate(step_deg):
                if sd > STEP_LIMIT_DEG:
                    bad_frames.update((i, i + 1))
            if float(step_deg[0]) > STEP_CHANGE_LIMIT_DEG:
                bad_frames.update((0, 1))
            if float(step_deg[-1]) > STEP_CHANGE_LIMIT_DEG:
                bad_frames.update((n_q - 2, n_q - 1))
            if len(steps) > 1:
                chg = np.degrees(np.linalg.norm(steps[1:] - steps[:-1], axis=1))
                for i, cd in enumerate(chg):
                    if cd > STEP_CHANGE_LIMIT_DEG:
                        bad_frames.update((i, i + 1, i + 2))
            if not bad_frames:
                break
            # If the same violations persist (harmonic fixed point of
            # this window -- e.g. a virtual last-step violation whose
            # ramp needs a longer run), double the window radius.
            bad_key = frozenset(bad_frames)
            if bad_key == prev_bad:
                stall += 1
                if stall >= 25:
                    radius = min(radius * 2, n_q)
                    stall = 0
            else:
                stall = 0
                prev_bad = bad_key
            window: set[int] = set()
            for f0 in bad_frames:
                for g in range(max(0, f0 - radius), min(n_q, f0 + radius + 1)):
                    window.add(g)
            # --- one blur iteration inside the window only ---
            qa = quats.copy()
            for f in sorted(window):
                if f == 0 or f == n_q - 1:
                    continue
                acc = 6.0 * quats[f]
                for off, wgt in ((-2, 1.0), (-1, 4.0), (1, 4.0), (2, 1.0)):
                    nb = quats[min(n_q - 1, max(0, f + off))]
                    acc = acc + wgt * (nb if float(nb @ quats[f]) >= 0 else -nb)
                nrm = float(np.linalg.norm(acc))
                if nrm > 1e-12:
                    qa[f] = acc / nrm
            quats = qa
        # Final rotvecs from quats.
        qq = quats.copy()
        neg = qq[:, 3] < 0
        qq[neg] *= -1
        sin_half = np.linalg.norm(qq[:, :3], axis=1)
        ang2 = 2.0 * np.arctan2(sin_half, np.clip(qq[:, 3], -1, 1))
        sc = np.where(sin_half > 1e-9, ang2 / np.maximum(sin_half, 1e-12), 0.0)
        arr = qq[:, :3] * sc[:, None]
        arr[0] = 0.0
        arr[-1] = 0.0
        out[b] = arr
    return out


def _initial_depths_batched(skel, pose, rest_world, flat, bones, frames, surfaces):
    """Per-frame hand depths for every frame, batched over frames.

    Same values as [_depths_now(...) for each frame] (full posed
    skeleton per frame, driver-moved surfaces, side-restricted other
    arm/hand surfaces) computed with [F,3,3] rotation batches instead
    of F separate FK/depth calls -- this is what makes a no-repair
    clip (fast path below) cheap enough for the 50 ms calculated
    budget. Returns None on non-unit-scale rigs (caller falls back
    to the per-frame loop)."""
    if not getattr(skel, "_all_unit_scale", False) or frames == 0:
        return None
    from rig import rotvecs_to_mats_batch

    tracked = _tracked(skel, surfaces)
    wanted = set(tracked) | {b for b in bones if b in skel.name2idx}
    stack = [skel.name2idx[n] for n in wanted if n in skel.name2idx]
    while stack:
        parent = skel.nodes[stack.pop()]["parent"]
        if parent >= 0 and skel.nodes[parent]["name"] not in wanted:
            wanted.add(skel.nodes[parent]["name"])
            stack.append(parent)
    order = sorted((skel.name2idx[n] for n in wanted if n in skel.name2idx), key=lambda i: skel.depth[i])
    rest_local = pose.local_mats(skel)
    root_idx = skel.name2idx.get(pose.root_name)
    delta_mats = {}
    for b in bones:
        if b in flat and b in skel.name2idx:
            delta_mats[b] = rotvecs_to_mats_batch(np.asarray(flat[b], float).reshape(frames, 3))
    cur_r: dict[int, np.ndarray] = {}
    cur_p: dict[int, np.ndarray] = {}
    out_r: dict[str, np.ndarray] = {}
    out_p: dict[str, np.ndarray] = {}
    for i in order:
        name = skel.nodes[i]["name"]
        parent = skel.nodes[i]["parent"]
        if parent in cur_r:
            rp, pp = cur_r[parent], cur_p[parent]
        elif parent >= 0:
            rp = np.tile(rest_world[parent][:3, :3], (frames, 1, 1))
            pp = np.tile(rest_world[parent][:3, 3], (frames, 1))
        else:
            rp = np.tile(np.eye(3), (frames, 1, 1))
            pp = np.zeros((frames, 3))
        if name in delta_mats:
            local_r = rest_local[i] @ delta_mats[name]
        else:
            local_r = np.tile(rest_local[i], (frames, 1, 1))
        rw = rp @ local_r
        if i == root_idx and pose.root_pos is not None:
            t = np.asarray(pose.root_pos, float)
        else:
            t = np.asarray(skel.nodes[i]["t"], float)
        pw = pp + np.einsum("fij,j->fi", rp, t) if np.any(t) else pp
        cur_r[i] = rw
        cur_p[i] = pw
        if name in tracked:
            out_r[name] = rw
            out_p[name] = pw
    ordered = _surface_order(surfaces)
    all_names = [(side, n) for side, names in HAND_POINTS.items() for n in names if n in out_p]
    if not all_names or not ordered:
        empty = {side: (-1e9, np.array([0.0, 1.0, 0.0]), "", "") for side in HAND_POINTS}
        return [dict(empty) for _ in range(frames)]
    pts = np.stack([out_p[n] for _s, n in all_names], axis=1)  # [F,N,3]

    def _driver_rd(s):
        drv = s.get("driver")
        if not drv or drv not in out_r:
            return None, None, None
        di = skel.name2idx[drv]
        r_rest = rest_world[di][:3, :3]
        p_rest = rest_world[di][:3, 3]
        rd = out_r[drv] @ r_rest.T
        return rd, out_p[drv], p_rest

    cols = []
    for s in ordered:
        if s["kind"] == "capsule":
            if s.get("a_bone") and s.get("b_bone") and s["a_bone"] in out_p and s["b_bone"] in out_p:
                a_f, b_f = out_p[s["a_bone"]], out_p[s["b_bone"]]
            else:
                rd, p_cur, p_rest = _driver_rd(s)
                if rd is None:
                    a_f = np.tile(np.asarray(s["a"], float), (frames, 1))
                    b_f = np.tile(np.asarray(s["b"], float), (frames, 1))
                else:
                    a_f = p_cur + np.einsum("fij,j->fi", rd, np.asarray(s["a"], float) - p_rest)
                    b_f = p_cur + np.einsum("fij,j->fi", rd, np.asarray(s["b"], float) - p_rest)
            ab = b_f - a_f
            denom = np.maximum(np.sum(ab * ab, axis=1), 1e-12)
            rel = pts - a_f[:, None, :]
            tt = np.clip(np.einsum("fni,fi->fn", rel, ab) / denom[:, None], 0.0, 1.0)
            closest = a_f[:, None, :] + tt[:, :, None] * ab[:, None, :]
            dist = np.linalg.norm(pts - closest, axis=2)
            cols.append(float(s["radius"]) - dist)
        elif s["kind"] == "plane":
            cols.append(float(s["y"]) - pts[:, :, 1])
        else:  # ellipsoid
            seg = s["seg"]
            half = np.maximum(np.asarray(seg["size"], float) / 2.0, 1e-6)
            rd, p_cur, p_rest = _driver_rd(s)
            if rd is None:
                center_f = np.tile(np.asarray(seg["center"], float), (frames, 1))
                axes_f = np.tile(np.asarray(seg["axes"], float), (frames, 1, 1))
            else:
                center_f = p_cur + np.einsum("fij,j->fi", rd, np.asarray(seg["center"], float) - p_rest)
                axes_f = np.asarray(seg["axes"], float) @ np.transpose(rd, (0, 2, 1))
            rel = pts - center_f[:, None, :]
            v = np.einsum("fkj,fnj->fnk", axes_f, rel)
            q = np.sum((v / half[None, None, :]) ** 2, axis=2)
            sqrtq = np.sqrt(q)
            dist_c = np.linalg.norm(rel, axis=2)
            outside = -dist_c * (sqrtq - 1.0) / np.maximum(sqrtq, 1e-12)
            inside = (1.0 - sqrtq) * float(np.min(half))
            cols.append(np.where(q >= 1.0, outside, inside))
    mat = np.stack(cols, axis=2) if cols else np.zeros((frames, pts.shape[1], 0))
    out = []
    for f in range(frames):
        entry = {}
        for side in HAND_POINTS:
            rows = [i for i, (sd, _n) in enumerate(all_names) if sd == side]
            col_idx = [ci for ci, s in enumerate(ordered) if s.get("side") in (None, side)]
            if not rows or not col_idx:
                entry[side] = (-1e9, np.array([0.0, 1.0, 0.0]), "", "")
                continue
            sub = mat[f][np.ix_(rows, col_idx)]
            flat_idx = int(np.argmax(sub))
            ri, ci = divmod(flat_idx, sub.shape[1])
            surf = ordered[col_idx[ci]]
            pi = rows[ri]
            _d, normal, _s = worst_depth(pts[f, pi], [surf])
            entry[side] = (float(sub[ri, ci]), normal, surf["name"], all_names[pi][1])
        out.append(entry)
    return out


def check_tracks(skel, pose, rest_world, tracks, surfaces) -> dict:
    """Judge finished tracks as the caller will play them.

    Measured from the returned numbers, never from what a repair step believed.
    A hand already deeper than the limit at rest is judged against its resting depth."""
    bones = list(tracks)
    flat = {b: np.asarray(tracks[b], float).reshape(-1, 3) for b in bones}
    frames = len(flat[bones[0]]) if bones else 0
    zero = {b: np.zeros(3) for b in bones}

    def worst_at(f):
        deltas = {b: flat[b][f] for b in bones}
        return max(d[0] for d in _depths_now(skel, pose, rest_world, deltas, surfaces)[0].values())

    batched = _initial_depths_batched(skel, pose, rest_world, flat, bones, frames, surfaces) if frames else []
    if batched is None:
        depth = max(worst_at(f) for f in range(frames))
    else:
        depth = max((d[0] for frame in batched for d in frame.values()), default=0.0)
    rest = max(d[0] for d in _depths_now(skel, pose, rest_world, zero, surfaces)[0].values())
    step, change = _track_step_stats(flat, bones)
    wrist = max(
        (float(np.degrees(np.linalg.norm(flat[b], axis=1).max())) for b in bones if b.startswith("wrist.")), default=0.0
    )
    failed = []
    if max(depth, 0.0) * 1000 > max(1.0, rest * 1000 + 0.5):
        failed.append("hand_depth")
    if step > 10.0:
        failed.append("step")
    if change > 3.0:
        failed.append("step_change")
    if wrist > WRIST_LIMIT_DEG + 1.0:
        failed.append("wrist_limit")
    return {
        "passed": not failed,
        "failed": failed,
        "handDepthMm": round(max(depth, 0.0) * 1000, 1),
        "maxStepDeg": round(step, 2),
        "maxStepChangeDeg": round(change, 2),
        "maxWristDeg": round(wrist, 1),
    }


# --- Movement goals (PHY11b): a clip that does not visibly do the movement
# must not pass just because it is smooth and clear of surfaces. Each goal
# is measured from the finished (post-correction) tracks by the same FK the
# checks above use, against bars set from the designed peaks:
# - raise: designed peaks lift the wrist 0.39-0.53 m from rest (measured on
#   the real rigs, lying and seated) and at/above the shoulder line; the
#   bar (0.20 m rise, wrist no more than 2 cm below the shoulder line at
#   peak rise) is roughly half the designed rise, so natural fill-in
#   variation passes while a flattened 8 cm scrape (0.00 m rise, measured)
#   fails.
# - wave: the raised wrist must swing side to side -- at least two
#   traversals of >=5 cm across its midline while raised (designed swings
#   are ~10-25 cm peak to peak).
# - turn head: yaw of the head's facing direction about the torso (neck)
#   axis, designed at 45 deg each way; bar 25 deg each way asked for.
# - deep breath (PHY14): the chest rises relative to a head and pelvis
#   that stay put. The calculated breath carries a bounded translation
#   wedge (chest bone spine03 +30 mm along the expansion direction,
#   tapering to +2 mm at the head) plus a few degrees of spine rotation.
#   The goal measures chest rise relative to head and pelvis (>=18 mm
#   each; designed ~28-30 mm) and caps head travel (<=10 mm lying,
#   <=20 mm seated; designed ~2 mm).
# - lean forward: trunk chord (root->neck02) angle, designed 27-33 deg;
#   bar 18 deg. Shrug: shoulder joints toward the head, designed >=2 cm;
#   bar 12 mm. Point-at-monitor is judged in engine.py from its aim angle.

RAISE_RISE_MIN_M = 0.20
RAISE_SHOULDER_MIN_M = -0.02
WAVE_SWING_MIN_M = 0.05
WAVE_TRAVERSALS_MIN = 2
HEAD_YAW_MIN_DEG = 25.0
BREATH_CHEST_MIN_M = 0.020
BREATH_CHEST_REL_MIN_M = 0.018
BREATH_HEAD_MAX_LYING_M = 0.010
BREATH_HEAD_MAX_SEATED_M = 0.020
LEAN_CHORD_MIN_DEG = 18.0
SHRUG_RISE_MIN_M = 0.012


def _translation_world_offsets(skel, rest_world, translations, frames):
    """World-space offset per bone per frame from a bounded local
    translation track (PHY14): each bone's local offset is rotated by its
    parent's rest world rotation and added to the parent's world offset,
    so a descendant with no track of its own still inherits the carry.
    Breath rotation deltas are a few degrees, so rest rotations suffice
    (error well under a millimetre at these magnitudes)."""
    if not translations:
        return {}
    flat = {b: np.asarray(v, float).reshape(-1, 3) for b, v in translations.items() if b in skel.name2idx}
    order = sorted(skel.name2idx.values(), key=lambda i: skel.depth[i])
    per_frame: dict[str, np.ndarray] = {}
    acc_by_idx: dict[int, np.ndarray] = {}
    for i in order:
        name = skel.nodes[i]["name"]
        parent = skel.nodes[i]["parent"]
        inherited = acc_by_idx.get(parent, np.zeros((frames, 3))) if parent >= 0 else np.zeros((frames, 3))
        local = flat[name] if name in flat else np.zeros((frames, 3))
        if parent >= 0 and np.any(local):
            local_world = local @ rest_world[parent][:3, :3].T
        elif parent < 0:
            local_world = local
        else:
            local_world = np.zeros((frames, 3))
        acc = inherited + local_world
        acc_by_idx[i] = acc
        per_frame[name] = acc
    return per_frame


def _goal_series(skel, pose, rest_world, tracks, tracked, translations=None):
    bones = list(tracks)
    frames = len(np.asarray(tracks[bones[0]], float)) // 3 if bones else 0
    flat = {b: np.asarray(tracks[b], float).reshape(-1, 3) for b in bones}
    pos = {n: [] for n in tracked}
    rots = {n: [] for n in tracked}
    for f in range(frames):
        deltas = {b: flat[b][f] for b in bones}
        got = fk_with_deltas(skel, pose, rest_world, deltas, set(tracked))
        for n in tracked:
            if n in got:
                rots[n].append(got[n][0])
                pos[n].append(got[n][1])
    pos = {n: np.array(v, float) for n, v in pos.items()}
    if translations:
        offsets = _translation_world_offsets(skel, rest_world, translations, frames)
        for n in pos:
            if n in offsets and len(pos[n]) == frames:
                pos[n] = pos[n] + offsets[n]
    return pos, rots, frames


def _raise_metrics(pos, rest_pos, frame, away, side):
    wrist = pos.get(f"wrist.{side}")
    shoulder = pos.get(f"upperarm01.{side}")
    if wrist is None or shoulder is None or len(wrist) == 0:
        return None
    rest_wrist = rest_pos[f"wrist.{side}"]
    rest_shoulder = rest_pos[f"upperarm01.{side}"]
    rise = (wrist - rest_wrist) @ away
    k = int(np.argmax(rise))
    travel = float(np.max(np.linalg.norm(wrist - rest_wrist, axis=1)))
    return {
        "riseFromRestM": round(float(rise[k]), 3),
        "aboveShoulderM": round(float((wrist[k] - rest_shoulder) @ away), 3),
        "wristTravelM": round(travel, 3),
        "peakFrame": k,
    }


def _raise_ok(metrics) -> bool:
    return (
        metrics is not None
        and metrics["riseFromRestM"] >= RAISE_RISE_MIN_M
        and metrics["aboveShoulderM"] >= RAISE_SHOULDER_MIN_M
    )


def _wave_swing_count(wrist, shoulder_rest, side_axis, away, rest_wrist) -> tuple[int, float]:
    """Side-to-side traversals of the raised wrist across its midline."""
    if wrist is None or len(wrist) == 0:
        return 0, 0.0
    side_values = (wrist - shoulder_rest) @ side_axis
    rise = (wrist - rest_wrist) @ away
    raised = [i for i in range(len(wrist)) if rise[i] >= 0.15]
    if len(raised) < 3:
        return 0, 0.0
    vals = np.array([side_values[i] for i in raised])
    # Light smoothing (window 3) so one-frame FK jitter cannot count.
    if len(vals) >= 3:
        vals = np.array([np.mean(vals[max(0, i - 1) : i + 2]) for i in range(len(vals))])
    span = float(np.max(vals) - np.min(vals))
    centre = float((np.max(vals) + np.min(vals)) / 2)
    hi, lo = centre + WAVE_SWING_MIN_M / 2, centre - WAVE_SWING_MIN_M / 2
    state = 0
    count = 0
    for v in vals:
        if v >= hi:
            if state == -1:
                count += 1
            state = 1
        elif v <= lo:
            if state == 1:
                count += 1
            state = -1
    return count, round(span, 3)


def goal_checks(skel, pose, rest_world, tracks, movement_id: str, posture: str, translations=None) -> dict:
    """Did the finished clip actually do the movement? (Beside check_tracks.)

    Returns {"passed", "failed", "metrics"}; movements without a goal here
    (free prompts, point-at-monitor -- judged by its aim angle in
    engine.py) pass with applicable=False. `translations` is the clip's
    bounded local translation track (deep-breath only, PHY14); measured
    positions include its world carry."""
    frame = person_frame(skel, rest_world)
    rest_pos = frame["positions"]
    # person_frame falls back to a hip when neck02 is absent (small test
    # rigs), which tilts the torso axis badly; use the topmost spine/neck
    # bone actually present instead.
    if "neck02" not in rest_pos:
        top = next(
            (n for n in ("neck03", "head", "spine01", "spine02", "spine03", "spine04", "spine05") if n in rest_pos),
            None,
        )
        if top is not None and "root" in rest_pos:
            torso = rest_pos[top] - rest_pos["root"]
            n = float(np.linalg.norm(torso))
            if n > 1e-9:
                torso = torso / n
                side = frame["side"] - torso * float(frame["side"] @ torso)
                sn = float(np.linalg.norm(side))
                if sn > 1e-9:
                    side = side / sn
                    facing = np.cross(side, torso)
                    facing = facing / max(float(np.linalg.norm(facing)), 1e-12)
                    torso2 = np.cross(facing, side)
                    frame = {**frame, "side": side, "torso_up": torso2, "facing": facing}
    away = frame["facing"] if posture == "lying" else frame["torso_up"]
    failed: list[str] = []
    metrics: dict = {"movementId": movement_id, "posture": posture}

    def _series(names):
        pos, rots, _frames = _goal_series(
            skel, pose, rest_world, tracks, {n for n in names if n in rest_pos}, translations
        )
        return pos, rots

    if movement_id in ("raise-right-arm", "raise-left-arm", "raise-both-arms", "wave"):
        sides = {"raise-right-arm": ["R"], "raise-left-arm": ["L"], "raise-both-arms": ["L", "R"], "wave": ["R"]}[
            movement_id
        ]
        names = {n for s in sides for n in (f"wrist.{s}", f"upperarm01.{s}")}
        if movement_id == "wave":
            names.add("finger3-3.R")
        pos, _rots = _series(names)
        for s in sides:
            m = _raise_metrics(pos, rest_pos, frame, away, s)
            metrics[f"raise{s}"] = m
            if not _raise_ok(m):
                failed.append(f"goal_raise_{'right' if s == 'R' else 'left'}_arm")
        if movement_id == "wave":
            count, span = _wave_swing_count(
                pos.get("wrist.R"), rest_pos["upperarm01.R"], frame["side"], away, rest_pos["wrist.R"]
            )
            metrics["wave"] = {"sideToSideTraversals": count, "sideSpanM": span}
            if count < WAVE_TRAVERSALS_MIN:
                failed.append("goal_wave_swings")
    elif movement_id in ("turn-head", "turn-head-left", "turn-head-right"):
        pos, rots = _series({"head"})
        yaws: list[float] = []
        if "head" in rots and rots["head"]:
            rest_rot = rest_world[skel.name2idx["head"]][:3, :3]
            torso = frame["torso_up"]
            f_rest = frame["facing"]
            fr = f_rest - torso * float(f_rest @ torso)
            fr = fr / max(float(np.linalg.norm(fr)), 1e-12)
            for r in rots["head"]:
                rel = r @ rest_rot.T
                f_cur = rel @ f_rest
                fc = f_cur - torso * float(f_cur @ torso)
                fc = fc / max(float(np.linalg.norm(fc)), 1e-12)
                yaws.append(float(np.degrees(np.arctan2(float(np.cross(fr, fc) @ torso), float(fr @ fc)))))
        max_deg = round(max(yaws), 1) if yaws else 0.0
        min_deg = round(min(yaws), 1) if yaws else 0.0
        metrics["headYaw"] = {"maxDeg": max_deg, "minDeg": min_deg, "maxAbsDeg": max(abs(max_deg), abs(min_deg))}
        both = movement_id == "turn-head"
        if (
            (both and not (max_deg >= HEAD_YAW_MIN_DEG and min_deg <= -HEAD_YAW_MIN_DEG))
            or (movement_id == "turn-head-left" and max_deg < HEAD_YAW_MIN_DEG)
            or (movement_id == "turn-head-right" and min_deg > -HEAD_YAW_MIN_DEG)
        ):
            failed.append("goal_turn_head_yaw")
    elif movement_id == "deep-breath":
        pos, _rots = _series({"spine01", "spine03", "upperarm01.L", "upperarm01.R", "head", "root"})
        expansion = frame["facing"] if posture == "lying" else -frame["facing"]
        chest_name = "spine03" if "spine03" in pos and len(pos["spine03"]) else "spine01"
        chest_m = head_along_m = pelvis_along_m = head_travel_m = None
        if chest_name in pos and len(pos[chest_name]):
            along = (pos[chest_name] - rest_pos[chest_name]) @ expansion
            k = int(np.argmax(along))
            chest_m = round(float(along[k]), 4)
            if "head" in pos and len(pos["head"]):
                head_along_m = round(float((pos["head"][k] - rest_pos["head"]) @ expansion), 4)
                head_travel_m = round(float(np.max(np.linalg.norm(pos["head"] - rest_pos["head"], axis=1))), 4)
            if "root" in pos and len(pos["root"]):
                pelvis_along_m = round(float((pos["root"][k] - rest_pos["root"]) @ expansion), 4)
        chest_rel_head = (
            round(chest_m - head_along_m, 4) if chest_m is not None and head_along_m is not None else None
        )
        chest_rel_pelvis = (
            round(chest_m - pelvis_along_m, 4) if chest_m is not None and pelvis_along_m is not None else None
        )
        metrics["deepBreath"] = {
            "chestExpansionM": chest_m,
            "chestBone": chest_name,
            "chestRelHeadM": chest_rel_head,
            "chestRelPelvisM": chest_rel_pelvis,
            "headAlongM": head_along_m,
            "pelvisAlongM": pelvis_along_m,
            "headTravelM": head_travel_m,
            "drivenBy": "bounded translation track on spine/neck bones (chest +30 mm along expansion, neck/head stepped back against the spine rotations' carry) with near-rest spine rotations; no ribcage scaling",
        }
        if (
            chest_m is None
            or chest_m < BREATH_CHEST_MIN_M
            or chest_rel_head is None
            or chest_rel_head < BREATH_CHEST_REL_MIN_M
            or chest_rel_pelvis is None
            or chest_rel_pelvis < BREATH_CHEST_REL_MIN_M
        ):
            failed.append("goal_deep_breath_chest")
        head_max = BREATH_HEAD_MAX_LYING_M if posture == "lying" else BREATH_HEAD_MAX_SEATED_M
        if head_travel_m is None or head_travel_m > head_max:
            failed.append("goal_deep_breath_head_travel")
    elif movement_id == "lean-forward":
        pos, _rots = _series({"neck02", "root"})
        chord_deg = 0.0
        if "neck02" in pos and "root" in pos and len(pos["neck02"]):
            rest_chord = rest_pos["neck02"] - rest_pos["root"]
            rest_u = rest_chord / max(float(np.linalg.norm(rest_chord)), 1e-12)
            for a, b in zip(pos["neck02"], pos["root"]):
                v = a - b
                v = v / max(float(np.linalg.norm(v)), 1e-12)
                chord_deg = max(chord_deg, float(np.degrees(np.arccos(np.clip(float(v @ rest_u), -1.0, 1.0)))))
        metrics["leanForward"] = {"trunkChordDeg": round(chord_deg, 1)}
        if chord_deg < LEAN_CHORD_MIN_DEG:
            failed.append("goal_lean_forward")
    elif movement_id == "shrug":
        pos, _rots = _series({"upperarm01.L", "upperarm01.R"})
        rises = {}
        for s in ("L", "R"):
            n = f"upperarm01.{s}"
            if n in pos and len(pos[n]):
                rises[s] = round(float(np.max((pos[n] - rest_pos[n]) @ frame["torso_up"])), 4)
        metrics["shrug"] = {"shoulderRiseM": rises}
        if not rises or max(rises.values()) < SHRUG_RISE_MIN_M:
            failed.append("goal_shrug")
    else:
        return {"passed": True, "failed": [], "metrics": {**metrics, "applicable": False}}
    return {"passed": not failed, "failed": failed, "metrics": metrics}


def correct_tracks(
    skel: Skeleton,
    pose: RestingPose,
    rest_world: list[np.ndarray],
    tracks: dict[str, list[float]],
    allowed: set[str],
    surfaces: list[dict],
    budget_s: float | None = None,
) -> tuple[dict[str, list[float]], dict]:
    """Per-frame correction: staged scale-to-rest + sequential repair.

    Stage 1 (per frame/side): a coarse ladder of scales toward rest on
    staged bone sets -- distal (wrist/forearm) first, then the whole arm,
    then arm+spine -- taking the first stage/rung that clears. The scale
    sequence is slope-limited (<=0.06/frame) per bone so corrections ramp
    instead of cliff-jumping at penetration-run edges.
    Stage 2 (sequential repair): walk frames in order, step-clamping each
    frame to <=9.5 deg from the previous final frame; frames that then
    (or still) penetrate search staged trials that must clear depth after
    clamping, then a Jacobian arm lift, then spine stages, with a
    whole-frame scale toward rest as last resort (depth wins over step
    at isolated frames; rest clears by construction).
    A search longer than budget_s stops and marks the report timed_out.
    Returns (tracks, report); check_tracks judges the returned tracks.
    """
    give_up_at = time.monotonic() + (CORRECTION_BUDGET_S if budget_s is None else budget_s)
    bones = list(tracks)
    frames = len(tracks[bones[0]]) // 3 if bones else 0
    report = {
        "worst_depth_before_mm": 0.0,
        "worst_depth_after_mm": 0.0,
        "corrected_frames": 0,
        "surfaces": surface_info(surfaces),
    }
    if frames == 0:
        return tracks, report
    flat = {b: np.asarray(tracks[b], float).reshape(frames, 3).copy() for b in bones}
    zero_deltas = {b: np.zeros(3) for b in bones}

    def _stage_bones(side):
        """Scale stages for one side, distal first: wrist/forearm only
        (lifts fingertips with least distortion of the wrist path and the
        peak pose), then the whole arm chain, then arm + spine (scaling
        both toward rest always reaches the resting pose)."""
        have = lambda names: [b for b in names if b in allowed and b in zero_deltas]
        distal = have([f"wrist.{side}", f"lowerarm02.{side}", f"lowerarm01.{side}"])
        whole = distal + have([f"upperarm01.{side}", f"shoulder01.{side}", f"clavicle.{side}"])
        full = whole + have(SPINE_BONES)
        stages = []
        for cand in (distal, whole, full):
            if cand and cand not in stages:
                stages.append(cand)
        return stages

    # Bones whose motion can change a hand depth: hand points' ancestors
    # plus surface drivers. A frame where all of them are at rest has the
    # resting depths (computed once) -- this makes e.g. turn-head, whose
    # neck/head tracks cannot move a hand, a single evaluation.
    relevant: set[str] = set()
    for names in HAND_POINTS.values():
        for name in names:
            i = skel.name2idx.get(name, -1)
            while i >= 0:
                relevant.add(skel.nodes[i]["name"])
                i = skel.nodes[i]["parent"]
    for s in surfaces:
        if s.get("driver"):
            relevant.add(s["driver"])
    relevant_tracked = [b for b in bones if b in relevant]

    def depths_at(f, source):
        if not relevant_tracked or all(not np.any(source[b][f]) for b in relevant_tracked):
            return rest_depths
        deltas = {b: source[b][f].copy() for b in bones}
        return _depths_now(skel, pose, rest_world, deltas, surfaces)[0]

    rest_depths = _depths_now(skel, pose, rest_world, zero_deltas, surfaces)[0]
    # Baseline-relative clearance (PHY11): a settled resting pose can itself
    # sit a few mm into a surface (the pose-settle accepted it; check_tracks
    # reports it). Correction must only remove penetration BEYOND that rest
    # depth -- against an absolute bar no trial can clear, the repair pass
    # ratcheted every frame back to its predecessor and flattened the whole
    # clip to rest (measured: turn-head/raise on the g1 lying patient, whose
    # resting hands are 4.1 mm into the pad, came out all-zero yet "passed").
    rest_side_depth = {side: rest_depths[side][0] for side in ("L", "R")}

    def _clear_limit(side: str) -> float:
        return max(0.0005, rest_side_depth[side])

    initial = _initial_depths_batched(skel, pose, rest_world, flat, bones, frames, surfaces)
    worst_before = 0.0
    if initial is None:
        initial = []
        for f in range(frames):
            depths = depths_at(f, flat)
            initial.append(depths)
            if 0 < f < frames - 1:
                worst_before = max(worst_before, max(d[0] for d in depths.values()))
    else:
        for f in range(1, frames - 1):
            worst_before = max(worst_before, max(d[0] for d in initial[f].values()))
    worst_before = max(worst_before, max(d[0] for d in rest_depths.values()))
    # Fast path (PHY8): a clip that already clears depth everywhere,
    # starts/ends exactly at rest and meets the step/step-change bars
    # needs no repair search at all (e.g. a correctly designed lying
    # deep breath -- chest moves ~1 cm, hands never press the pad).
    worst_excess = 0.0
    for fd in initial:
        for side in ("L", "R"):
            worst_excess = max(worst_excess, fd[side][0] - rest_side_depth[side])
    if (
        bones
        and worst_excess <= 0.0005
        and all(not np.any(flat[b][0]) and not np.any(flat[b][-1]) for b in bones)
        and _steps_ok(flat, bones)
    ):
        out = {}
        for b in bones:
            vals = [round(float(v), 4) + 0.0 for v in flat[b].reshape(-1)]
            if vals:
                vals[0:3] = [0.0, 0.0, 0.0]
                vals[-3:] = [0.0, 0.0, 0.0]
            out[b] = vals
        report["worst_depth_before_mm"] = round(max(worst_before, 0.0) * 1000, 1)
        report["worst_depth_after_mm"] = round(max(worst_before, 0.0) * 1000, 1)
        report["corrected_frames"] = 0
        return out, report
    # Per-frame staged scale: distal bones first (they clear most peak
    # frames with least distortion), widening to whole arm then arm+spine
    # only where the narrower stage cannot clear at any rung (early/late
    # dip frames where the wrist itself is inside the thigh). A clip-wide
    # stage chosen at the worst frame would force the widest stage onto
    # peak frames, where spine scaling is non-monotone and destroys the
    # movement (measured on lean-forward: chord 58 -> 9 deg).
    scales = {side: np.ones(frames) for side in ("L", "R")}
    chosen_bones: dict[str, list] = {side: [None] * frames for side in ("L", "R")}
    stages_by_side = {side: _stage_bones(side) for side in ("L", "R")}
    for f in range(1, frames - 1):
        depths = initial[f]
        deltas = None
        for side in ("L", "R"):
            if depths[side][0] <= _clear_limit(side) or not stages_by_side[side]:
                continue
            if deltas is None:
                deltas = {b: flat[b][f].copy() for b in bones}
            for cand in stages_by_side[side]:
                s_try = _required_scale(
                    skel, pose, rest_world, deltas, side, surfaces, cand, clear_depth=_clear_limit(side)
                )
                if s_try is not None:
                    scales[side][f] = s_try
                    chosen_bones[side][f] = cand
                    break
            else:
                scales[side][f] = 0.0
                chosen_bones[side][f] = stages_by_side[side][-1]
    # Slope-limited envelope under the required scales: the largest
    # sequence s[f] <= scales[f] with |s[f] - s[f-1]| <= 0.03 per frame
    # (forward then backward pass; tightened from 0.06 in PHY8 so the
    # correction ramp cannot itself break the step-change bar).
    # Corrections therefore ramp in and out over several frames instead
    # of cliff-jumping at a penetration run's edges (a window minimum
    # still jumps from ~0.1 back to 1.0).
    smoothed = {}
    for side in ("L", "R"):
        sm = scales[side].copy()
        max_slope = 0.03
        for f in range(1, frames):
            sm[f] = min(sm[f], sm[f - 1] + max_slope)
        for f in range(frames - 2, -1, -1):
            sm[f] = min(sm[f], sm[f + 1] + max_slope)
        smoothed[side] = sm
    corrected_frames: set[int] = set()
    spine_set = set(SPINE_BONES)
    # Effective per-bone scale sequences. A bone's scale is its side's
    # smoothed scale when the bone is in that frame's chosen stage, else
    # 1 (spine: the minimum over sides whose stage includes spine, applied
    # once -- never the product). Stage switches would otherwise jump a
    # bone's scale in one frame (e.g. spine 0.4 -> 1.0 at a dip boundary,
    # a >20 deg step), so each bone's sequence is slope-limited again
    # (<=0.05/frame, only ever downward from the effective scale;
    # tightened from 0.15 in PHY8 for the step-change bar).
    eff = {b: np.ones(frames) for b in bones}
    for f in range(1, frames - 1):
        # Spine bones are NOT scaled in this pass: scaling them here put
        # the sequential repair's prev-frame clamp on a ratchet (spine
        # deltas scaled down at a dip frame could never catch back up to
        # the peak trajectory within the step limit, measured: lean chord
        # 58 -> 16 deg). Spine scaling remains available inside the repair
        # pass as a later stage, after distal/whole-arm and Jacobian.
        for side in ("L", "R"):
            cand = chosen_bones[side][f]
            if cand:
                for b in cand:
                    if b in eff and b not in spine_set:
                        eff[b][f] = smoothed[side][f]
    for b in bones:
        e = eff[b].copy()
        for f in range(1, frames):
            e[f] = min(e[f], e[f - 1] + 0.05)
        for f in range(frames - 2, -1, -1):
            e[f] = min(e[f], e[f + 1] + 0.05)
        eff[b] = e
        if np.any(e < 1.0):
            corrected_frames.update(int(f) for f in np.where(e < 1.0)[0])
            flat[b] = flat[b] * e[:, None]
    # Final depths: unchanged frames keep their initial depths; scaled
    # frames are re-evaluated.
    final: list[dict] = list(initial)
    for f in range(1, frames - 1):
        if any(smoothed[side][f] < 1.0 for side in ("L", "R")):
            final[f] = depths_at(f, flat)
    # Sequential repair pass: walk frames in order, step-clamping each
    # frame's deltas to <=9.5 deg from the previous *final* frame, and for
    # frames that then penetrate (or still penetrate after eff scaling)
    # searching staged scale trials that must clear depth *after* the
    # clamp. This is what makes the hand slide along the surface through
    # a dip instead of jumping across it (measured: stage-boundary steps
    # of 16-39 deg without it, with the lean chord destroyed by the
    # alternative of scaling the spine away).
    from rig import mat_to_rotvec as _mtrv, rotvec_to_mat as _r2m, slerp_mat as _slerp

    step_limit = np.radians(9.5)

    def _step_vec(cand_b, base_b):
        return _mtrv(_r2m(cand_b) @ _r2m(base_b).T)

    def _clamp_to_prev(deltas_f, prev, prev_step=None):
        # Step- AND step-change-aware clamp against the previous final
        # frame (PHY8): the allowed step is at most STEP_LIMIT_DEG and
        # at most (previous step + STEP_CHANGE_LIMIT_DEG); with no
        # previous step (frame 1, from exact rest) the first step is at
        # most STEP_CHANGE_LIMIT_DEG. No trial ever jumps in one frame:
        # corrections are spread by the ramp over neighbouring frames.
        if prev_step is None:
            prev_step = {b: np.zeros(3) for b in bones}
        out = dict(deltas_f)
        changed = False
        for i, b in enumerate(bones):
            ref = np.asarray(prev_step[b], float)
            allowed = min(step_limit, float(np.linalg.norm(ref)) + np.radians(STEP_CHANGE_LIMIT_DEG))
            v = _step_vec(deltas_f[b], prev[b])
            vn = float(np.linalg.norm(v))
            if vn <= allowed and float(np.linalg.norm(v - ref)) <= np.radians(STEP_CHANGE_LIMIT_DEG):
                continue
            v_new = _project_step(v, ref, allowed)
            if float(np.linalg.norm(v_new - v)) > 1e-12:
                out[b] = _mtrv(_r2m(v_new) @ _r2m(prev[b]))
                changed = True
        return (out, True) if changed else (deltas_f, False)

    def _depths_of(deltas_f):
        return _depths_now(skel, pose, rest_world, deltas_f, surfaces)[0]

    def _blend_to_prev(cand, prev, accepts):
        # Last resort (PHY8, replaces the unclamped scale-to-rest jump):
        # blend the clamped candidate toward the previous final frame
        # (which cleared depth) by decreasing slerp fractions. The
        # result's step from prev is a fraction of an already-clamped
        # step, so it can never jump; t=0 (prev itself) always clears
        # unless the rest pose itself fails the surface definitions.
        rp = {b: _r2m(prev[b]) for b in bones}
        rc = {b: _r2m(cand[b]) for b in bones}
        last = None
        for t in (1.0, 0.85, 0.7, 0.55, 0.4, 0.25, 0.1, 0.0):
            trial = {b: _mtrv(_slerp(rp[b], rc[b], t)) for b in bones}
            d_try = _depths_of(trial)
            last = (trial, d_try)
            if accepts(d_try):
                return last
        return last

    prev = {b: flat[b][0].copy() for b in bones}
    prev_step = {b: np.zeros(3) for b in bones}
    for f in range(1, frames - 1):
        if time.monotonic() > give_up_at:
            report["timed_out"] = True
            return tracks, report
        deltas = {b: flat[b][f].copy() for b in bones}
        clamped, was_clamped = _clamp_to_prev(deltas, prev, prev_step)
        if was_clamped:
            deltas = clamped
            corrected_frames.add(f)
            depths = _depths_of(deltas)
        else:
            depths = final[f]
        if any(depths[side][0] > _clear_limit(side) for side in ("L", "R")):
            for side in ("L", "R"):
                if depths[side][0] <= _clear_limit(side):
                    continue
                accepted = None
                # PHY11b ratchet fix: the 0.0 rung (rest) clears the
                # baseline-relative bar by construction at EVERY frame, so
                # accepting it whenever the first step toward the target
                # pushes a hand point deeper than its rest depth reset the
                # arm to rest frame after frame (measured on the g1 lying
                # patient: right thumb rest depth 4.1 mm into the thigh
                # capsule; raising the right arm sweeps the thumb deeper
                # for the first frames, every rung down to 0.1 failed, and
                # 0.0 flattened the whole clip to ~8 cm of travel while the
                # left arm, whose thumb exits its capsule immediately, kept
                # 77 cm). But 0.0 clamped toward a RAISED previous frame is
                # also the gradual-decay step on the return path, so the
                # rung stays -- with a progress guard in _try_stage: a
                # scale-0 trial that lands back on the previous frame
                # (no progress) is rejected and the repair falls through
                # to the Jacobian lift / blend instead.
                ladder = (0.85, 0.7, 0.55, 0.4, 0.25, 0.1, 0.0)

                other = "R" if side == "L" else "L"
                other_before = depths[other][0]

                def _accepts(d_try):
                    # Target side must clear (baseline-relative); the
                    # shared-spine trial must not regress the other side
                    # beyond its pre-trial depth.
                    return d_try[side][0] <= _clear_limit(side) and d_try[other][0] <= max(
                        _clear_limit(other), other_before
                    )

                def _try_stage(cand):
                    for s_try in ladder:
                        trial = dict(deltas)
                        for b in cand:
                            trial[b] = deltas[b] * s_try
                        trial_c, _ch = _clamp_to_prev(trial, prev, prev_step)
                        if s_try == 0.0 and all(
                            float(np.linalg.norm(_step_vec(trial_c[b], prev[b]))) < 1e-6 for b in cand
                        ):
                            continue  # no progress from prev: would ratchet at rest
                        d_try = _depths_of(trial_c)
                        if _accepts(d_try):
                            return trial_c, d_try
                    return None

                arm_stages = [c for c in stages_by_side[side] if not (spine_set & set(c))]
                spine_stages = [c for c in stages_by_side[side] if spine_set & set(c)]
                for cand in arm_stages:
                    accepted = _try_stage(cand)
                    if accepted is not None:
                        break
                if accepted is None and depths[side][0] > max(0.005, rest_side_depth[side] + 0.0045):
                    # Jacobian lift (arm bones) from the clamped candidate:
                    # lifts the hand over the surface without scaling the
                    # spine trajectory down (the ratchet measured above).
                    # Skipped for shallow (<=5 mm) penetrations, where the
                    # spine-stage ladder below clears cheaply -- Jacobian
                    # calls cost ~30 ms each and dominated lean/breath time.
                    trial = {b: v.copy() for b, v in deltas.items()}
                    _lift_side(skel, pose, rest_world, trial, side, surfaces, allowed, max_iter=3)
                    trial_c, _ch = _clamp_to_prev(trial, prev, prev_step)
                    d_try = _depths_of(trial_c)
                    if _accepts(d_try):
                        accepted = (trial_c, d_try)
                if accepted is None:
                    for cand in spine_stages:
                        accepted = _try_stage(cand)
                        if accepted is not None:
                            break
                if accepted is None:
                    # Last resort: blend toward the previous final frame
                    # (step-safe by construction; see _blend_to_prev).
                    accepted = _blend_to_prev(deltas, prev, _accepts)
                deltas, depths = accepted
                corrected_frames.add(f)
            # Depth safety: a trial for one side can regress the other via
            # shared spine scaling. If anything still penetrates, blend
            # toward the previous final frame until both sides clear
            # (step-safe; the previous frame cleared by construction).
            if any(depths[side][0] > _clear_limit(side) for side in ("L", "R")):
                blended = _blend_to_prev(
                    deltas, prev, lambda d_try: all(d_try[s][0] <= _clear_limit(s) for s in ("L", "R"))
                )
                if blended is not None:
                    deltas, depths = blended
                    corrected_frames.add(f)
        # Always record the post-repair depths (a clamped-but-clear frame
        # previously kept its stale pre-clamp entry in `final`).
        final[f] = depths
        for b in bones:
            flat[b][f] = deltas[b]
        prev_step = {b: _step_vec(flat[b][f], flat[b][f - 1]) for b in bones}
        prev = {b: flat[b][f].copy() for b in bones}
    # Wrist limit first, so that smoothing below also evens out its corners.
    wrist_lim = np.radians(WRIST_LIMIT_DEG)
    for b in bones:
        if b.startswith("wrist."):
            norms = np.linalg.norm(flat[b], axis=1)
            over = norms > wrist_lim
            if np.any(over):
                flat[b][over] *= (wrist_lim / norms[over])[:, None]
                final = [depths_at(f, flat) for f in range(frames)]

    # Smoothness enforcement (PHY8): if any step or step-change still
    # exceeds the bars -- including the steps into the exact-rest last
    # frame and out of frame 0, which the sequential pass cannot see --
    # spread the correction over a window of frames with iterated
    # quaternion blur (_clamp_trajectory), then re-check depth. If the
    # smoothed trajectory penetrates, walk forward blending
    # penetrating frames toward their (repaired) predecessor --
    # depth-safe and step-safe, at the cost of a few frames of lag.
    # PHY11b: _steps_ok's internal margins (9.5/2.5) are stricter than the
    # check bars (10/3.0); a stage-2 result at 9.5/2.50 already passes the
    # checks, and running blur+blend attempts on it only made it worse
    # (measured on calculated lying wave: attempt 0 at 9.5/2.50, attempt 5
    # at 9.5/8.56, never converging back). So break as soon as the actual
    # check bars pass with a rounding margin (9.8/2.9; 4-decimal rounding
    # moves a step by <0.01 deg), and keep the best attempt seen.
    def _depths_clear(fd_list):
        return all(max(d[0] - rest_side_depth[s] for s, d in fd.items()) <= 0.0005 for fd in fd_list)

    _best_flat = None
    _best_score = None

    def _remember(fl, fd_list):
        nonlocal _best_flat, _best_score
        s_deg, c_deg = _track_step_stats(fl, bones)
        score = (0 if (_depths_clear(fd_list) and s_deg <= 9.8 and c_deg <= 2.9) else 1, max(s_deg, c_deg))
        if _best_score is None or score < _best_score:
            _best_score = score
            _best_flat = {b: fl[b].copy() for b in bones}

    for _attempt in range(6):
        _remember(flat, final)
        if _steps_ok(flat, bones) or (_best_score is not None and _best_score[0] == 0):
            break
        if time.monotonic() > give_up_at:
            report["timed_out"] = True
            return tracks, report
        flat = _clamp_trajectory(flat, bones)
        final = [depths_at(f, flat) for f in range(frames)]
        if all(max(d[0] - rest_side_depth[s] for s, d in fd.items()) <= 0.0005 for fd in final):
            corrected_frames.update(range(frames))
            continue
        # Window blend (PHY8): spreading the depth correction over a
        # +-2 frame triangular window instead of duplicating the
        # previous frame at f alone -- a single-frame blend recreates
        # a step-change spike (step drops to ~0 then jumps back) that
        # the next blur undoes, cycling without converging (measured
        # on m67 lying raise-left-arm s11). (+-4 was tried first and
        # damped a wave swing on f41 lying wave s42; +-2 converged
        # both.)
        prev_d = {b: flat[b][0].copy() for b in bones}
        for f in range(1, frames):
            cand = {b: flat[b][f].copy() for b in bones}
            d_now = _depths_of(cand)
            if any(d_now[s][0] > _clear_limit(s) for s in ("L", "R")):
                blended, d_now = _blend_to_prev(
                    cand, prev_d, lambda d_try: all(d_try[s][0] <= _clear_limit(s) for s in ("L", "R"))
                )
                corr = {b: _r2m(blended[b]) @ _r2m(cand[b]).T for b in bones}
                for g in range(max(1, f - 2), min(frames - 1, f + 3)):
                    w = 1.0 - abs(g - f) / 3.0
                    if w <= 0:
                        continue
                    for b in bones:
                        flat[b][g] = _mtrv(_slerp(np.eye(3), corr[b], w) @ _r2m(flat[b][g]))
                    corrected_frames.add(g)
                cand = {b: flat[b][f].copy() for b in bones}
            final[f] = d_now
            prev_d = {b: flat[b][f].copy() for b in bones}
        final = [depths_at(f, flat) for f in range(frames)]
    _remember(flat, final)
    if _best_flat is not None and _best_score is not None:
        _s_now, _c_now = _track_step_stats(flat, bones)
        _now_score = (0 if (_depths_clear(final) and _s_now <= 9.8 and _c_now <= 2.9) else 1, max(_s_now, _c_now))
        if _best_score < _now_score:
            flat = _best_flat
    if not _steps_ok(flat, bones):
        final = [depths_at(f, flat) for f in range(frames)]
    worst_after = max((max(d[0] for d in frame_depths.values()) for frame_depths in final), default=0.0)
    out = {}
    for b in bones:
        vals = [round(float(v), 4) + 0.0 for v in flat[b].reshape(-1)]
        if vals:
            vals[0:3] = [0.0, 0.0, 0.0]
            vals[-3:] = [0.0, 0.0, 0.0]
        out[b] = vals
    report["worst_depth_before_mm"] = round(max(worst_before, 0.0) * 1000, 1)
    report["worst_depth_after_mm"] = round(max(worst_after, 0.0) * 1000, 1)
    report["corrected_frames"] = len(corrected_frames)
    return out, report
