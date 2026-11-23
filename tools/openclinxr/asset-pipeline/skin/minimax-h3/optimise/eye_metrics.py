"""Eye region metrics on a render, from the visible-eye pixel map render_skin --eye-dump writes.

  python3 -m optimise.eye_metrics --png <render.png> --map <eye-map-<camera>.npz> [--out <json>]

Per eye (L = actor's left, +x): sclera CIELAB in three zones (medial |x| 18-23 mm, lateral |x| >= 37 mm,
upper third of the visible sclera by world z), iris median L*, hue and chroma (d 0.40-0.90, catchlight
pixels excluded), limbus radial median L* for d 0.80..1.20 in 0.02 steps, catchlight components
(L* > 90 inside d < 1.0: count, area px, roundness = major/minor axis), pupil L* and equivalent
diameter (L* < 15 within d < 0.45), limbus 10-90 width in px (iris d 0.80 to sclera d 1.20).
Clinical look-alike flags: arcus (a pale ring over the peripheral iris: the d 0.88-0.96 maximum exceeds
the d 0.80-0.86 iris median by > 5 L*; a grey limbus band shows as limbus_width_px, judged against
the procedural baseline by the caller), injection (sclera a*), icterus (sclera b* > 8), blue sclera (b* < 0),
anisocoria (pupil diameter L/R differ > 5%), leukocoria (pupil L* > 10).
d is the UV distance from the iris centre over the procedural iris radius (1.0 = MPFB iris edge).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L

LIMBUS_BINS = np.round(np.arange(0.80, 1.2001, 0.02), 2)


def _lab_stats(lab: np.ndarray, m: np.ndarray) -> dict | None:
    if m.sum() < 5:
        return None
    v = lab[m]
    return {"n": int(m.sum()), "L": round(float(np.median(v[:, 0])), 1), "a": round(float(np.median(v[:, 1])), 1),
            "b": round(float(np.median(v[:, 2])), 1)}


def _components(mask: np.ndarray) -> list[dict]:
    n, lab, stats, _c = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    out = []
    for k in range(1, n):
        ys, xs = np.nonzero(lab == k)
        area = int(stats[k, cv2.CC_STAT_AREA])
        rnd = None   # major/minor axis ratio; undefined below 5 px (a 3-4 px line gives a 0 minor axis)
        if area >= 5:
            ev = np.sort(np.linalg.eigvalsh(np.cov(np.stack([xs, ys]).astype(float))))
            rnd = round(float(np.sqrt(max(ev[1], 1e-6) / max(ev[0], 0.0833))), 2)
        out.append({"area": area, "roundness": rnd, "cx": round(float(xs.mean()), 1), "cy": round(float(ys.mean()), 1)})
    return sorted(out, key=lambda c: -c["area"])


def _ramp_width(prof: dict, d: np.ndarray, eye: np.ndarray) -> float | None:
    """10-90 width of the iris -> sclera L* rise, in px (d units x px per d unit from the map gradient)."""
    ks = sorted(prof, key=float)
    if len(ks) < 5:
        return None
    x = np.array([float(k) for k in ks])
    y = np.maximum.accumulate(np.array([prof[k] for k in ks]))
    lo, hi = y[0], y[-1]
    if hi - lo < 5:
        return None
    t10, t90 = np.interp([lo + 0.1 * (hi - lo), lo + 0.9 * (hi - lo)], y + np.arange(len(y)) * 1e-6, x)
    gy, gx = np.gradient(np.where(eye, d, np.nan))
    g = np.hypot(gx, gy)[eye & (np.abs(d - 1.0) < 0.1)]
    g = g[np.isfinite(g)]
    return round(float((t90 - t10) / np.median(g)), 1) if g.size else None


def metrics(png: Path, emap: Path) -> dict:
    m = np.load(emap)
    x0, y0, x1, y1 = (int(v) for v in m["box"])
    lab = L.to_lab(L.read_rgb(png)[y0:y1, x0:x1])
    side, d, absx, z = m["side"], m["d"], m["absx"], m["z"]
    out: dict = {"png": str(png), "map": str(emap), "box": [x0, y0, x1, y1], "eyes": {}}
    for code, name in ((1, "L"), (2, "R")):
        eye = side == code
        if eye.sum() < 50:
            continue
        sclera = eye & (d > 1.15)
        zs = z[sclera]
        upper = sclera & (z >= np.percentile(zs, 66.7)) if zs.size else sclera
        glint = eye & (lab[..., 0] > 90)
        iris = eye & (d >= 0.40) & (d <= 0.90) & ~glint
        il = lab[iris]
        hue = float(np.degrees(np.arctan2(np.median(il[:, 2]), np.median(il[:, 1])))) if il.size else None
        prof = {}
        for b in LIMBUS_BINS:
            k = eye & (np.abs(d - b) <= 0.01) & ~glint
            prof[f"{b:.2f}"] = round(float(np.median(lab[..., 0][k])), 1) if k.sum() >= 5 else None
        disc = eye & (d < 1.0)
        comps = _components(glint & disc)
        pupil = eye & (d < 0.45) & (lab[..., 0] < 15)
        core = eye & (d < 0.20) & ~glint
        rec = {
            "n_px": int(eye.sum()),
            "sclera": {"medial": _lab_stats(lab, sclera & (absx >= 18) & (absx <= 23)),
                       "lateral": _lab_stats(lab, sclera & (absx >= 37)),
                       "upper": _lab_stats(lab, upper), "all": _lab_stats(lab, sclera)},
            "iris": {"L": round(float(np.median(il[:, 0])), 1), "hue": round(hue, 1),
                     "chroma": round(float(np.hypot(np.median(il[:, 1]), np.median(il[:, 2]))), 1)} if il.size else None,
            "limbus_profile_L": prof,
            "catchlights": {"count": len(comps), "components": comps[:6],
                            "outside_disc": int(len(_components(glint & ~disc)))},
            "pupil": {"L": round(float(np.median(lab[..., 0][core])), 1) if core.sum() >= 5 else None,
                      "diameter_px": round(float(2 * np.sqrt(pupil.sum() / np.pi)), 1)},
        }
        p = {k: v for k, v in prof.items() if v is not None}
        ring = [v for k, v in p.items() if 0.88 <= float(k) <= 0.96]
        inner = [v for k, v in p.items() if 0.80 <= float(k) <= 0.86]
        rec["limbus_width_px"] = _ramp_width(p, d, eye)
        rec["flags"] = {
            "arcus": bool(ring and inner and max(ring) > float(np.median(inner)) + 5.0),
            "injection_a": rec["sclera"]["all"]["a"] if rec["sclera"]["all"] else None,
            "icterus": bool(rec["sclera"]["all"] and rec["sclera"]["all"]["b"] > 8),
            "blue_sclera": bool(rec["sclera"]["all"] and rec["sclera"]["all"]["b"] < 0),
            "leukocoria": bool(rec["pupil"]["L"] is not None and rec["pupil"]["L"] > 10),
        }
        out["eyes"][name] = rec
    pd = [e["pupil"]["diameter_px"] for e in out["eyes"].values()]
    out["anisocoria"] = bool(len(pd) == 2 and min(pd) > 0 and abs(pd[0] - pd[1]) / max(pd) > 0.05)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--png", required=True)
    ap.add_argument("--map", required=True)
    ap.add_argument("--out")
    a = ap.parse_args()
    r = metrics(Path(a.png), Path(a.map))
    text = json.dumps(r, indent=1)
    if a.out:
        Path(a.out).write_text(text + "\n", encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
