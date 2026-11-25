"""Item 18z86: kevin-collar-s9-chain.py (Kevin's last byteLineage level, argv as recorded) on <pre>.
  python3 redit/p18z86/s9.py <pre.glb|git:ref> <out.glb>   (from the station dir)"""
import hashlib
import os
import subprocess
import sys
from pathlib import Path

from graft import git_bytes

ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
src, out = sys.argv[1], Path(sys.argv[2]).resolve()
out.parent.mkdir(parents=True, exist_ok=True)
pre = out.with_name(out.stem + ".pre.glb")
pre.write_bytes(git_bytes(src[4:]) if src.startswith("git:") else Path(src).read_bytes())
r = subprocess.run(["mise", "exec", "--", "python3", "-I",
                    "tools/openclinxr/evidence/skin-footprint-inpaint/scripts/kevin-collar-s9-chain.py",
                    "--pre", str(pre), "--out", str(out), "--report", str(out.with_suffix(".report.json")),
                    "--eye-colour", "brown"], cwd=ROOT, env={**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"},
                   stdout=open(out.with_suffix(".log"), "w"), stderr=subprocess.STDOUT)
pre.unlink()
if r.returncode:
    sys.exit(r.returncode)
raw = out.read_bytes()
print("S9_OUT", out.name, hashlib.sha256(raw).hexdigest()[:12], len(raw))
