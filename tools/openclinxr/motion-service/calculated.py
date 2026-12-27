"""Calculated movements (no Kimodo): turn head, shrug, deep breath, lean,
point-at-monitor, and (PHY11b) raise/wave as the deterministic backup the
engine serves when the keyed clip misses its goal.

Each movement is a set of waypoints (fraction of the clip, per-bone world
rotation axis + angle in the person's rest frame). Angles interpolate with
a smoothstep between waypoints, so motion starts and stops gently and the
clip ends exactly at the resting pose. The head-turn distribution shifts
weight to the head bone early (eyes lead the neck slightly). Small seeded
variation (amplitude/timing/phase) makes seeds differ without ever dropping
below the movement bars: head 45 deg nominal per way, shrug shoulders
>= 2 cm, breath chest displacement >= 8 mm (all verified on the real rigs
in the PHY7 measurement; unit tests pin the synthetic-rig behaviour).

World targets are converted to tracks by retarget.world_targets_to_tracks,
so joint limits and the exact-rest ends are shared with the keyed path.
"""

from __future__ import annotations

import numpy as np

import retarget as retarget_mod
from keyposes import PersonContext
from rig import (
    RestingPose,
    Skeleton,
    axis_angle_mat_unit,
    fk_with_deltas,
    mat_to_rotvec,
    rotation_from_to,
    rotvec_to_mat,
)


def _smooth(a: float, b: float, x: float) -> float:
    t = float(np.clip((x - a) / max(b - a, 1e-9), 0.0, 1.0))
    return t * t * (3.0 - 2.0 * t)


def _env(frac: float, up0: float, up1: float, down0: float, down1: float) -> float:
    """0 -> 1 -> 0 window with smoothstep edges."""
    if frac < up0:
        return 0.0
    if frac < up1:
        return _smooth(up0, up1, frac)
    if frac < down0:
        return 1.0
    return 1.0 - _smooth(down0, down1, frac)


def _turn_targets(ctx: PersonContext, frac: float, total_deg: float, lead: float) -> dict:
    """Neck/head world rotations about the torso axis for a total yaw.

    Total yaw is reached with neck02/neck03/head sharing it; head takes a
    larger share early in the rise (eyes lead), then the share equalises.
    """
    t = ctx.torso
    targets = {}
    # Head share: lead..0.34 of the turn, neck02/neck03 split the rest.
    # Targets are cumulative world rotations: neck03's world turn includes
    # neck02's share, head's includes both (the converter treats each
    # target as the bone's absolute world rotation).
    base = _env(frac, 0.04, 0.38, 0.62, 0.96)
    lead_env = _env(frac, 0.0, 0.30, 0.62, 0.96)
    head_share = 0.34 + (lead - 0.34) * max(0.0, 1.0 - lead_env)
    neck_share = (1.0 - head_share) / 2.0
    total = np.radians(total_deg) * base
    cum_neck = total * neck_share
    cum_neck2 = cum_neck + total * neck_share
    targets["neck02"] = axis_angle_mat_unit(t, cum_neck)
    targets["neck03"] = axis_angle_mat_unit(t, cum_neck2)
    targets["head"] = axis_angle_mat_unit(t, cum_neck2 + total * head_share)
    return targets


def _turn_head_both(ctx, frac, rng_amp):
    # Left peak at 0.30, centre at 0.52, right peak at 0.76, centre at ends.
    left = _env(frac, 0.04, 0.28, 0.36, 0.52)
    right = _env(frac, 0.56, 0.74, 0.80, 0.97)
    total = 45.0 * rng_amp
    return _compose_turn(ctx, frac, total * (left - right))


def _compose_turn(ctx, frac, total_deg):
    targets = {}
    head_share = 0.42 if frac < 0.3 else 0.34
    neck_share = (1.0 - head_share) / 2.0
    total = np.radians(total_deg)
    cum = total * neck_share
    targets["neck02"] = axis_angle_mat_unit(ctx.torso, cum)
    cum += total * neck_share
    targets["neck03"] = axis_angle_mat_unit(ctx.torso, cum)
    targets["head"] = axis_angle_mat_unit(ctx.torso, cum + total * head_share)
    return targets


def _shrug_targets(ctx: PersonContext, frac: float, amp_deg: float):
    env = _env(frac, 0.06, 0.34, 0.64, 0.95)
    targets = {}
    # Rotate the shoulder girdle about the facing axis: the left clavicle
    # takes +, the right -, so both shoulder joints move toward the head
    # (seated: up; lying: along the pad toward the ears).
    a = np.radians(amp_deg) * env
    # Cumulative world rotations about the facing axis. The clavicle
    # carries most of the elevation on this rig (shoulder01's own offset
    # to the shoulder joint is mostly downward), so both bones share it.
    for side, sgn in (("L", 1.0), ("R", -1.0)):
        targets[f"clavicle.{side}"] = axis_angle_mat_unit(ctx.facing, sgn * a)
        targets[f"shoulder01.{side}"] = axis_angle_mat_unit(ctx.facing, sgn * a * 2.0)
        targets[f"upperarm01.{side}"] = axis_angle_mat_unit(ctx.facing, sgn * a * 2.45)
        targets[f"lowerarm01.{side}"] = axis_angle_mat_unit(ctx.facing, sgn * a * 2.75)
    return targets


