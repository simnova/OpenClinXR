"""Item 18z82: top-level byteLineage of the swapped GLBs (and Aisha, whose level carries the swap).
  python3 redit/p18z82/lineage.py"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
for a in ["mpfb-gown-adult-patient", "mpfb-gown-ed-robert-hayes", "mpfb-peds-patient-child", "mpfb-street-adult-male",
          "mpfb-ob-patient-aisha"]:
    bl = json.loads((ROOT / f"apps/ui-xr/public/generated-humanoids/{a}.provenance.json").read_text())["byteLineage"]
    print(a, json.dumps({k: v for k, v in bl.items() if k not in ("why", "recordedBefore")}))
