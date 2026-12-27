"""Kimodo SOMA clips -> per-bone local delta rotvec tracks on our rig.

Adapted from the operator demo motion-mlx.py (ACTION_BONE_MAP, scale/cap per
bone, world-aligned deltas measured from clip frame 0). Here the world deltas
are then converted to OUR rig: target world rotation = world_delta @ resting
world rotation, converted top-down to a local delta against the resting local
rotation. Output convention (declared to callers):
    local(frame) = resting_local @ R(track_rotvec)
Frame 0 and the last frame are exactly the resting pose (zero delta): the
raised-cosine envelope (demo liveMotionEnvelope shape) also fades in/out.
"""

from __future__ import annotations

import numpy as np
from scipy.spatial.transform import Rotation

from rig import RestingPose, Skeleton, mat_to_rotvec, q_to_mat, rotvec_to_mat

SOMA = {
    "Hips": 0, "Spine1": 1, "Spine2": 2, "Chest": 3, "Neck": 4, "Head": 6,
    "LeftShoulder": 11, "LeftArm": 12, "LeftForeArm": 13, "LeftHand": 14,
    "RightShoulder": 39, "RightArm": 40, "RightForeArm": 41, "RightHand": 42,
}

# mpfb_bone -> (soma_name, scale, max_deg); copied from the operator demo.
ACTION_BONE_MAP = {
    "spine01": ("Spine1", 0.75, 22.0),
    "spine02": ("Spine2", 0.85, 25.0),
    "spine03": ("Chest", 0.55, 25.0),
    "spine04": ("Chest", 0.55, 25.0),
    "neck02": ("Neck", 0.45, 22.0),
    "neck03": ("Neck", 0.45, 22.0),
    "head": ("Head", 0.85, 32.0),
    "shoulder01.L": ("LeftShoulder", 0.85, 22.0),
    "shoulder01.R": ("RightShoulder", 0.85, 22.0),
    "upperarm01.L": ("LeftArm", 0.95, 78.0),
    "upperarm01.R": ("RightArm", 0.95, 78.0),
    "lowerarm01.L": ("LeftForeArm", 0.95, 75.0),
    "lowerarm01.R": ("RightForeArm", 0.95, 75.0),
    "wrist.L": ("LeftHand", 0.85, 40.0),
    "wrist.R": ("RightHand", 0.85, 40.0),
}


def _extract_rot_mats(clip) -> tuple[np.ndarray, np.ndarray, float]:
    fps = float(getattr(clip, "fps", 30.0) or 30.0)
    lrot = getattr(clip, "local_rot_mats", None)
    grot = getattr(clip, "global_rot_mats", None)
    if isinstance(clip, dict):
        lrot = clip.get("local_rot_mats", lrot)
        grot = clip.get("global_rot_mats", grot)
        fps = float(clip.get("fps", fps) or 30.0)
    if lrot is None or grot is None:
        raise ValueError("kimodo clip missing local_rot_mats/global_rot_mats")
    l_np = np.asarray(lrot, dtype=np.float64)
    g_np = np.asarray(grot, dtype=np.float64)
    if l_np.ndim == 4:
        l_np = l_np[0] if l_np.shape[0] == 1 else l_np
    if g_np.ndim == 4:
        g_np = g_np[0] if g_np.shape[0] == 1 else g_np
    if l_np.ndim == 5:
        l_np = l_np[0]
    if g_np.ndim == 5:
        g_np = g_np[0]
    return l_np, g_np, fps


def clip_to_world_deltas(clip) -> tuple[dict[str, np.ndarray], float]:
    """SOMA clip -> {soma_name: rotvec [T,3]} world-aligned deltas from frame 0."""
    lrot, grot, fps = _extract_rot_mats(clip)
    if int(lrot.shape[0]) < 4:
        raise ValueError(f"clip too short: {lrot.shape[0]} frames")
    out: dict[str, np.ndarray] = {}
    for soma_name, idx in SOMA.items():
        r0 = lrot[0, idx]
        rg0 = grot[0, idx]
        dl = np.einsum("ij,tjk->tik", r0.T, lrot[:, idx])
        dw = np.einsum("ij,tjk,lk->til", rg0, dl, rg0)
        out[soma_name] = Rotation.from_matrix(dw).as_rotvec()
    return out, fps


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