# PHY14 deep breath: a person breathing in deeply keeps the head and pelvis
# where they are while the chest and belly rise. The old calculated breath
# bent the whole spine 12 deg, lifting a lying patient's head ~10 cm off the
# pillow. The breath is now a bounded translation wedge along the expansion
# direction (facing when lying, -facing seated/standing): the chest bone
# (spine03) rises 30 mm, neighbours taper, and the head is carried only
# 2 mm -- plus a few degrees of spine rotation for organic feel. The clip
# carries the offsets as a separate "translations" track (local bone
# offsets, parent space, per frame; player-bounded at 50 mm/frame); every
# other movement keeps rotation-only tracks and is unchanged. Because the
# offsets ride the skeleton bones, skinned clothes follow the body.
# World offsets are measured WITH the small rotation tracks live: on the
# real rigs the rotations carry the head ~9 mm along the expansion
# direction through the long upper-spine segments (spine01->neck02 alone
# is ~19 cm), so the neck/head offsets step back against that carry and
# the head lands within a few millimetres of rest. The goal check caps
# head travel regardless, so a rig with different proportions still fails
# safe rather than lifting the head.
BREATH_WORLD_OFF_M = {
    "spine05": 0.010,
    "spine04": 0.020,
    "spine03": 0.030,
    "spine02": 0.006,
    "spine01": 0.002,
    "neck02": -0.004,
    "neck03": -0.006,
    "head": -0.008,
}
# Cumulative world rotation (deg, about the side axis) per spine bone.
# Kept under a degree: measured on the real rigs, 3 deg of cumulative
# rotation carries the head ~20 mm along the expansion direction through
# the long upper-spine segments, which would break the head-travel cap.
BREATH_ROT_DEG = {"spine05": 0.6, "spine04": 0.9, "spine03": 0.9, "spine02": 0.3, "spine01": 0.0}


def _breath_tracks(skel: Skeleton, pose: RestingPose, rest_world, posture: str, duration: float, seed: int):
    ctx = PersonContext(skel, pose, rest_world, posture)
    rng_np = np.random.default_rng(seed)
    amp = float(rng_np.uniform(0.97, 1.05))
    phase = float(rng_np.random())
    expansion = ctx.facing if posture == "lying" else -ctx.facing
    sign = 1.0 if posture == "lying" else -1.0
    rest_rot = {n["name"]: rest_world[i][:3, :3] for i, n in enumerate(skel.nodes)}
    parent_of = {
        n["name"]: (skel.nodes[n["parent"]]["name"] if n["parent"] >= 0 else None) for n in skel.nodes
    }
    # Local (parent-space) peak offset per bone: the parent-space vector
    # whose rest-world image is the bone's world-offset step from its
    # parent (ancestors outside the profile -- the root/pelvis -- stay).
    local_peak: dict[str, np.ndarray] = {}
    for bone, off_m in BREATH_WORLD_OFF_M.items():
        if bone not in skel.name2idx:
            continue
        parent = parent_of.get(bone)
        step_m = (off_m - BREATH_WORLD_OFF_M.get(parent or "", 0.0)) * amp
        parent_rot = rest_rot[parent] if parent in rest_rot else np.eye(3)
        local_peak[bone] = parent_rot.T @ (expansion * step_m)
    rot_bones = [b for b in BREATH_ROT_DEG if b in skel.name2idx]
    n_out = max(2, int(round(duration * retarget_mod.FPS)))
    by_frame = []
    envs = []
    for f in range(n_out):
        frac = f / max(n_out - 1, 1)
        env = _env(frac, 0.05, 0.46, 0.66, 0.98)
        wobble = 1.0 + 0.06 * np.sin(2 * np.pi * (frac * 2.0 + phase)) * env
        e = env * wobble
        envs.append(e)
        tg = {
            b: axis_angle_mat_unit(ctx.side, sign * np.radians(BREATH_ROT_DEG[b]) * e) @ rest_rot[b]
            for b in rot_bones
        }
        if f in (0, n_out - 1):
            tg = {b: rest_rot[b] for b in tg}
        by_frame.append(tg)
    tracks = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by_frame, rot_bones) if rot_bones else {}
    tracks = retarget_mod.limit_steps(tracks)
    translations: dict[str, list[float]] = {}
    for bone, peak in local_peak.items():
        vals = [round(float(v), 6) + 0.0 for v in (peak[None, :] * np.asarray(envs)[:, None]).reshape(-1)]
        if max((abs(x) for x in vals), default=0.0) >= 0.0005:
            translations[bone] = vals
    return tracks, n_out, (translations or None)


