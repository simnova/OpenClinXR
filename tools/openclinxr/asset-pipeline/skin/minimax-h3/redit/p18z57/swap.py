"""Item 18z57: swap the -r114l limbal-ring irises into the four Vitruvian-carrying GLBs.
Copies each HEAD GLB to <actor>-before.glb (untracked, for the grade), runs apply_vitruvian_eye_texture.py with
--block-key vitruvianEyeSwapR114L, then re-applies the sidecar change onto HEAD's text (the tool re-encodes with
json.dumps): the two output lines plus the new block after vitruvianEyeSwapR114. Prints old/new shas for re-pinning."""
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
KEY = "vitruvianEyeSwapR114L"
NOTE = ("eye plan Step 11 (item 18z57): limbal ring (18z54 limbus dark 0.35) baked into the -r114 iris "
        "(eyes/vitruvian_limbus_r114l.py); only the eye image moves.")


def git_show(rel: str) -> bytes:
    return subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{rel}"], capture_output=True, check=True).stdout


def splice(sidecar: Path, rel: str) -> None:
    want = json.loads(sidecar.read_text())
    text = git_show(rel).decode()
    ind = " " * len(re.search(r'\n( +)"', text).group(1))
    head = json.loads(text)
    for k in ("outputSha256", "outputBytes"):
        pat = f'\n{ind}"{k}": {json.dumps(head[k])},'
        assert text.count(pat) == 1, (k, text.count(pat))
        text = text.replace(pat, f'\n{ind}"{k}": {json.dumps(want[k])},')
    m = re.search(rf'\n{ind}"vitruvianEyeSwapR114": {{.*?\n{ind}}}', text, re.S)
    block = json.dumps({KEY: want[KEY]}, indent=len(ind), ensure_ascii=False)[1:-2].rstrip()
    text = text[:m.end()] + "," + block + text[m.end():]
    assert json.loads(text) == want, "spliced sidecar differs from the tool's JSON"
    sidecar.write_text(text)


for actor in (sys.argv[1:] or CAST):
    rel = f"{GH}/{actor}.glb"
    glb = ROOT / rel
    before = git_show(rel)
    # start from HEAD's GLB and sidecar (re-runnable)
    glb.write_bytes(before)
    glb.with_name(f"{actor}.provenance.json").write_bytes(git_show(f"{GH}/{actor}.provenance.json"))
    (HERE / f"{actor}-before.glb").write_bytes(before)
    r = subprocess.run([sys.executable, str(TOOL), "--glb", rel, "--colour", CAST[actor], "--block-key", KEY,
                        "--sidecar-note", NOTE], cwd=ROOT, capture_output=True, text=True, check=True)
    print(r.stdout.strip())
    splice(glb.with_name(f"{actor}.provenance.json"), f"{GH}/{actor}.provenance.json")
    after = glb.read_bytes()
    print(actor, "GLB", hashlib.sha256(before).hexdigest(), len(before), "->",
          hashlib.sha256(after).hexdigest(), len(after))
