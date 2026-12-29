"""Replay Kevin's S9 driver --eye-colour brown from 8108f27c0 into redit/p18z57/kevin-replay.glb; compare with shipped."""
import hashlib
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
HERE = Path(__file__).parent
KEVIN = "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"
DRIVER = "tools/openclinxr/evidence/skin-footprint-inpaint/scripts/kevin-collar-s9-chain.py"
pre = subprocess.run(["git", "-C", str(ROOT), "show", f"8108f27c0:{KEVIN}"], capture_output=True, check=True).stdout
out = HERE / "kevin-replay.glb"
with tempfile.TemporaryDirectory() as d:
    (Path(d) / "pre.glb").write_bytes(pre)
    r = subprocess.run([sys.executable, "-I", str(ROOT / DRIVER), "--pre", f"{d}/pre.glb", "--out", str(out),
                        "--report", f"{d}/r.json", "--eye-colour", "brown"], capture_output=True, text=True, cwd=ROOT)
    print(r.stdout[-800:], r.stderr[-800:], "exit", r.returncode)
got = hashlib.sha256(out.read_bytes()).hexdigest()
live = hashlib.sha256((ROOT / KEVIN).read_bytes()).hexdigest()
print("replay", got[:12], "shipped", live[:12], "MATCH" if got == live else "DIFFER")
