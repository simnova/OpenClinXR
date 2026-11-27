"""Item 18z88: p18z85/levels.py for any actor and base revision.
  python3 redit/p18z88/levels.py <actor> <base-rev>   (from the station dir)"""
import importlib.util
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location("lv", Path(__file__).parents[1] / "p18z85" / "levels.py")
lv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lv)
GLB = f"apps/ui-xr/public/generated-humanoids/{sys.argv[1]}.glb"
base = sys.argv[2]
revs = lv.git("log", "--format=%h %s", f"{base}^..HEAD", "--", GLB).decode().splitlines()[::-1]
prev = None
for line in revs:
    sha, subj = line.split(" ", 1)
    cur = lv.body_hashes(lv.git("show", f"{sha}:{GLB}"))
    if prev is None:
        print(f"{sha} base: {sum(1 for k in cur if k.endswith(':indices'))} body prims, "
              f"{cur.get(next(k for k in cur if k.startswith('0:') and k.endswith('POSITION')))}  {subj[:70]}")
    else:
        ch = sorted(k for k in set(cur) | set(prev) if cur.get(k) != prev.get(k))
        kinds = sorted({k.split(":", 2)[2] for k in ch})
        prims = sorted({":".join(k.split(":")[:2]) for k in ch})
        print(f"{sha} {('BODY ' + ','.join(kinds[:8]) + ' prims ' + ','.join(prims)) if ch else '-'}  {subj[:70]}")
    prev = cur
