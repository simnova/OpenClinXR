"""Item 18z86: Kevin's S9 pre-image (8108f27c0) with the face-locked body primitive 0 and the pre-lash eyelash.
  python3 redit/p18z86/graft.py <out.glb> [--pre-ref 8108f27c0] [--keep-lash]   (from the station dir)

The control rung (no --face-lock) equals f6b335392 byte for byte and levels.py shows no level after it changes body
primitive 0, so swapping primitive 0 into a later revision equals replaying the body-blind levels over the locked rung.
Without --keep-lash the eyelash mesh is restored to its 59980e7f6^ state (no targets), the input repack_lash_follow.py
requires. Unreferenced accessors and bufferViews are pruned; the BIN chunk is rewritten 4-byte aligned."""
import argparse
import copy
import json
import struct
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
GLB = "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"
RUNG = HERE.parent / "p18z85/glb/kevin-435d85314-fp-r0.3.glb"
ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
CS = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def git_bytes(ref):
    return subprocess.run(["git", "-C", ROOT, "show", f"{ref}:{GLB}"], capture_output=True, check=True).stdout


def parse(raw):
    jl = struct.unpack("<I", raw[12:16])[0]
    doc = json.loads(raw[20:20 + jl])
    bl = struct.unpack("<I", raw[20 + jl:24 + jl])[0]
    return doc, bytes(raw[28 + jl:28 + jl + bl])


def encode(doc, blob):
    doc["buffers"][0]["byteLength"] = len(blob)
    js = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    js += b" " * (-len(js) % 4)
    blob += b"\0" * (-len(blob) % 4)
    return (struct.pack("<4sII", b"glTF", 2, 28 + len(js) + len(blob)) + struct.pack("<II", len(js), 0x4E4F534A)
            + js + struct.pack("<II", len(blob), 0x004E4942) + blob)


class Out:
    """Destination doc plus a growing blob; views are appended tight and 4-byte aligned."""

    def __init__(self, doc, blob):
        self.doc, self.blob = doc, bytearray(blob)

    def view(self, data, target=None):
        self.blob.extend(b"\0" * (-len(self.blob) % 4))
        v = {"buffer": 0, "byteOffset": len(self.blob), "byteLength": len(data)}
        if target:
            v["target"] = target
        self.blob.extend(data)
        self.doc["bufferViews"].append(v)
        return len(self.doc["bufferViews"]) - 1


def copy_accessor(sdoc, sblob, i, out):
    a = copy.deepcopy(sdoc["accessors"][i])
    if "bufferView" in a:
        bv = sdoc["bufferViews"][a["bufferView"]]
        sz = NC[a["type"]] * CS[a["componentType"]]
        st = bv.get("byteStride", 0) or sz
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        data = b"".join(sblob[off + k * st:off + k * st + sz] for k in range(a["count"]))
        a["bufferView"] = out.view(data, bv.get("target"))
        a.pop("byteOffset", None)
    sp = a.get("sparse")
    if sp:
        for part in ("indices", "values"):
            spec = sp[part]
            bv = sdoc["bufferViews"][spec["bufferView"]]
            off = bv.get("byteOffset", 0) + spec.get("byteOffset", 0)
            n = sp["count"] * (CS[spec["componentType"]] if part == "indices"
                               else NC[a["type"]] * CS[a["componentType"]])
            spec["bufferView"] = out.view(sblob[off:off + n])
            spec.pop("byteOffset", None)
    out.doc["accessors"].append(a)
    return len(out.doc["accessors"]) - 1


def copy_primitive(sdoc, sblob, prim, out):
    p = copy.deepcopy(prim)
    if "indices" in p:
        p["indices"] = copy_accessor(sdoc, sblob, p["indices"], out)
    p["attributes"] = {k: copy_accessor(sdoc, sblob, v, out) for k, v in p["attributes"].items()}
    p["targets"] = [{k: copy_accessor(sdoc, sblob, v, out) for k, v in t.items()} for t in p.get("targets", [])]
    if not p["targets"]:
        del p["targets"]
    return p


