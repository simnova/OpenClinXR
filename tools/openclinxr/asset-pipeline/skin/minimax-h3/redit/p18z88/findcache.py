"""Item 18z88: where does a provider-cache with the pants02 bootcut mhclo live on this machine.
  python3 redit/p18z88/findcache.py"""
from pathlib import Path

REL = "provider-cache/garments/sources/makehuman-pants02/clothes/elvs_jeans_bootcut"
roots = [Path("/Volumes/files/src/OpenClinXR"), Path("/Volumes/files/src/openclinxr"), Path.home(),
         Path("/Volumes/files")]
roots += sorted(Path("/Volumes/files/src/OpenClinXR/.claude/worktrees").iterdir())
seen = set()
for r in roots:
    for base in (r / ".openclinxr-local", r):
        p = base / REL
        if p.exists() and p.resolve() not in seen:
            seen.add(p.resolve())
            print(p, "->", p.resolve(), sorted(x.name for x in p.iterdir())[:6])
for r in (Path("/Volumes/files"), Path("/Volumes/files/src")):
    for c in r.iterdir():
        if "asset" in c.name.lower() or "cache" in c.name.lower():
            print("candidate root", c)
print("main .openclinxr-local", sorted(x.name for x in Path("/Volumes/files/src/OpenClinXR/.openclinxr-local").iterdir()))
print("main provider-cache", sorted(x.name for x in Path("/Volumes/files/src/OpenClinXR/.openclinxr-local/provider-cache").iterdir()))