def movement_targets(movement_id: str, ctx: PersonContext, frac: float, rng) -> dict:
    """World-rotation targets (bone -> 3x3) relative to rest, at frac."""
    if movement_id == "turn-head-left":
        amp = 45.0 * rng["amp"]
        return _turn_targets(ctx, frac, +amp, 0.50)
    if movement_id == "turn-head-right":
        amp = 45.0 * rng["amp"]
        return _turn_targets(ctx, frac, -amp, 0.50)
    if movement_id == "turn-head":
        return _turn_head_both(ctx, frac, rng["amp"])
    if movement_id == "shrug":
        return _shrug_targets(ctx, frac, 20.0 * rng["amp"])
    raise ValueError(f"no calculated movement {movement_id!r}")


def _unit(v):
    v = np.asarray(v, float)
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else np.array([0.0, 1.0, 0.0])


_SPINE_WEIGHTS = {"spine05": 0.34, "spine04": 0.27, "spine03": 0.19, "spine02": 0.12, "spine01": 0.08}


def _lean_spine_targets(ctx: PersonContext, cum_deg: float):
    """Local (relative-to-rest) world rotations for spine+neck/head at a
    total spine pitch of cum_deg: hip/lowest spine carries the largest
    share, shares decrease upward, and neck02/neck03/head counter-rotate
    45%/80%/100% of the pitch so the head stays up looking ahead."""
    total = np.radians(cum_deg)
    loc = {}
    present = [b for b in _SPINE_WEIGHTS if b in ctx.skel.name2idx]
    wsum = sum(_SPINE_WEIGHTS[b] for b in present) or 1.0
    cum = 0.0
    for b in sorted(present, key=lambda b: ctx.skel.depth[ctx.skel.name2idx[b]]):
        cum += total * (_SPINE_WEIGHTS[b] / wsum)
        loc[b] = axis_angle_mat_unit(ctx.side, cum)
    # Neck/head targets are absolute desired world pitches (relative to
    # rest): spine01's world is pitched +total, neck02 keeps +55% of it,
    # neck03 +20%, and the head ends at rest orientation (looking ahead).
    # Their local deltas are then -45%/-35%/-20% of total -- inside the
    # neck/head joint limits, unlike countering the whole pitch at once.
    for bone, frac in (("neck02", 0.55), ("neck03", 0.20), ("head", 0.0)):
        if bone in ctx.skel.name2idx:
            loc[bone] = axis_angle_mat_unit(ctx.side, frac * total)
    return loc


