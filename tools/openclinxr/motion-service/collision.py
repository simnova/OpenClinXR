"""Hand clearance: measure depth against static surfaces, lift hands out.

Surfaces come from the resting pose itself, so the check is per person:
thigh/shin capsules and pelvis ellipsoid from pose-settle segments, the pad
plane when lying (derived from the lowest body segment, or an explicit
support.pad_top_y), and chest/spine ellipsoids only when no spine bone is
allowed to move (then the trunk is static; when the spine moves, unallowed
arms are carried rigidly with it, so hand-to-trunk geometry is the resting
geometry by construction). When lying, thigh capsules are expanded by
blanket_offset: there is no blanket mesh in our GLBs, the operator demo's
hand sank into a blanket over the legs, and 20 mm is the blanket proxy.

Correction per frame: move the worst hand point along the surface normal by
adjusting only that side's allowed arm bones (numeric Jacobian, damped
least squares). If that does not clear within a few iterations, scale that
side's arm deltas toward the resting pose (largest scale that clears); the
resting pose itself clears by construction of the check tolerance.
"""

from __future__ import annotations

import numpy as np

from rig import RestingPose, Skeleton, fk_with_deltas

HAND_POINTS = {
    "L": ["wrist.L", "finger1-1.L", "finger3-1.L", "finger5-1.L"],
    "R": ["wrist.R", "finger1-1.R", "finger3-1.R", "finger5-1.R"],
}
ARM_BONES = {
    "L": ["shoulder01.L", "upperarm01.L", "lowerarm01.L", "wrist.L"],
    "R": ["shoulder01.R", "upperarm01.R", "lowerarm01.R", "wrist.R"],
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
                    "a": rest_pos[prox],
                    "b": rest_pos[dist],
                    "radius": radius + blanket,
                }
            )
    spine_allowed = any(b.startswith("spine") for b in allowed)
    for seg in pose.segments:
        if seg.get("kind") != "ellipsoid":
            continue
        name = str(seg.get("name", ""))
        if name.startswith("pelvis") or (not spine_allowed and name.startswith(("spine", "chest"))):
            surfaces.append({"name": name, "kind": "ellipsoid", "seg": seg})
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


def hand_depths(
    positions: dict[str, np.ndarray], surfaces: list[dict]
) -> dict[str, tuple[float, np.ndarray, str, str]]:
    """Per side: (worst depth, normal, surface, point_name) over that hand's points."""
    out = {}
    for side, names in HAND_POINTS.items():
        worst = (-1e9, np.array([0.0, 1.0, 0.0]), "", "")
        for name in names:
            if name not in positions:
                continue
            depth, normal, surf = worst_depth(positions[name], surfaces)
            if depth > worst[0]:
                worst = (depth, normal, surf, name)
        out[side] = worst
    return out


def _tracked(skel: Skeleton) -> set[str]:
    names: set[str] = set()
    for side_names in HAND_POINTS.values():
        names.update(side_names)
    return names


def _fk_points(skel, pose, rest_world, deltas):
    got = fk_with_deltas(skel, pose, rest_world, deltas, _tracked(skel))
    return {name: pos for name, (_rot, pos) in got.items()}


SPINE_BONES = ["spine01", "spine02", "spine03", "spine04"]


def _adjustable_bones(deltas, side, allowed) -> list[str]:
    """Arm bones of this side; if the arm itself may not move (e.g. a trunk
    lean carries the hand), fall back to the allowed spine bones that carry it."""
    arm = [b for b in ARM_BONES[side] if b in allowed and b in deltas]
    if arm:
        return arm
    return [b for b in SPINE_BONES if b in allowed and b in deltas]


def _lift_side(skel, pose, rest_world, deltas, side, surfaces, allowed) -> bool:
    """Jacobian lift of one side's worst hand point along its surface normal."""
    adjustable = _adjustable_bones(deltas, side, allowed)
    if not adjustable:
        return False
    for _ in range(6):
        positions = _fk_points(skel, pose, rest_world, deltas)
        depth, normal, _surf, point_name = hand_depths(positions, surfaces)[side]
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
                p2 = _fk_points(skel, pose, rest_world, trial)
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
    positions = _fk_points(skel, pose, rest_world, deltas)
    return hand_depths(positions, surfaces)[side][0] <= 0.0005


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
        return hand_depths(_fk_points(skel, pose, rest_world, trial), surfaces)[side][0]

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


def correct_tracks(
    skel: Skeleton,
    pose: RestingPose,
    rest_world: list[np.ndarray],
    tracks: dict[str, list[float]],
    allowed: set[str],
    surfaces: list[dict],
) -> tuple[dict[str, list[float]], dict]:
    """Per-frame correction. Returns (tracks, report) with depths in metres."""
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
    flat = {b: np.asarray(tracks[b], float).reshape(frames, 3) for b in bones}
    worst_before = 0.0
    worst_after = 0.0
    corrected = 0
    for f in range(1, frames - 1):  # frame 0/last are resting by construction
        deltas = {b: flat[b][f].copy() for b in bones}
        positions = _fk_points(skel, pose, rest_world, deltas)
        depths = hand_depths(positions, surfaces)
        frame_before = max(d[0] for d in depths.values())
        worst_before = max(worst_before, frame_before)
        changed = False
        for side in ("L", "R"):
            if depths[side][0] > 0.0005:
                if _lift_side(skel, pose, rest_world, deltas, side, surfaces, allowed):
                    changed = True
                depths = hand_depths(_fk_points(skel, pose, rest_world, deltas), surfaces)
                if depths[side][0] > 0.0005:
                    _scale_side(skel, pose, rest_world, deltas, side, surfaces, allowed)
                    changed = True
        if changed:
            corrected += 1
            for b in bones:
                flat[b][f] = deltas[b]
        after = hand_depths(_fk_points(skel, pose, rest_world, deltas), surfaces)
        worst_after = max(worst_after, max(d[0] for d in after.values()))
    # Resting frames contribute their own (by construction ~0) depth.
    for f in (0, frames - 1):
        deltas = {b: flat[b][f].copy() for b in bones}
        d = max(v[0] for v in hand_depths(_fk_points(skel, pose, rest_world, deltas), surfaces).values())
        worst_before = max(worst_before, d)
        worst_after = max(worst_after, d)
    out = {}
    for b in bones:
        vals = [round(float(v), 4) + 0.0 for v in flat[b].reshape(-1)]
        if vals:
            vals[0:3] = [0.0, 0.0, 0.0]
            vals[-3:] = [0.0, 0.0, 0.0]
        out[b] = vals
    report["worst_depth_before_mm"] = round(max(worst_before, 0.0) * 1000, 1)
    report["worst_depth_after_mm"] = round(max(worst_after, 0.0) * 1000, 1)
    report["corrected_frames"] = corrected
    return out, report
