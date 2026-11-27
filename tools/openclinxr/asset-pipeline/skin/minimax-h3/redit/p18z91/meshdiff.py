"""Item 18z91: which meshes differ between two GLBs (decoded accessor rows of every primitive slot).
  python3 redit/p18z91/meshdiff.py <a.glb> <b.glb>"""
import hashlib
import sys

import glbio


def hashes(raw):
    js, blob = glbio.parse(raw)
    out = {}
    for m in js["meshes"]:
        for pi, p in enumerate(m["primitives"]):
            slots = [("indices", p["indices"])] if "indices" in p else []
            slots += sorted(p["attributes"].items())
            slots += [(f"t{t}.{k}", v) for t, tg in enumerate(p.get("targets", [])) for k, v in sorted(tg.items())]
            for k, v in slots:
                a = glbio.accessor(js, blob, v)
                out[(m["name"], pi, k)] = hashlib.sha256((a + 0 if a.dtype.kind == "f" else a).tobytes()).hexdigest()[:10]
    return out


a, b = (hashes(open(p, "rb").read()) for p in sys.argv[1:3])
diff = sorted({k[0] for k in set(a) | set(b) if a.get(k) != b.get(k)})
print("meshes", len({k[0] for k in b}), "differ", diff)