def _lean_tracks(skel: Skeleton, pose: RestingPose, rest_world, posture: str, duration: float, seed: int):
    """Lean forward, calculated (no Kimodo, PHY8).

    Trunk pitch is calibrated per person (binary search on the resting
    skeleton) so the measured trunk chord (neck02-root) peaks at a
    seeded 27-33 deg. Both arms are solved every frame from two-link
    geometry (shoulder carried by the trunk, wrist target = its resting
    place on the thigh, elbow on the shoulder-wrist circle nearest the
    trunk-carried rest elbow), so the hands stay where they rested.
    """
    ctx = PersonContext(skel, pose, rest_world, posture)
    rng_np = np.random.default_rng(seed)
    chord_target_deg = float(rng_np.uniform(27.0, 33.0))
    rest_rot = {n["name"]: rest_world[i][:3, :3] for i, n in enumerate(skel.nodes)}
    top_name = (
        "neck02"
        if "neck02" in ctx.pos
        else max(
            (b for b in _SPINE_WEIGHTS if b in ctx.pos),
            key=lambda b: ctx.skel.depth[ctx.skel.name2idx[b]],
            default="head",
        )
    )
    rest_vec = ctx.pos[top_name] - ctx.pos["root"]

    def chord_for_cum(cum_deg: float) -> float:
        loc = _lean_spine_targets(ctx, cum_deg)
        by = [
            {b: rest_rot[b] for b in loc},
            {b: r @ rest_rot[b] for b, r in loc.items()},
            {b: rest_rot[b] for b in loc},
        ]
        tr = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by, list(loc))
        d = {b: np.array(v[3:6], float) for b, v in tr.items()}
        got = fk_with_deltas(skel, pose, rest_world, d, {top_name, "root"})
        vec = got[top_name][1] - got["root"][1]
        c = float(np.clip(vec @ rest_vec / max(np.linalg.norm(vec) * np.linalg.norm(rest_vec), 1e-12), -1, 1))
        return float(np.degrees(np.arccos(c)))

    lo, hi = 5.0, 90.0
    for _ in range(14):
        mid = 0.5 * (lo + hi)
        if chord_for_cum(mid) < chord_target_deg:
            lo = mid
        else:
            hi = mid
    cum_total = 0.5 * (lo + hi)

    n_out = max(2, int(round(duration * retarget_mod.FPS)))
    envs = [_env(f / max(n_out - 1, 1), 0.06, 0.38, 0.62, 0.94) for f in range(n_out)]

    def spine_targets_at(e: float):
        loc = _lean_spine_targets(ctx, cum_total * e)
        return {b: r @ rest_rot[b] for b, r in loc.items()}

    by_spine = []
    for f in range(n_out):
        tg = spine_targets_at(envs[f])
        if f in (0, n_out - 1):
            tg = {b: rest_rot[b] for b in tg}
        by_spine.append(tg)
    base_tracks = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by_spine, list(by_spine[0].keys()))
    # Shoulder (upperarm01 joint) positions per frame under the trunk.
    shoulder_tracked = {f"upperarm01.{s}" for s in ("L", "R") if f"upperarm01.{s}" in skel.name2idx}
    shoulder_pos = []
    for f in range(n_out):
        d = {b: np.array(v[f * 3 : f * 3 + 3], float) for b, v in base_tracks.items()}
        got = fk_with_deltas(skel, pose, rest_world, d, shoulder_tracked) if shoulder_tracked else {}
        shoulder_pos.append({n: got[n][1] for n in got})

    def seg_target(bone, a_name, b_name, desired_dir):
        rest_dir = _unit(ctx.pos[b_name] - ctx.pos[a_name])
        return rotation_from_to(rest_dir, desired_dir) @ rest_rot[bone]

    by_frame = []
    for f in range(n_out):
        e = envs[f]
        tg = dict(by_spine[f])
        for side in ("L", "R"):
            sh_b, el_b, wr_b = f"upperarm01.{side}", f"lowerarm01.{side}", f"wrist.{side}"
            if sh_b not in shoulder_pos[f] or el_b not in ctx.pos or wr_b not in ctx.pos:
                continue
            sh_pos = shoulder_pos[f][sh_b]
            rest_sh, rest_el, rest_wr = ctx.pos[sh_b], ctx.pos[el_b], ctx.pos[wr_b]
            mid_b = f"lowerarm02.{side}"
            has_mid = mid_b in ctx.pos
            l1 = float(np.linalg.norm(rest_el - rest_sh))
            # Circle radius elbow->wrist is the STRAIGHT rest distance,
            # and the resting forearm bend at lowerarm02 is preserved
            # rigidly (both forearm segment directions rotated by the
            # straight->forearm rotation): exact at env=0 (rest targets,
            # no first/last step spike) and exact at the peak, with the
            # wrist on its resting place every frame in between.
            l2 = float(np.linalg.norm(rest_wr - rest_el))
            to_wr = rest_wr - sh_pos
            dist = float(np.linalg.norm(to_wr))
            if dist < 1e-9 or l1 < 1e-9 or l2 < 1e-9:
                continue
            u = to_wr / dist
            # Elbow guess: rest elbow carried by the trunk pitch.
            guess = sh_pos + (axis_angle_mat_unit(ctx.side, np.radians(cum_total) * e) @ (rest_el - rest_sh))
            a = (l1 * l1 - l2 * l2 + dist * dist) / (2.0 * dist)
            h = float(np.sqrt(max(l1 * l1 - a * a, 0.0)))
            radial = guess - (sh_pos + a * u)
            radial = radial - u * float(radial @ u)
            rn = float(np.linalg.norm(radial))
            if rn < 1e-9:
                radial = _unit(rest_el - rest_sh - u * float((rest_el - rest_sh) @ u))
            else:
                radial = radial / rn
            elbow = sh_pos + a * u + h * radial
            upper_dir = _unit(elbow - sh_pos)
            fore_dir = _unit(rest_wr - elbow)
            # Rigid bend-preserving forearm: rotate both rest segment
            # directions by the rotation taking the straight rest
            # elbow->wrist direction to fore_dir.
            fore_rot = rotation_from_to(_unit(rest_wr - rest_el), fore_dir)

            def _bent(rest_a, rest_b):
                return fore_rot @ _unit(ctx.pos[rest_b] - ctx.pos[rest_a])

            tg[sh_b] = seg_target(sh_b, sh_b, el_b, upper_dir)
            tg[el_b] = seg_target(el_b, el_b, mid_b if has_mid else wr_b, _bent(el_b, mid_b if has_mid else wr_b))
            if has_mid:
                tg[mid_b] = seg_target(mid_b, mid_b, wr_b, _bent(mid_b, wr_b))
            if wr_b in rest_rot:
                tg[wr_b] = np.array(rest_rot[wr_b], float)  # hand orientation rests
        if f in (0, n_out - 1):
            tg = {b: rest_rot[b] for b in tg if b in rest_rot}
        by_frame.append(tg)
    allowed = sorted({b for tg in by_frame for b in tg})
    tracks = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by_frame, allowed)
    tracks = retarget_mod.limit_steps(tracks)
    return tracks, n_out


