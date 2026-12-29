"""Candidate gates on the detail band: registration, leak, invention (design step 5).

Run:  gates.py --run <run> --columns            bounds from known-good/known-bad columns
      python3 -m pipeline.gates --run <run> --route A|B          score candidates, pick per unit

Every scale is stated in 4096-atlas texels and converted to crop pixels with the unit's
texelsPerOutputPx. Bound = known-good + 0.5 x (known-bad - known-good).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L

DETAIL_SIGMA = 12.0       # atlas texels; the composite keeps detail below this
LEAK_BAND = (12.0, 64.0)  # atlas texels; the band the composite discards
FEATURE_BAND = (4.0, 64.0)  # atlas texels; registration flow band
ZONE_DILATE = 24          # atlas texels around eyelids and lips
ERODE = 24                # atlas texels inside the island edge
KEY_AZ, KEY_EL = 35.0, 30.0
STROKE_BAND = (1.5, 12.0)  # atlas texels
STROKE_PCT = 99.5          # threshold = the base's own 99.5th percentile of |band|
STROKE_MIN_AREA = 150.0    # atlas texels^2; pores are smaller
ECC_SIGMA = 32.0          # atlas texels
ECC_MAX_SCALE_DEV = 0.10  # singular values of the affine within 1 +- 0.10
ECC_MAX_SHIFT = 64.0      # atlas texels
WORK_TEXELS = 2.0         # registration runs at 2 atlas texels per pixel on every unit
ROUND_TRIP_LONG = 1536    # known-good resample round trip
BAD_SHIFT = 8.0           # atlas texels, sinusoidal (non-rigid) warp amplitude
BAD_PERIOD = 128.0        # atlas texels
BAD_SHADE = 0.30
GATES = ("registration", "leak", "invention")


def key_dir() -> np.ndarray:
    az, el = math.radians(KEY_AZ), math.radians(KEY_EL)
    return np.array([math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)])


def shading_proxies(run: Path) -> np.ndarray:
    """4096 x 4096 x 3: max(0, n . key), n . up, max(0, n . front) from flat per-face normals.
    The body faces -Y, so front light is n . (0, -1, 0) (Round 3 change 8)."""
    cache = run / "regions" / "shading-proxy3.npy"
    if cache.exists():
        return np.load(cache)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    polys = L.face_uv_polys(mesh)
    vn = mesh["vertex_normals"]
    start, count, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    names = [str(n) for n in mesh["weight_names"]]
    body = mesh["weights"][:, names.index("body")] > 0.5
    faces, vals = [], []
    kd = key_dir()
    for f, (s, c) in enumerate(zip(start.tolist(), count.tolist(), strict=True)):
        idx = lv[s:s + c]
        if not body[idx].all():
            continue
        n = vn[idx].mean(0)
        n = n / (np.linalg.norm(n) or 1.0)
        faces.append(f)
        vals.append([max(0.0, float(n @ kd)), float(n[2]), max(0.0, float(-n[1]))])
    prox = L.raster_faces(polys, faces, values=vals).astype(np.float32)
    np.save(cache, prox)
    return prox


def lum(rgb: np.ndarray) -> np.ndarray:
    return L.to_lab(rgb)[..., 0]


class Unit:
    """One crop unit with everything the gates need, in crop pixels."""

    def __init__(self, run: Path, row: dict, proxies: np.ndarray):
        self.row = row
        self.id = row["id"]
        self.size = tuple(row["cropSize"])
        self.tpp = float(row["texelsPerOutputPx"])
        x0, y0, x1, y1 = row["bbox"]
        reg = run / "regions"
        self.base = L.read_rgb(reg / f"{self.id}-crop.png")
        alt = reg / f"{self.id}-alt.png"
        self.alt = L.read_rgb(alt) if alt.exists() else None
        mask = L.read_gray(reg / f"{self.id}-mask.png")[y0:y1, x0:x1]
        zones = L.read_gray(reg / "zones.png")[y0:y1, x0:x1]
        self.mask = (L.resize(mask, self.size, cv2.INTER_NEAREST) > 0.99).astype(np.float64)
        self.inner = L.erode(self.mask, max(2, int(round(ERODE / self.tpp))))
        z = (L.resize(zones, self.size, cv2.INTER_NEAREST) > 0.5).astype(np.float64)
        self.free = self.inner * (1.0 - L.dilate(z, max(1, int(round(ZONE_DILATE / self.tpp)))))
        p = proxies[y0:y1, x0:x1]
        self.key = L.resize(p[..., 0], self.size, cv2.INTER_AREA)
        self.up = L.resize(p[..., 1], self.size, cv2.INTER_AREA)
        self.front = L.resize(p[..., 2], self.size, cv2.INTER_AREA)
        self.base_L = lum(self.base)

    def px(self, texels: float) -> float:
        return texels / self.tpp


def _stretch8(band: np.ndarray, mask: np.ndarray) -> np.ndarray:
    sel = mask > 0
    sd = float(band[sel].std()) if sel.any() else 0.0
    return np.clip(128.0 + 42.0 * band / (sd or 1.0), 0, 255).astype(np.uint8)


def register(u: Unit, cand: np.ndarray) -> tuple[float, list[list[float]], np.ndarray]:
    """ECC affine (candidate -> base frame) on gradient magnitude, then Farneback residual.
    Returns (median residual flow in atlas texels, 2x3 warp in crop px, warped candidate)."""
    # A fixed texel scale, not a fixed pixel size: forearm crops are 4x upsampled, and at a
    # fixed 1024 px the Farneback pyramid saw an 8-texel warp as 0.03 texels.
    s = min(1.0, u.tpp / WORK_TEXELS)
    wsz = (max(8, round(u.size[0] * s)), max(8, round(u.size[1] * s)))

    # ECC fits global layout only: at sigma 32 texels a local (non-rigid) drift averages out
    # and is left to the residual flow below.
    def grad(Lc):
        g = L.gauss(L.resize(Lc, wsz, cv2.INTER_AREA), u.px(ECC_SIGMA) * s)
        gx = cv2.Sobel(g.astype(np.float32), cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(g.astype(np.float32), cv2.CV_32F, 0, 1, ksize=3)
        return cv2.magnitude(gx, gy)

    cand_L = lum(cand)
    tmpl, inp = grad(u.base_L), grad(cand_L)
    m8 = (L.resize(u.inner, wsz, cv2.INTER_NEAREST) > 0.5).astype(np.uint8)
    warp = np.eye(2, 3, dtype=np.float32)
    try:
        _, warp = cv2.findTransformECC(tmpl, inp, warp, cv2.MOTION_AFFINE,
                                       (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-5), m8, 5)
    except cv2.error:
        return float("inf"), np.eye(2, 3).tolist(), cand
    lin = warp[:, :2].astype(np.float64)
    if (np.abs(np.linalg.svd(lin, compute_uv=False) - 1.0).max() > ECC_MAX_SCALE_DEV
            or np.abs(warp[:, 2]).max() / s * u.tpp > ECC_MAX_SHIFT):
        # The gates measured the unwarped candidate, so the composite must use the identity too
        # (Round 3 change 7; run3 recorded the failed matrix and composited through it).
        return float("inf"), np.eye(2, 3).tolist(), cand
    full = warp.astype(np.float64).copy()
    full[:, 2] /= s
    warped = cv2.warpAffine(cand.astype(np.float32), full.astype(np.float32), u.size,
                            flags=cv2.INTER_LANCZOS4 + cv2.WARP_INVERSE_MAP,
                            borderMode=cv2.BORDER_REFLECT).astype(np.float64)
    warped = np.clip(warped, 0, 1)
    # Layout features (lids, lips, creases, nails) live at 4..64 texels and both images
    # must share them; pores below that differ by design, so flow ignores them.
    lo, hi = u.px(FEATURE_BAND[0]) * s, u.px(FEATURE_BAND[1]) * s
    a = _stretch8(L.mid_band(L.resize(u.base_L, wsz, cv2.INTER_AREA), lo, hi), m8)
    b = _stretch8(L.mid_band(L.resize(lum(warped), wsz, cv2.INTER_AREA), lo, hi), m8)
    flow = cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 4, 21, 5, 7, 1.5, 0)
    mag = np.hypot(flow[..., 0], flow[..., 1])
    # Flow is only measurable where the shared band has structure: the textured half.
    ga = cv2.magnitude(cv2.Sobel(a, cv2.CV_32F, 1, 0), cv2.Sobel(a, cv2.CV_32F, 0, 1))
    sel = m8 > 0
    if sel.any():
        sel &= ga >= np.median(ga[sel])
    med = float(np.median(mag[sel])) if sel.any() else float("inf")
    return med / s * u.tpp, full.tolist(), warped


def leak(u: Unit, img: np.ndarray) -> float:
    band = L.mid_band(lum(img), u.px(LEAK_BAND[0]), u.px(LEAK_BAND[1]))
    vals = [abs(L.pearson(band, L.mid_band(p, u.px(LEAK_BAND[0]), u.px(LEAK_BAND[1])), u.inner))
            for p in (u.key, u.up, u.front)]
    return float(max(vals))


def stroke_area(u: Unit, img_L: np.ndarray, thresh: float) -> float:
    """Per-1000-px area of large high-contrast components in the 1.5..12 texel band inside
    the free zone. Pores are below STROKE_MIN_AREA; painted features (a lip outline, a
    second brow, an eye) are above it."""
    band = np.abs(L.mid_band(img_L, u.px(STROKE_BAND[0]), u.px(STROKE_BAND[1])))
    hot = ((band > thresh) & (u.free > 0.5)).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(hot, connectivity=8)
    min_px = STROKE_MIN_AREA / (u.tpp * u.tpp)
    area = sum(int(stats[i, cv2.CC_STAT_AREA]) for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= min_px)
    return 1000.0 * area / max(1, int((u.free > 0.5).sum()))


def stroke_threshold(u: Unit) -> float:
    band = np.abs(L.mid_band(u.base_L, u.px(STROKE_BAND[0]), u.px(STROKE_BAND[1])))
    sel = u.free > 0.5
    return float(np.percentile(band[sel], STROKE_PCT)) if sel.any() else float("inf")


def invention(u: Unit, img: np.ndarray) -> float:
    t = stroke_threshold(u)
    return stroke_area(u, lum(img), t) - stroke_area(u, u.base_L, t)


GAIN_BAND = (1.0, 4.0)     # atlas texels; Round 3 detail-gain floor


def detail_gain(u: Unit, img: np.ndarray) -> float:
    """std of the 1..4-texel L* band over the free zone, candidate / base. A floor against an
    unedited return; it does not measure value (design Round 3)."""
    sel = u.free > 0.5
    b = lambda x: L.mid_band(x, u.px(GAIN_BAND[0]), u.px(GAIN_BAND[1]))[sel]
    return float(b(lum(img)).std() / max(1e-9, b(u.base_L).std()))


def score(u: Unit, cand: np.ndarray) -> dict:
    reg, warp, warped = register(u, cand)
    return {"registration": round(reg, 4) if math.isfinite(reg) else ECC_MAX_SHIFT, "leak": round(leak(u, warped), 4),
            "invention": round(invention(u, warped), 4), "detailGain": round(detail_gain(u, warped), 4),
            "warp": warp}


# --- known-good / known-bad columns ---------------------------------------------------

def known_good(u: Unit) -> np.ndarray:
    s = ROUND_TRIP_LONG / max(u.size)
    small = L.resize(u.base, (round(u.size[0] * s), round(u.size[1] * s)))
    return np.clip(L.resize(small, u.size), 0, 1)


def bad_shift(u: Unit) -> np.ndarray:
    a, p = u.px(BAD_SHIFT), u.px(BAD_PERIOD)
    h, w = u.size[1], u.size[0]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    mx = xx + a * np.sin(2 * np.pi * yy / p)
    my = yy + a * np.sin(2 * np.pi * xx / p)
    return np.clip(cv2.remap(u.base.astype(np.float32), mx, my, cv2.INTER_LINEAR,
                             borderMode=cv2.BORDER_REFLECT).astype(np.float64), 0, 1)


def bad_shade(u: Unit) -> np.ndarray:
    return np.clip(u.base * ((1.0 - BAD_SHADE) + BAD_SHADE * u.key)[..., None], 0, 1)


def bad_mouth(u: Unit) -> np.ndarray:
    """A lip outline pasted where the free zone is deepest."""
    img = u.base.copy()
    dist = cv2.distanceTransform((u.free > 0.5).astype(np.uint8), cv2.DIST_L2, 5)
    cy, cx = np.unravel_index(int(np.argmax(dist)), dist.shape)
    ax = (max(4, int(u.px(60))), max(2, int(u.px(22))))
    th = max(2, int(round(u.px(5))))
    colour = (0.45, 0.18, 0.18)
    cv2.ellipse(img, (int(cx), int(cy)), ax, 0, 0, 360, colour, th, cv2.LINE_AA)
    cv2.line(img, (int(cx - ax[0]), int(cy)), (int(cx + ax[0]), int(cy)), colour, th, cv2.LINE_AA)
    return img


def columns(u: Unit) -> dict:
    """Known-good is the second-nearest CC0 skin in the same layout (a different person's
    pores, same features) when regions wrote one; the resample round trip of the base is
    reported beside it. The round trip alone sets a floor no generated candidate reaches."""
    trip = score(u, known_good(u))
    good = score(u, u.alt) if u.alt is not None else trip
    bad = {"registration": score(u, bad_shift(u))["registration"],
           "leak": score(u, bad_shade(u))["leak"],
           "invention": score(u, bad_mouth(u))["invention"]}
    out = {}
    for g in GATES:
        kg, kb = good[g], bad[g]
        out[g] = {"knownGood": kg, "knownBad": kb, "roundTrip": trip[g],
                  "knownGoodSource": "alt-cc0" if u.alt is not None else "round-trip",
                  "bound": round(kg + 0.5 * (kb - kg), 4), "separated": bool(kb > kg)}
    return out


def applied(bounds: dict) -> list[str]:
    """Gates whose known-bad column exceeds its known-good column on this unit. A gate that
    does not separate cannot tell good from bad here and is not applied; it stays in
    gates.json with separated=false and the pixel grade covers it."""
    return [g for g in GATES if bounds[g]["separated"]]


def passes(values: dict, bounds: dict) -> bool:
    gs = applied(bounds)
    return bool(gs) and all(values[g] <= bounds[g]["bound"] for g in gs)


def pick(rows: list[dict], bounds: dict) -> str | None:
    ok = [r for r in rows if r["pass"]]
    if not ok:
        return None

    def norm(r):
        return sum(r[g] / max(1e-9, abs(bounds[g]["bound"])) for g in applied(bounds))

    return min(ok, key=lambda r: (round(norm(r), 9), r["sha"]))["sha"]


def load_units(run: Path) -> list[Unit]:
    prox = shading_proxies(run)
    regions = json.loads((run / "regions" / "regions.json").read_text())
    return [Unit(run, row, prox) for row in regions["regions"]]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--columns", action="store_true")
    ap.add_argument("--route", choices=["A", "B", "D"])
    a = ap.parse_args()
    run = Path(a.run)
    gpath = run / "gates.json"
    gj = json.loads(gpath.read_text()) if gpath.exists() else {"bounds": {}, "routes": {}}
    units = load_units(run)
    if a.columns or not gj["bounds"]:
        gj["bounds"] = {u.id: columns(u) for u in units}
    if a.route:
        table = {}
        for u in units:
            rows = []
            for meta in sorted((run / "candidates").glob("*.json")):
                m = json.loads(meta.read_text())
                if m["route"] != a.route or m["unit"] != u.id:
                    continue
                img = L.read_rgb(meta.with_suffix(".png"))
                img = np.clip(L.resize(img, u.size), 0, 1)
                v = score(u, img)
                v.update({"sha": m["sha256"], "pass": passes(v, gj["bounds"][u.id])})
                rows.append(v)
            table[u.id] = {"candidates": rows, "pick": pick(rows, gj["bounds"][u.id])}
        gj["routes"][a.route] = table
    L.write_json(gpath, gj)
    L.emit({"stage": "gates", "route": a.route, "units": len(units),
            "picks": {k: v["pick"] for k, v in gj["routes"].get(a.route or "", {}).items()},
            "bounds": gj["bounds"]})


if __name__ == "__main__":
    main()
