"""Item 18z86: Kevin's byteLineage levels, oldest first, with full derivationArgv.
  python3 redit/p18z86/lineage.py   (from the station dir)"""
import json
import os
import subprocess

ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
p = json.load(open(f"{ROOT}/apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json"))
b, out, lv = p["byteLineage"], p["outputSha256"], []
while b:
    lv.append((b.get("preImageRevision"), b.get("preImageSha256", "")[:12], out[:12], b.get("derivationArgv")))
    rb = b.get("recordedBefore") or {}
    out, b = rb.get("outputSha256", ""), rb.get("byteLineage")
for rev, pre, o, argv in reversed(lv):
    print(rev, pre, "->", o)
    for a in argv or []:
        print("   ", a)
        for tok in a.replace("'", " ").replace('"', " ").split():
            if tok.startswith("/") and not os.path.exists(tok):
                print("      MISSING", tok)
