"""SOMA clips -> per-bone local delta rotvec tracks on our rig, by direction.

Transfer (PHY7): for each allowed bone with a segment (upper arm, forearm,
hand, trunk links) we match our segment's world direction to the clip's
segment direction (child joint - joint, from posed_joints) at that frame:
the minimal-arc rotation from our resting segment direction to the clip's
current direction, applied unscaled -- no demo scales or caps -- to our
bone's resting world rotation. The resting-pose difference between the
clip person and our person is removed at both ends by a raised-cosine
envelope faded to our exact resting pose at frame 0 and the last frame
(slerp between rest and target by the envelope weight). Bones without a
segment (clavicle shoulder01, neck02/03, head) transfer by full
world-rotation delta (clip global rotation relative to its rest), also
unscaled. Joint limits are clamped top-down, the wrist's twist about the
forearm line is shared with lowerarm02 (hand world rotation unchanged),
and no wrist local delta exceeds 95 degrees.

Output convention (declared to callers):
    local(frame) = resting_local @ R(track_rotvec)
"""

from __future__ import annotations

import numpy as np

from rig import (
    axis_angle_mat,
    mat_to_rotvec,
    mats_to_rotvecs_batch,
    rotation_from_to,
    rotvec_to_mat,
    rotvecs_to_mats_batch,
    slerp_mat,
)

FPS = 30.0

# Our rig child bone defining each segment direction (rest segment = child
# joint position - bone joint position on our skeleton).
OUR_SEGMENT_CHILD = {
    "upperarm01.L": "lowerarm01.L",
    "upperarm01.R": "lowerarm01.R",
    "lowerarm01.L": "wrist.L",
    "lowerarm01.R": "wrist.R",
    "lowerarm02.L": "wrist.L",
    "lowerarm02.R": "wrist.R",
    "wrist.L": "finger3-3.L",
    "wrist.R": "finger3-3.R",
    # MPFB spine numbering runs top-down (spine01 topmost, spine05 lowest,
    # parent chain root->spine05->spine04->spine03->spine02->spine01->neck01),
    # so each spine bone's segment child is the next number DOWN, and the
    # segment direction (child - bone) still points up the torso.
    "spine05": "spine04",
    "spine04": "spine03",
    "spine03": "spine02",
    "spine02": "spine01",
    "spine01": "neck01",
}
# Our bone -> (clip joint, clip child joint) segment whose direction it follows.
# SOMA spine numbering runs bottom-up (Spine1 lowest), hence the reversal.
SEGMENTS = {
    "upperarm01.L": (12, 13),
    "upperarm01.R": (40, 41),
    "lowerarm01.L": (13, 14),
    "lowerarm01.R": (41, 42),
    "lowerarm02.L": (13, 14),
    "lowerarm02.R": (41, 42),
    "wrist.L": (14, 28),
    "wrist.R": (42, 56),  # hand -> middle fingertip end
    "spine05": (0, 1),
    "spine04": (1, 2),
    "spine03": (2, 3),
    "spine02": (3, 4),
    "spine01": (4, 5),
}
# Our bone -> clip joint whose full world-rotation delta it follows.
FULL_DELTA = {
    "shoulder01.L": 11,
    "shoulder01.R": 39,
    "neck02": 4,
    "neck03": 5,
    "head": 6,
}
SOMA_PARENTS = [
    -1,
    0,
    1,
    2,
    3,
    4,
    5,
    6,
    6,
    6,
    6,
    3,
    11,
    12,
    13,
    14,
    15,
    16,
    17,
    14,
    19,
    20,
    21,
    22,
    14,
    24,
    25,
    26,
    27,
    14,
    29,
    30,
    31,
    32,
    14,
    34,
    35,
    36,
    37,
    3,
    39,
    40,
    41,
    42,
    43,
    44,
    45,
    42,
    47,
    48,
    49,
    50,
    42,
    52,
    53,
    54,
    55,
    42,
    57,
    58,
    59,
    60,
    42,
    62,
    63,
    64,
    65,
    0,
    67,
    68,
    69,
    70,
    0,
    72,
    73,
    74,
    75,
]
SOMA_NAMES = [
    "Hips",
    "Spine1",
    "Spine2",
    "Chest",
    "Neck1",
    "Neck2",
    "Head",
    "HeadEnd",
    "Jaw",
    "LeftEye",
    "RightEye",
    "LeftShoulder",
    "LeftArm",
    "LeftForeArm",
    "LeftHand",
    "LeftHandThumb1",
    "LeftHandThumb2",
    "LeftHandThumb3",
    "LeftHandThumbEnd",
    "LeftHandIndex1",
    "LeftHandIndex2",
    "LeftHandIndex3",
    "LeftHandIndex4",
    "LeftHandIndexEnd",
    "LeftHandMiddle1",
    "LeftHandMiddle2",
    "LeftHandMiddle3",
    "LeftHandMiddle4",
    "LeftHandMiddleEnd",
    "LeftHandRing1",
    "LeftHandRing2",
    "LeftHandRing3",
    "LeftHandRing4",
    "LeftHandRingEnd",
    "LeftHandPinky1",
    "LeftHandPinky2",
    "LeftHandPinky3",
    "LeftHandPinky4",
    "LeftHandPinkyEnd",
    "RightShoulder",
    "RightArm",
    "RightForeArm",
    "RightHand",
    "RightHandThumb1",
    "RightHandThumb2",
    "RightHandThumb3",
    "RightHandThumbEnd",
    "RightHandIndex1",
    "RightHandIndex2",
    "RightHandIndex3",
    "RightHandIndex4",
    "RightHandIndexEnd",
    "RightHandMiddle1",
    "RightHandMiddle2",
    "RightHandMiddle3",
    "RightHandMiddle4",
    "RightHandMiddleEnd",
    "RightHandRing1",
    "RightHandRing2",
    "RightHandRing3",
    "RightHandRing4",
    "RightHandRingEnd",
    "RightHandPinky1",
    "RightHandPinky2",
    "RightHandPinky3",
    "RightHandPinky4",
    "RightHandPinkyEnd",
    "LeftLeg",
    "LeftShin",
    "LeftFoot",
    "LeftToeBase",
    "LeftToeEnd",
    "RightLeg",
    "RightShin",
    "RightFoot",
    "RightToeBase",
    "RightToeEnd",
]

