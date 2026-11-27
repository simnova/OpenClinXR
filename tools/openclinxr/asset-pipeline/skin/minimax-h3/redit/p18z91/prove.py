"""Item 18z91: the partner's undecimated body as the 0f460d098 rebake exported it, proven by the #695 meshopt step.
  python3 redit/p18z91/prove.py   (from redit/p18z91)
Writes glb/partner-recon.glb = 0f1d0b9c6^ with its body primitives rebuilt from the 0f1d0b9c6^ triangle pool on the
labels-0f460d098.json split (rows in exporter order: blender vertex index, NORMAL, TEXCOORD_0; triangles in base.obj
polygon order), runs optimize_glb_meshopt.mjs --simplify-ratio 0.4 --simplify-error 0.001 --simplify-only and
compares every body accessor with 0f460d098 (p18z85 levels.body_hashes, and decoded rows + indices)."""
import importlib.util
import json
import os
import struct
import subprocess
from pathlib import Path

import numpy as np

import glbio
import recon
import split

HERE = Path(__file__).parent
spec = importlib.util.spec_from_file_location("lv", HERE.parent / "p18z85" / "levels.py")
lv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lv)


def columns(pool, prim0):
    """Split pooled record bytes back into per-column arrays (layout of the source primitive 0)."""
    m = np.frombuffer(b"".join(pool.recs), np.uint8).reshape(len(pool.recs), -1)
    out, o = [], 0
    for name, a in prim0["cols"]:
        w = a.shape[1] * a.dtype.itemsize
        out.append((name, np.ascontiguousarray(m[:, o:o + w]).view(a.dtype).reshape(len(m), a.shape[1])))
        o += w
    assert o == m.shape[1]
    return out


def write(pool, labels, path):
    raw = glbio.git_glb(recon.POOL_REV)
    js, blob = glbio.parse(raw)
    blob = bytearray(blob[:js["buffers"][0]["byteLength"]])
    cols = columns(pool, glbio.body_prims(raw)[0])
    kf = pool.key(recon.ORDER)
    body = next(m for m in js["meshes"] if m["name"].endswith("_body"))

    def view(data):
        while len(blob) % 4:
            blob.append(0)
        js["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data)})
        blob.extend(data)
        return len(js["bufferViews"]) - 1

    def acc(arr, ct, typ, target=None, minmax=False):
        a = {"bufferView": view(arr.tobytes()), "componentType": ct, "count": len(arr), "type": typ}
        if target:
            js["bufferViews"][a["bufferView"]]["target"] = target
        if minmax:
            a["min"], a["max"] = arr.min(0).tolist(), arr.max(0).tolist()
        js["accessors"].append(a)
        return len(js["accessors"]) - 1

    def sparse(arr, typ):
        nz = np.flatnonzero(np.any(arr != 0, 1)).astype(np.uint32)
        a = {"componentType": 5126, "count": len(arr), "type": typ}
        if len(nz):
            a["sparse"] = {"count": len(nz), "indices": {"bufferView": view(nz.tobytes()), "componentType": 5125},
                           "values": {"bufferView": view(np.ascontiguousarray(arr[nz]).tobytes())}}
        js["accessors"].append(a)
        return len(js["accessors"]) - 1

    ctype = {np.dtype(np.float32): 5126, np.dtype(np.uint8): 5121, np.dtype(np.uint16): 5123}
    for k, p in enumerate(body["primitives"]):
        used, tris = pool.build(labels, k, kf)
        p["indices"] = acc(tris.reshape(-1).astype(np.uint32), 5125, "SCALAR", 34963)
        for name, c in cols:
            rows = c[used]
            typ = {1: "SCALAR", 2: "VEC2", 3: "VEC3", 4: "VEC4"}[c.shape[1]]
            if ":" in name:
                ti, attr = name.split(":")
                p["targets"][int(ti[1:])][attr] = sparse(rows, typ)
            else:
                p["attributes"][name] = acc(rows, ctype[c.dtype], typ, 34962, name == "POSITION")
    js["buffers"][0]["byteLength"] = len(blob)
    jb = json.dumps(js, separators=(",", ":")).encode()
    jb += b" " * (-len(jb) % 4)
    out = (struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(jb) + 8 + len(blob)) + struct.pack("<II", len(jb), 0x4E4F534A)
           + jb + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
    path.write_bytes(out)


if __name__ == "__main__":
    pool = recon.Pool()
    labels = np.array(json.loads((HERE / "labels-0f460d098.json").read_text())["label"])
    d = HERE / "glb"
    d.mkdir(exist_ok=True)
    pre, out = d / "partner-recon.glb", d / "partner-recon-ctl.glb"
    write(pool, labels, pre)
    subprocess.run(["node", "tools/openclinxr/asset-pipeline/anny/optimize_glb_meshopt.mjs", "--input", str(pre.resolve()),
                    "--output", str(out.resolve()), "--report", str((d / "recon-report.json").resolve()),
                    "--simplify-ratio", "0.4", "--simplify-error", "0.001", "--simplify-only"], cwd=lv.ROOT, check=True,
                   env={**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"}, stdout=subprocess.DEVNULL)
    ship = glbio.git_glb(split.TARGET)
    a, b = lv.body_hashes(out.read_bytes()), lv.body_hashes(ship)
    diff = sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k))
    print("body accessors", len(b), "differ", len(diff), diff[:6])
    for k, (g, w) in enumerate(zip(glbio.body_prims(out.read_bytes()), glbio.body_prims(ship))):
        rows = sum(x == y for x, y in zip(glbio.records(g), glbio.records(w)))
        print(f"prim {k} {w['name'][:40]:40s} rows {rows}/{len(glbio.records(w))} "
              f"indices equal {np.array_equal(g['idx'], w['idx'])}")
    print("prim 0 undecimated tris", int(sum(len(pool.tris[pi]) for pi in np.flatnonzero(labels == 0))))
