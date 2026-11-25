"""Item 18z87: Kevin sidecar history: per commit, top pin, teethSwapB1 output pin, digest of protectedAccessorHashes,
and the mesh-7 (eyelash) protected row hashes digest.
  python3 redit/p18z87/hist.py   (from the station dir)"""
import hashlib
import json
import subprocess

ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
REL = "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json"
log = subprocess.run(["git", "-C", ROOT, "log", "--format=%h %ad %s", "--date=short", "--", REL],
                     capture_output=True, text=True).stdout.splitlines()[:40]
for line in log:
    h = line.split()[0]
    raw = subprocess.run(["git", "-C", ROOT, "show", f"{h}:{REL}"], capture_output=True).stdout
    try:
        sc = json.loads(raw)
    except ValueError:
        print(h, "unparseable")
        continue
    t = sc.get("teethSwapB1")
    if not t:
        print(line[:110], "| no teeth block")
        continue
    rows = t["protectedAccessorHashes"]
    dig = lambda rs: hashlib.md5(json.dumps(rs).encode()).hexdigest()[:8]  # noqa: E731
    print(line[:90], "| top", sc["outputSha256"][:12], "swap-out", t["output"]["sha256"][:12], "rows", dig(rows),
          "m4p0", dig([r for r in rows if r["meshIndex"] == 4 and r["slot"].startswith("primitive[0]")]),
          "m7", dig([r for r in rows if r["meshIndex"] == 7]))
