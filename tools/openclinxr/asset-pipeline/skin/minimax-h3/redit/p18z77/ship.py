"""Item 18z77 (p18z74/ship.py without the texture pins): ship eye roughnessFactor 0.1 into the four Vitruvian-carrying
GLBs and re-pin consumers. Per actor: HEAD's GLB to glb/<actor>-shipped.glb (untracked); apply_vitruvian_eye_texture.py
--block-key vitruvianEyeRoughness010 on HEAD's GLB in place (same -r126m image, so only the material JSON moves);
assert the bytes equal the chain replay (rebuild.py); splice the sidecar change onto HEAD's text. GLB byte counts do
not move ("0.5" -> "0.1"), so only GLB and sidecar shas (full, 12-char) are re-pinned.
Usage: ship.py [--dry] (--dry: swap and splice are skipped, prints the pin counts against the working tree)"""
import ast
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
HERE = Path(__file__).parent
TOOL = ROOT / "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py"
GH = "apps/ui-xr/public/generated-humanoids"
CAST = {"mpfb-peds-nurse-kevin": "brown", "mpfb-ob-patient-aisha": "brown",
        "mpfb-family-partner-adult": "green", "mpfb-clinical-physician-adult": "brown"}
KEY, PREV = "vitruvianEyeRoughness010", "vitruvianEyeSwapR126M"
NOTE = ("item 18z77: eye material roughnessFactor 0.5 -> 0.1 (apply_vitruvian_eye_texture.EYE_ROUGHNESS); the env "
        "specular lobe at 0.5 veiled the pupil (runtime portrait rig pupil 17-36 -> 1-5 sRGB); eye image unchanged.")
dry = "--dry" in sys.argv


def head(rel):
    return subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{rel}"], capture_output=True, check=True).stdout


def sha(b):
    return hashlib.sha256(b).hexdigest()


def splice(sidecar: Path, rel: str) -> str:
    want = json.loads(sidecar.read_text())
    text = head(rel).decode()
    ind = " " * len(re.search(r'\n( +)"', text).group(1))
    old = json.loads(text)
    for k in ("outputSha256", "outputBytes"):
        pat = f'\n{ind}"{k}": {json.dumps(old[k])},'
        assert text.count(pat) == 1, (k, text.count(pat))
        text = text.replace(pat, f'\n{ind}"{k}": {json.dumps(want[k])},')
    m = re.search(rf'\n{ind}"{PREV}": {{.*?\n{ind}}}', text, re.S)
    block = json.dumps({KEY: want[KEY]}, indent=len(ind), ensure_ascii=False)[1:-2].rstrip()
    text = text[:m.end()] + "," + block + text[m.end():]
    assert json.loads(text) == want, "spliced sidecar differs from the tool's JSON"
    return text


subs = {}
(HERE / "glb").mkdir(exist_ok=True)
for actor, colour in CAST.items():
    rel = f"{GH}/{actor}.glb"
    glb, sc = ROOT / rel, ROOT / f"{GH}/{actor}.provenance.json"
    before = head(rel)
    if not dry:
        glb.write_bytes(before)
        sc.write_bytes(head(f"{GH}/{actor}.provenance.json"))
        (HERE / f"glb/{actor}-shipped.glb").write_bytes(before)
        r = subprocess.run([sys.executable, str(TOOL), "--glb", rel, "--colour", colour, "--block-key", KEY,
                            "--sidecar-note", NOTE], cwd=ROOT, capture_output=True, text=True, check=True)
        print(r.stdout.strip().splitlines()[-2])
        sc.write_text(splice(sc, f"{GH}/{actor}.provenance.json"))
    after = (HERE / "replay" / f"{actor}.glb").read_bytes() if dry else glb.read_bytes()
    assert after == (HERE / "replay" / f"{actor}.glb").read_bytes(), f"{actor}: re-swap != chain replay"
    assert len(after) == len(before), f"{actor}: byte count moved"
    print(actor, "GLB", sha(before)[:12], len(before), "->", sha(after)[:12], len(after), "== chain replay")
    subs[sha(before)], subs[sha(before)[:12]] = sha(after), sha(after)[:12]
    so, sn = head(f"{GH}/{actor}.provenance.json"), sc.read_bytes()
    subs[sha(so)], subs[sha(so)[:12]] = sha(sn), sha(sn)[:12]
FILES = next(ast.literal_eval(n.value) for n in ast.parse((HERE.parent / "p18z57/repin.py").read_text()).body
             if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "FILES")
grep = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-I", "-E", "|".join(k for k in subs if len(k) >= 12)],
                      capture_output=True, text=True).stdout.split()
pat = re.compile(r"(?<![0-9a-f.])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f.])")
for rel in sorted(set(grep) | set(FILES)):
    if rel.startswith(f"{GH}/mpfb-") and rel.endswith(".provenance.json") and any(a in rel for a in CAST):
        continue
    if rel.endswith("round-evidence.md") or "/redit/p18z" in rel or ".openclinxr/handoffs/" in rel:
        continue  # historical records
    p = ROOT / rel
    text = p.read_text()
    new, n = pat.subn(lambda m: subs[m.group(1)], text)
    print(n, rel)
    if not dry and new != text:
        p.write_text(new)