def _finger_delta_tracks(ctx: PersonContext, rest_rot, envs, side: str = "R"):
    """Finger tracks for pointing (PHY8): index (finger2) straightened
    against its resting bend, every other finger curled further about
    its own resting flexion axis. Delta rotvecs are in track space
    (rest_local @ R(delta)); the flexion axis at rest is converted by
    rest_world.T so the hinge travels correctly with the hand."""
    pos = ctx.pos
    wrist = pos[f"wrist.{side}"]
    out: dict[str, np.ndarray] = {}
    env_arr = np.asarray(envs, float)
    for fi in range(1, 6):
        names = [f"finger{fi}-{jj}.{side}" for jj in (1, 2, 3)]
        if any(n not in pos for n in names):
            continue
        seg_w = _unit(pos[names[0]] - wrist)
        seg1 = _unit(pos[names[1]] - pos[names[0]])
        seg2 = _unit(pos[names[2]] - pos[names[1]])
        ax1 = _unit(np.cross(seg_w, seg1)) if float(np.linalg.norm(np.cross(seg_w, seg1))) > 1e-9 else ctx.side
        ax2 = _unit(np.cross(seg1, seg2)) if float(np.linalg.norm(np.cross(seg1, seg2))) > 1e-9 else ax1
        bend1 = float(np.degrees(np.arccos(np.clip(seg_w @ seg1, -1, 1))))
        bend2 = float(np.degrees(np.arccos(np.clip(seg1 @ seg2, -1, 1))))
        if fi == 2:  # index: straighten
            angles = (-bend1, -bend2, 0.0)
        elif fi == 1:  # thumb: curl less
            angles = (25.0, 30.0, 20.0)
        else:
            angles = (35.0, 45.0, 30.0)
        for bone, axis_world, ang_deg in zip(names, (ax1, ax2, ax2), angles):
            if bone not in rest_rot or abs(ang_deg) < 1e-9:
                continue
            axis_local = rest_rot[bone].T @ axis_world
            peak = axis_local * np.radians(ang_deg)
            out[bone] = peak[None, :] * env_arr[:, None]
    return out


def _point_env(frac: float, duration: float) -> float:
    up_end = 0.30
    hold_end = min(0.75, up_end + 0.6 / max(duration, 0.1))
    if frac < up_end:
        return _smooth(0.04, up_end, frac)
    if frac < hold_end:
        return 1.0
    return 1.0 - _smooth(hold_end, 0.96, frac)


# Cosine to the chest's facing direction; below it the arm would pass through the head or trunk.
POINT_BEHIND_LIMIT = -0.2


def _point_side(ctx: PersonContext, tdir) -> str:
    """PHY14: the nearer arm for a target direction -- left when the target
    lies to the person's left (positive side component), else right. An
    exactly-forward target keeps the right arm (PHY11b behaviour)."""
    return "L" if float(np.asarray(tdir, float) @ ctx.side) > 0.0 else "R"


