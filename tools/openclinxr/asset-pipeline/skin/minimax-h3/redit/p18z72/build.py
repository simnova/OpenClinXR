"""Item 18z72: recipe canthus with punctum_s <s> (and --debug for zone colours) on each actor's pre-canthus skin.

  python3 redit/p18z72/build.py <s> [--debug] [actor ...]   (from the station dir) -> <run>/redit/p18z72/s<s>[-dbg]/skin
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
    "tara": ("peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6", "redit/chainbuild-t25/19-normal_base"),
    "robert": ("reference_cast/robert_reference/run2", "redit/chainbuild-a39/11-normal_base"),
    "kevin": ("peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1", "chainbuild-recipe6/11-normal_base"),
    "resident": ("ward_delirium_med_rec_v1/senior_resident_ward_v1/run1", "chainbuild-r5/11-normal_base"),
    "spouse": ("ed_chest_pain/ed_chest_pain_spouse_adult/run3", "chainbuild-r4/11-normal_base"),
}
s, rest = sys.argv[1], sys.argv[2:]
debug = "--debug" in rest
for name in [a for a in rest if a != "--debug"] or ACTORS:
    run, base = ACTORS[name]
    run = STORE / run
    d = run / f"redit/p18z72/s{s}{'-dbg' if debug else ''}"
    d.mkdir(parents=True, exist_ok=True)
    (d / "params.json").write_text(json.dumps({**CANTHUS, "punctum_s": float(s)}))
    out = subprocess.run([sys.executable, "-m", "ops.canthus", "--run", str(run), "--src", str(run / base),
                          "--dst", str(d / "skin"), "--params", str(d / "params.json"), *(["--debug"] if debug else [])],
                         cwd=HERE, capture_output=True, text=True, check=True)
    (d / "skin/sclera.json").write_text(json.dumps(SCLERA))
    print(name, json.dumps([e["puncta"] for e in json.loads(out.stdout)["eyes"]]))
