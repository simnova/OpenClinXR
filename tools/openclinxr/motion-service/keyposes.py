"""Calculated peak poses for keyed movements, as Kimodo fullbody constraints.

For a keyed movement we first decide the peak on OUR person: segment
directions (upper arm, forearm, hand, trunk) built from this person's rest
frame (side / torso-up / facing / world-up) and this person's rest joint
positions and arm lengths, so e.g. a seated raise puts the wrist a
calculated amount above its resting place. Those directions are then mapped
into Kimodo's world frame (rotation between the two rest frames; both are
Y-up with the same facing convention, so this is near identity) and applied
to a Kimodo rest clip's last frame -- the person's resting pose translated
to the SOMA rig -- to build fullbody key poses: rest at frame 0, calculated
peak(s) mid-clip, rest at the last frame. Kimodo fills in between.

Wave uses several peak keys: the arm stays raised while forearm/hand
directions alternate side to side, so the fill-in swings.
"""

from __future__ import annotations

import numpy as np

from rig import RestingPose, Skeleton, axis_angle_mat, person_frame, rotation_from_to

# SOMA joint indices (see retarget.SOMA_NAMES).
SOMA = {
    "shoulder.L": 11,
    "arm.L": 12,
    "fore.L": 13,
    "hand.L": 14,
    "handend.L": 28,
    "shoulder.R": 39,
    "arm.R": 40,
    "fore.R": 41,
    "hand.R": 42,
    "handend.R": 56,
    "spine1": 1,
    "spine2": 2,
    "chest": 3,
    "neck1": 4,
    "head": 6,
    "headend": 7,
}
REST_PROMPTS = {
    "seated": "A person sits upright on a chair with both feet flat on the "
    "floor and both hands resting on their thighs, staying still.",
    "lying": "A person lies on their back on a stretcher staying perfectly still, arms resting beside their body.",
    "standing": "A person stands upright staying perfectly still, arms resting beside their body.",
}


def _unit(v):
    v = np.asarray(v, float)
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else np.array([0.0, 1.0, 0.0])


def _frame_from_points(side_v, up_v):
    up = _unit(up_v)
    side = _unit(np.asarray(side_v, float) - up * float(np.asarray(side_v, float) @ up))
    facing = _unit(np.cross(side, up))
    up = _unit(np.cross(facing, side))
    return {"side": side, "torso_up": up, "facing": facing}


def kimodo_frame(rest_joints) -> dict:
    """Person frame of a SOMA rest frame (posed_joints row)."""
    return _frame_from_points(
        rest_joints[SOMA["arm.L"]] - rest_joints[SOMA["arm.R"]], rest_joints[SOMA["neck1"]] - rest_joints[0]
    )


def map_rotation(our_frame: dict, kimodo_rest_joints) -> np.ndarray:
    """Rotation taking our world directions into Kimodo world directions.

    Both worlds are Y-up canonical (person's left ~+X, forward ~+Z when
    upright, head toward -Z when lying), so the only legitimate difference
    is a yaw about world Y. Mapping by full person frames would import the
    Kimodo rest clip's slouch (its torso leans back ~32 deg sitting) as a
    spurious pitch on every aim (measured in the PHY7 diag probe)."""
    side_k = _unit(kimodo_rest_joints[SOMA["arm.L"]] - kimodo_rest_joints[SOMA["arm.R"]])
    side_k_h = np.array([side_k[0], 0.0, side_k[2]])
    side_o = np.asarray(our_frame["side"], float)
    side_o_h = np.array([side_o[0], 0.0, side_o[2]])
    if float(np.linalg.norm(side_k_h)) < 1e-6 or float(np.linalg.norm(side_o_h)) < 1e-6:
        return np.eye(3)
    return rotation_from_to(_unit(side_o_h), _unit(side_k_h))


class PersonContext:
    def __init__(self, skel: Skeleton, pose: RestingPose, rest_world, posture: str):
        self.skel = skel
        self.pose = pose
        self.posture = posture
        frame = person_frame(skel, rest_world)
        self.frame = frame
        self.pos = frame["positions"]
        self.side = frame["side"]  # person's left
        self.torso = frame["torso_up"]  # toward the head
        self.facing = frame["facing"]
        self.up = frame["world_up"]

    def seg(self, a: str, b: str) -> float:
        return float(np.linalg.norm(self.pos[b] - self.pos[a]))

    def dir_to(self, a: str, b: str) -> np.ndarray:
        return _unit(self.pos[b] - self.pos[a])


