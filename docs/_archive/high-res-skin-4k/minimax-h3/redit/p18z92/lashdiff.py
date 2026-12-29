"""Item 18z92: eyelash rows of the shipped partner vs the face-locked build, right (x<0) upper lateral corner.
Per vertex: displacement, and the distance to the nearest body prim-0 vertex in each file (a seat buried in the lid
or lifted off it). Lash count by lateral band.
  python3 redit/p18z92/lashdiff.py   (from redit/p18z92)"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "p18z91"))
import glbio  # noqa: E402

W = Path(__file__).resolve().parents[1] / "p18z91" / "work"


def lash_and_body(raw):
    js, blob = glbio.parse(raw)
    (li,) = [i for i, m in enumerate(js["meshes"]) if "eyelash" in m["name"].lower()]
    p = js["meshes"][li]["primitives"][0]
    pos = glbio.accessor(js, blob, p["attributes"]["POSITION"]).astype(float)
    idx = glbio.accessor(js, blob, p["indices"]).reshape(-1, 3)
    (bi,) = [i for i, m in enumerate(js["meshes"]) if m["name"].endswith("_body")]
    at = js["meshes"][bi]["primitives"][0]["attributes"]
    body = glbio.accessor(js, blob, at["POSITION"]).astype(float)
    nrm = glbio.accessor(js, blob, at["NORMAL"]).astype(float)
    return pos, idx, (body, nrm)


def signed(p, bn):
    """Distance along the nearest body vertex normal (mm); negative = under the skin."""
    body, nrm = bn
    out = np.empty(len(p))
    for k in range(0, len(p), 512):
        q = p[k:k + 512]
        j = ((q[:, None, :] - body[None]) ** 2).sum(-1).argmin(1)
        out[k:k + 512] = ((q - body[j]) * nrm[j]).sum(1)
    return out * 1000


a_pos, a_idx, a_body = lash_and_body((W / "partner-head.glb").read_bytes())
b_pos, b_idx, b_body = lash_and_body((W / "partner-facelock.glb").read_bytes())
print("lash verts", len(a_pos), len(b_pos), "tris", len(a_idx), len(b_idx), "index equal", np.array_equal(a_idx, b_idx))
d = np.linalg.norm(a_pos - b_pos, axis=1) * 1000
right = a_pos[:, 0] < 0
eye_y = np.median(a_pos[right, 1])
upper = right & (a_pos[:, 1] > eye_y)
xs = a_pos[upper, 0]
print("right upper verts", upper.sum(), "x range mm", round(xs.min() * 1000, 1), round(xs.max() * 1000, 1))


def near(p, bn):
    body = bn[0]
    out = np.empty(len(p))
    for k in range(0, len(p), 512):
        out[k:k + 512] = np.sqrt(((p[k:k + 512, None, :] - body[None]) ** 2).sum(-1)).min(1)
    return out * 1000


edges = np.quantile(-xs, [0, .2, .4, .6, .8, 1.0])
for lo, hi in zip(edges[:-1], edges[1:]):
    m = upper & (-a_pos[:, 0] >= lo) & (-a_pos[:, 0] <= hi)
    na, nb = near(a_pos[m], a_body), near(b_pos[m], b_body)
    print(f"|x| {lo * 1000:6.1f}-{hi * 1000:6.1f} mm n {m.sum():4d} move p50 {np.median(d[m]):5.2f} max {d[m].max():5.2f}"
          f" | body-near shipped p50 {np.median(na):5.2f} locked p50 {np.median(nb):5.2f}"
          f" | dy p50 {np.median((b_pos[m, 1] - a_pos[m, 1]) * 1000):+5.2f} dz p50 {np.median((b_pos[m, 2] - a_pos[m, 2]) * 1000):+5.2f}")
    sa, sb = signed(a_pos[m], a_body), signed(b_pos[m], b_body)
    print(f"    under skin shipped {(sa < 0).mean():.2f} locked {(sb < 0).mean():.2f}"
          f" | signed p50 shipped {np.median(sa):+5.2f} locked {np.median(sb):+5.2f}")
