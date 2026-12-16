"""Minimal glTF 2.0 binary (.glb) reader/writer — just enough for avatar intake.

Reads every mesh primitive's POSITION (and indices) into world space, plus joint world
matrices (name -> 4x4) so the head can be found, and which mesh each vertex came from
(so the body can be told from hair cards, eyebrows, eyes and clothes). Stdlib + numpy only.

Handles what web/XR exporters produce: EXT_meshopt_compression / KHR_meshopt_compression
(meshopt.py), KHR_mesh_quantization (normalized integer attributes), default morph-target
weights, and skinned meshes, which are posed by linear-blend skinning in the file's rest pose
(the glTF spec ignores a skinned mesh node's own transform; quantizing exporters fold the
dequantization into the inverse bind matrices, so raw positions are not world positions).
"""
import json
import struct

import numpy as np

import meshopt

COMPONENT = {5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def _read_glb(path):
    with open(path, "rb") as f:
        data = f.read()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        raise SystemExit(f"gltf: {path} is not a glTF 2.0 binary (.glb)")
    off, doc, binchunk = 12, None, b""
    while off < length:
        clen, ctype = struct.unpack_from("<I4s", data, off)
        chunk = data[off + 8: off + 8 + clen]
        if ctype == b"JSON":
            doc = json.loads(chunk)
        elif ctype == b"BIN\x00":
            binchunk = chunk
        off += 8 + clen
    if doc is None:
        raise SystemExit(f"gltf: {path} has no JSON chunk")
    return doc, binchunk


_VIEW_CACHE = {}


def _view_bytes(doc, binchunk, vi):
    """Bytes of a buffer view, decompressing meshopt views (cached per document)."""
    key = (id(doc), vi)
    if key in _VIEW_CACHE:
        return _VIEW_CACHE[key], 0
    bv = doc["bufferViews"][vi]
    ext = bv.get("extensions", {})
    mo = ext.get("EXT_meshopt_compression") or ext.get("KHR_meshopt_compression")
    if mo:
        if mo.get("buffer", 0) != 0:
            raise SystemExit("gltf: external buffers are not supported (use a self-contained .glb)")
        o = mo.get("byteOffset", 0)
        raw = meshopt.decode(binchunk[o:o + mo["byteLength"]], mo["count"], mo["byteStride"], mo["mode"],
                             mo.get("filter", "NONE"))
        _VIEW_CACHE[key] = raw
        return raw, 0
    if bv.get("buffer", 0) != 0:
        raise SystemExit("gltf: external buffers are not supported (use a self-contained .glb)")
    return binchunk, bv.get("byteOffset", 0)


def _accessor(doc, binchunk, idx):
    acc = doc["accessors"][idx]
    n = NCOMP[acc["type"]]
    dt = np.dtype(COMPONENT[acc["componentType"]])
    count = acc["count"]
    if "bufferView" not in acc:
        return np.zeros((count, n), dt.newbyteorder("<") if dt.itemsize > 1 else dt)
    bv = doc["bufferViews"][acc["bufferView"]]
    data, base = _view_bytes(doc, binchunk, acc["bufferView"])
    start = base + acc.get("byteOffset", 0)
    ext = bv.get("extensions", {})
    mo = ext.get("EXT_meshopt_compression") or ext.get("KHR_meshopt_compression")
    stride = (mo["byteStride"] if mo else bv.get("byteStride", 0)) or dt.itemsize * n
    raw = np.frombuffer(data, dtype=np.uint8, count=stride * (count - 1) + dt.itemsize * n, offset=start)
    rows = np.lib.stride_tricks.as_strided(raw, shape=(count, dt.itemsize * n), strides=(stride, 1))
    out = np.ascontiguousarray(rows).view(dt).reshape(count, n)
    if acc.get("normalized") and dt.kind in "iu":
        out = np.maximum(out.astype(np.float64) / np.iinfo(dt).max, -1.0)
    return out


def _node_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], float).reshape(4, 4).T  # column-major
    t = np.array(node.get("translation", [0, 0, 0]), float)
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    s = np.array(node.get("scale", [1, 1, 1]), float)
    R = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    M = np.eye(4)
    M[:3, :3] = R * s
    M[:3, 3] = t
    return M


class Avatar:
    """vertices (N,3) and triangles (M,3) in world space; joints name -> 4x4 world;
    parts: one dict per mesh primitive {name, material, v0, v1, t0, t1} (vertex/triangle ranges)."""

    def __init__(self, vertices, triangles, joints, parts=None):
        self.vertices = vertices
        self.triangles = triangles
        self.joints = joints
        self.parts = parts or [{"name": "mesh", "material": None, "v0": 0, "v1": len(vertices),
                                "t0": 0, "t1": len(triangles)}]

    def subset(self, keep):
        """Avatar made of the parts for which keep(part) is true."""
        V, T, P, vb, tb = [], [], [], 0, 0
        for p in self.parts:
            if not keep(p):
                continue
            v = self.vertices[p["v0"]:p["v1"]]
            t = self.triangles[p["t0"]:p["t1"]] - p["v0"] + vb
            V.append(v)
            T.append(t)
            P.append(dict(p, v0=vb, v1=vb + len(v), t0=tb, t1=tb + len(t)))
            vb += len(v)
            tb += len(t)
        if not V:
            return None
        return Avatar(np.vstack(V), np.vstack(T), self.joints, P)