def _point_tracks(
    skel: Skeleton,
    pose: RestingPose,
    rest_world,
    posture: str,
    duration: float,
    seed: int,
    target_point=None,
    target_direction=None,
    point_side: str | None = None,
):
    """Point at the monitor, calculated (PHY8, no Kimodo).

    PHY14: the arm is chosen by which side the monitor is on (the nearer
    arm; point_side forces a side for the engine's retry with the other
    arm when the first misses its goal). Upper arm, forearm and hand are
    aimed along the target direction (forearm and hand in line), the wrist
    is rotated so the INDEX finger chord (wrist -> finger2-3) itself aims
    at the target, the index is straightened and the other fingers curled
    (see _finger_delta_tracks). The pose is held for ~0.6 s. If the arm's
    direction limits (converter clamps) cannot reach the aim, the closest
    achievable aim is used and the engine reports the remaining angle from
    the final tracks."""
    if target_point is None and target_direction is None:
        raise ValueError(
            "point-at-monitor requires target_point (or target_direction) from the caller; there is no default target"
        )
    ctx = PersonContext(skel, pose, rest_world, posture)
    rest_rot = {n["name"]: rest_world[i][:3, :3] for i, n in enumerate(skel.nodes)}
    shoulder_r = ctx.pos["upperarm01.R"]
    shoulder_l = ctx.pos.get("upperarm01.L", shoulder_r)
    shoulder_mid = (shoulder_r + shoulder_l) / 2.0
    if target_direction is not None:
        tdir = _unit(np.asarray(target_direction, float))
    else:
        tdir = _unit(np.asarray(target_point, float) - shoulder_mid)
    side = point_side if point_side in ("L", "R") else _point_side(ctx, tdir)
    shoulder = ctx.pos.get(f"upperarm01.{side}", shoulder_r)
    if target_point is not None:
        tdir = _unit(np.asarray(target_point, float) - shoulder)
    if float(tdir @ ctx.facing) < POINT_BEHIND_LIMIT:
        raise ValueError(
            "point target is behind the person: the monitor is behind or under the person, so they cannot point at it"
        )
    # PHY11b: a lying person cannot naturally point back over their own head
    # (the arm would have to pass the head to aim past the head end). Refuse
    # in plain words instead of serving a contorted aim. 0.85 ~ within 32 deg
    # of the head direction (torso axis).
    if posture == "lying" and float(tdir @ ctx.torso) > 0.85:
        raise ValueError(
            "monitor behind head: the monitor is behind the person's head, so they cannot point at it while lying down"
        )
    n_out = max(2, int(round(duration * retarget_mod.FPS)))
    envs = [_point_env(f / max(n_out - 1, 1), duration) for f in range(n_out)]
    wrist = ctx.pos[f"wrist.{side}"]
    elbow = ctx.pos[f"lowerarm01.{side}"]
    tip_name = next(
        (n for n in (f"finger2-3.{side}", f"finger2-2.{side}", f"finger2-1.{side}", f"finger3-3.{side}") if n in ctx.pos),
        None,
    )
    # Aim from the STRAIGHTENED index line (wrist -> finger2-1): the
    # finger tracks straighten finger2 against its resting bend, so at
    # the peak the whole index lies along wrist->finger2-1 rotated by
    # the wrist. Aiming the resting (bent) chord instead misses the
    # target by the chord-to-first-segment angle (~11 deg measured).
    if f"finger2-1.{side}" in ctx.pos:
        rest_index_dir = _unit(ctx.pos[f"finger2-1.{side}"] - wrist)
    elif tip_name:
        rest_index_dir = _unit(ctx.pos[tip_name] - wrist)
    else:
        rest_index_dir = _unit(wrist - elbow)
    rest_fore_dir = _unit(wrist - elbow)
    rest_upper_dir = _unit(elbow - shoulder)
    mid_name = f"lowerarm02.{side}" if f"lowerarm02.{side}" in ctx.pos else None
    rest_mid_dir = _unit(wrist - ctx.pos[mid_name]) if mid_name else rest_fore_dir

    def env_rot(rest_dir, peak_dir, e):
        rot = rotation_from_to(rest_dir, peak_dir)
        return rotvec_to_mat(mat_to_rotvec(rot) * e)

    # PHY11b: when lying and pointing along the body (toward the feet), the
    # arm aimed exactly along the target drags the curled fingers through
    # the thigh/blanket surface, and collision correction then scales the
    # whole arm back toward rest (measured: wrist aim degraded to 15 deg,
    # shoulder-to-tip to 19.5 deg). Elevate the ARM segments 15 deg above
    # the target line (toward the chest-facing axis) while the wrist index
    # still aims exactly at the target: the hand rides ~14 cm higher over
    # the thigh, correction leaves the aim intact, and shoulder-to-tip
    # lands ~11 deg off the target line -- inside the 15 deg in-app bar.
    arm_dir = tdir
    if posture == "lying":
        away = ctx.facing - tdir * float(tdir @ ctx.facing)
        away_norm = float(np.linalg.norm(away))
        if away_norm > 1e-6:
            away = away / away_norm
            arm_dir = _unit(tdir * np.cos(np.radians(15.0)) + away * np.sin(np.radians(15.0)))

    # PHY11b: when lying, stagger the wrist/finger rotation after the arm
    # has lifted (and undo it before the arm descends). Rotating the wrist
    # while the hand is still low sweeps the thumb through the thigh
    # capsule (measured depth 55 mm at rise frames 5-17, thumb points
    # finger1-2/1-3.R), and correction then scales the arm toward rest at
    # those frames, its slope-limited envelope destroying the hold aim.
    # At height the same rotation is clear of the thigh by >80 mm.
    if posture == "lying":
        hold_end = min(0.75, 0.30 + 0.6 / max(duration, 0.1))
        wrist_envs = [
            min(
                _smooth(0.30, 0.48, f / max(n_out - 1, 1)),
                1.0 - _smooth(hold_end, min(0.96, hold_end + 0.18), f / max(n_out - 1, 1)),
            )
            for f in range(n_out)
        ]
    else:
        wrist_envs = envs

    # PHY11b abduction detour (lying only): the resting right hand sits in
    # the corner between pad (below) and thigh capsule (medial), thumb
    # 4 mm into the capsule proxy. Lifting/rotating from there sweeps the
    # thumb through the capsule (55-62 mm over frames 5-18 and 60-84,
    # measured) and correction scales the arm back toward rest, destroying
    # the hold aim. Instead the arm peak direction is offset outward
    # (away from the midline) by up to ~35 deg during the rise and again
    # during the descent, returning to the true aim direction for the
    # hold itself.
    by_frame = []
    for f in range(n_out):
        e = envs[f]
        frac = f / max(n_out - 1, 1)
        if posture == "lying":
            bump = _smooth(0.02, 0.25, frac) * (1.0 - _smooth(0.32, 0.48, frac)) + _smooth(0.55, 0.75, frac) * (
                1.0 - _smooth(0.85, 0.98, frac)
            )
            outward = ctx.side if side == "L" else -ctx.side
            arm_dir_f = _unit(arm_dir + outward * (0.7 * bump))
        else:
            arm_dir_f = arm_dir
        tg: dict = {}
        if f"upperarm01.{side}" in rest_rot:
            tg[f"upperarm01.{side}"] = env_rot(rest_upper_dir, arm_dir_f, e) @ rest_rot[f"upperarm01.{side}"]
        if f"lowerarm01.{side}" in rest_rot:
            tg[f"lowerarm01.{side}"] = env_rot(rest_fore_dir, arm_dir_f, e) @ rest_rot[f"lowerarm01.{side}"]
        if mid_name and mid_name in rest_rot:
            tg[mid_name] = env_rot(rest_mid_dir, arm_dir_f, e) @ rest_rot[mid_name]
        if f"wrist.{side}" in rest_rot:
            tg[f"wrist.{side}"] = env_rot(rest_index_dir, tdir, wrist_envs[f]) @ rest_rot[f"wrist.{side}"]
        if f in (0, n_out - 1):
            tg = {b: rest_rot[b] for b in tg}
        by_frame.append(tg)
    tracks = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by_frame, list(by_frame[0].keys()))
    for bone, arr in _finger_delta_tracks(ctx, rest_rot, wrist_envs, side).items():
        vals = [round(float(v), 4) + 0.0 for v in arr.reshape(-1)]
        if max((abs(x) for x in vals), default=0.0) >= 0.008:
            tracks[bone] = vals
    tracks = retarget_mod.limit_steps(tracks)
    return tracks, n_out


