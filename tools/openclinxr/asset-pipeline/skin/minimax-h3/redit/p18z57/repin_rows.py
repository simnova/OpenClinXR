"""Item 18z57: edit trellis/repin-decimation-rows.py PLAN rows for the -r114l eye swap (bytesAfter + a prepended
note) and the HB05_POST_RUNG teethSwapB1 sourceSha256 of the Kevin and Aisha sidecars; then run that script."""
import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
GH = ROOT / "apps/ui-xr/public/generated-humanoids"
SCRIPT = ROOT / "tools/openclinxr/asset-pipeline/trellis/repin-decimation-rows.py"
ROWS = {"mpfb-clinical-physician-adult": "brown", "mpfb-family-partner-adult": "green",
        "mpfb-ob-patient-aisha": "brown", "mpfb-peds-nurse-kevin": "brown"}
text = SCRIPT.read_text()
for actor, colour in ROWS.items():
    head = subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:apps/ui-xr/public/generated-humanoids/{actor}.glb"],
                          capture_output=True, check=True).stdout
    old, new = len(head), (GH / f"{actor}.glb").stat().st_size
    a = f'    "{actor}.glb": {{\n        "bytesAfter": {old},'
    assert text.count(a) == 1, actor
    text = text.replace(a, f'    "{actor}.glb": {{\n        "bytesAfter": {new},')
    n = f'"bytesAfter": {new},'
    i = text.index(n)
    j = text.index('"note": ("', i) + len('"note": ("')
    note = (f"Re-measured 2026-11-24 (eye plan Step 11, item 18z57): apply_vitruvian_eye_texture.py swaps the eye image "
            f"to vitruvian-iris-{colour}-r114l.png (the 18z54 limbal ring baked into the -r114 texture), every other "
            f"image byte-identical (asserted by the tool), bytes-only drift, geometry counts hold (asserted by main()), "
            f"{old} -> {new} B. Prior re-measure preserved below. \"\n                 \"")
    text = text[:j] + note + text[j:]
for actor in ("mpfb-ob-patient-aisha", "mpfb-peds-nurse-kevin"):
    rel = f"apps/ui-xr/public/generated-humanoids/{actor}.provenance.json"
    # the sha after this sidecar's source line (Kevin's was still at its pre-18z52 sidecar c592105934)
    new = hashlib.sha256((ROOT / rel).read_bytes()).hexdigest()
    pat = re.compile(rf'("source": "{re.escape(rel)}#teethSwapB1",\n\s+"sourceSha256": ")([0-9a-f]{{64}})')
    text, n = pat.subn(lambda m: m.group(1) + new, text)
    assert n == 1, actor
SCRIPT.write_text(text)
r = subprocess.run([sys.executable, str(SCRIPT)], cwd=ROOT, capture_output=True, text=True)
print(r.stdout, r.stderr[-2000:], "exit", r.returncode)
