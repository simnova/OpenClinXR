"""Item 18z87: replay Kevin's sidecar top byteLineage argv (or the HEAD argv plus --face-lock with --face-lock) from
its pre-image revision into redit/p18z87/replay/kevin.glb; prints sha12 and bytes.
  python3 redit/p18z87/replay.py [--face-lock]   (from the station dir)"""
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
lv = json.loads((ROOT / "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json").read_text())[
    "byteLineage"]
argv = list(lv["derivationArgv"])
if "--face-lock" in sys.argv and "--face-lock" not in argv:
    argv.append("--face-lock")
out = HERE / "replay/kevin.glb"
out.parent.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory() as d:
    pre = Path(d) / "pre.glb"
    pre.write_bytes(subprocess.run(["git", "-C", str(ROOT), "show", lv["preImageRevision"]], capture_output=True,
                                   check=True).stdout)
    assert hashlib.sha256(pre.read_bytes()).hexdigest() == lv["preImageSha256"]
    cmd = [a.replace("{pre}", str(pre)).replace("{out}", str(out)).replace("{report}", str(Path(d) / "r.json"))
           for a in argv]
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    print(r.stdout[-1500:], r.stderr[-1500:])
    assert r.returncode == 0, r.returncode
b = out.read_bytes()
print("replay", " ".join(argv[4:]), hashlib.sha256(b).hexdigest()[:12], len(b))
