"""Item 18z71: rebuild Robert, Kevin, the resident and the spouse with caruncle_chroma_k 1.5. Each new chain is a copy
of the shipped one with the canthus step's params set to recipe.CANTHUS, built into a new chainbuild dir.

  python3 redit/p18z71/rebuild.py [actor ...]   (from the station dir)
"""
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.recipe import CANTHUS  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

HERE = Path(__file__).resolve().parents[2]
ACTORS = {   # run, old chain, new chain, new build dir (all relative to run)
    "robert": ("reference_cast/robert_reference/run2", "redit/chain-a38.json", "redit/chain-a39.json", "redit/chainbuild-a39"),
    "kevin": ("peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1", "chain-kevin5.json", "chain-kevin6.json", "chainbuild-recipe6"),
    "resident": ("ward_delirium_med_rec_v1/senior_resident_ward_v1/run1", "chain-resident-r4.json", "chain-resident-r5.json",
                 "chainbuild-r5"),
    "spouse": ("ed_chest_pain/ed_chest_pain_spouse_adult/run3", "chain-sp3-r3.json", "chain-sp3-r4.json", "chainbuild-r4"),
}
for name in sys.argv[1:] or ACTORS:
    run, old, new, build = ACTORS[name]
    run = STORE / run
    c = json.loads((run / old).read_text())
    (step,) = [s for s in c["steps"] if s["op"] == "canthus"]
    step["params"] = CANTHUS
    (run / new).write_text(json.dumps(c, indent=1))
    subprocess.run([sys.executable, "-m", "optimise.redit_chain", "--run", str(run), "--chain", str(run / new),
                    "--out", str(run / build)], cwd=HERE, capture_output=True, text=True, check=True)
    print(name, new, build, sorted(p.name for p in (run / build).iterdir() if p.is_dir())[-1], flush=True)