# Joint limits: max local-delta angle (degrees) from the resting local.
# Generous anatomical bounds (elbow/shoulder travel), wrist hard cap 95.
LIMITS_DEG = {
    "clavicle.L": 45.0,
    "clavicle.R": 45.0,
    "shoulder01.L": 45.0,
    "shoulder01.R": 45.0,
    "upperarm01.L": 150.0,
    "upperarm01.R": 150.0,
    "lowerarm01.L": 160.0,
    "lowerarm01.R": 160.0,
    "lowerarm02.L": 120.0,
    "lowerarm02.R": 120.0,
    "wrist.L": 95.0,
    "wrist.R": 95.0,
    "spine01": 35.0,
    "spine02": 35.0,
    "spine03": 40.0,
    "spine04": 40.0,
    "spine05": 35.0,
    "neck02": 35.0,
    "neck03": 35.0,
    "head": 70.0,
}
WRIST_LIMIT_DEG = 95.0
MAX_STEP_DEG = 9.5


def envelope(t_sec: float, duration: float, fade_in: float = 0.35, fade_out: float = 0.55) -> float:
    if duration <= 0 or t_sec <= 0 or t_sec >= duration:
        return 0.0
    fi = min(fade_in, duration * 0.4)
    fo = min(fade_out, duration * 0.4)
    if fi > 0 and t_sec < fi:
        return 0.5 * (1 - np.cos(np.pi * (t_sec / fi)))
    if fo > 0 and t_sec > duration - fo:
        return 0.5 * (1 - np.cos(np.pi * ((duration - t_sec) / fo)))
    return 1.0


