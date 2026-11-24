"""Replay Kevin's S9 driver (+ --eye-colour brown) from 8108f27c0 and compare with the shipped GLB."""
import hashlib
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
KEVIN = "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"
DRIVER = "tools/openclinxr/evidence/skin-footprint-inpaint/scripts/kevin-collar-s9-chain.py"
extra = sys.argv[1:]
pre = subprocess.run(["git", "-C", str(ROOT), "show", f"8108f27c0:{KEVIN}"], capture_output=True, check=True).stdout
with tempfile.TemporaryDirectory() as d:
    (Path(d) / "pre.glb").write_bytes(pre)
    r = subprocess.run([sys.executable, "-I", str(ROOT / DRIVER), "--pre", f"{d}/pre.glb", "--out", f"{d}/out.glb",
                        "--report", f"{d}/r.json", *extra], capture_output=True, text=True, cwd=ROOT)
    print(r.stdout[-1500:], r.stderr[-1500:], "exit", r.returncode)
    got = hashlib.sha256((Path(d) / "out.glb").read_bytes()).hexdigest()
live = hashlib.sha256((ROOT / KEVIN).read_bytes()).hexdigest()
print("replay", got[:12], "shipped", live[:12], "MATCH" if got == live else "DIFFER")
