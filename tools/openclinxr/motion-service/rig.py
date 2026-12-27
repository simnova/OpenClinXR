"""Rig reading and forward kinematics for our MPFB GLBs, plus resting poses.

A resting pose is the pose-settle JSON shape (openclinxr.settled-pose.v1):
{"bones": {name: [x, y, z, w] local quaternion}, "root_position_support_frame":
[x, y, z] root-node translation in the person GLB frame, "segments": [...],
"support_kind": ..., "posture": ...}. Inline dicts with the same keys work too.

FK convention for a track delta (rotvec r on bone b):
    local_rotation(frame) = resting_local_rotation(b) @ R(r)
which is the convention the service output declares. World matrices use the
GLB node hierarchy: world = parent_world @ T(local_t) R(local_q) diag(scale).
"""

from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np


def q_to_mat(q) -> np.ndarray:
    x, y, z, w = (float(v) for v in q)
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def mat_to_q(m: np.ndarray) -> np.ndarray:
    # Delegates to the verified batch extraction below. (The original
    # hand-written z-dominant branch had wrong indices and returned wrong
    # quaternions for ~28% of rotations over ~120 deg; caught by the PHY7
    # batch-equivalence test against scipy-verified round-trips.)
    q = _quats_from_mats_batch(np.asarray(m, float)[None])[0]
    return q if q[3] >= 0 else -q


def rotvec_to_mat(r) -> np.ndarray:
    r = np.asarray(r, float)
    ang = float(np.linalg.norm(r))
    if ang < 1e-12:
        return np.eye(3)
    ax = r / ang
    k = np.array([[0, -ax[2], ax[1]], [ax[2], 0, -ax[0]], [-ax[1], ax[0], 0.0]])
    return np.eye(3) + np.sin(ang) * k + (1 - np.cos(ang)) * (k @ k)


def _unit(v) -> np.ndarray:
    v = np.asarray(v, float)
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else v


def axis_angle_mat(axis, angle_rad: float) -> np.ndarray:
    """Rotation matrix about a world axis (Rodrigues)."""
    return rotvec_to_mat(_unit(axis) * float(angle_rad))


def axis_angle_mat_unit(axis, angle_rad: float) -> np.ndarray:
    """axis_angle_mat for an already-unit axis (hot paths in calculated)."""
    return rotvec_to_mat(np.asarray(axis, float) * float(angle_rad))


def rotation_from_to(a, b) -> np.ndarray:
    """Minimal-arc rotation taking unit vector a to unit vector b."""
    a = _unit(a)
    b = _unit(b)
    cosang = float(np.clip(a @ b, -1.0, 1.0))
    if cosang > 1.0 - 1e-10:
        return np.eye(3)
    if cosang < -1.0 + 1e-6:
        ref = np.array([1.0, 0, 0]) if abs(a[0]) < 0.9 else np.array([0.0, 1, 0])
        axis = _unit(np.cross(a, ref))
        return axis_angle_mat(axis, np.pi)
    axis = np.cross(a, b)
    return axis_angle_mat(axis, float(np.arccos(cosang)))


def slerp_mat(a: np.ndarray, b: np.ndarray, t: float) -> np.ndarray:
    """Rotation interpolation between matrices a and b by fraction t."""
    rel = mat_to_rotvec(a.T @ b)
    return rotvec_to_mat(rel * float(t)) @ a


def rotvecs_to_mats_batch(arr: np.ndarray) -> np.ndarray:
    """Rodrigues for [T,3] rotvecs -> [T,3,3] rotation matrices."""
    arr = np.asarray(arr, float)
    ang = np.linalg.norm(arr, axis=1)
    scale = np.where(ang > 1e-12, 1.0 / np.maximum(ang, 1e-12), 0.0)
    axis = arr * scale[:, None]
    x, y, z = axis[:, 0], axis[:, 1], axis[:, 2]
    c = np.cos(ang)
    s = np.sin(ang)
    C = 1.0 - c
    mats = np.empty((len(arr), 3, 3))
    mats[:, 0, 0] = c + x * x * C
    mats[:, 0, 1] = x * y * C - z * s
    mats[:, 0, 2] = x * z * C + y * s
    mats[:, 1, 0] = y * x * C + z * s
    mats[:, 1, 1] = c + y * y * C
    mats[:, 1, 2] = y * z * C - x * s
    mats[:, 2, 0] = z * x * C - y * s
    mats[:, 2, 1] = z * y * C + x * s
    mats[:, 2, 2] = c + z * z * C
    return mats


