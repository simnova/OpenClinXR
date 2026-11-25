"""Item 18z77 (copy of p18z74/rebuild.py): replay the four Vitruvian-carrying GLBs through their chains with the
swap tool's EYE_ROUGHNESS 0.1, into redit/p18z77/replay/<actor>.glb. Kevin: S9 driver --eye-colour brown from 8108f27c0 (sidecar top byteLineage).
Aisha: her top byteLineage level from 48f258ec8. Partner, physician: one swap on the pre-18z51 GLB (c613e86e8,
399ae1f8f). Prints sha12, bytes, misaligned accessor views. ship.py asserts its re-swap of HEAD equals these."""
import hashlib
import json
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
OUT = Path(__file__).parent / "replay"
GH = "apps/ui-xr/public/generated-humanoids"
TOOL = ROOT / "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py"
DRIVER = ROOT / "tools/openclinxr/evidence/skin-footprint-inpaint/scripts/kevin-collar-s9-chain.py"
PRE = {"mpfb-family-partner-adult": ("c613e86e8", "green"), "mpfb-clinical-physician-adult": ("399ae1f8f", "brown")}


def git(rev, rel):
    return subprocess.run(["git", "-C", str(ROOT), "show", f"{rev}:{rel}"], capture_output=True, check=True).stdout


def report(actor, b):
    jl = struct.unpack("<I", b[12:16])[0]
    doc = json.loads(b[20:20 + jl])
    acc = {a["bufferView"] for a in doc.get("accessors", []) if "bufferView" in a}
    bad = sum(doc["bufferViews"][j].get("byteOffset", 0) % 4 != 0 for j in acc)
    print(actor, hashlib.sha256(b).hexdigest()[:12], len(b), f"misaligned accessor views {bad}/{len(acc)}")


OUT.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory() as d:
    d = Path(d)
    (d / "pre.glb").write_bytes(git("8108f27c0", f"{GH}/mpfb-peds-nurse-kevin.glb"))
    r = subprocess.run([sys.executable, "-I", str(DRIVER), "--pre", str(d / "pre.glb"),
                        "--out", str(OUT / "mpfb-peds-nurse-kevin.glb"), "--report", str(d / "r.json"),
                        "--eye-colour", "brown"], capture_output=True, text=True, cwd=ROOT)
    assert r.returncode == 0, r.stdout[-1500:] + r.stderr[-1500:]
    report("mpfb-peds-nurse-kevin", (OUT / "mpfb-peds-nurse-kevin.glb").read_bytes())
    lv = json.loads(git("HEAD", f"{GH}/mpfb-ob-patient-aisha.provenance.json"))["byteLineage"]
    rev, path = lv["preImageRevision"].split(":", 1)
    (d / "a-pre.glb").write_bytes(git(rev, path))
    out = OUT / "mpfb-ob-patient-aisha.glb"
    argv = [str(d / "a-pre.glb") if a == "{pre}" else str(out) if a == "{out}" else a for a in lv["derivationArgv"]]
    subprocess.run(argv, cwd=ROOT, check=True, capture_output=True)
    report("mpfb-ob-patient-aisha", out.read_bytes())
    for actor, (rev, colour) in PRE.items():
        out = OUT / f"{actor}.glb"
        out.write_bytes(git(rev, f"{GH}/{actor}.glb"))
        r = subprocess.run([sys.executable, str(TOOL), "--glb", str(out), "--colour", colour], capture_output=True,
                           text=True, cwd=ROOT)
        assert r.returncode == 0, r.stderr[-1500:]
        report(actor, out.read_bytes())