def load(path):
    doc, binchunk = _read_glb(path)
    nodes = doc.get("nodes", [])
    world = [None] * len(nodes)
    parent = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}

    def wm(i):
        if world[i] is None:
            local = _node_matrix(nodes[i])
            world[i] = (wm(parent[i]) @ local) if i in parent else local
        return world[i]

    verts, tris, parts, base, tbase = [], [], [], 0, 0
    joints = {}
    skin_mats = []
    for si, skin in enumerate(doc.get("skins", [])):
        ibm = (_accessor(doc, binchunk, skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
               if "inverseBindMatrices" in skin else np.tile(np.eye(4), (len(skin["joints"]), 1, 1)))
        # Rest-pose skinning matrices: joint world (as the file poses it) x inverse bind.
        skin_mats.append(np.stack([wm(j) @ ibm[k] for k, j in enumerate(skin["joints"])]))
        for j in skin["joints"]:
            joints[nodes[j].get("name", f"joint{j}")] = wm(j)
    if not joints:
        # Unskinned rigs (and our test avatars): named empty nodes stand in for joints.
        for i, node in enumerate(nodes):
            if "mesh" not in node and "camera" not in node and node.get("name"):
                joints[node["name"]] = wm(i)
    materials = doc.get("materials", [])
    for i, node in enumerate(nodes):
        if "mesh" not in node:
            continue
        mesh = doc["meshes"][node["mesh"]]
        skinned = "skin" in node and node["skin"] < len(skin_mats)
        M = wm(i)
        mweights = node.get("weights", mesh.get("weights"))
        for prim in mesh["primitives"]:
            if prim.get("mode", 4) != 4 or "POSITION" not in prim["attributes"]:
                continue
            a = prim["attributes"]
            p = _accessor(doc, binchunk, a["POSITION"]).astype(np.float64)
            if mweights and any(mweights):
                for w, tgt in zip(mweights, prim.get("targets", [])):
                    if w and "POSITION" in tgt:
                        p = p + w * _accessor(doc, binchunk, tgt["POSITION"]).astype(np.float64)
            if skinned and "JOINTS_0" in a and "WEIGHTS_0" in a:
                S = skin_mats[node["skin"]]
                J = _accessor(doc, binchunk, a["JOINTS_0"]).astype(np.int64)
                W = _accessor(doc, binchunk, a["WEIGHTS_0"]).astype(np.float64)
                W = W / np.maximum(W.sum(axis=1, keepdims=True), 1e-12)
                ph = np.c_[p, np.ones(len(p))]
                q = np.zeros((len(p), 3))
                for k in range(J.shape[1]):
                    q += W[:, k:k + 1] * np.einsum("nij,nj->ni", S[J[:, k]], ph)[:, :3]
                p = q
            else:
                p = p @ M[:3, :3].T + M[:3, 3]
            if "indices" in prim:
                ix = _accessor(doc, binchunk, prim["indices"]).astype(np.int64).reshape(-1, 3)
            else:
                ix = np.arange(len(p)).reshape(-1, 3)
            mi = prim.get("material")
            parts.append({"name": mesh.get("name") or node.get("name") or f"mesh{node['mesh']}",
                          "material": materials[mi].get("name") if mi is not None and mi < len(materials) else None,
                          "v0": base, "v1": base + len(p), "t0": tbase, "t1": tbase + len(ix)})
            verts.append(p)
            tris.append(ix + base)
            base += len(p)
            tbase += len(ix)
    if not verts:
        raise SystemExit(f"gltf: {path} has no triangle meshes")
    return Avatar(np.vstack(verts), np.vstack(tris), joints, parts)


def write(path, vertices, triangles, joint_names=(), joint_positions=(), parts=None):
    """Small writer for test avatars: named meshes (parts = [(name, V, F), ...], or one mesh
    from vertices/triangles), plus unskinned joint nodes by name."""
    if parts is None:
        parts = [("body", vertices, triangles)]
    blob, views, accessors, meshes, nodes = b"", [], [], [], []
    for name, V, F in parts:
        v = np.ascontiguousarray(V, dtype="<f4")
        idt, ict = ("<u2", 5123) if len(v) < 65536 else ("<u4", 5125)
        t = np.ascontiguousarray(F, dtype=idt)
        for arr, extra in ((v, {"componentType": 5126, "count": len(v), "type": "VEC3",
                                "min": v.min(axis=0).tolist(), "max": v.max(axis=0).tolist()}),
                           (t, {"componentType": ict, "count": t.size, "type": "SCALAR"})):
            views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": arr.nbytes})
            accessors.append(dict(extra, bufferView=len(views) - 1))
            blob += arr.tobytes()
            blob += b"\x00" * ((4 - len(blob) % 4) % 4)
        meshes.append({"name": name, "primitives": [{"attributes": {"POSITION": len(accessors) - 2},
                                                     "indices": len(accessors) - 1}]})
        nodes.append({"mesh": len(meshes) - 1, "name": name})
    for n, pos in zip(joint_names, joint_positions):
        nodes.append({"name": n, "translation": [float(x) for x in pos]})
    doc = {
        "asset": {"version": "2.0", "generator": "opencloudxr hairbox"},
        "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes,
        "buffers": [{"byteLength": len(blob)}], "bufferViews": views, "accessors": accessors,
    }
    js = json.dumps(doc).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob)))
        f.write(struct.pack("<I4s", len(js), b"JSON") + js)
        f.write(struct.pack("<I4s", len(blob), b"BIN\x00") + blob)