def mats_to_rotvecs_batch(mats: np.ndarray) -> np.ndarray:
    """Rotation matrices [T,3,3] -> rotvecs [T,3] (quaternion Shepperd)."""
    mats = np.asarray(mats, float)
    quats = _quats_from_mats_batch(mats)
    neg = quats[:, 3] < 0
    quats[neg] *= -1
    sin_half = np.linalg.norm(quats[:, :3], axis=1)
    ang = 2.0 * np.arctan2(sin_half, np.clip(quats[:, 3], -1, 1))
    scale = np.where(sin_half > 1e-9, ang / np.maximum(sin_half, 1e-12), 0.0)
    return quats[:, :3] * scale[:, None]


def _quats_from_mats_batch(mats: np.ndarray) -> np.ndarray:
    """Branch-exact quaternion extraction (largest-component branch)."""
    m00, m01, m02 = mats[:, 0, 0], mats[:, 0, 1], mats[:, 0, 2]
    m10, m11, m12 = mats[:, 1, 0], mats[:, 1, 1], mats[:, 1, 2]
    m20, m21, m22 = mats[:, 2, 0], mats[:, 2, 1], mats[:, 2, 2]
    trace = m00 + m11 + m22
    quats = np.empty((len(mats), 4))
    branch = np.argmax(np.column_stack([trace, m00, m11, m22]), axis=1)
    # branch 0: trace largest
    sel = branch == 0
    if np.any(sel):
        qw = np.sqrt(np.maximum(0.0, 1.0 + trace[sel])) / 2
        d = np.maximum(4 * qw, 1e-12)
        quats[sel] = np.column_stack([
            (m21[sel] - m12[sel]) / d, (m02[sel] - m20[sel]) / d,
            (m10[sel] - m01[sel]) / d, qw])
    sel = branch == 1
    if np.any(sel):
        qx = np.sqrt(np.maximum(0.0, 1.0 + m00[sel] - m11[sel] - m22[sel])) / 2
        d = np.maximum(4 * qx, 1e-12)
        quats[sel] = np.column_stack([
            qx, (m01[sel] + m10[sel]) / d, (m02[sel] + m20[sel]) / d,
            (m21[sel] - m12[sel]) / d])
    sel = branch == 2
    if np.any(sel):
        qy = np.sqrt(np.maximum(0.0, 1.0 + m11[sel] - m00[sel] - m22[sel])) / 2
        d = np.maximum(4 * qy, 1e-12)
        quats[sel] = np.column_stack([
            (m01[sel] + m10[sel]) / d, qy, (m12[sel] + m21[sel]) / d,
            (m02[sel] - m20[sel]) / d])
    sel = branch == 3
    if np.any(sel):
        qz = np.sqrt(np.maximum(0.0, 1.0 + m22[sel] - m00[sel] - m11[sel])) / 2
        d = np.maximum(4 * qz, 1e-12)
        quats[sel] = np.column_stack([
            (m02[sel] + m20[sel]) / d, (m12[sel] + m21[sel]) / d, qz,
            (m10[sel] - m01[sel]) / d])
    norms = np.linalg.norm(quats, axis=1, keepdims=True)
    return quats / np.maximum(norms, 1e-12)


