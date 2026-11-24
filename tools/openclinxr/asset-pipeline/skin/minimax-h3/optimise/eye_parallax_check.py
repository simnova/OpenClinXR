"""Eye plan Step 8 gate: apparent pupil shift, --eye-parallax on vs off, measured vs ray-traced.

  python3 -m optimise.eye_parallax_check --off <render dir> --on <render dir> [--views closeup_face,...]

Both dirs come from render_skin --eye-dump (eye-map-<view>.npz carries the camera fwd). Measured: the
largest dark (L* < 8) component inside the mapped iris, mean world |x| / z of its pixels, on minus off.
Predicted: the same optics as eyes.eye_parallax (eyeball sphere, corneal normal normalize(P - C),
eta 1/ior, iris plane at apex - depth x axis), geometry from the on-render's 'eye parallax' note; a
pupil disc of the off-render's measured radius is traced back to the sphere (on) or painted around the
apex (off) and the screen-area centroids compared.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.ndimage import label
from scipy.optimize import least_squares

from optimise import eye_metrics as M

NR, NT = 12, 48


def _refract(i, n, eta):
    c = -i @ n
    return eta * i + (eta * c - np.sqrt(1 - eta * eta * (1 - c * c))) * n


def _pupil(d: Path, view: str, code: int):
    m = np.load(d / f"eye-map-{view}.npz")
    x0, y0, x1, y1 = (int(v) for v in m["box"])
    lab = M.L.to_lab(M.L.read_rgb(next(d.glob(f"*-{view}_lit.png")))[y0:y1, x0:x1])
    lb, _ = label((m["side"] == code) & (lab[..., 0] < 8) & (m["d"] < 1.0))
    pm = lb == 1 + int(np.argmax(np.bincount(lb.ravel())[1:]))
    return m, pm


def predict(g: dict, D, rp: float, ior: float, depth: float) -> float:
    """Predicted world-|x| shift (mm) of the pupil's screen-area centroid, on minus off."""
    apex, ax, C, ctr = (np.array(g[k]) for k in ("apex", "axis", "C", "ball_ctr"))
    r = g["ball_r"]
    Q = apex - depth * ax
    e1 = np.cross([0, 0, 1.0], ax); e1 /= np.linalg.norm(e1)
    e2 = np.cross(ax, e1)
    a0 = (apex - ctr) / np.linalg.norm(apex - ctr)
    U = np.cross([0, 0, 1.0], D); U /= np.linalg.norm(U)
    V = np.cross(D, U)

    def P_of(s):
        v = a0 + s[0] * e1 + s[1] * e2
        return ctr + r * v / np.linalg.norm(v)

    def trace(target, s0):
        def res(s):
            P = P_of(s)
            T = _refract(D, (P - C) / np.linalg.norm(P - C), 1 / ior)
            H = P + ((Q - P) @ ax) / (T @ ax) * T
            return [(H - target) @ e1, (H - target) @ e2]
        return least_squares(res, s0).x
    s_c = trace(Q, [0.0, 0.0])
    on, off = [], []
    for rr in np.linspace(0, rp, NR)[1:]:
        for th in np.linspace(0, 2 * np.pi, NT, endpoint=False):
            o = rr * (np.cos(th) * e1 + np.sin(th) * e2)
            on.append(P_of(trace(Q + o, s_c)))
            off.append(P_of(o / r))

    def cx(P):   # screen-area weighted mean |x|: area element from neighbouring samples in screen space
        P = np.array(P)
        S = np.c_[P @ U, P @ V].reshape(NR - 1, NT, 2)
        dth = np.linalg.norm(np.roll(S, -1, axis=1) - S, axis=2)
        dr = np.linalg.norm(np.diff(S, axis=0, prepend=S[:1]), axis=2)
        dr[0] = dr[1]
        w = (dth * dr).ravel()
        return float(np.sum(np.abs(P[:, 0]) * w) / w.sum())
    return (cx(on) - cx(off)) * 1000


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--off", required=True)
    ap.add_argument("--on", required=True)
    ap.add_argument("--views", default="closeup_face,closeup_face34L,closeup_face34R")
    a = ap.parse_args()
    off, on = Path(a.off), Path(a.on)
    note = next(n for n in json.loads((on / "render.json").read_text())["notes"] if n.startswith("eye parallax"))
    geo = json.loads(note[note.index("{"):])
    ior = float(note.split("ior ")[1].split(",")[0])
    depth = float(note.split("depth_mm ")[1].split(",")[0]) / 1000
    p0: dict = {}
    for code, s in ((1, "L"), (2, "R")):
        m, pm = _pupil(off, "closeup_face", code)
        p0[s] = float(np.mean([2 * np.std(m["absx"][pm]), 2 * np.std(m["z"][pm])]))
    rows = []
    for view in a.views.split(","):
        for code, s in ((1, "L"), (2, "R")):
            m_off, pf = _pupil(off, view, code)
            m_on, pn = _pupil(on, view, code)
            meas = float(np.mean(m_on["absx"][pn]) - np.mean(m_off["absx"][pf]))
            pred = predict(geo[s], m_on["fwd"], p0[s] / 1000, ior, depth)
            rows.append({"view": view, "eye": s, "pupil_r_mm": round(p0[s], 2), "pupil_px": [int(pf.sum()), int(pn.sum())],
                         "measured_dx_mm": round(meas, 3), "predicted_dx_mm": round(pred, 3),
                         "ratio": round(meas / pred, 3) if abs(pred) > 0.2 else None})
    print(json.dumps(rows, indent=1))


if __name__ == "__main__":
    main()
