"""Item 18z91: read the partner's body primitives with every attribute and morph target row."""
import json
import struct
import subprocess

import numpy as np

GLB = "apps/ui-xr/public/generated-humanoids/mpfb-family-partner-adult.glb"
BASE_OBJ = "/Users/patrick/Library/Application Support/Blender/5.3/extensions/user_default/mpfb/data/3dobjs/base.obj"
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def git_glb(rev):
    return subprocess.run(["git", "show", f"{rev}:{GLB}"], capture_output=True, check=True).stdout


def parse(raw):
    jl = struct.unpack("<I", raw[12:16])[0]
    return json.loads(raw[20:20 + jl]), raw[28 + jl:]


def accessor(js, blob, i):
    a = js["accessors"][i]
    n, dt = NC[a["type"]], np.dtype(CT[a["componentType"]])
    if "bufferView" not in a:
        out = np.zeros((a["count"], n), dt)
    else:
        bv = js["bufferViews"][a["bufferView"]]
        st = bv.get("byteStride", 0) or n * dt.itemsize
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        rows = np.lib.stride_tricks.as_strided(np.frombuffer(blob, np.uint8, offset=off),
                                               (a["count"], n * dt.itemsize), (st, 1))
        out = np.ascontiguousarray(rows).view(dt).reshape(a["count"], n).copy()
    if "sparse" in a:
        sp = a["sparse"]
        ix, vv = sp["indices"], sp["values"]
        idt = np.dtype(CT[ix["componentType"]])
        bi, bvv = js["bufferViews"][ix["bufferView"]], js["bufferViews"][vv["bufferView"]]
        idx = np.frombuffer(blob, idt, sp["count"], bi.get("byteOffset", 0) + ix.get("byteOffset", 0))
        val = np.frombuffer(blob, dt, sp["count"] * n, bvv.get("byteOffset", 0) + vv.get("byteOffset", 0))
        out[idx.astype(np.int64)] = val.reshape(-1, n)
    return out


def body_prims(raw):
    """[{name, idx (n,3), cols: [(key, array)]}] with cols = attributes then targets in file order."""
    js, blob = parse(raw)
    body = next(m for m in js["meshes"] if m["name"].endswith("_body"))
    out = []
    for p in body["primitives"]:
        cols = [(k, accessor(js, blob, v)) for k, v in p["attributes"].items()]
        for ti, t in enumerate(p.get("targets", [])):
            cols += [(f"t{ti}:{k}", accessor(js, blob, v)) for k, v in t.items()]
        out.append({"name": js["materials"][p["material"]]["name"], "idx": accessor(js, blob, p["indices"]).reshape(-1, 3),
                    "cols": cols})
    return out


def records(prim):
    """One bytes record per vertex row: every attribute and target row concatenated (-0.0 read as 0.0)."""
    parts = [np.ascontiguousarray(a + np.float32(0) if a.dtype == np.float32 else a).view(np.uint8).reshape(len(a), -1)
             for _, a in prim["cols"]]
    m = np.concatenate(parts, 1)
    return [bytes(r) for r in m]


def base_polys_v():
    """Body polygons of base.obj in file order as (v, vt) index tuples."""
    polys, body = [], False
    with open(BASE_OBJ) as f:
        for line in f:
            if line.startswith("g "):
                body = line.split()[1] == "body"
            elif line.startswith("f ") and body:
                polys.append(tuple(tuple(int(x) - 1 for x in c.split("/")[:2]) for c in line.split()[1:]))
    return polys


def base_polys():
    """Body polygons of base.obj in file order: list of vt-index tuples; vt array (u, 1-v) float32."""
    vts, polys, body = [], [], False
    with open(BASE_OBJ) as f:
        for line in f:
            if line.startswith("vt "):
                _, u, v = line.split()[:3]
                vts.append((float(u), float(v)))
            elif line.startswith("g "):
                body = line.split()[1] == "body"
            elif line.startswith("f ") and body:
                polys.append(tuple(int(c.split("/")[1]) - 1 for c in line.split()[1:]))
    vt = np.array(vts, np.float32)
    vt[:, 1] = np.float32(1.0) - vt[:, 1]
    return polys, vt