def _raise_dirs(ctx: PersonContext, side: str, seed_rng) -> dict:
    """Desired (upperarm, forearm, hand) world directions for a raised arm."""
    out = -ctx.side if side == "R" else ctx.side  # outward for this arm
    shoulder = f"upperarm01.{side}"
    elbow = f"lowerarm01.{side}"
    wrist = f"wrist.{side}"
    lu = ctx.seg(shoulder, elbow)
    lf = ctx.seg(elbow, wrist)
    sh_pos = ctx.pos[shoulder]
    if ctx.posture == "lying":
        # Raise out of the pad plane: elevation from the pad (horizontal
        # plane) 72 deg upper arm, 82 deg forearm, slight toward-head tilt.
        def elev(deg, toward_head, out_amt):
            a = np.radians(deg)
            return _unit(ctx.up * np.sin(a) + out * np.cos(a) * out_amt + ctx.torso * toward_head)

        return {"upper": elev(72, 0.18, 1.0), "fore": elev(82, 0.12, 0.7), "hand": elev(80, 0.10, 0.6)}
    # Seated/standing: forearm plane is facing x world-up. Pick the upper-arm
    # elevation so the predicted wrist clears its resting height by ~0.38 m
    # (wrist at/above shoulder height for these rigs), forearm 22 deg steeper.
    target_y = max(ctx.pos[wrist][1] + 0.38, sh_pos[1] + 0.10)
    elev_u = np.radians(10.0)
    for _ in range(60):

        def build(eu, ef, out_amt):
            du = _unit(ctx.facing * np.cos(eu) + ctx.up * np.sin(eu) + out * out_amt * np.cos(eu))
            df = _unit(ctx.facing * np.cos(ef) + ctx.up * np.sin(ef) + out * out_amt * 0.6 * np.cos(ef))
            return du, df

        du, df = build(elev_u, elev_u + np.radians(22.0), 0.16)
        pred_y = sh_pos[1] + lu * du[1] + lf * df[1]
        err = target_y - pred_y
        if abs(err) < 0.005:
            break
        elev_u += err / max(lu + lf, 1e-6)
        elev_u = float(np.clip(elev_u, np.radians(-10.0), np.radians(70.0)))
    du, df = build(elev_u, elev_u + np.radians(22.0), 0.16)
    dh = _unit(df * 0.75 + ctx.facing * 0.45 + ctx.up * 0.35)
    return {"upper": du, "fore": df, "hand": dh}


def _arm_aims(side: str, dirs: dict) -> dict:
    return {
        SOMA[f"arm.{side}"]: (SOMA[f"fore.{side}"], dirs["upper"]),
        SOMA[f"fore.{side}"]: (SOMA[f"hand.{side}"], dirs["fore"]),
        SOMA[f"hand.{side}"]: (SOMA[f"handend.{side}"], dirs["hand"]),
    }


def _lean_aims(ctx: PersonContext, seed_rng) -> dict:
    # 58 deg at the head segment: the neck-root chord angle (the measured
    # trunk lean) is roughly half the top segment's direction change when
    # the bend is distributed, and Kimodo's fill-in undershoots the lower
    # spine aims by about half (diag-clip2 probe: 26 deg aim -> ~11 deg
    # achieved), so the lower fractions are boosted to land a waist bend
    # with the measured chord at 20+ deg.
    lean = np.radians(58.0 + float(seed_rng.uniform(-2.0, 2.0)))
    axis = ctx.side
    aims = {}
    for joint, child, frac in (
        (SOMA["spine1"], SOMA["spine2"], 0.55),
        (SOMA["spine2"], SOMA["chest"], 0.80),
        (SOMA["chest"], SOMA["neck1"], 1.0),
        (SOMA["head"], SOMA["headend"], 1.05),
    ):
        rot = axis_angle_mat(axis, lean * frac)
        aims[joint] = (child, rot @ ctx.torso)
    # Head segment direction (head -> crown) follows the lean like the trunk.
    return aims


