"""Item 18z88: are the partner's shipped body vertices (0f460d098 rebake, decimated) a subset of the last
committed undecimated body (0f1d0b9c6^)? meshopt collapses onto existing vertices, so a decimated body from the
same bake keeps exact POSITION/TEXCOORD_0 rows.
  python3 redit/p18z88/subset.py   (from the station dir)"""
import json
import struct
import subprocess

import numpy as np

GLB = "apps/ui-xr/public/generated-humanoids/mpfb-family-partner-adult.glb"
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def load(rev):
    raw = subprocess.run(["git", "show", f"{rev}:{GLB}"], capture_output=True, check=True).stdout
    jl = struct.unpack("<I", raw[12:16])[0]
    js = json.loads(raw[20:20 + jl])
    blob = raw[28 + jl:]

    def acc(i):
        a = js["accessors"][i]
        bv = js["bufferViews"][a["bufferView"]]
        n, dt = NC[a["type"]], np.dtype(CT[a["componentType"]])
        st = bv.get("byteStride", 0) or n * dt.itemsize
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        rows = np.lib.stride_tricks.as_strided(np.frombuffer(blob, np.uint8, offset=off),
                                               (a["count"], n * dt.itemsize), (st, 1))
        return np.ascontiguousarray(rows).view(dt).reshape(a["count"], n)

    body = next(m for m in js["meshes"] if m["name"].endswith("_body"))
    return [{k: acc(v) for k, v in p["attributes"].items() if k in ("POSITION", "TEXCOORD_0")}
            for p in body["primitives"]]


def key(p):
    return {tuple(r) for r in np.concatenate([p["POSITION"], p["TEXCOORD_0"]], 1).round(6).tolist()}


old = load("0f1d0b9c6^")
pool = set().union(*(key(p) for p in old))
pos_pool = {tuple(r) for p in old for r in p["POSITION"].round(5).tolist()}
uv_pool = {tuple(r) for p in old for r in p["TEXCOORD_0"].round(6).tolist()}
for rev in ("0f1d0b9c6", "0f460d098"):
    new = load(rev)
    p0 = new[0]
    k = key(p0)
    print(rev, "p0 verts", len(p0["POSITION"]), "pos+uv rows in old body", len(k & pool), "/", len(k),
          "pos only", sum(tuple(r) in pos_pool for r in p0["POSITION"].round(5).tolist()),
          "uv only", sum(tuple(r) in uv_pool for r in p0["TEXCOORD_0"].round(6).tolist()))
