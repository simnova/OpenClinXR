"""Item 18z70: why the canthus aperture's medial end is -radius on some actors.

  python3 redit/p18z70/diag.py [actor ...]   (from the station dir)
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from lib import skinlib as L  # noqa: E402
from ops.canthus import FrontView, bake_positions, eye_hulls  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

ACTORS = {
    "tara": "peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6",
    "robert": "reference_cast/robert_reference/run2",
    "kevin": "peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1",
    "resident": "ward_delirium_med_rec_v1/senior_resident_ward_v1/run1",
    "spouse": "ed_chest_pain/ed_chest_pain_spouse_adult/run3",
}
for name in sys.argv[1:] or ACTORS:
    mesh = L.load_mesh(STORE / ACTORS[name] / "base" / "mesh.npz")
    for cen, eq in eye_hulls(mesh):
        rad = float(np.median(-eq[:, 3] - eq[:, :3] @ cen))
        pos, cov = bake_positions(mesh, cen)
        fv = FrontView(pos, cov, cen, rad)
        disc = np.isfinite(fv.eye)
        vis = disc & (fv.eye < fv.skin)
        noskin = disc & np.isinf(fv.skin)
        au, aw = fv.aperture()
        k = np.argsort(au)[:20]
        # medial-most visible cells with skin behind/in front known vs. holes
        hole_u = (fv.X[noskin] - cen[0]) * (1 if cen[0] > 0 else -1) * 1000
        print(name, "R" if cen[0] < 0 else "L", "cen", np.round(cen * 1000, 1), "rad %.2f mm" % (rad * 1000),
              "cov", int(cov.sum()), "disc", int(disc.sum()), "vis", int(vis.sum()), "noskin", int(noskin.sum()),
              "hole u min %.2f" % (hole_u.min() if hole_u.size else np.nan),
              "u0 %.2f w0 %.2f" % (au[k].mean(), np.median(aw[k])))
