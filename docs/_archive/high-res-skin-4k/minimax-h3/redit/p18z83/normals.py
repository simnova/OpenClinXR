"""Item 18z83: body NORMAL accessors at the inner canthus of a shipped GLB (mesh space, no skinning).

  python3 redit/p18z83/normals.py <glb> [radius_mm]

Per eye: the medial-most globe vertex is the canthus point; body (mpfb_skin_*) corners within radius are
welded by position (1e-6 m). Reports per weld: corners, distinct normals (dot < 0.9999), the widest angle
between incident face normals (the 60-deg weld rule in materialize apply_body_auto_smooth_normals), and the
largest angle between a corner normal and its face normal (flat corners sit at 0).
"""
import json
import struct
import sys
from collections import defaultdict

import numpy as np

COMP = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

raw = open(sys.argv[1], "rb").read()
R = float(sys.argv[2]) / 1000 if len(sys.argv) > 2 else 0.008
jl = struct.unpack("<I", raw[12:16])[0]
js = json.loads(raw[20:20 + jl])
blob = raw[20 + jl + 8:]


def acc(i):
    a = js["accessors"][i]
    bv = js["bufferViews"][a["bufferView"]]
    dt, n = COMP[a["componentType"]], NC[a["type"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    sz = n * np.dtype(dt).itemsize
    st = bv.get("byteStride", 0) or sz
    rows = np.frombuffer(blob, np.uint8, (a["count"] - 1) * st + sz, off)
    rows = np.lib.stride_tricks.as_strided(rows, (a["count"], sz), (st, 1)).copy()
    return rows.view(dt).reshape(-1, n).astype(np.float64 if dt == np.float32 else np.int64)


mats = js["materials"]
body, eye = [], []
for m in js["meshes"]:
    for p in m["primitives"]:
        name = mats[p["material"]].get("name", "") if "material" in p else ""
        if name.lower().startswith("mpfb_skin_"):
            body.append((m["name"], name, p))
        elif name.lower().startswith("mat_makeclothes_library_eyes"):
            eye.append(p)
ep = np.vstack([acc(p["attributes"]["POSITION"]) for p in eye])
mx = np.median(ep[:, 0])
res = {"glb": sys.argv[1], "radius_mm": R * 1000,
       "body_prims": [(b[0], js["accessors"][b[2]["attributes"]["POSITION"]]["count"],
                       js["accessors"][b[2]["indices"]]["count"] // 3) for b in body], "eyes": []}
for side in (ep[ep[:, 0] < mx], ep[ep[:, 0] >= mx]):
    midline = 0.0
    c = side[np.argmin(np.abs(side[:, 0] - midline))]
    welds = defaultdict(list)  # key -> [(corner normal, face normal)]
    for _, _, p in body:
        P = acc(p["attributes"]["POSITION"])
        N = acc(p["attributes"]["NORMAL"])
        I = acc(p["indices"]).reshape(-1, 3)
        near = np.linalg.norm(P - c, axis=1) < R
        tri = I[near[I].any(1)]
        fn = np.cross(P[tri[:, 1]] - P[tri[:, 0]], P[tri[:, 2]] - P[tri[:, 0]])
        fn /= np.linalg.norm(fn, axis=1, keepdims=True) + 1e-30
        for t, f in zip(tri, fn):
            for v in t:
                if near[v]:
                    welds[tuple(np.round(P[v] / 1e-6).astype(int))].append((N[v], f))
    edges = []
    for _, _, p in body:
        P = acc(p["attributes"]["POSITION"])
        I = acc(p["indices"]).reshape(-1, 3)
        tri = I[(np.linalg.norm(P - c, axis=1) < R)[I].all(1)]
        edges += list(np.linalg.norm(P[tri] - P[np.roll(tri, 1, 1)], axis=2).ravel())
    rows = []
    for k, cs in welds.items():
        ns = np.array([x[0] for x in cs])
        fs = np.array([x[1] for x in cs])
        distinct = 1 + sum(1 for i in range(1, len(ns)) if min(float(ns[i] @ ns[j]) for j in range(i)) < 0.9999)
        spread = np.degrees(np.arccos(np.clip(fs @ fs.T, -1, 1))).max()
        dev = np.degrees(np.arccos(np.clip(np.einsum("ij,ij->i", ns, fs), -1, 1))).max()
        rows.append((distinct, spread, dev))
    rows = np.array(rows)
    res["eyes"].append({
        "canthus_m": [round(float(x), 4) for x in c], "welds": len(rows),
        "edge_mm_p50_max": [round(float(np.median(edges)) * 1000, 1), round(float(max(edges)) * 1000, 1)],
        "split_welds": int((rows[:, 0] > 1).sum()),
        "spread_ge_60": int((rows[:, 1] >= 60).sum()),
        "spread_p50_p90_max": [round(float(np.percentile(rows[:, 1], q)), 1) for q in (50, 90, 100)],
        "flat_welds_dev_lt_0.5deg": int((rows[:, 2] < 0.5).sum()),
        "corner_vs_face_dev_p50_max": [round(float(np.percentile(rows[:, 2], 50)), 1), round(float(rows[:, 2].max()), 1)],
    })
print(json.dumps(res, indent=1))
