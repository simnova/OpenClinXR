"""Drop the newest byteLineage level lineage_level.py added (its recordedBefore.byteLineage becomes the top again).
Writes json.dumps; run splice_sidecar.py afterwards to restore HEAD formatting. Usage: python3 unwrap_level.py <sidecar>"""
import json
import sys

p = sys.argv[1]
sc = json.load(open(p))
sc["byteLineage"] = sc["byteLineage"]["recordedBefore"]["byteLineage"]
open(p, "w").write(json.dumps(sc, indent=1, ensure_ascii=False) + "\n")
