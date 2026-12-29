"""Item 18z84: body (mpfb_skin_*) vertex and triangle counts per GLB; the subdivided-body path
(materializer default since 2026-09-18, BODY_SUBDIV_APPLIED, 26,756 -> 107,024 body tris) shows as a dense body.

  python3 redit/p18z84/scan.py <glb>...
  python3 redit/p18z84/scan.py --history <repo-path.glb>   (every committed revision, oldest last)
  python3 redit/p18z84/scan.py --extract <rev> <repo-path.glb> <out.glb>
"""
import json
import struct
import subprocess
import sys


def counts(raw):
    jl = struct.unpack("<I", raw[12:16])[0]
    js = json.loads(raw[20:20 + jl])
    mats = js.get("materials", [])
    v = t = 0
    for m in js["meshes"]:
        for p in m["primitives"]:
            n = mats[p["material"]].get("name", "") if "material" in p else ""
            if n.lower().startswith("mpfb_skin_"):
                v += js["accessors"][p["attributes"]["POSITION"]]["count"]
                t += js["accessors"][p["indices"]]["count"] // 3
    return v, t


if sys.argv[1] == "--extract":  # --extract <rev> <repo-path.glb> <out.glb>
    raw = subprocess.run(["git", "show", f"{sys.argv[2]}:{sys.argv[3]}"], capture_output=True, check=True).stdout
    open(sys.argv[4], "wb").write(raw)
    print(sys.argv[4], len(raw), "skin verts %d tris %d" % counts(raw))
elif sys.argv[1] == "--history":
    path = sys.argv[2]
    revs = subprocess.run(["git", "log", "--format=%h %ad", "--date=short", "--", path],
                          capture_output=True, text=True, check=True).stdout.split("\n")
    for line in filter(None, revs):
        rev = line.split()[0]
        raw = subprocess.run(["git", "show", f"{rev}:{path}"], capture_output=True).stdout
        if raw[:4] != b"glTF":
            print(f"{line}  (not a GLB at this revision)")
            continue
        v, t = counts(raw)
        print(f"{line}  skin verts {v:7d} tris {t:7d}")
else:
    for f in sys.argv[1:]:
        v, t = counts(open(f, "rb").read())
        print(f"{f.split('/')[-1]:44s} skin verts {v:7d} tris {t:7d}")