def _clip_arrays(clip):
    def get(key, attr=None):
        if isinstance(clip, dict):
            return clip.get(key)
        return getattr(clip, attr or key, None)

    joints = np.asarray(get("posed_joints"), float)
    grot = np.asarray(get("global_rot_mats"), float)
    lrot = get("local_rot_mats")
    fps = float(get("fps") or 30.0)
    if joints.ndim == 4:  # [batch, T, J, 3]
        joints = joints[0]
    if grot.ndim == 5:  # [batch, T, J, 3, 3]
        grot = grot[0]
    if lrot is not None:
        lrot = np.asarray(lrot, float)
        if lrot.ndim == 5:
            lrot = lrot[0]
    parents = get("parents") or SOMA_PARENTS
    return joints, grot, lrot, fps, [int(p) for p in parents]


def _unit(v):
    v = np.asarray(v, float)
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else np.array([0.0, 1.0, 0.0])


def _share_forearm_twist(targets, dirs, rest_rot, allowed):
    """Split each wrist's twist about the forearm line with lowerarm02.

    Mirrors pose-settle/hands.py share_forearm_twist: the twist of the hand
    relative to the forearm (from the resting relative rotation) is halved
    into lowerarm02's world rotation about the forearm axis; the wrist's
    world rotation (and hand direction) does not change.
    """
    for side in ("L", "R"):
        fore = f"lowerarm01.{side}"
        mid = f"lowerarm02.{side}"
        wrist = f"wrist.{side}"
        if mid not in targets or fore not in targets or wrist not in targets:
            continue
        if mid not in allowed or mid not in rest_rot:
            continue
        u = _unit(dirs.get(fore, np.array([0.0, 1.0, 0.0])))
        rf_cur = targets[fore]
        rel_cur = rf_cur.T @ targets[wrist]
        rel_rest = rest_rot[fore].T @ rest_rot[wrist]
        delta = rel_cur @ rel_rest.T
        axis_local = _unit(rf_cur.T @ u)
        twist = float(mat_to_rotvec(delta) @ axis_local)
        if abs(twist) < 1e-9:
            continue
        targets[mid] = axis_angle_mat(u, twist / 2.0) @ targets[mid]


def world_targets_to_tracks(skel, pose, rest_world, targets_by_frame, allowed):
    """Desired world rotations per frame -> local delta rotvec tracks.

    Bones are processed top-down. A bone not in targets keeps its resting
    local under the (possibly moved) parent world. Local deltas are clamped
    to LIMITS_DEG. Frame 0 and the last frame come out exactly zero when the
    caller's targets are the resting rotations there (the envelope ensures
    this); tracks that never move are dropped.
    """
    rest_local = pose.local_mats(skel)
    rest_rot = {skel.nodes[i]["name"]: rest_world[i][:3, :3] for i in range(len(skel.nodes))}
    allowed = set(allowed)
    present = [b for b in allowed if b in skel.name2idx]
    needed: set[int] = set()
    for bone in present:
        i = skel.name2idx[bone]
        while i >= 0:
            needed.add(i)
            i = skel.nodes[i]["parent"]
    ordered = sorted(needed, key=lambda i: skel.depth[i])
    # Delta rotation matrices per bone per frame, batch-converted to
    # rotvecs at the end (the scalar path cost ~1 conversion per bone-frame).
    delta_mats: dict[str, list[np.ndarray]] = {b: [] for b in present}
    for targets in targets_by_frame:
        cur_world: dict[int, np.ndarray] = {}
        for idx in ordered:
            bone = skel.nodes[idx]["name"]
            parent = skel.nodes[idx]["parent"]
            parent_w = cur_world.get(parent)
            if parent_w is None:
                parent_w = rest_rot[skel.nodes[parent]["name"]] if parent >= 0 else np.eye(3)
            if bone in targets:
                desired = targets[bone]
                delta_mat = rest_local[idx].T @ (parent_w.T @ desired)
                limit = np.radians(LIMITS_DEG.get(bone, 90.0))
                cosang = float(np.clip((np.trace(delta_mat) - 1.0) / 2.0, -1.0, 1.0))
                ang = float(np.arccos(cosang))
                if ang > limit and ang > 1e-12:
                    delta_mat = rotvec_to_mat(mat_to_rotvec(delta_mat) * (limit / ang))
                local_actual = rest_local[idx] @ delta_mat
                cur_world[idx] = parent_w @ local_actual
                if bone in delta_mats:
                    delta_mats[bone].append(delta_mat)
            else:
                cur_world[idx] = parent_w @ rest_local[idx]
    tracks: dict[str, list[float]] = {}
    for bone, mats in delta_mats.items():
        if not mats:
            tracks[bone] = []
            continue
        rvs = mats_to_rotvecs_batch(np.stack(mats))
        tracks[bone] = [round(float(v), 4) + 0.0 for v in rvs.reshape(-1)]
    for bone in list(tracks):
        if tracks[bone]:
            tracks[bone][0:3] = [0.0, 0.0, 0.0]
            tracks[bone][-3:] = [0.0, 0.0, 0.0]
    tracks = {b: v for b, v in tracks.items() if max((abs(x) for x in v), default=0.0) >= 0.008}
    return tracks


