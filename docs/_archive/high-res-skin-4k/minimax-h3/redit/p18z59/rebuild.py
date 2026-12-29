"""Item 18z59: rebuild the four Vitruvian-carrying GLBs with the repacking eye swap into redit/p18z59/<actor>.glb.
Kevin: S9 driver --eye-colour brown from 8108f27c0 (sidecar top byteLineage). Aisha: her top byteLineage level from
48f258ec8. Partner, physician: the tool on the pre-18z51 GLB, and on HEAD's GLB (re-swap); the two must agree.
Reports per GLB: sha, bytes, misaligned accessor views, and whether every bufferView's content and the JSON outside
byteOffset/buffer byteLength equal HEAD's (no eye-pixel or geometry change)."""
import hashlib
import json
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
HERE = Path(__file__).parent
GH = "apps/ui-xr/public/generated-humanoids"
TOOL = ROOT / "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py"
DRIVER = ROOT / "tools/openclinxr/evidence/skin-footprint-inpaint/scripts/kevin-collar-s9-chain.py"
PRE = {"mpfb-family-partner-adult": ("c613e86e8", "green"), "mpfb-clinical-physician-adult": ("399ae1f8f", "brown")}


def git(rev, rel):
    return subprocess.run(["git", "-C", str(ROOT), "show", f"{rev}:{rel}"], capture_output=True, check=True).stdout


def read(b):
    jl = struct.unpack("<I", b[12:16])[0]
    doc = json.loads(b[20:20 + jl])
    bl = struct.unpack("<I", b[20 + jl:24 + jl])[0]
    return doc, b[28 + jl:28 + jl + bl]


def views(doc, bindata):
    return [bindata[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]] for v in doc["bufferViews"]]


def strip(doc):
    d = json.loads(json.dumps(doc))
    for v in d["bufferViews"]:
        v.pop("byteOffset", None)
    d["buffers"][0].pop("byteLength")
    return d


def report(actor, b):
    head = git("HEAD", f"{GH}/{actor}.glb")
    dh, bh = read(head)
    dn, bn = read(b)
    acc = {a["bufferView"] for a in dn.get("accessors", []) if "bufferView" in a}
    bad = sum(dn["bufferViews"][j].get("byteOffset", 0) % 4 != 0 for j in acc)
    allbad = sum(v.get("byteOffset", 0) % 4 != 0 for v in dn["bufferViews"])
    same = views(dh, bh) == views(dn, bn) and strip(dh) == strip(dn)
    print(actor, hashlib.sha256(b).hexdigest()[:12], len(b), "head", hashlib.sha256(head).hexdigest()[:12], len(head),
          f"misaligned accessor views {bad}/{len(acc)}, all views {allbad}", "content==HEAD" if same else "CONTENT DIFFERS")


def tool(glb, colour):
    r = subprocess.run([sys.executable, str(TOOL), "--glb", str(glb), "--colour", colour,
                        "--block-key", "vitruvianEyeSwapR114L"], capture_output=True, text=True, cwd=ROOT)
    assert r.returncode == 0, r.stderr[-1500:]


with tempfile.TemporaryDirectory() as d:
    d = Path(d)
    # Kevin: chain replay
    (d / "pre.glb").write_bytes(git("8108f27c0", f"{GH}/mpfb-peds-nurse-kevin.glb"))
    r = subprocess.run([sys.executable, "-I", str(DRIVER), "--pre", str(d / "pre.glb"),
                        "--out", str(HERE / "mpfb-peds-nurse-kevin.glb"), "--report", str(d / "r.json"),
                        "--eye-colour", "brown"], capture_output=True, text=True, cwd=ROOT)
    assert r.returncode == 0, r.stdout[-1500:] + r.stderr[-1500:]
    report("mpfb-peds-nurse-kevin", (HERE / "mpfb-peds-nurse-kevin.glb").read_bytes())
    # Kevin re-swap of HEAD must equal the replay
    (d / "k.glb").write_bytes(git("HEAD", f"{GH}/mpfb-peds-nurse-kevin.glb"))
    tool(d / "k.glb", "brown")
    print("kevin re-swap == replay", (d / "k.glb").read_bytes() == (HERE / "mpfb-peds-nurse-kevin.glb").read_bytes())
    # Aisha: top byteLineage level
    lv = json.loads(git("HEAD", f"{GH}/mpfb-ob-patient-aisha.provenance.json"))["byteLineage"]
    rev, path = lv["preImageRevision"].split(":", 1)
    (d / "a-pre.glb").write_bytes(git(rev, path))
    out = HERE / "mpfb-ob-patient-aisha.glb"
    argv = [str(d / "a-pre.glb") if a == "{pre}" else str(out) if a == "{out}" else a for a in lv["derivationArgv"]]
    subprocess.run(argv, cwd=ROOT, check=True, capture_output=True)
    report("mpfb-ob-patient-aisha", out.read_bytes())
    # partner, physician: one swap from the pre-18z51 GLB; re-swap of HEAD must agree
    for actor, (rev, colour) in PRE.items():
        out = HERE / f"{actor}.glb"
        out.write_bytes(git(rev, f"{GH}/{actor}.glb"))
        tool(out, colour)
        (d / "h.glb").write_bytes(git("HEAD", f"{GH}/{actor}.glb"))
        tool(d / "h.glb", colour)
        report(actor, out.read_bytes())
        print(actor, "re-swap == one swap", (d / "h.glb").read_bytes() == out.read_bytes())
