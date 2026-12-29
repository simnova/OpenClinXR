"""Item 18z61: restore the history text ship.py's whole-token re-pin rewrote (the 18z57 trellis notes' byte counts,
the Kevin manifest stage 24 texture sha), prepend the 18z61 re-measure note to each trellis PLAN row, then run
trellis/repin-decimation-rows.py to regenerate both ladders."""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
SCRIPT = ROOT / "tools/openclinxr/asset-pipeline/trellis/repin-decimation-rows.py"
MAN = ROOT / "tools/openclinxr/asset-pipeline/humanoid-chain/manifests/mpfb-peds-nurse-kevin.json"
ROWS = {"mpfb-clinical-physician-adult": ("brown", 12557956, 12568880),
        "mpfb-family-partner-adult": ("green", 31758420, 31768444),
        "mpfb-ob-patient-aisha": ("brown", 22209268, 22220192),
        "mpfb-peds-nurse-kevin": ("brown", 20119232, 20130156)}
text = SCRIPT.read_text()
for actor, (colour, old, new) in ROWS.items():
    i = text.index(f'    "{actor}.glb": {{\n        "bytesAfter": {new},')
    j = text.index('"note": ("', i) + len('"note": ("')
    k = text.index(f"-> {new} B. Prior re-measure preserved below.", j)
    text = text[:k] + f"-> {old} B. Prior re-measure preserved below." + text[k + len(f"-> {new} B. Prior re-measure preserved below."):]
    note = (f"Re-measured 2026-11-24 (eye plan Step 11, item 18z61): apply_vitruvian_eye_texture.py swaps the eye image "
            f"to vitruvian-iris-{colour}-r126l.png (iris edge 126 px, the same limbal ring), every other image "
            f"byte-identical (asserted by the tool), bytes-only drift, geometry counts hold (asserted by main()), "
            f"{old} -> {new} B. Prior re-measure preserved below. \"\n                 \"")
    text = text[:j] + note + text[j:]
SCRIPT.write_text(text)
m = MAN.read_text()
a = "since item 18z57, sha e32ea411822a, iris edge 113.8 px with the limbal ring;"
assert m.count(a) == 1
MAN.write_text(m.replace(a, "since item 18z57, sha af49d3808f70, iris edge 113.8 px with the limbal ring; "
                            "vitruvian-iris-brown-r126l.png since item 18z61, sha e32ea411822a, iris edge 126 px;"))
r = subprocess.run([sys.executable, str(SCRIPT)], cwd=ROOT, capture_output=True, text=True)
print(r.stdout[-3000:], r.stderr[-2000:], "exit", r.returncode)
