"""Item 18z87: accessor diff of two GLBs (mesh/primitive/attribute/target), plus top-level JSON keys.
  python3 redit/p18z87/cmp.py <a.glb> <b.glb>   (from the station dir)"""
import hashlib
import json
import struct
import sys

CS = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def parse(p):
    raw = open(p, "rb").read()
    jl = struct.unpack("<I", raw[12:16])[0]
    bl = struct.unpack("<I", raw[20 + jl:24 + jl])[0]
    return json.loads(raw[20:20 + jl]), raw[28 + jl:28 + jl + bl]


def acc(d, b, i):
    a = d["accessors"][i]
    if "bufferView" not in a and "sparse" not in a:
        return "zeros", a["count"], json.dumps(a, sort_keys=True)
    if "bufferView" not in a:
        sp = a["sparse"]
        parts = []
        for part in ("indices", "values"):
            bv = d["bufferViews"][sp[part]["bufferView"]]
            o = bv.get("byteOffset", 0) + sp[part].get("byteOffset", 0)
            parts.append(b[o:o + bv["byteLength"] - sp[part].get("byteOffset", 0)])
        meta = {k: v for k, v in a.items() if k != "sparse"}
        return hashlib.md5(b"".join(parts)).hexdigest()[:8], a["count"], json.dumps(meta, sort_keys=True)
    bv = d["bufferViews"][a["bufferView"]]
    sz = NC[a["type"]] * CS[a["componentType"]]
    st = bv.get("byteStride", 0) or sz
    o = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    meta = {k: v for k, v in a.items() if k not in ("bufferView", "byteOffset")}
    return hashlib.md5(b"".join(b[o + k * st:o + k * st + sz] for k in range(a["count"]))).hexdigest()[:8], a["count"], json.dumps(meta, sort_keys=True)


A, B = parse(sys.argv[1]), parse(sys.argv[2])
print("accessors", len(A[0]["accessors"]), len(B[0]["accessors"]), "bin", len(A[1]), len(B[1]))
for k in sorted(set(A[0]) | set(B[0])):
    if k not in ("accessors", "bufferViews", "buffers", "meshes") and A[0].get(k) != B[0].get(k):
        print("DIFF key", k)
for i, (ia, ib) in enumerate(zip(A[0].get("images", []), B[0].get("images", []))):
    va, vb = A[0]["bufferViews"][ia["bufferView"]], B[0]["bufferViews"][ib["bufferView"]]
    da = A[1][va.get("byteOffset", 0):va.get("byteOffset", 0) + va["byteLength"]]
    db = B[1][vb.get("byteOffset", 0):vb.get("byteOffset", 0) + vb["byteLength"]]
    if da != db or {k: v for k, v in ia.items() if k != "bufferView"} != {k: v for k, v in ib.items() if k != "bufferView"}:
        print("image", i, ia.get("name"), hashlib.sha256(da).hexdigest()[:12], len(da), hashlib.sha256(db).hexdigest()[:12], len(db))
for ma, mb in zip(A[0]["meshes"], B[0]["meshes"]):
    n = ma["name"][-34:]
    if {k: v for k, v in ma.items() if k != "primitives"} != {k: v for k, v in mb.items() if k != "primitives"}:
        print("mesh meta", n)
    for pi, (pa, pb) in enumerate(zip(ma["primitives"], mb["primitives"])):
        if {k: v for k, v in pa.items() if k not in ("attributes", "targets", "indices")} != \
                {k: v for k, v in pb.items() if k not in ("attributes", "targets", "indices")}:
            print(n, pi, "prim meta")
        for at in pa["attributes"]:
            x, y = acc(*A, pa["attributes"][at]), acc(*B, pb["attributes"][at])
            if x != y:
                print(n, pi, at, x[:2], y[:2], "meta differs" if x[2] != y[2] else "")
        if len(pa.get("targets", [])) != len(pb.get("targets", [])):
            print(n, pi, "ntargets", len(pa.get("targets", [])), len(pb.get("targets", [])))
        for ti, (ta, tb) in enumerate(zip(pa.get("targets", []), pb.get("targets", []))):
            for at in ta:
                x, y = acc(*A, ta[at]), acc(*B, tb[at])
                if x != y:
                    print(n, pi, "target", ti, at, x[:2], y[:2], f"meta {x[2]} | {y[2]}" if x[2] != y[2] else "")
        if "indices" in pa and acc(*A, pa["indices"]) != acc(*B, pb["indices"]):
            print(n, pi, "indices")
