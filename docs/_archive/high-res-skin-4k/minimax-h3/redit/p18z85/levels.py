"""Item 18z85: which of Kevin's post-decimation levels touch the body mesh.
  python3 redit/p18z85/levels.py   (from the station dir)
Per committed revision of mpfb-peds-nurse-kevin.glb from f6b335392 on: hash every accessor of the body mesh
primitives (indices, attributes, morph targets) and of the 'mpfb_skin' material set, report which changed against
the previous revision. A level that rewrites body indices or attributes in place, or was authored against body
vertex/triangle ids, cannot be byte-replayed over a re-decimated body."""
import hashlib
import json
import struct
import subprocess

CS = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
GLB = "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"
ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()


def git(*a):
    return subprocess.run(["git", "-C", ROOT, *a], capture_output=True, check=True).stdout


def body_hashes(raw):
    jl = struct.unpack("<I", raw[12:16])[0]
    js = json.loads(raw[20:20 + jl])
    blob = raw[20 + jl + 8:]

    def h(i):
        a = js["accessors"][i]
        if "bufferView" not in a:
            return "sparse-or-empty"
        bv = js["bufferViews"][a["bufferView"]]
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        sz = NC[a["type"]] * CS[a["componentType"]]
        st = bv.get("byteStride", 0) or sz
        data = b"".join(blob[off + i * st:off + i * st + sz] for i in range(a["count"]))
        return hashlib.sha256(data).hexdigest()[:10] + f"/{a['count']}"

    out = {}
    for m in js["meshes"]:
        if not m["name"].endswith("_body"):
            continue
        for pi, p in enumerate(m["primitives"]):
            mat = js["materials"][p["material"]]["name"] if "material" in p else "-"
            key = f"{pi}:{mat}"
            out[f"{key}:indices"] = h(p["indices"])
            for k, v in p["attributes"].items():
                out[f"{key}:{k}"] = h(v)
            for ti, t in enumerate(p.get("targets", [])):
                for k, v in t.items():
                    out[f"{key}:t{ti}:{k}"] = h(v)
    return out


def main():
    revs = git("log", "--format=%h %s", "f6b335392^..HEAD", "--", GLB).decode().splitlines()[::-1]
    prev = None
    for line in revs:
        sha, subj = line.split(" ", 1)
        cur = body_hashes(git("show", f"{sha}:{GLB}"))
        if prev is None:
            n = sum(1 for k in cur if k.endswith(":indices"))
            print(f"{sha} base: {n} body prims, {cur.get(next(k for k in cur if k.startswith('0:') and k.endswith('POSITION')))}"
                  f" verts  {subj[:70]}")
        else:
            ch = sorted(k for k in set(cur) | set(prev) if cur.get(k) != prev.get(k))
            kinds = sorted({k.split(":", 2)[2] if k.count(":") >= 2 else k for k in ch})
            prims = sorted({k.split(":")[0] + ":" + k.split(":")[1] for k in ch})
            print(f"{sha} {'BODY ' + ','.join(kinds[:8]) + (' ...' if len(kinds) > 8 else '') + ' prims ' + ','.join(prims) if ch else '-'}"
                  f"  {subj[:70]}")
        prev = cur


if __name__ == "__main__":
    main()
