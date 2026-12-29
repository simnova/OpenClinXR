"""Item 18z97: the child's glb_sha256 row in face-replay/chain-manifest.json moved with the eye swap; move the
chain-manifest file sha pinned by the face_realism station-manifest and run-report (G4) from HEAD's to the working
file's. No other byte of those two files changes.
  python3 redit/p18z97/repin_chain.py"""
import hashlib
import subprocess
from pathlib import Path

ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
CHAIN = "tools/openclinxr/asset-pipeline/skin/face-replay/chain-manifest.json"
old = hashlib.sha256(subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{CHAIN}"], capture_output=True,
                                    check=True).stdout).hexdigest()
new = hashlib.sha256((ROOT / CHAIN).read_bytes()).hexdigest()
assert old != new
for rel in ("packages/openclinxr/stations/face-realism/src/station-manifest.json",
            "packages/openclinxr/stations/face-realism/src/run-report.json"):
    p = ROOT / rel
    t = p.read_text()
    assert t.count(old) == 1, (rel, t.count(old))
    p.write_text(t.replace(old, new))
    print(rel, old[:12], "->", new[:12])