def person_frame(skel: Skeleton, rest_world: list[np.ndarray]) -> dict:
    """Right-handed person axes at rest: side (+X to person's left), torso-up
    (root -> neck, toward the head), facing (side x torso-up).

    Seated this is the usual GLB frame (facing +Z, toes confirm the sign);
    lying it gives torso-up toward the head end and facing up off the pad.
    """
    pos = {n["name"]: rest_world[i][:3, 3] for i, n in enumerate(skel.nodes)}

    def p(name, fallback):
        return pos.get(name, fallback)

    left_hip = p("upperleg01.L", pos.get("pelvis.L", np.zeros(3)))
    right_hip = p("upperleg01.R", pos.get("pelvis.R", np.zeros(3)))
    side = _unit(left_hip - right_hip)
    torso = _unit(p("neck02", left_hip) - p("root", right_hip))
    facing_raw = np.cross(side, torso)
    if float(np.linalg.norm(facing_raw)) < 1e-6:
        facing_raw = p("toe1-1.L", left_hip) - p("foot.L", left_hip)
    facing = _unit(facing_raw)
    if abs(float(torso[1])) > 0.7 and "toe1-1.L" in pos and "foot.L" in pos:
        toe = (pos["toe1-1.L"] + pos.get("toe1-1.R", pos["toe1-1.L"])) / 2
        ank = (pos["foot.L"] + pos.get("foot.R", pos["foot.L"])) / 2
        if float((toe - ank) @ facing) < 0:
            facing = -facing
    side = _unit(side - torso * float(side @ torso))
    facing = _unit(np.cross(side, torso))
    torso = _unit(np.cross(facing, side))
    return {
        "side": side, "torso_up": torso, "facing": facing,
        "world_up": np.array([0.0, 1.0, 0.0]), "positions": pos,
    }


def mat_to_rotvec(m: np.ndarray) -> np.ndarray:
    q = mat_to_q(m)
    if q[3] < 0:
        q = -q
    sin_half = float(np.linalg.norm(q[:3]))
    ang = 2.0 * np.arctan2(sin_half, float(np.clip(q[3], -1, 1)))
    if sin_half < 1e-9 or ang < 1e-12:
        return np.zeros(3)
    return q[:3] / sin_half * ang


class Skeleton:
    """Node hierarchy from a GLB (nodes only, no mesh accessors needed for FK)."""

    def __init__(self, nodes: list[dict], roots: list[int]):
        self.nodes = nodes  # each: name, parent, children, t, q (rest local), scale
        self.roots = roots
        self.name2idx = {n["name"]: i for i, n in enumerate(nodes) if n["name"]}
        self.depth = self._depths()
        self._diag_mats = [np.diag(n["scale"]) for n in nodes]
        self._all_unit_scale = all(bool(np.all(n["scale"] == 1.0)) for n in nodes)

    def _depths(self) -> list[int]:
        depth = [0] * len(self.nodes)

        def walk(i: int, d: int) -> None:
            depth[i] = d
            for c in self.nodes[i]["children"]:
                walk(c, d + 1)

        for r in self.roots:
            walk(r, 0)
        return depth

    @classmethod
    def from_glb(cls, path: str | Path) -> "Skeleton":
        raw = Path(path).read_bytes()
        if raw[:4] != b"glTF":
            raise ValueError(f"not a GLB file: {path}")
        ln = struct.unpack("<I", raw[12:16])[0]
        js = json.loads(raw[20 : 20 + ln])
        gnodes = js.get("nodes", [])
        nodes: list[dict] = []
        for idx, gn in enumerate(gnodes):
            if "rotation" in gn:
                q = np.array(gn["rotation"], float)
            elif "matrix" in gn:
                m = np.array(gn["matrix"], float).reshape(4, 4, order="F")
                q = mat_to_q(m[:3, :3])
            else:
                q = np.array([0.0, 0, 0, 1])
            nodes.append(
                {
                    "name": gn.get("name", f"node{idx}"),
                    "parent": -1,
                    "children": list(gn.get("children", [])),
                    "t": np.array(gn.get("translation", [0, 0, 0]), float),
                    "q": q,
                    "scale": np.array(gn.get("scale", [1, 1, 1]), float),
                }
            )
        for i, gn in enumerate(gnodes):
            for c in gn.get("children", []):
                nodes[c]["parent"] = i
        roots = list(js["scenes"][js.get("scene", 0)]["nodes"])
        return cls(nodes, roots)

    @classmethod
    def from_dict(cls, data: dict) -> "Skeleton":
        """Inline skeleton for tests: {"nodes": [{name, parent, translation, rotation}]}."""
        nodes: list[dict] = []
        name2idx: dict[str, int] = {}
        for i, nd in enumerate(data["nodes"]):
            name2idx[nd["name"]] = i
            nodes.append(
                {
                    "name": nd["name"],
                    "parent": -1,
                    "children": [],
                    "t": np.array(nd.get("translation", [0, 0, 0]), float),
                    "q": np.array(nd.get("rotation", [0, 0, 0, 1]), float),
                    "scale": np.ones(3),
                }
            )
        roots: list[int] = []
        for nd in data["nodes"]:
            parent = nd.get("parent")
            if parent is None:
                roots.append(name2idx[nd["name"]])
            else:
                pi = name2idx[parent]
                nodes[name2idx[nd["name"]]]["parent"] = pi
                nodes[pi]["children"].append(name2idx[nd["name"]])
        return cls(nodes, roots)

    def local_mat(self, i: int, q: np.ndarray | None = None, t: np.ndarray | None = None) -> np.ndarray:
        m = np.eye(4)
        m[:3, :3] = q_to_mat(self.nodes[i]["q"] if q is None else q) @ np.diag(self.nodes[i]["scale"])
        m[:3, 3] = self.nodes[i]["t"] if t is None else t
        return m

    def descendants(self, name: str) -> list[str]:
        out: list[str] = []

        def walk(i: int) -> None:
            for c in self.nodes[i]["children"]:
                out.append(self.nodes[c]["name"])
                walk(c)

        walk(self.name2idx[name])
        return out


