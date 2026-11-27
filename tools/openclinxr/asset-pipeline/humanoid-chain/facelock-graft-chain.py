"""chain-facelock: put a face-locked decimated body into a shipped cast GLB (items 18z85-18z87).
  mise exec -- python3 -I tools/openclinxr/asset-pipeline/humanoid-chain/facelock-graft-chain.py \
      --pre <shipped.glb> --out <out.glb> [--actor mpfb-peds-nurse-kevin]   (from the repo root)

Steps, all inputs from git revisions recorded in ACTORS:
1. iterate-optimize.ts --face-preserving --face-lock '_body$' on the last undecimated GLB (the rung). Without the
   lock the same run equals the shipped decimation rung byte for byte, and no later level changes body primitive 0,
   so swapping primitive 0 equals replaying the body-blind levels over the locked rung.
2. Graft rung primitive 0 and the pre-lash-follow eyelash into the lash level's pre-image.
3. repack_lash_follow.py on that graft (the lash seat reads the lid triangles).
4. Graft rung primitive 0 and the re-fitted eyelash into --pre.
The teeth coupler is a fixed point on the locked body and the skin bakes build their own MPFB body, so neither re-runs.
Unreferenced accessors and bufferViews are pruned; the BIN chunk is rewritten 4-byte aligned."""
import argparse
import copy
import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

GH = "apps/ui-xr/public/generated-humanoids"
LASH_TOOL = "tools/openclinxr/asset-pipeline/makeclothes/eye-lash/repack_lash_follow.py"
OPT_TOOL = "tools/openclinxr/asset-pipeline/trellis/iterate-optimize.ts"
MESHOPT_TOOL = "tools/openclinxr/asset-pipeline/anny/optimize_glb_meshopt.mjs"
RECON_TOOL = "tools/openclinxr/asset-pipeline/humanoid-chain/body_recon.py"
# undecimated: last revision before the decimation rung; lash_pre: pre-image of the lash-follow level;
# lash_src: revision whose eyelash mesh is the lash tool's input (no targets).
# recon (item 18z91): the undecimated body was never committed; body_recon.py rebuilds it and the rung is the
# #695 step (optimize_glb_meshopt.mjs ratio/error --simplify-only) with --face-lock, whose unlocked run equals
# the shipped body.
# lock_radius_mm (item 18z93): lock only head vertices within this radius of an eye joint; the whole-head lock put
# the ED station over its 180,000-triangle budget.
ACTORS = {"mpfb-peds-nurse-kevin": {"undecimated": "435d85314", "ratio": "0.3", "lash_pre": "8108f27c0",
                                    "lash_src": "59980e7f6^"},
          "mpfb-family-partner-adult": {"recon": "tools/openclinxr/asset-pipeline/humanoid-chain/"
                                                 "partner-body-recon-0f460d098.json",
                                        "ratio": "0.4", "error": "0.001", "lock_radius_mm": "22",
                                        "lash_pre": "83fc5095a",
                                        "lash_src": "59980e7f6^"}}
CS = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True,
                           check=True).stdout.strip())
