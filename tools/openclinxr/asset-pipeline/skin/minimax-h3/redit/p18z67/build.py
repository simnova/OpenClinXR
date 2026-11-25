"""Item 18z67: recipe vs t17c (evolve-canthus-7e gen02/c2) canthus on Robert run2 chain-a36's pre-canthus skin.

  python3 redit/p18z67/build.py   (from the station dir) -> <run2>/redit/p18z67/{recipe,t17c}/skin
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from optimise.evolve import build, recipe_genome  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

RUN = STORE / "reference_cast/robert_reference/run2"
BASE = RUN / "redit/chainbuild-a36/11-normal_base"
T17C = {"car_u": 1.7773, "car_hw": 2.8198546832362053, "car_hh": 0.9589, "car_L": -16.0, "car_a": 29.981029738675275,
        "car_b": 19.532494675218842, "rough_car": 0.2537, "wet_core": 0.7345488418776288, "relief": 0.32974084565355694,
        "mottle": 3.699, "feather": 1.6487, "mar_L": -3.9645909228913685, "mar_a": 21.764, "rough_mar": 0.4636271275768326,
        "med_gain": 0.6985418942862472, "med_to": 0.02351646784962511, "tint_g": 0.5065474539241849,
        "tint_b": 0.4142094425368084, "plica_gain": 0.45, "plica_to": 0.0198}

for name, g in (("recipe", recipe_genome()), ("t17c", T17C)):
    print(build(RUN, BASE, RUN / "redit/p18z67" / name, g))
