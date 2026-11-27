"""Item 18z91: lash control for the partner. graft(lash_pre, shipped body prim 0, lash_src lash) -> repack_lash_follow
must reproduce the shipped lash accessor for accessor.
  python3 redit/p18z91/lashctl.py   (from redit/p18z91)"""
import hashlib
import importlib.util
import tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("fc", Path(__file__).resolve().parents[4] / "humanoid-chain" / "facelock-graft-chain.py")
fc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fc)
A = "mpfb-family-partner-adult"
cfg = fc.ACTORS[A]
head = fc.git_bytes(cfg["lash_pre"], f"{fc.GH}/{A}.glb")


def lash_hashes(raw):
    doc, blob = fc.parse(raw)
    m = doc["meshes"][fc.mesh_index(doc, fc.is_lash)]
    out = {}
    for slot, i in fc.prim_slots(m["primitives"][0]):
        a = doc["accessors"][i]
        sz = fc.NC[a["type"]] * fc.CS[a["componentType"]]
        data = b""
        if "bufferView" in a:
            bv = doc["bufferViews"][a["bufferView"]]
            st = bv.get("byteStride", 0) or sz
            off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
            data = b"".join(blob[off + k * st:off + k * st + sz] for k in range(a["count"]))
        out[slot] = hashlib.sha256(data + repr(a.get("sparse", {}).get("count")).encode()).hexdigest()[:10]
    return out


with tempfile.TemporaryDirectory() as d:
    g = fc.graft(head, head, fc.git_bytes(cfg["lash_src"], f"{fc.GH}/{A}.glb"))
    lashed = fc.lash_follow(A, cfg, g, Path(d))
a, b = lash_hashes(lashed), lash_hashes(head)
print("lash slots", len(b), "differ", [k for k in b if a.get(k) != b[k]])