def prune(doc, blob):
    """Keep only accessors and bufferViews something references; rewrite the blob."""
    used_acc = set()
    for m in doc["meshes"]:
        for p in m["primitives"]:
            if "indices" in p:
                used_acc.add(p["indices"])
            used_acc.update(p["attributes"].values())
            for t in p.get("targets", []):
                used_acc.update(t.values())
    for s in doc.get("skins", []):
        if "inverseBindMatrices" in s:
            used_acc.add(s["inverseBindMatrices"])
    for an in doc.get("animations", []):
        for s in an["samplers"]:
            used_acc.update((s["input"], s["output"]))
    amap = {o: n for n, o in enumerate(sorted(used_acc))}
    accs = [doc["accessors"][o] for o in sorted(used_acc)]
    used_bv = set()
    for a in accs:
        if "bufferView" in a:
            used_bv.add(a["bufferView"])
        if "sparse" in a:
            used_bv.update((a["sparse"]["indices"]["bufferView"], a["sparse"]["values"]["bufferView"]))
    for im in doc.get("images", []):
        if "bufferView" in im:
            used_bv.add(im["bufferView"])
    out = Out({"bufferViews": []}, b"")
    vmap = {}
    for o in sorted(used_bv):
        bv = doc["bufferViews"][o]
        off = bv.get("byteOffset", 0)
        n = out.view(blob[off:off + bv["byteLength"]], bv.get("target"))
        if "byteStride" in bv:
            out.doc["bufferViews"][n]["byteStride"] = bv["byteStride"]
        vmap[o] = n
    for a in accs:
        if "bufferView" in a:
            a["bufferView"] = vmap[a["bufferView"]]
        if "sparse" in a:
            for part in ("indices", "values"):
                a["sparse"][part]["bufferView"] = vmap[a["sparse"][part]["bufferView"]]
    for im in doc.get("images", []):
        if "bufferView" in im:
            im["bufferView"] = vmap[im["bufferView"]]

    def ra(i):
        return amap[i]
    for m in doc["meshes"]:
        for p in m["primitives"]:
            if "indices" in p:
                p["indices"] = ra(p["indices"])
            p["attributes"] = {k: ra(v) for k, v in p["attributes"].items()}
            if "targets" in p:
                p["targets"] = [{k: ra(v) for k, v in t.items()} for t in p["targets"]]
    for s in doc.get("skins", []):
        if "inverseBindMatrices" in s:
            s["inverseBindMatrices"] = ra(s["inverseBindMatrices"])
    for an in doc.get("animations", []):
        for s in an["samplers"]:
            s["input"], s["output"] = ra(s["input"]), ra(s["output"])
    doc["accessors"], doc["bufferViews"] = accs, out.doc["bufferViews"]
    return bytes(out.blob)


def body_mesh(doc):
    ms = [m for m in doc["meshes"] if m["name"].endswith("_body")]
    assert len(ms) == 1, [m["name"] for m in ms]
    return ms[0]


def lash_mesh(doc):
    ms = [i for i, m in enumerate(doc["meshes"]) if "eyelash" in m["name"].lower()]
    assert len(ms) == 1, ms
    return ms[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--pre-ref", default="8108f27c0")
    ap.add_argument("--keep-lash", action="store_true")
    ap.add_argument("--rung", default=str(RUNG), help="control: p18z85/glb-nolock rung")
    ap.add_argument("--donor", help="copy whole meshes named by --donor-mesh from this GLB (implies --keep-lash)")
    ap.add_argument("--donor-mesh", action="append", default=[], help="mesh-name substring")
    a = ap.parse_args()
    a.keep_lash = a.keep_lash or bool(a.donor)
    doc, blob = parse(git_bytes(a.pre_ref))
    for k in ("extensionsRequired",):
        assert not doc.get(k), doc.get(k)
    rdoc, rblob = parse(Path(a.rung).read_bytes())
    out = Out(doc, blob)
    body, rbody = body_mesh(doc), body_mesh(rdoc)
    # 8 before S9; S9 (881b3c781) appends prims 8-10 that index hidden-prim vertices only
    assert len(rbody["primitives"]) == 8 and len(body["primitives"]) in (8, 11), len(body["primitives"])
    assert body.get("extras", {}).get("targetNames") == rbody.get("extras", {}).get("targetNames")
    old, new = body["primitives"][0], rbody["primitives"][0]
    assert old.get("material") == new.get("material") and old.get("mode") == new.get("mode")
    assert sorted(old["attributes"]) == sorted(new["attributes"]) and len(old.get("targets", [])) == len(new["targets"])
    body["primitives"][0] = copy_primitive(rdoc, rblob, new, out)
    if not a.keep_lash:
        ldoc, lblob = parse(git_bytes("59980e7f6^"))
        li, sli = lash_mesh(doc), lash_mesh(ldoc)
        src = ldoc["meshes"][sli]
        assert len(src["primitives"]) == 1 and not src["primitives"][0].get("targets")
        mesh = copy.deepcopy(src)
        mesh["primitives"][0] = copy_primitive(ldoc, lblob, src["primitives"][0], out)
        cur = doc["meshes"][li]["primitives"][0]
        assert mesh["primitives"][0].get("material") is not None
        mesh["primitives"][0]["material"] = cur.get("material")  # material indices may have moved since
        doc["meshes"][li] = mesh
    if a.donor:
        ddoc, dblob = parse(Path(a.donor).read_bytes())
        for sub in a.donor_mesh:
            hits = [i for i, m in enumerate(doc["meshes"]) if sub in m["name"]]
            dhits = [m for m in ddoc["meshes"] if sub in m["name"]]
            assert len(hits) == 1 and len(dhits) == 1 and dhits[0]["name"] == doc["meshes"][hits[0]]["name"], sub
            mesh = copy.deepcopy(dhits[0])
            mats = [p.get("material") for p in doc["meshes"][hits[0]]["primitives"]]
            mesh["primitives"] = [copy_primitive(ddoc, dblob, p, out) for p in dhits[0]["primitives"]]
            assert len(mats) == len(mesh["primitives"])
            for p, m in zip(mesh["primitives"], mats):
                p["material"] = m
            doc["meshes"][hits[0]] = mesh
            print("DONOR", mesh["name"])
    blob = prune(doc, bytes(out.blob))
    raw = encode(doc, bytearray(blob))
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_bytes(raw)
    import hashlib
    print("GRAFT", a.out, hashlib.sha256(raw).hexdigest()[:12], len(raw))


if __name__ == "__main__":
    main()
