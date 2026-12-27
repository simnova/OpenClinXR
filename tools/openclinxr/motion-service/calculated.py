"""Calculated movements (no Kimodo): turn head, shrug, deep breath.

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
from rig import RestingPose, Skeleton, axis_angle_mat_unit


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


def _breath_targets(ctx: PersonContext, frac: float, amp_scale: float, phase: float):
    env = _env(frac, 0.05, 0.46, 0.66, 0.98)
    wobble = 1.0 + 0.06 * np.sin(2 * np.pi * (frac * 2.0 + phase)) * env
    e = env * amp_scale * wobble
    # Chest expansion direction: seated/standing the chest lifts back and
    # up (extension about the side axis); lying it lifts off the pad
    # (toward facing). Sign picks that motion of the trunk top.
    sign = 1.0 if ctx.posture == "lying" else -1.0
    targets = {}
    # Cumulative world rotations up the spine. MPFB spine numbering runs
    # top-down (parent chain root->spine05->spine04->spine03->spine02->
    # spine01), so shares accumulate in that order; most of the motion is
    # low (spine05/spine04) so the chest joint itself travels furthest
    # (measured bar: spine03 displacement >= 8 mm).
    cum = 0.0
    for bone, deg in (("spine05", 3.0), ("spine04", 4.0), ("spine03", 2.0),
                      ("spine02", 1.5), ("spine01", 1.5)):
        cum += np.radians(deg)
        targets[bone] = axis_angle_mat_unit(ctx.side, sign * cum * e)
    spine_cum = cum
    # Shoulders roll so the shoulder joints move with the chest lift; the
    # spine's cumulative extension is included in their world rotation
    # (the clavicles hang off spine01, the top spine bone).
    roll = np.radians(6.0) * e
    ext = axis_angle_mat_unit(ctx.side, sign * spine_cum * e)
    for side, sgn in (("L", -1.0), ("R", 1.0)):
        targets[f"shoulder01.{side}"] = ext @ axis_angle_mat_unit(ctx.torso, sgn * sign * roll)
        targets[f"upperarm01.{side}"] = ext @ axis_angle_mat_unit(
            ctx.torso, sgn * sign * roll * 2.3)
    # Chin lifts slightly on the inhale (on top of the spine extension).
    targets["neck03"] = axis_angle_mat_unit(
        ctx.side, sign * (spine_cum * e + np.radians(1.5) * e))
    targets["head"] = axis_angle_mat_unit(
        ctx.side, sign * (spine_cum * e + np.radians(3.0) * e))
    return targets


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
    if movement_id == "deep-breath":
        return _breath_targets(ctx, frac, rng["amp"], rng["phase"])
    raise ValueError(f"no calculated movement {movement_id!r}")


CALCULATED_IDS = ("turn-head", "turn-head-left", "turn-head-right", "shrug", "deep-breath")


def build_tracks(movement_id: str, skel: Skeleton, pose: RestingPose, rest_world,
                 posture: str, duration: float, seed: int):
    """Tracks for a calculated movement. Returns (tracks, frames)."""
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
    return tracks, n_out
