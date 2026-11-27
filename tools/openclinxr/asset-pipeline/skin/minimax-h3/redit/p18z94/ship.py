"""Item 18z94: ship the partner's eye-bounded face-locked GLB (redit/p18z93/work/partner-facelock.glb, built by
p18z93/build.py on the 83fc5095a bytes, which equal HEAD's). p18z92/ship.py with the 18z93 bytes and Kevin's argv
form (mise exec -- python3 -I): GLB, byteLineage level (old level under recordedBefore), teethSwapB1 protected rows
re-hashed (p18z92/protect.py), GLB sha (full, 12) and byte count substituted across tracked consumers, skipping
historical records and the ladder rows (repin-decimation-rows.py moves those).
  python3 redit/p18z94/ship.py   (from the station dir)"""
import datetime
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip())
A = "mpfb-family-partner-adult"
GH = "apps/ui-xr/public/generated-humanoids"
GLB, SC = ROOT / f"{GH}/{A}.glb", ROOT / f"{GH}/{A}.provenance.json"
TOOL = "tools/openclinxr/asset-pipeline/humanoid-chain/facelock-graft-chain.py"
REV = "83fc5095a"
ARGV = ["mise", "exec", "--", "python3", "-I", TOOL, "--actor", A, "--pre", "{pre}", "--out", "{out}"]
WHY = ("Item 18z94 2026-11-27: facelock-graft-chain.py --actor mpfb-family-partner-adult: body primitive 0 becomes "
       "the eye-bounded face-locked #695 rung (body_recon.py rebuilds the undecimated 0f460d098 body from "
       "partner-body-recon-0f460d098.json; optimize_glb_meshopt.mjs --simplify-ratio 0.4 --simplify-error 0.001 "
       "--simplify-only --face-lock '_body$' --face-lock-radius 22, which locks head-subtree vertices within 22 mm "
       "of an eye joint; its unlocked run equals the shipped body on 800/800 accessors), and the eyelash is re-fitted "
       "to it by repack_lash_follow.py on the 83fc5095a graft; accessor indices kept, images byte-equal; tris 42912 "
       "-> 44336 (body primitive 0 7461 -> 8885), canthus edges p50 4.6-5.3 -> 3.5 mm; teethSwapB1 protected rows of "
       "body primitive 0 and the eyelash re-hashed on these bytes.")


def sha(b):
    return hashlib.sha256(b).hexdigest()


new = (HERE.parent / "p18z93/work/partner-facelock.glb").read_bytes()
old = GLB.read_bytes()
pre = subprocess.run(["git", "-C", str(ROOT), "show", f"{REV}:{GH}/{A}.glb"], capture_output=True, check=True).stdout
assert sha(old).startswith("6d2cd4b2dad6") and pre == old and sha(new).startswith("7590beb93dd2"), (sha(old), sha(new))

text = SC.read_text()
sc = json.loads(text)
assert sc["outputSha256"] == sha(old)
ind = " " * len(re.search(r'\n( +)"', text).group(1))
for k, v in (("outputSha256", sha(new)), ("outputBytes", len(new))):
    pat = f'\n{ind}"{k}": {json.dumps(sc[k])},'
    assert text.count(pat) == 1, k
    text = text.replace(pat, f'\n{ind}"{k}": {json.dumps(v)},')
m = re.search(rf'\n{ind}"byteLineage": {{\n(.*?)\n{ind}}}', text, re.S)
old_body = "\n".join(ind * 2 + ln for ln in m.group(1).split("\n"))
level = {
    "correctedBy": f"{TOOL} (item 18z94)",
    "correctedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
    "recordedBefore": {"outputSha256": sha(old), "outputBytes": len(old), "byteLineage": "@OLD@"},
    "preImageRevision": f"{REV}:{GH}/{A}.glb",
    "preImageSha256": sha(old),
    "preImageBytes": len(old),
    "derivationArgv": ARGV,
    "reproduction": "byte-identical to the shipped file",
    "why": WHY,
}
lv = json.dumps(level, indent=len(ind), ensure_ascii=False)
lv = "\n".join(ind + ln if i else ln for i, ln in enumerate(lv.split("\n")))
lv = lv.replace('"@OLD@"', "{\n" + old_body + "\n" + ind * 3 + "}")
text = text[:m.start()] + f'\n{ind}"byteLineage": ' + lv + text[m.end():]
got = json.loads(text)
assert got["byteLineage"]["recordedBefore"]["byteLineage"] == sc["byteLineage"]
assert got["outputSha256"] == sha(new) and got["byteLineage"]["derivationArgv"] == ARGV
GLB.write_bytes(new)
SC.write_text(text)

r = subprocess.run([sys.executable, str(HERE.parent / "p18z92/protect.py"), str(GLB), "--write"], capture_output=True,
                   text=True)
print(r.stdout[-800:], r.stderr[-800:])
assert r.returncode == 0

subs = {sha(old): sha(new), sha(old)[:12]: sha(new)[:12], str(len(old)): str(len(new))}
pat = re.compile(r"(?<![0-9a-f.])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f.])")
grep = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-I", "-E", f"{sha(old)[:12]}|{len(old)}"],
                      capture_output=True, text=True).stdout.split()
for rel in sorted(set(grep)):
    if rel.endswith(".provenance.json") or rel.endswith("round-evidence.md") or "/redit/p18z" in rel \
            or ".openclinxr/handoffs/" in rel or rel.endswith("repin-decimation-rows.py") \
            or rel.startswith("docs/openclinxr/humanoid-postopt-ladder") or rel.endswith(".measure.json"):
        print("skip", rel)
        continue
    p = ROOT / rel
    t = p.read_text()
    n_t, n = pat.subn(lambda mm: subs[mm.group(1)], t)
    print(n, rel)
    if n_t != t:
        p.write_text(n_t)