class RestingPose:
    """Saved resting pose: per-bone local quaternions plus root translation."""

    def __init__(self, data: dict):
        self.raw = data
        self.bones: dict[str, np.ndarray] = {
            str(k): np.asarray(v, float) for k, v in dict(data.get("bones", {})).items()
        }
        root = data.get("root_position_support_frame", data.get("root"))
        self.root_pos = None if root is None else np.asarray(root, float)
        self.root_name = str(data.get("root_node", "root"))
        self.segments: list[dict] = list(data.get("segments", []))
        self.support_kind = str(data.get("support_kind", ""))
        self.support: dict = dict(data.get("support", {}))
        self.posture = str(data.get("posture", ""))

    @classmethod
    def load(cls, source) -> "RestingPose":
        if isinstance(source, (str, Path)):
            return cls(json.loads(Path(source).read_text()))
        return cls(dict(source))

    def local_q(self, skel: Skeleton, idx: int) -> np.ndarray:
        name = skel.nodes[idx]["name"]
        return self.bones.get(name, skel.nodes[idx]["q"])

    def local_mats(self, skel: Skeleton) -> dict[int, np.ndarray]:
        """Resting local rotation matrices per node index (scale handled in local_mat).

        Cached per skeleton on the pose object: FK runs this per frame."""
        cache = getattr(self, "_lm_cache", None)
        if cache is None:
            cache = {}
            self._lm_cache = cache
        key = id(skel)
        if key not in cache:
            cache[key] = {i: q_to_mat(self.local_q(skel, i)) for i in range(len(skel.nodes))}
        return cache[key]


def fk_all(skel: Skeleton, pose: RestingPose) -> list[np.ndarray]:
    """World matrices for every node under the resting pose (computed once)."""
    world: list[np.ndarray | None] = [None] * len(skel.nodes)
    root_idx = skel.name2idx.get(pose.root_name)

    def rec(i: int, parent_world: np.ndarray) -> None:
        if i == root_idx and pose.root_pos is not None:
            local = skel.local_mat(i, pose.local_q(skel, i), pose.root_pos)
        else:
            local = skel.local_mat(i, pose.local_q(skel, i))
        world[i] = parent_world @ local
        for c in skel.nodes[i]["children"]:
            rec(c, world[i])

    for r in skel.roots:
        rec(r, np.eye(4))
    for i in range(len(world)):
        if world[i] is None:
            world[i] = skel.local_mat(i, pose.local_q(skel, i))
    return world  # type: ignore[return-value]


