"""Item 18z67: each new actor chain differs from its predecessor only in the canthus step.

  python3 redit/p18z67/chaindiff.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

PAIRS = [("peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6/redit", "chain-t24", "chain-t25"),
         ("reference_cast/robert_reference/run2/redit", "chain-a36", "chain-a37"),
         ("peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1", "chain-kevin3", "chain-kevin4"),
         ("ward_delirium_med_rec_v1/senior_resident_ward_v1/run1", "chain-resident-r2", "chain-resident-r3"),
         ("ed_chest_pain/ed_chest_pain_spouse_adult/run3", "chain-sp3-r2", "chain-sp3-r3")]
for d, old, new in PAIRS:
    a, b = (json.loads((STORE / d / f"{n}.json").read_text()) for n in (old, new))
    top = sorted(k for k in a.keys() | b.keys() if k != "steps" and a.get(k) != b.get(k))
    steps = [(i, s.get("op")) for i, (s, t) in enumerate(zip(a["steps"], b["steps"])) if s != t]
    print(new, "len", len(a["steps"]), len(b["steps"]), "top diffs", top, "step diffs", steps)