ENV = {**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"}


def git_bytes(ref, rel):
    return subprocess.run(["git", "-C", str(ROOT), "show", f"{ref}:{rel}"], capture_output=True, check=True).stdout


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


def copy_accessor(sdoc, sblob, i, out, dst=None):
    """Append source accessor i to out, or overwrite out accessor dst with it (index kept)."""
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
    if dst is not None:
        out.doc["accessors"][dst] = a
        return dst
    out.doc["accessors"].append(a)
    return len(out.doc["accessors"]) - 1


def prim_slots(p):
    """(slot, accessor index) pairs of a primitive in a fixed order."""
    rows = [("indices", p["indices"])] if "indices" in p else []
    rows += [(f"a.{k}", v) for k, v in sorted(p["attributes"].items())]
    rows += [(f"t{i}.{k}", v) for i, t in enumerate(p.get("targets", [])) for k, v in sorted(t.items())]
    return rows


def overwrite_primitive(doc, sdoc, sblob, dst, src, out):
    """Write src's accessors into dst's accessor slots, so every accessor index of doc is kept."""
    d, s = prim_slots(dst), prim_slots(src)
    assert [k for k, _ in d] == [k for k, _ in s], "slot layout differs"
    for (_, di), (_, si) in zip(d, s):
        copy_accessor(sdoc, sblob, si, out, dst=di)


def copy_primitive(sdoc, sblob, prim, out):
    p = copy.deepcopy(prim)
    if "indices" in p:
        p["indices"] = copy_accessor(sdoc, sblob, p["indices"], out)
    p["attributes"] = {k: copy_accessor(sdoc, sblob, v, out) for k, v in p["attributes"].items()}
    p["targets"] = [{k: copy_accessor(sdoc, sblob, v, out) for k, v in t.items()} for t in p.get("targets", [])]
    if not p["targets"]:
        del p["targets"]
    return p


def prune(doc, blob, keep_accessors=False):
    """Keep only accessors (all with keep_accessors) and bufferViews something references; rewrite the blob."""
    used_acc = set(range(len(doc["accessors"]))) if keep_accessors else set()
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
    for m in doc["meshes"]:
        for p in m["primitives"]:
            if "indices" in p:
                p["indices"] = amap[p["indices"]]
            p["attributes"] = {k: amap[v] for k, v in p["attributes"].items()}
            if "targets" in p:
                p["targets"] = [{k: amap[v] for k, v in t.items()} for t in p["targets"]]
    for s in doc.get("skins", []):
        if "inverseBindMatrices" in s:
            s["inverseBindMatrices"] = amap[s["inverseBindMatrices"]]
    for an in doc.get("animations", []):
        for s in an["samplers"]:
            s["input"], s["output"] = amap[s["input"]], amap[s["output"]]
    doc["accessors"], doc["bufferViews"] = accs, out.doc["bufferViews"]
    return bytes(out.blob)


def mesh_index(doc, test):
    ms = [i for i, m in enumerate(doc["meshes"]) if test(m["name"])]
    assert len(ms) == 1, [doc["meshes"][i]["name"] for i in ms]
    return ms[0]


def is_body(name):
    return name.endswith("_body")


def is_lash(name):
    return "eyelash" in name.lower()


def graft(pre_raw, rung_raw, lash_raw, in_place=False):
    """pre with rung body primitive 0 and the eyelash mesh of lash_raw (material indices kept from pre).
    in_place: both must match pre's slot layout; their accessors overwrite pre's, so accessor indices hold
    (teethSwapB1.protectedAccessorHashes address accessors by index)."""
    doc, blob = parse(pre_raw)
    assert not doc.get("extensionsRequired"), doc.get("extensionsRequired")
    rdoc, rblob = parse(rung_raw)
    ldoc, lblob = parse(lash_raw)
    out = Out(doc, blob)
    body, rbody = doc["meshes"][mesh_index(doc, is_body)], rdoc["meshes"][mesh_index(rdoc, is_body)]
    # 8 primitives before S9 (881b3c781); S9 appends prims 8-10 that index hidden-prim vertices only
    assert len(rbody["primitives"]) == 8 and len(body["primitives"]) in (8, 11), len(body["primitives"])
    assert body.get("extras", {}).get("targetNames") == rbody.get("extras", {}).get("targetNames")
    old, new = body["primitives"][0], rbody["primitives"][0]
    assert old.get("material") == new.get("material") and old.get("mode") == new.get("mode")
    assert sorted(old["attributes"]) == sorted(new["attributes"]) and len(old.get("targets", [])) == len(new["targets"])
    li, sli = mesh_index(doc, is_lash), mesh_index(ldoc, is_lash)
    src = ldoc["meshes"][sli]
    assert src["name"] == doc["meshes"][li]["name"] and len(src["primitives"]) == 1
    if in_place:
        lash = doc["meshes"][li]
        assert {k: v for k, v in lash.items() if k != "primitives"} == {k: v for k, v in src.items() if k != "primitives"}
        mine = {i for _, i in prim_slots(old) + prim_slots(lash["primitives"][0])}
        others = {i for m in doc["meshes"] for p in m["primitives"] if p is not old and p is not lash["primitives"][0]
                  for _, i in prim_slots(p)}
        assert not mine & others, "accessor shared with another primitive"
        overwrite_primitive(doc, rdoc, rblob, old, new, out)
        overwrite_primitive(doc, ldoc, lblob, lash["primitives"][0], src["primitives"][0], out)
        n = len(doc["accessors"])
        raw = encode(doc, bytearray(prune(doc, bytes(out.blob), keep_accessors=True)))
        assert len(doc["accessors"]) == n, "accessor indices moved"
        return raw
    body["primitives"][0] = copy_primitive(rdoc, rblob, new, out)
    mesh = copy.deepcopy(src)
    mesh["primitives"][0] = copy_primitive(ldoc, lblob, src["primitives"][0], out)
    mesh["primitives"][0]["material"] = doc["meshes"][li]["primitives"][0].get("material")
    doc["meshes"][li] = mesh
    return encode(doc, bytearray(prune(doc, bytes(out.blob))))


def rung(actor, cfg, d):
    if "recon" in cfg:
        src, out = d / f"{actor}-recon.glb", d / f"{actor}-rung.glb"
        subprocess.run([sys.executable, "-I", RECON_TOOL, "--map", cfg["recon"], "--out", str(src)],
                       cwd=ROOT, env=ENV, check=True, capture_output=True)
        subprocess.run(["node", MESHOPT_TOOL, "--input", str(src), "--output", str(out), "--report",
                        str(d / "rung-report.json"), "--simplify-ratio", cfg["ratio"], "--simplify-error",
                        cfg["error"], "--simplify-only", "--face-lock", "_body$",
                        *(["--face-lock-radius", cfg["lock_radius_mm"]] if "lock_radius_mm" in cfg else [])],
                       cwd=ROOT, env=ENV, check=True, capture_output=True)
        return out.read_bytes()
    src = d / f"{actor}-{cfg['undecimated']}.glb"
    src.write_bytes(git_bytes(cfg["undecimated"], f"{GH}/{actor}.glb"))
    subprocess.run(["pnpm", "exec", "tsx", OPT_TOOL, "--input", str(src), "--out", str(d / "rung"),
                    "--face-preserving", "--face-preserving-ratio", cfg["ratio"], "--face-lock", "_body$"],
                   cwd=ROOT, env=ENV, check=True, capture_output=True)
    (f,) = (d / "rung").glob(f"*-fp-r{cfg['ratio']}.glb")
    return f.read_bytes()


def lash_follow(actor, cfg, raw, d):
    ld = d / "lash"
    ld.mkdir()
    (ld / f"{actor}.glb").write_bytes(raw)
    (ld / f"{actor}.provenance.json").write_bytes(git_bytes(cfg["lash_pre"], f"{GH}/{actor}.provenance.json"))
    subprocess.run([sys.executable, LASH_TOOL, "--directory", str(ld), "--actor", f"{actor}.glb"],
                   cwd=ROOT, env=ENV, check=True, capture_output=True)
    return (ld / f"{actor}.glb").read_bytes()


def sha12(b):
    return hashlib.sha256(b).hexdigest()[:12]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pre", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--actor", default="mpfb-peds-nurse-kevin", choices=sorted(ACTORS))
    a = ap.parse_args()
    cfg = ACTORS[a.actor]
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        r = rung(a.actor, cfg, d)
        g1 = graft(git_bytes(cfg["lash_pre"], f"{GH}/{a.actor}.glb"), r,
                   git_bytes(cfg["lash_src"], f"{GH}/{a.actor}.glb"))
        lashed = lash_follow(a.actor, cfg, g1, d)
        res = graft(Path(a.pre).read_bytes(), r, lashed, in_place=True)
        print("rung", sha12(r), "graft", sha12(g1), "lash", sha12(lashed))
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(a.out).with_suffix(".tmp")
    tmp.write_bytes(res)
    shutil.move(tmp, a.out)
    print("out", a.out, sha12(res), len(res))


if __name__ == "__main__":
    main()
