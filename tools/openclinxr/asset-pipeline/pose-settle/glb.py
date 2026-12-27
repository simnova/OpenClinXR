"""Minimal glTF binary reader: nodes, accessors, skinning, FK. No deps beyond numpy."""

import json, struct
import numpy as np

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NT = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}


def q_to_mat(q):
    x, y, z, w = [float(v) for v in q]
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def mat_to_q(m):
    t = np.trace(m)
    q = np.empty(4)
    if t > 0:
        s = np.sqrt(t + 1) * 2
        q[:] = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, s / 4]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = np.sqrt(1 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q[:] = [s / 4, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = np.sqrt(1 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q[:] = [(m[0, 1] + m[1, 0]) / s, s / 4, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = np.sqrt(1 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q[:] = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, s / 4, (m[1, 0] - m[0, 1]) / s]
    q /= np.linalg.norm(q)
    return q if q[3] >= 0 else -q


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array(
        [
            aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz,
        ]
    )


def qinv(q):
    return np.array([-q[0], -q[1], -q[2], q[3]]) / float(q @ q)


def rot_between(u, v):
    u = u / np.linalg.norm(u)
    v = v / np.linalg.norm(v)
    c = float(u @ v)
    if c > 1 - 1e-12:
        return np.eye(3)
    if c < -1 + 1e-9:
        a = np.array([1.0, 0, 0]) if abs(u[0]) < 0.9 else np.array([0, 1.0, 0])
        ax = np.cross(u, a)
        ax /= np.linalg.norm(ax)
        return 2 * np.outer(ax, ax) - np.eye(3)
    ax = np.cross(u, v)
    s = np.linalg.norm(ax)
    if s < 1e-12:
        return np.eye(3)
    k = ax / s
    th = np.arccos(np.clip(c, -1, 1))
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(th) * K + (1 - np.cos(th)) * (K @ K)


class GLB:
    def __init__(self, path):
        d = open(path, "rb").read()
        if d[:4] != b"glTF":
            raise ValueError("not a GLB file: " + str(path))
        ln = struct.unpack("<I", d[12:16])[0]
        self.js = json.loads(d[20 : 20 + ln])
        off = 20 + ln
        bl = struct.unpack("<I", d[off : off + 4])[0]
        self.bin = d[off + 8 : off + 8 + bl]
        self.nodes = self.js.get("nodes", [])
        self.parent = [-1] * len(self.nodes)
        self.children = []
        for i, n in enumerate(self.nodes):
            self.children.append(n.get("children", []))
            for c in n.get("children", []):
                self.parent[c] = i
        self.name2node = {n.get("name"): i for i, n in enumerate(self.nodes) if n.get("name")}
        self.local_t = [np.array(n.get("translation", [0, 0, 0]), float) for n in self.nodes]
        self.rest_q = []
        for n in self.nodes:
            if "rotation" in n:
                self.rest_q.append(np.array(n["rotation"], float))
            elif "matrix" in n:
                self.rest_q.append(mat_to_q(np.array(n["matrix"], float).reshape(4, 4, order="F")[:3, :3]))
            else:
                self.rest_q.append(np.array([0.0, 0, 0, 1]))
        self.scale = [np.array(n.get("scale", [1, 1, 1]), float) for n in self.nodes]
        self.roots = self.js["scenes"][self.js.get("scene", 0)]["nodes"]
        self.world_rest = self.fk_mats()
        self.skins = self.js.get("skins", [])
        if self.skins:
            s = self.skins[0]
            self.joint_nodes = list(s["joints"])
            ibm = self.acc(s["inverseBindMatrices"]).astype(float)
            self.ibm = {node: ibm[k].reshape(4, 4, order="F") for k, node in enumerate(self.joint_nodes)}
        else:
            self.joint_nodes = []
            self.ibm = {}

    def acc(self, i):
        a = self.js["accessors"][i]
        bv = self.js["bufferViews"][a["bufferView"]]
        dt = CT[a["componentType"]]
        n = NT[a["type"]]
        item = np.dtype(dt).itemsize * n
        stride = bv.get("byteStride", item)
        aoff = a.get("byteOffset", 0)
        avail = bv.get("byteLength", stride * a["count"]) - aoff
        need = (a["count"] - 1) * stride + item if a["count"] else 0
        raw = np.frombuffer(
            self.bin,
            np.uint8,
            count=min(avail, need) if stride != item else a["count"] * item,
            offset=bv.get("byteOffset", 0) + aoff,
        )
        if stride != item:
            st = np.lib.stride_tricks.as_strided(raw, shape=(a["count"], item), strides=(stride, 1))
            out = np.ascontiguousarray(st).view(dt).reshape(a["count"], n)
        else:
            out = raw[: a["count"] * item].view(dt).reshape(a["count"], n).copy()
        if a.get("normalized") and dt == np.uint8:
            out = out.astype(np.float32) / 255
        if a.get("normalized") and dt == np.uint16:
            out = out.astype(np.float32) / 65535
        return out

    def local_mat(self, i, q=None, t=None):
        m = np.eye(4)
        m[:3, :3] = q_to_mat(self.rest_q[i] if q is None else q) @ np.diag(self.scale[i])
        m[:3, 3] = self.local_t[i] if t is None else t
        return m

    def fk_mats(self, q_over=None, t_over=None, order=None):
        """World matrices for all nodes. q_over/t_over: node_id -> quat xyzw / vec3."""
        W = [None] * len(self.nodes)

        def rec(i, pw):
            W[i] = pw @ self.local_mat(
                i, None if q_over is None else q_over.get(i), None if t_over is None else t_over.get(i)
            )
            for c in self.children[i]:
                rec(c, W[i])

        for r in self.roots:
            rec(r, np.eye(4))
        for i in range(len(W)):
            if W[i] is None:
                W[i] = self.local_mat(i)  # unreachable safety
        return W

    def fk_quats_pos(self, q_over=None, t_over=None):
        W = self.fk_mats(q_over, t_over)
        return W, {i: (mat_to_q(W[i][:3, :3]), W[i][:3, 3].copy()) for i in range(len(W))}

    def prim(self, p):
        at = p["attributes"]
        pos = self.acc(at["POSITION"]).astype(float)
        idx = self.acc(p["indices"]).reshape(-1) if "indices" in p else np.arange(len(pos))
        joints = self.acc(at["JOINTS_0"]).astype(int) if "JOINTS_0" in at else None
        weights = self.acc(at["WEIGHTS_0"]).astype(float) if "WEIGHTS_0" in at else None
        nrm = self.acc(at["NORMAL"]).astype(float) if "NORMAL" in at else None
        return pos, idx.astype(int), joints, weights, nrm

    def mesh_nodes(self):
        return [(i, n) for i, n in enumerate(self.nodes) if "mesh" in n]

    def _combine_prims(self, mesh):
        P, I, J, W, N, off = [], [], [], [], [], 0
        for p in mesh["primitives"]:
            pos, idx, joints, weights, nrm = self.prim(p)
            P.append(pos)
            I.append(idx + off)
            off += len(pos)
            J.append(joints) if joints is not None else None
            W.append(weights) if weights is not None else None
            N.append(nrm) if nrm is not None else None
        cat = lambda L: np.vstack(L) if L and L[0] is not None else None
        return (np.vstack(P), np.concatenate(I), cat(J), cat(W), cat(N))

    def body_prim(self):
        """All primitives of the body mesh combined (skin is partitioned over prims by material).
        Returns (combined prim tuple, mesh name)."""
        for ni, n in self.mesh_nodes():
            if "skin" not in n:
                continue
            mname = self.js["meshes"][n["mesh"]].get("name", "") or n.get("name", "")
            if "body" not in mname or "low-poly" in mname:
                continue
            return self._combine_prims(self.js["meshes"][n["mesh"]]), mname
        raise ValueError("no skinned body mesh found")

    def body_volume(self):
        """Signed volume summed over all body-mesh prims (closed shells partition the surface)."""
        (pos, idx, _, _, _), _ = self.body_prim()
        tris = pos[idx.reshape(-1, 3)]
        return float(np.einsum("ij,ij->i", tris[:, 0], np.cross(tris[:, 1], tris[:, 2])).sum() / 6)

    def export_meshes(self):
        """Skinned meshes for pictured OBJ export, combined per mesh node (skip tiny face attachments)."""
        out = []
        for ni, n in self.mesh_nodes():
            if "skin" not in n:
                continue
            mname = self.js["meshes"][n["mesh"]].get("name", "") or n.get("name", "")
            if any(s in mname for s in ("low-poly", "eyebrow", "eyelash")):
                continue
            out.append((mname, self._combine_prims(self.js["meshes"][n["mesh"]])))
        return out

    def static_tris(self):
        out = []
        for ni, n in self.mesh_nodes():
            if "skin" in n:
                continue
            M = self.world_rest[ni]
            for p in self.js["meshes"][n["mesh"]]["primitives"]:
                pos, idx, _, _, _ = self.prim(p)
                v = (M[:3, :3] @ pos.T).T + M[:3, 3]
                out.append(v[idx.reshape(-1, 3)])
        return np.vstack(out) if out else np.zeros((0, 3, 3))

    def pose_verts(self, verts, joints, weights, world_mats):
        """Skin verts with given node world matrices (bind data from GLB)."""
        jm = np.array([world_mats[n] @ self.ibm[n] for n in self.joint_nodes])
        out = np.zeros_like(verts)
        vh = verts
        for k in range(joints.shape[1]):
            J = jm[joints[:, k]]
            out += weights[:, k : k + 1] * (np.einsum("nij,nj->ni", J[:, :3, :3], vh) + J[:, :3, 3])
        return out

    def pose_normals(self, normals, joints, weights, world_mats_from, world_mats_to):
        """Rotate normals by dominant-bone rotation delta (approx, for region facing)."""
        if normals is None:
            return None
        dom = joints[np.arange(len(joints)), np.argmax(weights, axis=1)]
        out = np.empty_like(normals)
        for j in np.unique(dom):
            node = self.joint_nodes[j]
            R = world_mats_to[node][:3, :3] @ world_mats_from[node][:3, :3].T
            m = dom == j
            out[m] = normals[m] @ R.T
        n = np.linalg.norm(out, axis=1, keepdims=True)
        n[n == 0] = 1
        return out / n
