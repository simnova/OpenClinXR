"""Item 18z59: ship redit/p18z59/<actor>.glb (rebuild.py), re-record each sidecar's GLB sha and byte count in place
(text edit), then move every pin of HEAD's GLB/sidecar shas (full and 12-char) and GLB byte counts in the repo's
tracked text files. Usage: ship.py [--dry]"""
import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
HERE = Path(__file__).parent
GH = "apps/ui-xr/public/generated-humanoids"
CAST = ["mpfb-peds-nurse-kevin", "mpfb-ob-patient-aisha", "mpfb-family-partner-adult", "mpfb-clinical-physician-adult"]
dry = "--dry" in sys.argv


def head(rel):
    return subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:{rel}"], capture_output=True, check=True).stdout


def sha(b):
    return hashlib.sha256(b).hexdigest()


subs = {}
for a in CAST:
    old, new = head(f"{GH}/{a}.glb"), (HERE / f"{a}.glb").read_bytes()
    subs[sha(old)], subs[sha(old)[:12]], subs[str(len(old))] = sha(new), sha(new)[:12], str(len(new))
    sc = ROOT / GH / f"{a}.provenance.json"
    text = head(f"{GH}/{a}.provenance.json").decode()
    print(a, "sidecar sha count", text.count(sha(old)), "bytes count", text.count(str(len(old))))
    text = text.replace(sha(old), sha(new)).replace(str(len(old)), str(len(new)))
    if not dry:
        (ROOT / GH / f"{a}.glb").write_bytes(new)
        sc.write_text(text)
    subs[sha(head(f"{GH}/{a}.provenance.json"))] = sha(text.encode())
    subs[sha(head(f"{GH}/{a}.provenance.json"))[:12]] = sha(text.encode())[:12]
pat = re.compile(r"(?<![0-9a-f])(" + "|".join(map(re.escape, sorted(subs, key=len, reverse=True))) + r")(?![0-9a-f])")
files = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-I", "-E", "|".join(k for k in subs if len(k) >= 12)],
                       capture_output=True, text=True).stdout.split()
for rel in files:
    if rel.startswith(f"{GH}/mpfb-") and rel.endswith(".provenance.json") and any(a in rel for a in CAST):
        continue
    if rel.endswith("round-evidence.md") or "/redit/p18z5" in rel:  # historical records
        continue
    p = ROOT / rel
    text = p.read_text()
    new, n = pat.subn(lambda m: subs[m.group(1)], text)
    print(n, rel)
    if not dry and new != text:
        p.write_text(new)
