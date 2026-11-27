"""Rebuild an undecimated body that was never committed from the rows of an earlier undecimated body (item 18z91).
  python3 -I tools/openclinxr/asset-pipeline/humanoid-chain/body_recon.py --map <recon.json> --out <out.glb>

The map lists, per body primitive, its rows and triangles as src_prim * 65536 + index into the body mesh of the
map's `pool` revision, in the order the Blender glTF exporter wrote them (rows by blender vertex index, NORMAL,
TEXCOORD_0; triangles by polygon). Every other mesh, node and material is the pool revision's. Float -0.0 is
written as 0.0 and morph targets are sparse over their non-zero rows, as in the pool. Proof for
partner-body-recon-0f460d098.json: optimize_glb_meshopt.mjs --simplify-ratio 0.4 --simplify-error 0.001
--simplify-only on the output equals 0f460d098 on every body accessor (redit/p18z91/prove.py)."""
import argparse
import json
import struct
import subprocess
from pathlib import Path

GH = "apps/ui-xr/public/generated-humanoids"
CS = {5121: 1, 5123: 2, 5125: 4, 5126: 4}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True,
                           check=True).stdout.strip())


def parse(raw):
    jl = struct.unpack("<I", raw[12:16])[0]
    doc = json.loads(raw[20:20 + jl])
    bl = struct.unpack("<I", raw[20 + jl:24 + jl])[0]
    return doc, bytes(raw[28 + jl:28 + jl + bl])


def elements(doc, blob, i):
    """Accessor i as a list of per-element byte strings (dense; sparse applied over zeros)."""
    a = doc["accessors"][i]
    sz = NC[a["type"]] * CS[a["componentType"]]
    if "bufferView" in a:
        bv = doc["bufferViews"][a["bufferView"]]
        st = bv.get("byteStride", 0) or sz
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        out = [blob[off + k * st:off + k * st + sz] for k in range(a["count"])]
    else:
        out = [bytes(sz)] * a["count"]
    sp = a.get("sparse")
    if sp:
        ix, vv = sp["indices"], sp["values"]
        io = doc["bufferViews"][ix["bufferView"]].get("byteOffset", 0) + ix.get("byteOffset", 0)
        vo = doc["bufferViews"][vv["bufferView"]].get("byteOffset", 0) + vv.get("byteOffset", 0)
        fmt = {5121: "B", 5123: "H", 5125: "I"}[ix["componentType"]]
        idx = struct.unpack_from(f"<{sp['count']}{fmt}", blob, io)
        for n, k in enumerate(idx):
            out[k] = blob[vo + n * sz:vo + (n + 1) * sz]
    if a["componentType"] == 5126:
        out = [b"".join(b"\0\0\0\0" if e[c:c + 4] == b"\0\0\0\x80" else e[c:c + 4] for c in range(0, len(e), 4))
               for e in out]
    return out


def indices(doc, blob, i):
    a = doc["accessors"][i]
    bv = doc["bufferViews"][a["bufferView"]]
    fmt = {5121: "B", 5123: "H", 5125: "I"}[a["componentType"]]
    return struct.unpack_from(f"<{a['count']}{fmt}", blob, bv.get("byteOffset", 0) + a.get("byteOffset", 0))


def build(pool_raw, recon):
    doc, blob = parse(pool_raw)
    blob = bytearray(blob)
    (body,) = [m for m in doc["meshes"] if m["name"].endswith("_body")]
    src = body["primitives"]
    assert len(src) == len(recon["prims"])
    cols = []
    for p in src:
        c = {f"a.{k}": elements(doc, blob, v) for k, v in p["attributes"].items()}
        c.update({f"t{n}.{k}": elements(doc, blob, v) for n, t in enumerate(p.get("targets", [])) for k, v in t.items()})
        cols.append((c, indices(doc, blob, p["indices"])))

    def view(data, target=None):
        blob.extend(b"\0" * (-len(blob) % 4))
        v = {"buffer": 0, "byteOffset": len(blob), "byteLength": len(data)}
        if target:
            v["target"] = target
        blob.extend(data)
        doc["bufferViews"].append(v)
        return len(doc["bufferViews"]) - 1

    def add(a):
        doc["accessors"].append(a)
        return len(doc["accessors"]) - 1

    names = list(cols[0][0])
    record = lambda k, i: b"".join(cols[k][0][n][i] for n in names)  # a row shared by two pool prims is one record
    for p, r in zip(src, recon["prims"]):
        rows = [(ref >> 16, ref & 0xFFFF) for ref in r["rows"]]
        local = {record(k, i): n for n, (k, i) in enumerate(rows)}
        assert len(local) == len(rows), "duplicate record in map rows"
        tri_idx = []
        for ref in r["tris"]:
            k, t = ref >> 16, ref & 0xFFFF
            sidx = cols[k][1]
            tri_idx += [local[record(k, sidx[3 * t + c])] for c in range(3)]
        p["indices"] = add({"bufferView": view(struct.pack(f"<{len(tri_idx)}I", *tri_idx), 34963),
                            "componentType": 5125, "count": len(tri_idx), "type": "SCALAR"})
        for key in names:
            proto = doc["accessors"][(p["attributes"] if key[0] == "a" else
                                      p["targets"][int(key[1:key.index(".")])])[key.split(".", 1)[1]]]
            data = [cols[k][0][key][i] for k, i in rows]
            a = {"componentType": proto["componentType"], "count": len(data), "type": proto["type"]}
            if proto.get("normalized"):
                a["normalized"] = True
            if key[0] == "a":
                a["bufferView"] = view(b"".join(data), 34962)
                if key == "a.POSITION":
                    xyz = [struct.unpack("<3f", e) for e in data]
                    a["min"], a["max"] = [min(c) for c in zip(*xyz)], [max(c) for c in zip(*xyz)]
                p["attributes"][key[2:]] = add(a)
            else:
                nz = [n for n, e in enumerate(data) if any(e)]
                if nz:
                    a["sparse"] = {"count": len(nz),
                                   "indices": {"bufferView": view(struct.pack(f"<{len(nz)}I", *nz)), "componentType": 5125},
                                   "values": {"bufferView": view(b"".join(data[n] for n in nz))}}
                p["targets"][int(key[1:key.index(".")])][key.split(".", 1)[1]] = add(a)
    doc["buffers"][0]["byteLength"] = len(blob)
    blob.extend(b"\0" * (-len(blob) % 4))
    doc["buffers"][0]["byteLength"] = len(blob)
    js = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    js += b" " * (-len(js) % 4)
    return (struct.pack("<4sII", b"glTF", 2, 28 + len(js) + len(blob)) + struct.pack("<II", len(js), 0x4E4F534A)
            + js + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--map", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    recon = json.loads(Path(a.map).read_text())
    pool = subprocess.run(["git", "-C", str(ROOT), "show", f"{recon['pool']}:{GH}/{recon['actor']}.glb"],
                          capture_output=True, check=True).stdout
    Path(a.out).write_bytes(build(pool, recon))


if __name__ == "__main__":
    main()
