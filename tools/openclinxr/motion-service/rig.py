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
    t = float(np.trace(m))
    q = np.empty(4)
    if t > 0:
        s = np.sqrt(t + 1.0) * 2
        q[:] = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, s / 4]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = np.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q[:] = [s / 4, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = np.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q[:] = [(m[0, 1] + m[1, 0]) / s, s / 4, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = np.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q[:] = [(m[0, 2] + m[2, 0]) / s, (m[0, 1] + m[1, 0]) / s, s / 4, (m[1, 0] - m[0, 1]) / s]
    q /= np.linalg.norm(q)
    return q if q[3] >= 0 else -q


def rotvec_to_mat(r) -> np.ndarray:
    r = np.asarray(r, float)
    ang = float(np.linalg.norm(r))
    if ang < 1e-12:
        return np.eye(3)
    ax = r / ang
    k = np.array([[0, -ax[2], ax[1]], [ax[2], 0, -ax[0]], [-ax[1], ax[0], 0.0]])
    return np.eye(3) + np.sin(ang) * k + (1 - np.cos(ang)) * (k @ k)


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
        """Resting local rotation matrices per node index (scale handled in local_mat)."""
        return {i: q_to_mat(self.local_q(skel, i)) for i in range(len(skel.nodes))}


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
    current: dict[int, np.ndarray] = {}
    out: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for i in order:
        name = skel.nodes[i]["name"]
        parent = skel.nodes[i]["parent"]
        parent_world = current.get(parent, rest_world[parent] if parent >= 0 else np.eye(4))
        if parent_world is None:
            parent_world = np.eye(4)
        q = pose.local_q(skel, i)
        if name in deltas:
            local_rot = q_to_mat(q) @ rotvec_to_mat(deltas[name])
        else:
            local_rot = q_to_mat(q)
        local = np.eye(4)
        local[:3, :3] = local_rot @ np.diag(skel.nodes[i]["scale"])
        local[:3, 3] = skel.nodes[i]["t"]
        if i == skel.name2idx.get(pose.root_name) and pose.root_pos is not None:
            local[:3, 3] = pose.root_pos
        world = parent_world @ local
        current[i] = world
        if name in tracked:
            out[name] = (world[:3, :3].copy(), world[:3, 3].copy())
    return out

