"""Item 18z82 (p18z79/ship.py pattern): the first Vitruvian swap on the five live-cast GLBs that never had one.
Per actor: apply_vitruvian_eye_texture.py --block-key vitruvianEyeSwapR120M on HEAD's GLB in place; assert the bytes
equal glb/<actor>-after.glb (run.py's swap of a HEAD copy); splice the sidecar change onto HEAD's text (output lines
+ the new block appended last). Then move GLB/sidecar sha pins (full, 12-char) and GLB byte counts.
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
LIVE = {"mpfb-clinical-nurse-adult": "blue", "mpfb-gown-adult-patient": "brown",
        "mpfb-gown-ed-robert-hayes": "brown", "mpfb-peds-patient-child": "green",
        "mpfb-street-adult-male": "brown"}
KEY = "vitruvianEyeSwapR120M"
NOTE = ("item 18z82: first Vitruvian swap on a live-cast GLB the 18z61-18z79 ships skipped (18z78 scan); "
        "colour = the pack id of its MPFB eye image; -r120m iris and eye roughness 0.1 as the four cast GLBs.")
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
        pat = f'\n{ind}"{k}": {json.dumps(old[k])}'
        assert text.count(pat) == 1, (k, text.count(pat))
        text = text.replace(pat, f'\n{ind}"{k}": {json.dumps(want[k])}')
    end = text.rstrip().rfind("}")
    block = json.dumps({KEY: want[KEY]}, indent=len(ind), ensure_ascii=False)[1:-2].rstrip()
    text = text[:end].rstrip() + "," + block + "\n" + text[end:]
    assert json.loads(text) == want, "spliced sidecar differs from the tool's JSON"
    return text


subs = {}
for actor, colour in LIVE.items():
    rel, srel = f"{GH}/{actor}.glb", f"{GH}/{actor}.provenance.json"
    glb, sc = ROOT / rel, ROOT / srel
    before = head(rel)
    ref = (HERE / f"glb/{actor}-after.glb").read_bytes()
    if not dry:
        glb.write_bytes(before)
        sc.write_bytes(head(srel))
        r = subprocess.run([sys.executable, str(TOOL), "--glb", rel, "--colour", colour, "--block-key", KEY,
                            "--sidecar-note", NOTE], cwd=ROOT, capture_output=True, text=True, check=True)
        print(r.stdout.strip().splitlines()[-2])
        sc.write_text(splice(sc, srel))
    after = ref if dry else glb.read_bytes()
    assert after == ref, f"{actor}: in-place swap != run.py swap"
    print(actor, "GLB", sha(before)[:12], len(before), "->", sha(after)[:12], len(after), "== replay")
    subs[sha(before)], subs[sha(before)[:12]], subs[str(len(before))] = sha(after), sha(after)[:12], str(len(after))
    if not dry:
        so, sn = head(srel), sc.read_bytes()
        subs[sha(so)], subs[sha(so)[:12]] = sha(sn), sha(sn)[:12]
FILES = next(ast.literal_eval(n.value) for n in ast.parse((HERE.parent / "p18z57/repin.py").read_text()).body
             if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "FILES")
grep = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-I", "-E", "|".join(k for k in subs if len(k) >= 12)],
                      capture_output=True, text=True).stdout.split()
pat = re.compile(r"(?<![0-9a-f.])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f.])")
for rel in sorted(set(grep) | set(FILES)):
    if rel.startswith(f"{GH}/mpfb-") and rel.endswith(".provenance.json") and any(a in rel for a in LIVE):
        continue
    if rel.endswith("round-evidence.md") or "/redit/p18z" in rel or ".openclinxr/handoffs/" in rel:
        continue  # historical records
    p = ROOT / rel
    text = p.read_text()
    new, n = pat.subn(lambda m: subs[m.group(1)], text)
    print(n, rel)
    if not dry and new != text:
        p.write_text(new)