def _resample(rv: np.ndarray, n_out: int) -> np.ndarray:
    t_len = int(rv.shape[0])
    if t_len == n_out:
        return rv.copy()
    src = np.arange(t_len, dtype=np.float64)
    dst = np.linspace(0.0, t_len - 1, n_out)
    return np.stack([np.interp(dst, src, rv[:, c]) for c in range(3)], axis=-1)


def build_tracks(
    world_deltas: dict[str, np.ndarray],
    fps_in: float,
    skel: Skeleton,
    pose: RestingPose,
    rest_world: list[np.ndarray],
    allowed_bones: list[str] | None,
    duration: float,
    fps_out: float = 30.0,
) -> tuple[dict[str, list[float]], int]:
    """World deltas (per SOMA name) -> local delta rotvec tracks on our rig."""
    n_out = max(2, int(round(duration * fps_out)))
    allowed = set(allowed_bones) if allowed_bones is not None else set(ACTION_BONE_MAP)
    # Per-bone scaled/capped world rotvecs, resampled to fps_out.
    world_rv: dict[str, np.ndarray] = {}
    for mpfb, (soma_name, scale, max_deg) in ACTION_BONE_MAP.items():
        if mpfb not in allowed:
            continue
        rv = _resample(np.asarray(world_deltas[soma_name], float), n_out) * scale
        max_rad = np.radians(max_deg)
        mag = np.linalg.norm(rv, axis=-1, keepdims=True)
        rv = np.where(mag > max_rad, rv * (max_rad / np.maximum(mag, 1e-8)), rv)
        world_rv[mpfb] = rv
    rest_local = pose.local_mats(skel)
    # Nodes whose world rotation this frame depends on: allowed bones plus
    # every ancestor of an allowed bone (unallowed intermediates keep their
    # resting local under the moved parent world).
    present = [b for b in world_rv if b in skel.name2idx]
    needed: set[int] = set()
    for bone in present:
        i = skel.name2idx[bone]
        while i >= 0:
            needed.add(i)
            i = skel.nodes[i]["parent"]
    ordered_idx = sorted(needed, key=lambda i: skel.depth[i])
    tracks: dict[str, list[float]] = {b: [] for b in present}
    for f in range(n_out):
        env = envelope(f / fps_out, duration)
        cur_world: dict[int, np.ndarray] = {}
        for idx in ordered_idx:
            bone = skel.nodes[idx]["name"]
            parent = skel.nodes[idx]["parent"]
            if parent in cur_world:
                parent_w = cur_world[parent]
            elif parent >= 0:
                parent_w = rest_world[parent][:3, :3]
            else:
                parent_w = np.eye(3)
            if bone in world_rv:
                target_w = rotvec_to_mat(world_rv[bone][f] * env) @ rest_world[idx][:3, :3]
                cur_world[idx] = target_w
                local_now = parent_w.T @ target_w
                delta = mat_to_rotvec(rest_local[idx].T @ local_now)
                vals = [round(float(v), 4) + 0.0 for v in delta]  # +0.0 kills -0.0
                tracks[bone].extend(vals)
            else:
                cur_world[idx] = parent_w @ rest_local[idx]
    for bone in list(tracks):
        if tracks[bone]:
            tracks[bone][0:3] = [0.0, 0.0, 0.0]
            tracks[bone][-3:] = [0.0, 0.0, 0.0]
    # Drop bones that never move (keeps payload small, like the demo).
    tracks = {b: v for b, v in tracks.items() if max((abs(x) for x in v), default=0.0) >= 0.008}
    return tracks, n_out
