"""Item 18z86: list the 'stages' records of Kevin's shipped sidecar (skin bakes and their inputs).
  python3 redit/p18z86/stages.py   (from the station dir)"""
import json
import subprocess

ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
p = json.load(open(f"{ROOT}/apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json"))
for s in p["stages"]:
    print("==", s.get("stage"))
    for k, v in s.items():
        t = json.dumps(v)
        print("  ", k, t[:220])
