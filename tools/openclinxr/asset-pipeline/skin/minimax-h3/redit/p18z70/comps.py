"""Item 18z70: connected components of the front-view aperture mask per actor and eye.

  python3 redit/p18z70/comps.py [actor ...]   (from the station dir)
"""
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from lib import skinlib as L  # noqa: E402
from ops.canthus import FrontView, bake_positions, eye_hulls  # noqa: E402
from optimise.render_views import STORE  # noqa: E402

sys.path.insert(0, str(Path(__file__).parent))
from diag import ACTORS  # noqa: E402

OUT = Path(__file__).parent
for name in sys.argv[1:] or ["tara", "kevin"]:
    mesh = L.load_mesh(STORE / ACTORS[name] / "base" / "mesh.npz")
    for cen, eq in eye_hulls(mesh):
        rad = float(np.median(-eq[:, 3] - eq[:, :3] @ cen))
        pos, cov = bake_positions(mesh, cen)
        fv = FrontView(pos, cov, cen, rad)
        vis = (np.isfinite(fv.eye) & (fv.eye < fv.skin)).astype(np.uint8)
        n, lab, st, cc = cv2.connectedComponentsWithStats(vis, connectivity=8)
        side = 1 if cen[0] > 0 else -1
        rows = []
        for i in range(1, n):
            m = lab == i
            u = (fv.X[m] - cen[0]) * side * 1000
            w = (fv.Z[m] - cen[2]) * 1000
            rows.append((int(st[i, 4]), round(float(u.min()), 2), round(float(u.max()), 2),
                         round(float(w.min()), 2), round(float(w.max()), 2)))
        rows.sort(reverse=True)
        e = "R" if side < 0 else "L"
        print(name, e, "components", n - 1, "(px, umin, umax, wmin, wmax):", rows[:6])
        img = np.where(np.isinf(fv.skin), 0, 128).astype(np.uint8)
        img[vis > 0] = 255
        cv2.imwrite(str(OUT / f"vis-{name}-{e}.png"), img[::-1])
