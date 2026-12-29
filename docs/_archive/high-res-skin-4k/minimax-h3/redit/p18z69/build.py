"""Item 18z69: recipe canthus with caruncle_ref_L 60 (Tara's ring skin L 58.5-60.6) on each actor's pre-canthus skin.

  python3 redit/p18z69/build.py   (from the station dir) -> <run>/redit/p18z69/ref60/skin
"""
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.recipe import CANTHUS, SCLERA  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

HERE = Path(__file__).resolve().parents[2]
ACTORS = {
    "spouse": ("ed_chest_pain/ed_chest_pain_spouse_adult/run3", "chainbuild-r3/11-normal_base"),
    "resident": ("ward_delirium_med_rec_v1/senior_resident_ward_v1/run1", "chainbuild-r3/11-normal_base"),
    "kevin": ("peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1", "chainbuild-recipe4/11-normal_base"),
}
for name in sys.argv[1:] or ACTORS:
    run, base = ACTORS[name]
    run = STORE / run
    d = run / "redit/p18z69/ref60"
    d.mkdir(parents=True, exist_ok=True)
    (d / "params.json").write_text(json.dumps({**CANTHUS, "caruncle_ref_L": 60.0}))
    out = subprocess.run([sys.executable, "-m", "ops.canthus", "--run", str(run), "--src", str(run / base),
                          "--dst", str(d / "skin"), "--params", str(d / "params.json")],
                         cwd=HERE, capture_output=True, text=True, check=True)
    (d / "skin/sclera.json").write_text(json.dumps(SCLERA))
    print(name, out.stdout.strip()[-400:])
