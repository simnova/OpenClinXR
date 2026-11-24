"""Compare two GLBs: JSON differences by key path, per-image sha, bufferView alignment. Usage: cmp.py a.glb b.glb"""
import hashlib
import json
import struct
import sys
from pathlib import Path


def read(p):
    b = Path(p).read_bytes()
    jl = struct.unpack("<I", b[12:16])[0]
    doc = json.loads(b[20:20 + jl])
    bl = struct.unpack("<I", b[20 + jl:24 + jl])[0]
    return doc, b[28 + jl:28 + jl + bl]


def walk(a, b, path=""):
    if type(a) is not type(b):
        print("TYPE", path, a if not isinstance(a, (dict, list)) else "", b if not isinstance(b, (dict, list)) else "")
    elif isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                print("KEY", path + "/" + k, k in a, k in b)
            else:
                walk(a[k], b[k], path + "/" + k)
    elif isinstance(a, list):
        if len(a) != len(b):
            print("LEN", path, len(a), len(b))
        for i, (x, y) in enumerate(zip(a, b)):
            walk(x, y, f"{path}/{i}")
    elif a != b:
        print("VAL", path, a, b)


da, ba = read(sys.argv[1])
db, bb = read(sys.argv[2])
walk(da, db)
for i, (x, y) in enumerate(zip(da["images"], db["images"])):
    va, vb = da["bufferViews"][x["bufferView"]], db["bufferViews"][y["bufferView"]]
    ha = hashlib.sha256(ba[va.get("byteOffset", 0):va.get("byteOffset", 0) + va["byteLength"]]).hexdigest()[:12]
    hb = hashlib.sha256(bb[vb.get("byteOffset", 0):vb.get("byteOffset", 0) + vb["byteLength"]]).hexdigest()[:12]
    print("image", i, x.get("name"), ha, hb)
for name, d in (("a", da), ("b", db)):
    acc_views = {a["bufferView"] for a in d.get("accessors", []) if "bufferView" in a}
    bad = [j for j in acc_views if d["bufferViews"][j].get("byteOffset", 0) % 4]
    print(name, "accessor views", len(acc_views), "misaligned", len(bad))
print("bin equal", ba == bb, len(ba), len(bb))
