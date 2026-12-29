"""Item 18z71: per actor and eye, ring skin Lab and caruncle core Lab (mask > 0.8) in a canthus step's albedo.

  python3 redit/p18z71/skinl.py [k]   (from the station dir; k: read <run>/redit/p18z71/k<k>/skin instead)
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from lib import skinlib as L  # noqa: E402
from ops.canthus import bake_positions, eye_hulls, zones  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

ACTORS = {
    "tara": ("peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6", "redit/chainbuild-t25/20-canthus"),
    "robert": ("reference_cast/robert_reference/run2", "redit/chainbuild-a38/12-canthus"),
    "kevin": ("peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1", "chainbuild-recipe5/12-canthus"),
    "resident": ("ward_delirium_med_rec_v1/senior_resident_ward_v1/run1", "chainbuild-r4/12-canthus"),
    "spouse": ("ed_chest_pain/ed_chest_pain_spouse_adult/run3", "chainbuild-r3/12-canthus"),
}
k = sys.argv[1] if len(sys.argv) > 1 else None
for name, (run, step) in ACTORS.items():
    run = STORE / run
    src = run / f"redit/p18z71/k{k}/skin" if k else run / step
    if not (src / "albedo.png").exists():
        continue
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    for cen, eq in eye_hulls(mesh):
        pos, cov = bake_positions(mesh, cen)
        z = zones(pos, cov, cen, eq)
        ring = cov & (z["_s"] > 4) & (z["_s"] < 8) & (pos[..., 1] < cen[1])
        sk = np.median(lab[ring], axis=0)
        cr = np.median(lab[z["caruncle"] > 0.8], axis=0)
        c = lambda v: float(np.hypot(v[1], v[2]))
        print(name, "R" if cen[0] < 0 else "L", "skin L %.1f a %.1f b %.1f C %.1f" % (*sk, c(sk)),
              "| caruncle L %.1f a %.1f b %.1f C %.1f" % (*cr, c(cr)), "| ratio %.2f" % (c(cr) / c(sk)))
