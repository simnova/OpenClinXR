"""Item 18z87: ship Kevin's face-locked GLB. Writes redit/p18z87/replay/kevin.glb (replay.py --face-lock, the S9
driver argv plus --face-lock from 8108f27c0) to the shipped path; splices the sidecar (outputSha256/outputBytes,
byteLineage.derivationArgv + --face-lock, why prepended, teethSwapB1 protected rows of body primitive 0 and the
eyelash re-hashed by protect.py --write); then substitutes the GLB sha (full, 12) and byte count across the
consumers p18z79/ship.py moved, skipping historical records. The sidecar sha pins move after (repin step in
the trellis script reads it live).
  python3 redit/p18z87/ship.py   (from the station dir)"""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
GH = "apps/ui-xr/public/generated-humanoids"
GLB, SC = ROOT / f"{GH}/mpfb-peds-nurse-kevin.glb", ROOT / f"{GH}/mpfb-peds-nurse-kevin.provenance.json"
WHY = ("Item 18z87 2026-11-25: --face-lock adds stage 25 (tools/openclinxr/asset-pipeline/humanoid-chain/"
       "facelock-graft-chain.py): body primitive 0 becomes the face-locked decimation rung of the 435d85314 body "
       "(iterate-optimize.ts --face-preserving --face-preserving-ratio 0.3 --face-lock '_body$': vertices whose "
       "dominant joint is the head or under it are locked, the ratio applies to the rest), and the eyelash is "
       "re-fitted to it by repack_lash_follow.py on the 8108f27c0 graft; accessor indices kept, images byte-equal; "
       "tris 102537 -> 108311 (body 8049 -> 13823), canthus edges p50 7.0 -> 2.5 mm; teethSwapB1 protected rows of "
       "body primitive 0 (100) and the eyelash (3) re-hashed on these bytes, the other 741 hold. ")


def sha(b):
    return hashlib.sha256(b).hexdigest()


new = (HERE / "replay/kevin.glb").read_bytes()
old = GLB.read_bytes()
assert sha(old).startswith("ea2661ddfc57") and sha(new).startswith("67eb003beac1"), (sha(old), sha(new))
text = SC.read_text()
sc = json.loads(text)
ind = " " * len(re.search(r'\n( +)"', text).group(1))
for k, v in (("outputSha256", sha(new)), ("outputBytes", len(new))):
    pat = f'\n{ind}"{k}": {json.dumps(sc[k])},'
    assert text.count(pat) == 1, k
    text = text.replace(pat, f'\n{ind}"{k}": {json.dumps(v)},')
a = '"--eye-colour",\n' + ind * 3 + '"brown"\n' + ind * 2 + "]"
assert text.count(a) == 1
text = text.replace(a, '"--eye-colour",\n' + ind * 3 + '"brown",\n' + ind * 3 + '"--face-lock"\n' + ind * 2 + "]")
w = f'\n{ind * 2}"why": "Item 18z52 2026-11-24:'
assert text.count(w) == 1
text = text.replace(w, f'\n{ind * 2}"why": {json.dumps(WHY)[:-1]}Item 18z52 2026-11-24:')
got = json.loads(text)
assert got["byteLineage"]["derivationArgv"][-1] == "--face-lock" and got["outputSha256"] == sha(new)
GLB.write_bytes(new)
SC.write_text(text)
r = subprocess.run([sys.executable, str(HERE / "protect.py"), str(GLB), "--write"], capture_output=True, text=True)
print(r.stdout[-600:], r.stderr[-600:])
assert r.returncode == 0
subs = {sha(old): sha(new), sha(old)[:12]: sha(new)[:12], str(len(old)): str(len(new))}
pat = re.compile(r"(?<![0-9a-f.])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f.])")
grep = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-I", "-E", "|".join(k for k in subs if len(k) >= 12)],
                      capture_output=True, text=True).stdout.split()
for rel in sorted(set(grep)):
    if rel.endswith(".provenance.json") or rel.endswith("round-evidence.md") or "/redit/p18z" in rel \
            or ".openclinxr/handoffs/" in rel or rel.endswith("manifests/mpfb-peds-nurse-kevin.json") \
            or rel.endswith("repin-decimation-rows.py") or rel.startswith("docs/openclinxr/humanoid-postopt-ladder"):
        continue  # historical records; the ladder rows go through repin-decimation-rows.py
    p = ROOT / rel
    t = p.read_text()
    n_t, n = pat.subn(lambda m: subs[m.group(1)], t)
    print(n, rel)
    if n_t != t:
        p.write_text(n_t)