def fk_with_deltas(
    skel: Skeleton,
    pose: RestingPose,
    rest_world: list[np.ndarray],
    deltas: dict[str, np.ndarray],
    tracked: set[str],
) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """World (rotation, position) for tracked bones under per-bone rotvec deltas.

    Only bones in `deltas` change their local rotation (rest @ R(delta)); every
    ancestor outside the tracked/delta set keeps its resting world matrix.
    """
    # Node visit order (tracked + deltas closed over ancestors), cached per
    # skeleton: collision evaluates FK hundreds of times with the same sets.
    cache = getattr(skel, "_fk_order_cache", None)
    if cache is None:
        cache = {}
        skel._fk_order_cache = cache
    cache_key = (frozenset(tracked), frozenset(deltas))
    order = cache.get(cache_key)
    if order is None:
        wanted: set[str] = set(tracked) | set(deltas)
        # Close over ancestors: a bone between a moved ancestor and a tracked
        # descendant must be recomputed with its resting local under the moved
        # parent world, not taken from the resting world matrices.
        stack = [skel.name2idx[n] for n in wanted if n in skel.name2idx]
        while stack:
            parent = skel.nodes[stack.pop()]["parent"]
            if parent >= 0 and skel.nodes[parent]["name"] not in wanted:
                wanted.add(skel.nodes[parent]["name"])
                stack.append(parent)
        order = sorted(
            (skel.name2idx[n] for n in wanted if n in skel.name2idx),
            key=lambda i: skel.depth[i],
        )
        cache[cache_key] = order
    rest_local = pose.local_mats(skel)
    if skel._all_unit_scale:
        # Fast path (all our GLBs and test rigs): 3x3 rotation + position
        # propagation instead of building a 4x4 local matrix per node.
        # Delta rotation matrices for all delta bones are built in one
        # batched Rodrigues call (PHY8 speed: this runs per FK frame).
        root_idx = skel.name2idx.get(pose.root_name)
        delta_mats: dict[str, np.ndarray] = {}
        if len(deltas) > 1:
            dn = [n for n in deltas if n in skel.name2idx]
            if dn:
                batch = rotvecs_to_mats_batch(
                    np.stack([np.asarray(deltas[n], float) for n in dn]))
                delta_mats = {n: batch[i] for i, n in enumerate(dn)}
        current3: dict[int, tuple[np.ndarray, np.ndarray]] = {}
        out3: dict[str, tuple[np.ndarray, np.ndarray]] = {}
        for i in order:
            name = skel.nodes[i]["name"]
            parent = skel.nodes[i]["parent"]
            if parent in current3:
                rp, pp = current3[parent]
            elif parent >= 0:
                rp = rest_world[parent][:3, :3]
                pp = rest_world[parent][:3, 3]
            else:
                rp = np.eye(3)
                pp = np.zeros(3)
            if name in delta_mats:
                rw = rp @ (rest_local[i] @ delta_mats[name])
            elif name in deltas:
                rw = rp @ (rest_local[i] @ rotvec_to_mat(deltas[name]))
            else:
                rw = rp @ rest_local[i]
            if i == root_idx and pose.root_pos is not None:
                t = pose.root_pos
            else:
                t = skel.nodes[i]["t"]
            pw = pp + rp @ t
            current3[i] = (rw, pw)
            if name in tracked:
                out3[name] = (rw.copy(), pw.copy())
        return out3
    current: dict[int, np.ndarray] = {}
    out: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for i in order:
        name = skel.nodes[i]["name"]
        parent = skel.nodes[i]["parent"]
        parent_world = current.get(parent, rest_world[parent] if parent >= 0 else np.eye(4))
        if parent_world is None:
            parent_world = np.eye(4)
        if name in deltas:
            local_rot = rest_local[i] @ rotvec_to_mat(deltas[name])
        else:
            local_rot = rest_local[i]
        local = np.eye(4)
        if skel._all_unit_scale:
            local[:3, :3] = local_rot
        else:
            local[:3, :3] = local_rot @ skel._diag_mats[i]
        local[:3, 3] = skel.nodes[i]["t"]
        if i == skel.name2idx.get(pose.root_name) and pose.root_pos is not None:
            local[:3, 3] = pose.root_pos
        world = parent_world @ local
        current[i] = world
        if name in tracked:
            out[name] = (world[:3, :3].copy(), world[:3, 3].copy())
    return out

