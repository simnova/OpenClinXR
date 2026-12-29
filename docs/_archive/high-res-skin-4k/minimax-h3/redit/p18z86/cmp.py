"""Item 18z86: per-mesh accessor-content diff of two GLBs (paths or git:<ref>), images by sha.
  python3 redit/p18z86/cmp.py <a> <b>   (from the station dir)"""
import hashlib
import sys

from graft import CS, NC, git_bytes, parse
from pathlib import Path


def load(s):
    return parse(git_bytes(s[4:]) if s.startswith("git:") else Path(s).read_bytes())


def acc(doc, blob, i):
    a = doc["accessors"][i]
    h = hashlib.sha256()
    if "bufferView" in a:
        bv = doc["bufferViews"][a["bufferView"]]
        sz = NC[a["type"]] * CS[a["componentType"]]
        st = bv.get("byteStride", 0) or sz
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        for k in range(a["count"]):
            h.update(blob[off + k * st:off + k * st + sz])
    sp = a.get("sparse")
    if sp:
        for part in ("indices", "values"):
            spec = sp[part]
            bv = doc["bufferViews"][spec["bufferView"]]
            off = bv.get("byteOffset", 0) + spec.get("byteOffset", 0)
            n = sp["count"] * (CS[spec["componentType"]] if part == "indices" else NC[a["type"]] * CS[a["componentType"]])
            h.update(blob[off:off + n])
    return h.hexdigest()[:10] + f"/{a['count']}"


def summary(doc, blob):
    out = {}
    for m in doc["meshes"]:
        for pi, p in enumerate(m["primitives"]):
            key = f"{m['name']}[{pi}]"
            out[key + ":indices"] = acc(doc, blob, p["indices"]) if "indices" in p else "-"
            for k, v in p["attributes"].items():
                out[f"{key}:{k}"] = acc(doc, blob, v)
            for ti, t in enumerate(p.get("targets", [])):
                for k, v in t.items():
                    out[f"{key}:t{ti}:{k}"] = acc(doc, blob, v)
            out[key + ":material"] = doc["materials"][p["material"]]["name"] if "material" in p else "-"
        out[m["name"] + ":extras"] = repr(m.get("extras")) + repr(m.get("weights"))
    for ii, im in enumerate(doc.get("images", [])):
        bv = doc["bufferViews"][im["bufferView"]]
        o = bv.get("byteOffset", 0)
        out[f"image{ii}:{im.get('name')}"] = hashlib.sha256(blob[o:o + bv["byteLength"]]).hexdigest()[:10]
    for k in ("nodes", "skins", "materials", "textures", "samplers", "scenes", "asset", "extensionsUsed"):
        out["json:" + k] = hashlib.sha256(repr(doc.get(k)).encode()).hexdigest()[:10]
    for ai, an in enumerate(doc.get("animations", [])):
        out[f"anim{ai}:{an.get('name')}"] = hashlib.sha256(
            "".join(acc(doc, blob, s["input"]) + acc(doc, blob, s["output"]) for s in an["samplers"]).encode()
            + repr(an["channels"]).encode()).hexdigest()[:10]
    return out


if __name__ == "__main__":
    a, b = summary(*load(sys.argv[1])), summary(*load(sys.argv[2]))
    diff = sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k))
    print(f"{len(a)} vs {len(b)} keys, {len(diff)} differ")
    for k in diff:
        print(" ", k, a.get(k), "->", b.get(k))