def _point_dirs(ctx: PersonContext, target_dir: np.ndarray, side: str = "R") -> dict:
    # PHY14: outward for the pointing arm (right arm: -side, left: +side).
    outward = ctx.side if side == "L" else -ctx.side
    du = _unit(target_dir * 0.94 + outward * 0.22 - ctx.up * 0.10)
    return {"upper": du, "fore": _unit(target_dir), "hand": _unit(target_dir)}


def peak_specs(movement_id: str, ctx: PersonContext, seed: int, target_point=None, target_direction=None) -> list[dict]:
    """Key specs: [{fraction, aims_our_world: {soma_joint: (child, dir)}}]."""
    rng = np.random.default_rng(seed)
    if movement_id in ("raise-right-arm", "raise-left-arm", "raise-both-arms"):
        sides = {"raise-right-arm": ["R"], "raise-left-arm": ["L"], "raise-both-arms": ["L", "R"]}[movement_id]
        aims: dict = {}
        peak_dirs = {}
        for s in sides:
            peak_dirs[s] = _raise_dirs(ctx, s, rng)
            aims.update(_arm_aims(s, peak_dirs[s]))
        specs = [{"fraction": 0.40, "aims": aims}, {"fraction": 0.55, "aims": aims}]
        if movement_id == "raise-both-arms":
            # PHY8: intermediate parallel keys on the way up and down.
            # The peak dirs already point outward at shoulder width, but
            # Kimodo's fill-in crossed the hands over the lap between
            # rest and peak; intermediate keys interpolated from each
            # side's resting segment direction toward its peak direction
            # keep both arms rising in parallel at shoulder width.
            from rig import mat_to_rotvec as _mtrv, rotvec_to_mat as _r2m

            mid_specs = []
            for frac, w in ((0.16, 0.20), (0.26, 0.45), (0.68, 0.45), (0.80, 0.20)):
                iaims: dict = {}
                for s in sides:
                    tip = f"finger3-3.{s}" if f"finger3-3.{s}" in ctx.pos else f"finger3-1.{s}"
                    rest_dirs = {
                        "upper": _unit(ctx.pos[f"lowerarm01.{s}"] - ctx.pos[f"upperarm01.{s}"]),
                        "fore": _unit(ctx.pos[f"wrist.{s}"] - ctx.pos[f"lowerarm01.{s}"]),
                        "hand": (
                            _unit(ctx.pos[tip] - ctx.pos[f"wrist.{s}"])
                            if tip in ctx.pos
                            else _unit(ctx.pos[f"wrist.{s}"] - ctx.pos[f"lowerarm01.{s}"])
                        ),
                    }
                    idirs = {}
                    for seg, rest_dir in rest_dirs.items():
                        full_rotvec = _mtrv(rotation_from_to(rest_dir, peak_dirs[s][seg]))
                        idirs[seg] = _r2m(full_rotvec * w) @ rest_dir
                    iaims.update(_arm_aims(s, idirs))
                mid_specs.append({"fraction": frac, "aims": iaims})
            specs = mid_specs[:2] + specs + mid_specs[2:]
        return specs
    if movement_id == "wave":
        base = _raise_dirs(ctx, "R", rng)
        if ctx.posture == "lying":
            # PHY8 lying wave: hand above the chest, forearm upright,
            # swinging to the sides. The seated swing axis (facing, i.e.
            # world-up when lying) is parallel to an upright forearm and
            # produced almost no swing; lying swings about the torso
            # axis (toward the head), which tilts the upright forearm
            # toward +-side. Seated/standing wave is unchanged.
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
            tilt = 28.0
        else:
            swing_axis = ctx.facing
            tilt = 26.0
        specs = [{"fraction": 0.22, "aims": _arm_aims("R", base)}]
        for frac, tilt_deg in ((0.36, tilt), (0.50, -tilt), (0.64, tilt), (0.78, -tilt)):
            rot = axis_angle_mat(swing_axis, np.radians(tilt_deg))
            dirs = {"upper": base["upper"], "fore": rot @ base["fore"], "hand": rot @ base["hand"]}
            specs.append({"fraction": frac, "aims": _arm_aims("R", dirs)})
        return specs
    if movement_id == "point-at-monitor":
        shoulder_r = ctx.pos["upperarm01.R"]
        shoulder_mid = (shoulder_r + ctx.pos.get("upperarm01.L", shoulder_r)) / 2.0
        if target_direction is not None:
            tdir = _unit(np.asarray(target_direction, float))
        elif target_point is not None:
            tdir = _unit(np.asarray(target_point, float) - shoulder_mid)
        else:
            # PHY8: no default target. Pointing without a caller target
            # is an error, never a silently invented monitor position.
            raise ValueError(
                "point-at-monitor requires target_point (or target_direction) "
                "from the caller; there is no default target"
            )
        # PHY14: nearer arm by target side (the calculated path is the
        # production one; this keeps the keyed specs consistent).
        side = "L" if float(tdir @ ctx.side) > 0.0 else "R"
        aims = _arm_aims(side, _point_dirs(ctx, tdir, side))
        return [{"fraction": f, "aims": aims} for f in (0.35, 0.45, 0.55, 0.65)]
    if movement_id == "lean-forward":
        aims = _lean_aims(ctx, rng)
        return [{"fraction": f, "aims": aims} for f in (0.38, 0.52, 0.66)]
    raise ValueError(f"no keyed peak for movement {movement_id!r}")