def _env_rot_of(rest_dir, peak_dir, e):
    rot = rotation_from_to(rest_dir, peak_dir)
    return rotvec_to_mat(mat_to_rotvec(rot) * e)


def _arm_specs(ctx, side, dirs):
    """(bone, rest segment dir, peak segment dir) for one raised arm."""
    pos = ctx.pos

    def seg_spec(bone, a, b, peak):
        if bone not in pos or a not in pos or b not in pos:
            return None
        return (bone, _unit(pos[b] - pos[a]), peak)

    specs = [
        seg_spec(f"upperarm01.{side}", f"upperarm01.{side}", f"lowerarm01.{side}", dirs["upper"]),
        seg_spec(f"lowerarm01.{side}", f"lowerarm01.{side}", f"wrist.{side}", dirs["fore"]),
        seg_spec(f"lowerarm02.{side}", f"lowerarm02.{side}", f"wrist.{side}", dirs["fore"]),
    ]
    tip = next((n for n in (f"finger3-1.{side}", f"finger3-3.{side}") if n in pos), None)
    if tip is not None:
        specs.append(seg_spec(f"wrist.{side}", f"wrist.{side}", tip, dirs["hand"]))
    return [s for s in specs if s is not None]


def _raise_tracks(skel, pose, rest_world, posture, duration, seed, sides):
    """Raise one/both arms, calculated (PHY11b backup for the keyed path).

    Segment directions are the keyed path's designed peak (_raise_dirs) on
    this person; the track interpolates rest -> peak with a smooth window
    and back, exactly like _point_tracks aims its segments."""
    from keyposes import _raise_dirs

    ctx = PersonContext(skel, pose, rest_world, posture)
    rest_rot = {n["name"]: rest_world[i][:3, :3] for i, n in enumerate(skel.nodes)}
    rng = np.random.default_rng(seed)
    specs = []
    for side in sides:
        specs.extend(_arm_specs(ctx, side, _raise_dirs(ctx, side, rng)))
    n_out = max(2, int(round(duration * retarget_mod.FPS)))
    by_frame = []
    for f in range(n_out):
        frac = f / max(n_out - 1, 1)
        e = _env(frac, 0.06, 0.38, 0.62, 0.94)
        tg = {}
        for bone, rest_dir, peak_dir in specs:
            if bone in rest_rot:
                tg[bone] = _env_rot_of(rest_dir, peak_dir, e) @ rest_rot[bone]
        if f in (0, n_out - 1):
            tg = {b: rest_rot[b] for b in tg}
        by_frame.append(tg)
    tracks = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by_frame, list(by_frame[0].keys()))
    tracks = retarget_mod.limit_steps(tracks)
    return tracks, n_out