def _max_step_fast(arr: np.ndarray) -> float:
    """Largest one-frame rotation step (rad) between rotvec rows, via
    quaternion dot products (no matrix conversions)."""
    if len(arr) < 2:
        return 0.0
    ang = np.linalg.norm(arr, axis=1)
    half = ang / 2.0
    scale = np.where(ang > 1e-12, np.sin(half) / np.maximum(ang, 1e-12), 0.0)
    quat = np.column_stack([arr * scale[:, None], np.cos(half)])
    dots = np.abs(np.sum(quat[1:] * quat[:-1], axis=1))
    return float(np.max(2.0 * np.arccos(np.clip(dots, -1.0, 1.0)))) if len(dots) else 0.0


def limit_steps(tracks: dict[str, list[float]], max_deg: float = MAX_STEP_DEG) -> dict[str, list[float]]:
    """Rate-limit one-frame local-delta steps (deg) by slerping toward the
    previous frame; frame 0 and the last frame stay exactly zero.

    PHY8: the clamp is also step-change-aware -- a step may exceed the
    previous frame's step by at most 2.5 deg (internal margin under the
    3 deg bar), so the first step out of exact rest is at most 2.5 deg
    and corrections ramp over several frames instead of one."""
    if not tracks:
        return tracks
    frames = len(next(iter(tracks.values()))) // 3
    if frames < 3:
        return tracks
    limit = np.radians(max_deg)
    accel = np.radians(2.5)
    out = {}
    for bone, vals in tracks.items():
        arr = np.asarray(vals, float).reshape(frames, 3)

        # Quick check: max step and max step-change (vector), batched.
        def _steps_ok(a):
            if len(a) < 2:
                return True
            mats = rotvecs_to_mats_batch(a)
            rel = mats[1:] @ np.transpose(mats[:-1], (0, 2, 1))
            steps = mats_to_rotvecs_batch(rel)
            degs = np.degrees(np.linalg.norm(steps, axis=1))
            if len(degs) and float(np.max(degs)) > max_deg:
                return False
            if len(steps) > 1:
                chg = np.degrees(np.linalg.norm(steps[1:] - steps[:-1], axis=1))
                if float(np.max(chg)) > 2.5:
                    return False
            return True

        if _steps_ok(arr):
            out[bone] = vals
            continue
        rots = [rotvec_to_mat(rv) for rv in arr]
        fixed = [np.eye(3)]
        prev_step = np.zeros(3)
        for i in range(1, frames):
            prev = fixed[-1]
            cur = rots[i]
            if i == frames - 1:
                fixed.append(np.eye(3))
                continue
            v = mat_to_rotvec(cur @ prev.T)
            allowed = min(limit, float(np.linalg.norm(prev_step)) + accel)
            vn = float(np.linalg.norm(v))
            if vn > allowed and vn > 1e-12:
                v = v * (allowed / vn)
            diff = v - prev_step
            dn = float(np.linalg.norm(diff))
            if dn > accel and dn > 1e-12:
                v = prev_step + diff * (accel / dn)
            vn = float(np.linalg.norm(v))
            if vn > allowed and vn > 1e-12:
                v = v * (allowed / vn)
            fixed.append(rotvec_to_mat(v) @ prev)
            prev_step = v
        arr2 = np.stack([mat_to_rotvec(r) for r in fixed])
        arr2[-1] = 0.0
        out[bone] = [round(float(v), 4) + 0.0 for v in arr2.reshape(-1)]
    return out


