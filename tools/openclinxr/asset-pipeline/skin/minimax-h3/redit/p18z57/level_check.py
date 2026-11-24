"""Re-run a sidecar's top byteLineage derivationArgv on its preImageRevision; compare with the live GLB. Usage: level_check.py <actor>"""
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
actor = sys.argv[1]
glb = ROOT / f"apps/ui-xr/public/generated-humanoids/{actor}.glb"
lv = json.loads(glb.with_name(f"{actor}.provenance.json").read_text())["byteLineage"]
rev, path = lv["preImageRevision"].split(":", 1)
pre = subprocess.run(["git", "-C", str(ROOT), "show", f"{rev}:{path}"], capture_output=True, check=True).stdout
assert hashlib.sha256(pre).hexdigest() == lv["preImageSha256"]
with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as d:
    p, o = Path(d) / "pre.glb", Path(d) / "out.glb"
    p.write_bytes(pre)
    argv = [str(p) if a == "{pre}" else str(o) if a == "{out}" else a for a in lv["derivationArgv"]]
    subprocess.run(argv, cwd=ROOT, check=True, capture_output=True)
    got = hashlib.sha256(o.read_bytes()).hexdigest()
    (Path(__file__).parent / f"{actor}-level.glb").write_bytes(o.read_bytes())
live = hashlib.sha256(glb.read_bytes()).hexdigest()
print(actor, "level", got[:12], "live", live[:12], "MATCH" if got == live else "DIFFER")