def _depths(parents) -> list[int]:
    depth = [0] * len(parents)
    for i, p in enumerate(parents):
        d, j = 0, i
        while parents[j] >= 0:
            j = parents[j]
            d += 1
        depth[i] = d
    return depth


def build_constraints(rest_clip, specs: list[dict], duration: float, our_frame: dict) -> dict:
    """Fullbody Kimodo constraints: rest locals at frame 0 and the last
    frame, calculated peak locals at each spec fraction, rest root position
    throughout. rest_clip supplies the SOMA rest frame (last frame)."""
    from retarget import _clip_arrays  # local: clip shape lives there

    joints, grot, lrot, _fps, parents = _clip_arrays(rest_clip)
    if lrot is None:
        raise ValueError("rest clip has no local_rot_mats")
    j0, g0, l0 = joints[-1], grot[-1], lrot[-1]
    rot_map = map_rotation(our_frame, j0)
    n_frames = max(2, int(round(duration * 30.0)))
    order = sorted(range(len(parents)), key=lambda i: _depths(parents)[i])

    def peak_locals(aims_our: dict):
        aims = {j: (child, rot_map @ d) for j, (child, d) in aims_our.items()}
        new_global = {}
        locals_out = np.array(l0, float)
        for j in order:
            p = parents[j]
            if p >= 0 and p in new_global:
                carried = new_global[p] @ (g0[p].T @ g0[j])
            else:
                carried = np.array(g0[j], float)
            if j in aims:
                child, desired = aims[j]
                d_local = _unit(g0[j].T @ (j0[child] - j0[j]))
                cur_dir = carried @ d_local
                new_global[j] = rotation_from_to(cur_dir, desired) @ carried
            else:
                new_global[j] = carried
            if p >= 0:
                locals_out[j] = new_global[p].T @ new_global[j]
            else:
                locals_out[j] = new_global[j]
        return locals_out

    from rig import mats_to_rotvecs_batch

    frame_idx = [0]
    locals_keys = [np.array(l0, float)]
    root_pos = j0[0].tolist()
    for spec in sorted(specs, key=lambda s: s["fraction"]):
        fi = int(round(spec["fraction"] * (n_frames - 1)))
        fi = min(max(fi, 1), n_frames - 2) if n_frames > 3 else fi
        if fi in frame_idx:
            continue
        frame_idx.append(fi)
        locals_keys.append(peak_locals(spec["aims"]))
    if frame_idx[-1] != n_frames - 1:
        frame_idx.append(n_frames - 1)
        locals_keys.append(np.array(l0, float))
    key_rotvecs = [mats_to_rotvecs_batch(mats).tolist() for mats in locals_keys]
    return {
        "type": "fullbody",
        "frame_indices": frame_idx,
        "local_joints_rot": key_rotvecs,
        "root_positions": [root_pos] * len(frame_idx),
    }