def build_tracks_from_clip(clip, rest_clip, skel, pose, rest_world, allowed_bones, duration):
    """Transfer a SOMA clip to our rig by segment-direction matching.

    rest_clip supplies the clip-person resting frame (its last frame); if
    None, the clip's own first frame is the reference. Returns
    (tracks, info) with info carrying frames and the largest one-frame step.
    """
    joints, grot, _lrot, _fps, _parents = _clip_arrays(clip)
    if rest_clip is not None:
        rjoints, rgrot, _rl, _rf, _rp = _clip_arrays(rest_clip)
        _rest_joints, rest_grot = rjoints[-1], rgrot[-1]
    else:
        _rest_joints, rest_grot = joints[0], grot[0]
    n_out = max(2, int(round(duration * FPS)))
    src_idx = np.clip(np.round(np.linspace(0, len(joints) - 1, n_out)).astype(int), 0, len(joints) - 1)
    allowed = set(allowed_bones or [])
    rest_rot = {n["name"]: rest_world[i][:3, :3] for i, n in enumerate(skel.nodes)}
    targets_by_frame = []
    for f in range(n_out):
        si = int(src_idx[f])
        env = envelope(f / FPS, duration)
        targets: dict[str, np.ndarray] = {}
        dirs: dict[str, np.ndarray] = {}
        for bone, (j0, j1) in SEGMENTS.items():
            if bone not in allowed or bone not in rest_rot:
                continue
            d_cur = _unit(joints[si, j1] - joints[si, j0])
            child = OUR_SEGMENT_CHILD.get(bone)
            bi = skel.name2idx.get(bone)
            ci = skel.name2idx.get(child) if child else None
            if ci is None and bone.startswith("wrist."):
                ci = skel.name2idx.get(f"finger3-1.{bone[-1]}")
            if bi is None or ci is None:
                continue
            our_rest_dir = _unit(rest_world[ci][:3, 3] - rest_world[bi][:3, 3])
            rot = rotation_from_to(our_rest_dir, d_cur)
            dirs[bone] = d_cur
            targets[bone] = rot @ rest_rot[bone]
        for bone, cj in FULL_DELTA.items():
            if bone not in allowed or bone not in rest_rot:
                continue
            delta = grot[si, cj] @ rest_grot[cj].T
            targets[bone] = delta @ rest_rot[bone]
        # dirs[lowerarm01] is already the transferred forearm world
        # direction (absolute matching), which the twist share needs.
        _share_forearm_twist(targets, dirs, rest_rot, allowed)
        blended = {}
        for bone, tgt in targets.items():
            blended[bone] = slerp_mat(rest_rot[bone], tgt, env) if env < 1.0 else tgt
        if f in (0, n_out - 1):
            for bone in blended:
                blended[bone] = rest_rot[bone]
        targets_by_frame.append(blended)
    tracks = world_targets_to_tracks(skel, pose, rest_world, targets_by_frame, allowed)
    tracks = limit_steps(tracks)
    info = {"frames": n_out}
    return tracks, info


def max_step_deg(tracks: dict[str, list[float]]) -> float:
    worst = 0.0
    for vals in tracks.values():
        arr = np.asarray(vals, float).reshape(-1, 3)
        worst = max(worst, float(np.degrees(_max_step_fast(arr))))
    return round(worst, 2)
