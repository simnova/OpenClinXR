"""Item 18z82 (p18z51/lineage_level.py with the -r120m block key): record the first Vitruvian swap as the newest
byteLineage level of a shipped sidecar. Re-runs the recorded argv on the pre-image (glb/<actor>-before.glb, HEAD
62e06196b bytes) into a scratch file and requires the live GLB's bytes, then wraps the sidecar's existing byteLineage
under recordedBefore (text splice, formatting kept).
  python3 redit/p18z82/lineage_level.py <actor> <colour>"""
import datetime
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
HERE = Path(__file__).parent
TOOL = "tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py"
REV = "62e06196b"
actor, colour = sys.argv[1:3]
pre = HERE / f"glb/{actor}-before.glb"
glb = ROOT / f"apps/ui-xr/public/generated-humanoids/{actor}.glb"
sidecar = glb.with_name(f"{actor}.provenance.json")
pre_b = pre.read_bytes()
pre_sha = hashlib.sha256(pre_b).hexdigest()
argv = ["sh", "-c", f'cp "$1" "$2" && python3 {TOOL} --glb "$2" --colour {colour} --block-key vitruvianEyeSwapR120M',
        "x", "{pre}", "{out}"]
with tempfile.TemporaryDirectory(dir=HERE) as d:
    out = Path(d) / f"{actor}.glb"
    subprocess.run([*argv[:3], "x", str(pre), str(out)], cwd=ROOT, check=True, capture_output=True)
    live = glb.read_bytes()
    assert out.read_bytes() == live, "re-run does not reproduce the live GLB"
text = sidecar.read_text()
sc = json.loads(text)
assert sc["outputSha256"] == hashlib.sha256(live).hexdigest()
ind = " " * len(re.search(r'\n( +)"', text).group(1))
m = re.search(rf'\n{ind}"byteLineage": {{\n(.*?)\n{ind}}}', text, re.S)
old_body = "\n".join(ind * 2 + ln for ln in m.group(1).split("\n"))
level = {
    "correctedBy": f"{TOOL} (item 18z82)",
    "correctedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
    "recordedBefore": {"outputSha256": pre_sha, "outputBytes": len(pre_b), "byteLineage": "@OLD@"},
    "preImageRevision": f"{REV}:apps/ui-xr/public/generated-humanoids/{actor}.glb",
    "preImageSha256": pre_sha,
    "preImageBytes": len(pre_b),
    "derivationArgv": argv,
    "reproduction": "byte-identical to the shipped file",
    "why": f"item 18z82: the eye image moves to vitruvian-iris-{colour}-r120m.png (iris edge 120 px) and eye "
           "roughnessFactor to 0.1, as on the four cast GLBs; the swap tool asserts every other image byte-identical.",
}
new = json.dumps(level, indent=len(ind), ensure_ascii=False)
new = "\n".join(ind + ln if i else ln for i, ln in enumerate(new.split("\n")))
new = new.replace('"@OLD@"', "{\n" + old_body + "\n" + ind * 3 + "}")
text = text[:m.start()] + f'\n{ind}"byteLineage": ' + new + text[m.end():]
got = json.loads(text)
assert got["byteLineage"]["recordedBefore"]["byteLineage"] == sc["byteLineage"]
assert {k: v for k, v in got.items() if k != "byteLineage"} == {k: v for k, v in sc.items() if k != "byteLineage"}
sidecar.write_text(text)
print(actor, "level added; pre", pre_sha[:12], "live", sc["outputSha256"][:12])