def _wave_tracks(skel, pose, rest_world, posture, duration, seed):
    """Wave, calculated (PHY11b backup): right arm raised (the keyed wave's
    designed base), forearm/hand swinging side to side about the same axis
    the keyed specs use (torso when lying, facing when seated/standing)."""
    from keyposes import _raise_dirs

    ctx = PersonContext(skel, pose, rest_world, posture)
    rest_rot = {n["name"]: rest_world[i][:3, :3] for i, n in enumerate(skel.nodes)}
    rng = np.random.default_rng(seed)
    if posture == "lying":
        out = -ctx.side

        def _elev(deg, out_amt, head_amt):
            a = np.radians(deg)
            return _unit(ctx.up * np.sin(a) + out * np.cos(a) * out_amt + ctx.torso * head_amt)

        base = {
            "upper": _elev(58, 1.0, 0.05),
            "fore": _unit(ctx.up + out * 0.15),
            "hand": _unit(ctx.up + out * 0.15),
        }
        swing_axis = ctx.torso
        tilt_max = 28.0
    else:
        base = _raise_dirs(ctx, "R", rng)
        swing_axis = ctx.facing
        tilt_max = 26.0
    base_specs = _arm_specs(ctx, "R", base)
    n_out = max(2, int(round(duration * retarget_mod.FPS)))
    by_frame = []
    for f in range(n_out):
        frac = f / max(n_out - 1, 1)
        e = _env(frac, 0.04, 0.22, 0.78, 0.97)
        window = _env(frac, 0.30, 0.38, 0.80, 0.92)
        tilt = np.radians(tilt_max) * np.sin(2 * np.pi * (frac - 0.36) / 0.28) * window
        swing = axis_angle_mat_unit(swing_axis, float(tilt))
        tg = {}
        for bone, rest_dir, peak_dir in base_specs:
            if bone not in rest_rot:
                continue
            peak = peak_dir if bone.startswith("upperarm") else swing @ peak_dir
            tg[bone] = _env_rot_of(rest_dir, peak, e) @ rest_rot[bone]
        if f in (0, n_out - 1):
            tg = {b: rest_rot[b] for b in tg}
        by_frame.append(tg)
    tracks = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by_frame, list(by_frame[0].keys()))
    tracks = retarget_mod.limit_steps(tracks)
    return tracks, n_out


CALCULATED_IDS = (
    "turn-head",
    "turn-head-left",
    "turn-head-right",
    "shrug",
    "deep-breath",
    "lean-forward",
    "point-at-monitor",
    "raise-right-arm",
    "raise-left-arm",
    "raise-both-arms",
    "wave",
)


def build_tracks(
    movement_id: str,
    skel: Skeleton,
    pose: RestingPose,
    rest_world,
    posture: str,
    duration: float,
    seed: int,
    target_point=None,
    target_direction=None,
    point_side: str | None = None,
):
    """Tracks for a calculated movement.

    Returns (tracks, frames, translations) -- translations is None for
    every movement except deep-breath (PHY14 bounded translation track)."""
    if movement_id == "deep-breath":
        return _breath_tracks(skel, pose, rest_world, posture, duration, seed)
    if movement_id in ("raise-right-arm", "raise-left-arm", "raise-both-arms"):
        sides = {"raise-right-arm": ["R"], "raise-left-arm": ["L"], "raise-both-arms": ["L", "R"]}[movement_id]
        tracks, frames = _raise_tracks(skel, pose, rest_world, posture, duration, seed, sides)
        return tracks, frames, None
    if movement_id == "wave":
        tracks, frames = _wave_tracks(skel, pose, rest_world, posture, duration, seed)
        return tracks, frames, None
    if movement_id == "lean-forward":
        tracks, frames = _lean_tracks(skel, pose, rest_world, posture, duration, seed)
        return tracks, frames, None
    if movement_id == "point-at-monitor":
        tracks, frames = _point_tracks(
            skel,
            pose,
            rest_world,
            posture,
            duration,
            seed,
            target_point=target_point,
            target_direction=target_direction,
            point_side=point_side,
        )
        return tracks, frames, None
    ctx = PersonContext(skel, pose, rest_world, posture)
    rng_np = np.random.default_rng(seed)
    rng = {"amp": float(rng_np.uniform(0.97, 1.05)), "phase": float(rng_np.random())}
    n_out = max(2, int(round(duration * retarget_mod.FPS)))
    rest_rot = {n["name"]: rest_world[i][:3, :3] for i, n in enumerate(skel.nodes)}
    by_frame = []
    for f in range(n_out):
        frac = f / max(n_out - 1, 1)
        local = movement_targets(movement_id, ctx, frac, rng)
        targets = {b: r @ rest_rot[b] for b, r in local.items() if b in rest_rot}
        if f in (0, n_out - 1):
            targets = {b: rest_rot[b] for b in targets}
        by_frame.append(targets)
    allowed = list(by_frame[0].keys()) if by_frame else []
    tracks = retarget_mod.world_targets_to_tracks(skel, pose, rest_world, by_frame, allowed)
    tracks = retarget_mod.limit_steps(tracks)
    return tracks, n_out, None
