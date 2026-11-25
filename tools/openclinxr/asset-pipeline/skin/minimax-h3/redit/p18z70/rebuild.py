"""Item 18z70: rebuild Robert, Kevin and the resident after the canthus aperture fix. Each new chain is a copy of
the shipped one (same params; the canthus op's code changed), built into a new chainbuild dir; canthus reports kept.

  python3 redit/p18z70/rebuild.py [actor ...]   (from the station dir)
"""
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.render_views import STORE  # noqa: E402

HERE = Path(__file__).resolve().parents[2]
ACTORS = {   # run, old chain, new chain, new build dir (all relative to run)
    "robert": ("reference_cast/robert_reference/run2", "redit/chain-a37.json", "redit/chain-a38.json", "redit/chainbuild-a38"),
    "kevin": ("peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1", "chain-kevin4.json", "chain-kevin5.json", "chainbuild-recipe5"),
    "resident": ("ward_delirium_med_rec_v1/senior_resident_ward_v1/run1", "chain-resident-r3.json", "chain-resident-r4.json",
                 "chainbuild-r4"),
}
for name in sys.argv[1:] or ACTORS:
    run, old, new, build = ACTORS[name]
    run = STORE / run
    (run / new).write_text((run / old).read_text())
    r = subprocess.run([sys.executable, "-m", "optimise.redit_chain", "--run", str(run), "--chain", str(run / new),
                        "--out", str(run / build)], cwd=HERE, capture_output=True, text=True, check=True)
    step = next((run / build).glob("*-canthus"))
    print(name, new, build, step.name, flush=True)
    rep = subprocess.run([sys.executable, "-m", "ops.canthus", "--run", str(run), "--src",
                          str(next((run / build).glob(f"{int(step.name[:2]) - 1:02d}-*"))), "--dst", "/tmp/p18z70-" + name,
                          "--params", str(next((run / build).glob(f"{step.name}-*.json"), "")) or "/dev/null"],
                         cwd=HERE, capture_output=True, text=True, check=False)
    print(name, rep.stdout.strip()[-700:] or rep.stderr[-400:], flush=True)
