"""Self-evaluation for a baked groom: every metric is "lower is better" against a target.

  scalp_back / scalp_top / scalp_front : share of hair-growing scalp no strand covers, at 0.6 m
  rising_p99        : 99th-percentile height of strands above the upper skull (m)
  mesh_penetration  : share of near-head strand points inside the avatar's real head mesh
  face_cover        : share of strand points hanging in front of the face
  length_err        : how far the hair ends above the requested length (m)
  lod_pop           : worst hair-coverage jump between adjacent LODs at their switch distance
  physics_stretch   : max guide stretch in a 1.5 s head-sway simulation (physics LODs only)
  verts_over_budget : LOD0 vertices per eye / budget - 1 (positive = over)
"""
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import bake_hair as bh  # noqa: E402
import hair_reference_render as hrr  # noqa: E402

VIEWS = {"scalp_back": (180.0, 0.0), "scalp_top": (0.0, 80.0), "scalp_front": (0.0, 5.0)}


def srgb_to_linear(hexstr):
    h = hexstr.lstrip("#")
    c = np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)])
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _vertex_normals(V, F):
    n = np.zeros_like(V)
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    # Orient each face outward from the head's centroid (exports vary in winding).
    cen = V.mean(axis=0)
    flip = np.einsum("ij,ij->i", fn, V[F].mean(axis=1) - cen) < 0
    fn[flip] *= -1
    for j in range(3):
        np.add.at(n, F[:, j], fn)
    return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)


def evaluate(path, color_hex, floor_local, mesh=None, neck_y=None, budget=3e6, res=320, quick=False,
             intent=None, envelope=None):
    """intent: what the groom means to do (hair_groom.groom info["intent"]), so metrics don't
    punish it -- a fringe covers the forehead, a ponytail's tail stands off the head, a fade's
    stubble zone shows tinted scalp -- and conformance checks can verify it was done."""
    from scipy.spatial import cKDTree

    intent = intent or {}
    import hair_groom as _hg
    _hg.HAIRLINE_K = float(intent.get("hairline_k", 1.0))     # same hairline the groom used
    a = hrr.load_cxrhair(path)
    a["color"] = srgb_to_linear(color_hex)
    fade = intent.get("fade")
    if fade:
        import hair_groom as hg

        def stubble(u, f=fade):
            # Most of a fade / taper gradient, and all of an undercut's clipped band, is meant to
            # show the tinted scalp (sides and back only).
            az = np.arctan2(u[:, 0], u[:, 2])
            hl = hg.hairline_at(az)
            top = hl + f["width"] if "width" in f else f["top"]
            frac = 1.0 if f.get("hard") else 0.7
            return (np.abs(np.degrees(az)) > 45) & (u[:, 1] < hl + 0.02 + frac * (top - hl - 0.02))
        a["scalp_exclude"] = stubble
    # Data-driven stubble: wherever the nearest guide is shorter than ~1.8 cm (buzz, fades,
    # the short back of a crew cut, an undercut band), the tinted scalp *is* the intended look --
    # as with a scalp texture under short hair in a game engine. Longer hair is still judged.
    from scipy.spatial import cKDTree as _KD
    _G = a["guides"] - np.asarray(a["skull"]["c"])
    _U = _G[:, 0] / np.asarray(a["skull"]["r"])
    _U /= np.linalg.norm(_U, axis=1, keepdims=True)
    _L = np.linalg.norm(np.diff(_G, axis=1), axis=2).sum(axis=1)       # metric: clippers cut in mm
    _tree = _KD(_U)
    prev = a.get("scalp_exclude")

    def short_hair(u, prev=prev):
        un = u / np.linalg.norm(u, axis=1, keepdims=True)
        _, i = _tree.query(un, k=3)
        short = np.median(_L[i], axis=1) < 0.018
        return short | prev(u) if prev is not None else short
    a["scalp_exclude"] = short_hair
    m, renders = {}, {}
    # Look at every head from the same apparent size: 0.6 m for a typical skull.
    view_d = 0.6 * float(np.mean(a["skull"]["r"]) / np.mean(hg_skull()))
    for name, (yaw, pitch) in VIEWS.items():
        st = {}
        hrr.render_view(a, view_d, res, 40.0, yaw, pitch, stats=st, coverage_only=True)
        m[name] = round(st.get("scalp_visible", 0.0), 4)

    sk = a["skull"]
    rng = np.random.default_rng(0)
    pick = rng.choice(len(a["children"]), size=min(4000, len(a["children"])), replace=False)
    kids = [a["children"][i] for i in sorted(pick)]
    ts = np.linspace(0, 1, 16)
    P = bh.children_points(a["guides"], kids, ts, a["clump"], a["frizz"]) - sk["c"]
    flat = P.reshape(-1, 3)
    u = flat / sk["r"]
    s = u / np.linalg.norm(u, axis=1, keepdims=True)
    q = s * sk["r"]
    n = s / sk["r"]
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    off = np.einsum("ij,ij->i", flat - q, n)
    upper = n[:, 1] > -0.3
    tie_u = intent.get("tie_u")
    if tie_u is not None:
        # The tail stands off the head by design: only judge hair in front of the tie.
        T = np.asarray(tie_u) / np.linalg.norm(tie_u) * sk["r"]
        upper &= flat[:, 2] > T[2] + 0.025
        if intent.get("bun"):
            upper &= np.linalg.norm(flat - T, axis=1) > 0.07 * float(sk["r"][1] / hg_skull()[1])
    if (intent.get("lift") or 0) > 0.015:
        upper &= u[:, 2] < -0.1          # quiff / pompadour: the front is lifted by design
    # Distances are reported in "typical head" metres so targets hold for any head size.
    hs = float(sk["r"][1] / hg_skull()[1])
    m["head_scale"] = round(hs, 3)
    curl_r = (intent.get("curl") or {}).get("radius", 0.0)
    allow = 1.2 * curl_r
    if envelope and envelope.get("half_width"):
        # A reference silhouette standing further off the skull than normal hair thickness asks
        # for hair standing off the head: allow that much rising (canonical metres).
        R0 = np.asarray(hg_skull())
        so = [v - R0[0] * np.sqrt(max(0.0, 1 - (y / R0[1]) ** 2)) for y, v in envelope["half_width"] if -0.05 < y < R0[1]]
        if so:
            allow += max(0.0, float(np.median(so)) - 0.015)
    m["rising_p99"] = round(max(0.0, float(np.percentile(off[upper], 99)) / hs - allow), 4) \
        if upper.any() else 0.0

    R = sk["r"]
    fr = intent.get("fringe")
    face_top = 0.35 if not fr else min(0.35, (fr["cut_u"] or 0.12) - 0.06)
    if (intent.get("pull_back") or 0) < 0:      # combed-forward cuts (crop) end on the forehead
        face_top = min(face_top, 0.22)
    face = (flat[:, 2] > 0.55 * R[2]) & (flat[:, 1] > -0.75 * R[1]) & (flat[:, 1] < face_top * R[1]) & \
           (np.abs(flat[:, 0]) < 0.55 * R[0]) & (off > 0.002)
    m["face_cover"] = round(float(face.mean()), 4)

    tips = P[:, -1, 1]
    if floor_local is None:     # short cuts: length is checked by conformance (strand length)
        m["length_err"] = 0.0
    else:
        m["length_err"] = round(max(0.0, float(np.percentile(tips, 1)) - floor_local) / hs, 4)

    if mesh is not None and len(mesh[1]):
        V, F = np.asarray(mesh[0]), np.asarray(mesh[1])
        nv = _vertex_normals(V, F)
        d, j = cKDTree(V).query(flat, k=1)
        near = (d < 0.04) & (flat[:, 1] > (neck_y if neck_y is not None else -1e9))
        sd = np.einsum("ij,ij->i", flat - V[j], nv[j])
        inside = sd < -0.004
        m["mesh_penetration"] = round(float((inside & near).sum() / max(near.sum(), 1)), 4)
        depth = -sd[inside & near]
        m["mesh_penetration_depth"] = round(float(np.percentile(depth, 90)), 4) if len(depth) else 0.0
        # Scalp gap: how far the hair *roots* float above the real head surface (a wig fitted to a
        # bounding ellipsoid floats over a flat forehead or temples). Surface sampled densely
        # (~2 mm) so the nearest-point distance approximates point-to-surface distance.
        dense = _dense_surface(V, F, 0.002)
        roots = a["guides"][:, 0, :]
        g, _ = cKDTree(dense).query(roots, k=1)
        m["scalp_gap_med"] = round(float(np.median(g)), 4)
        m["scalp_gap_p90"] = round(float(np.percentile(g, 90)), 4)
    else:
        m["mesh_penetration"] = 0.0
        m["mesh_penetration_depth"] = 0.0

    # LOD popping: hair coverage either side of each switch distance (Quest pixel density).
    pops, ratios = [], []
    lods = a["lods"]
    if not quick:
        rr = 160                    # small central crop at headset pixel density is enough
        fov = 37.0 * rr / 640
        for k in range(len(lods) - 1):
            dist = lods[k][4]
            if not math.isfinite(dist):
                continue
            c = []
            for li in (k, k + 1):
                px = 0
                # Front and back three-quarter views: hair is in frame for every style (a
                # ponytail has none in a straight front crop), and more pixels = a steadier ratio.
                for yaw, pitch in ((0.0, 5.0), (160.0, 20.0)):
                    st = {}
                    hrr.render_view(a, max(dist, 0.3), rr, fov, yaw, pitch, stats=st, lod_index=li,
                                    coverage_only=True)
                    px += st.get("hair_px", 0)
                c.append(px)
            pops.append(abs(c[0] - c[1]) / max(max(c), 1))
            ratios.append(c[1] / max(c[0], 1))
    m["lod_pop"] = round(max(pops), 4) if pops else 0.0
    m["lod_pops"] = [round(p, 4) for p in pops]
    m["lod_cov_ratio"] = [round(r, 4) for r in ratios]      # coarser / finer coverage, signed

    # Physics: CPU mirror of hair_simulate on the guides, gravity as LOD0 requests.
    if any(_dyn(l)[0] for l in lods):
        ph = _physics_check(a, gravity=_dyn(lods[0])[1])
        m["physics_stretch"] = round(ph["stretch"], 4)
        if ph["tie_pts"]:
            # Hair tie (ponytail / bun): the points pinned up to it must follow the head.
            m["tie_drift_mm"] = round(1000 * ph["tie_drift"], 3)
            m["tail_motion_mm"] = round(1000 * ph["tail_motion"], 2)
    else:
        m["physics_stretch"] = 0.0

    conf = conformance(a, intent, P, envelope)
    m["conformance"] = conf
    for name, c in conf.items():
        # Numeric error per check (0 = pass), so rule learning can see whether a fix helped.
        m[f"conformance:{name}"] = 0.0 if c["pass"] else (float(c["value"]) if name == "envelope" else 1.0)
    m["conformance_err"] = float(sum(1 for c in conf.values() if not c["pass"]))
    if envelope and "envelope" in conf:
        m["envelope_err"] = conf["envelope"]["value"]
        if conf["envelope"].get("rows_below"):
            m["envelope_below_err"] = round(1.0 - conf["envelope"]["rows_ok_below"] / conf["envelope"]["rows_below"], 3)

    seg0 = lods[0][2]
    verts = lods[0][1] * (seg0 + 1) * 2
    m["verts_lod0_per_eye"] = int(verts)
    m["verts_over_budget"] = round(max(0.0, verts / budget - 1.0), 4)
    return m, renders


def hg_skull():
    import hair_groom
    return hair_groom.SKULL_RADII


def _dyn(lod):
    v = lod[5] if len(lod) > 5 else 0.0
    if v in (0.0, 4.0):
        return True, True
    return (v == 2.0), False


def _physics_check(a, gravity=True, seconds=1.5, legacy=False):
    """CPU mirror of hair_simulate under a 1.5 s head sway. Returns the worst segment stretch,
    and for guides with a hair tie (w == 0 beyond the root: points pinned to the head) the max
    distance of those points from their rest position in head space (`tie_drift`) and the max
    head-space excursion of the free points after the tie (`tail_motion`). `legacy` simulates with
    the old w = linspace(0, 1, P) (nothing pinned) but still measures the tie points, for A/B."""
    import test_hair_sim as ts

    rest = a["guides"] - a["skull"]["c"]
    w = a.get("free")
    G, P, _ = rest.shape
    pinned = np.zeros((G, P), bool) if w is None else (np.asarray(w) <= 0.0)
    pinned[:, 0] = False                                       # the root is not a tie
    tie_pts = bool(pinned.any())
    skull = (np.zeros(3), a["skull"]["r"] + 0.001, a["skull"].get("k"))     # k: baked head shell
    seg_rest = np.linalg.norm(np.diff(rest, axis=1), axis=2)
    M = ts.model_matrix(np.zeros(3), 0, 0, 1.0)
    pos = rest.copy()
    prev = rest.copy()
    old_g = ts.GRAVITY
    ts.GRAVITY = 9.81 if gravity else 0.0
    out = {"stretch": 0.0, "tie_pts": tie_pts, "tie_drift": 0.0, "tail_motion": 0.0}
    try:
        for f in range(int(seconds * 90)):
            t = f / 90
            M = ts.model_matrix(np.zeros(3), math.radians(30) * math.sin(2.2 * t), 0, 1.0)
            for sub in range(2):
                pos, prev = ts.simulate(rest, pos, prev, M, t + sub * ts.SUBSTEP,
                                        np.array([0.5, 0, 0.2, 1.7]), skull, w=None if legacy else w)
            seg = np.linalg.norm(np.diff(pos, axis=1), axis=2)
            out["stretch"] = max(out["stretch"], float(np.max(np.abs(seg - seg_rest) / np.maximum(seg_rest, 1e-9))))
            if not np.isfinite(pos).all():
                out["stretch"] = 1.0
                return out
            if tie_pts:
                local = (pos - M[:3, 3]) @ np.linalg.inv(M[:3, :3]).T      # back to head space
                d = np.linalg.norm(local - rest, axis=2)
                out["tie_drift"] = max(out["tie_drift"], float(d[pinned].max()))
                free_pts = ~pinned
                free_pts[:, 0] = False
                out["tail_motion"] = max(out["tail_motion"], float(d[free_pts].max()))
    finally:
        ts.GRAVITY = old_g
    return out


# ---------------------------------------------------------------------------------------------
# Colour calibration. A described colour ("copper", "#8a3b1e") is what the hair should *look*
# like, not its albedo: under the scene's sun, ambient and multiple scattering, then exposure +
# ACES, raw albedo renders lighter and more saturated. We measure this groom's median light gain
# per channel around the head and solve for the albedo whose average-lit, tone-mapped colour is
# the requested one.
# ---------------------------------------------------------------------------------------------
_ACES = (2.51, 0.03, 2.43, 0.59, 0.14)
CALIB_VIEWS = ((0.0, 8.0), (90.0, 8.0), (180.0, 8.0), (270.0, 8.0), (45.0, 35.0))


def aces(x):
    a, b, c, d, e = _ACES
    x = np.asarray(x, float)
    return np.clip(x * (a * x + b) / (x * (c * x + d) + e), 0, 1)


def aces_inv(y):
    a, b, c, d, e = _ACES
    y = np.clip(np.asarray(y, float), 0, 0.999)
    A, B, C = y * c - a, y * d - b, y * e          # A x^2 + B x + C = 0, A < 0
    return (-B - np.sqrt(np.maximum(B * B - 4 * A * C, 0))) / (2 * A)


def linear_to_srgb_hex(lin):
    lin = np.clip(np.asarray(lin, float), 0, 1)
    s = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055)
    return "#" + "".join(f"{int(round(v * 255)):02x}" for v in s)


def _view_d(a):
    return 0.9 * float(np.mean(a["skull"]["r"]) / np.mean(hg_skull()))


def calibrate_color(path, color_hex, res=96):
    """Returns (albedo_linear, render_hex, gain): the albedo that makes average-lit hair read as
    color_hex in the tone-mapped image, its hex for --hair-color, and the measured gain."""
    a = bh_load(path)
    target = srgb_to_linear(color_hex)
    a["color"] = target
    gains = []
    for yaw, pitch in CALIB_VIEWS:
        st = {}
        hrr.render_view(a, _view_d(a), res, 40.0, yaw, pitch, stats=st)
        if "hair_gain" in st:
            gains.append(st["hair_gain"])
    gain = np.median(np.array(gains), axis=0)
    albedo = np.clip(aces_inv(target) / (hrr.EXPOSURE * gain), 0.002, 0.95)
    return albedo, linear_to_srgb_hex(albedo), gain


def color_error(path, albedo, color_hex, res=96):
    """Median rendered hair colour over the calibration views (tone-mapped sRGB, 0..1) vs the
    requested colour: max channel difference."""
    a = bh_load(path)
    a["color"] = np.asarray(albedo, float)
    meds = []
    for yaw, pitch in CALIB_VIEWS:
        st = {}
        hrr.render_view(a, _view_d(a), res, 40.0, yaw, pitch, stats=st)
        if "hair_median_lin" in st:
            meds.append(st["hair_median_lin"])
    lin = aces(np.median(np.array(meds), axis=0))
    got = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055)
    want = np.array([int(color_hex.lstrip("#")[i:i + 2], 16) / 255 for i in (0, 2, 4)])
    return float(np.max(np.abs(got - want))), got


def bh_load(path):
    return hrr.load_cxrhair(path)


# ---------------------------------------------------------------------------------------------
# Conformance: does the hair do what was asked? Geometric checks on the baked guides and a
# sample of children, in unit-skull coordinates so they hold on any head.
# ---------------------------------------------------------------------------------------------
def _arc(c):
    return float(np.linalg.norm(np.diff(c, axis=0), axis=1).sum())


def conformance(a, intent, P, envelope=None):
    import hair_groom as hg

    hg.HAIRLINE_K = float(intent.get("hairline_k", 1.0))

    sk = a["skull"]
    R, C = np.asarray(sk["r"]), np.asarray(sk["c"])
    G = a["guides"] - C
    U0 = G[:, 0] / R
    U0n = U0 / np.linalg.norm(U0, axis=1, keepdims=True)
    az = np.arctan2(U0n[:, 0], U0n[:, 2])
    hl = hg.hairline_at(az)
    # First ~1.5 cm of each guide: the combed direction at the root.
    k = np.clip(np.searchsorted(np.cumsum(np.r_[0, np.linalg.norm(np.diff(G, axis=1), axis=2).mean(0)]),
                                0.015), 1, G.shape[1] - 1)
    d0 = G[:, k] - G[:, 0]
    out = {}
    hs = float(R[1] / hg.SKULL_RADII[1])
    fr = intent.get("fringe")
    in_fringe = np.zeros(len(G), bool)
    if fr:
        in_fringe = (U0n[:, 2] > 0.30) & (np.abs(U0n[:, 0]) < 0.62) & (d0[:, 2] > 0) & (d0[:, 1] < 0)

    # Part: on top, in front of the crown, hair is combed away from the part line. Find the x
    # that best separates leftward from rightward combing and compare with the request.
    px = intent.get("part_x")
    if px is not None and intent.get("style") in ("side-part", "center-part"):
        sel = (U0n[:, 1] > 0.6) & (U0n[:, 2] > -0.1) & (U0n[:, 2] < 0.75) & ~in_fringe
        x, sgn = U0n[sel, 0], np.sign(d0[sel, 0])
        cands = np.linspace(-0.8, 0.8, 161)
        err = [np.mean((x >= c) != (sgn > 0)) for c in cands]
        best = float(cands[int(np.argmin(err))])
        clean = 1 - float(min(err))
        if abs(px) < 0.1:
            ok = abs(best) < 0.12
            want = "centre"
        else:
            ok = np.sign(best) == np.sign(px) and abs(best) > 0.12
            want = "left of centre (+X, the avatar's left)" if px > 0 else "right of centre (-X)"
        out["part"] = {"pass": bool(ok and clean > 0.8), "value": round(best, 3), "clean": round(clean, 3),
                       "expect": want}

    pb = intent.get("pull_back")
    if pb is not None and pb >= 0.5 and not fr:
        front = (U0n[:, 2] > 0.35) & (U0n[:, 1] > hl + 0.03)
        # Where the hair has gone after ~4 cm (or its tip): a lifted front goes up first.
        k4 = np.clip(np.searchsorted(np.cumsum(np.r_[0, np.linalg.norm(np.diff(G, axis=1), axis=2).mean(0)]),
                                     0.04 * hs), 1, G.shape[1] - 1)
        # A lifted front (quiff, pompadour) is brushed forward before it turns back: judge it
        # by where the hair ends up.
        d4 = (G[:, -1] - G[:, 0]) if (intent.get("lift") or 0) > 0.015 else (G[:, k4] - G[:, 0])
        back_frac = float(np.mean(d4[front, 2] < 0)) if front.any() else 1.0
        out["pulled_back"] = {"pass": back_frac > 0.75, "value": round(back_frac, 3), "expect": "> 0.75 of front roots combed back"}

    if fr:
        # Forehead covered between the hairline and the cut line, eyes clear.
        cut = (fr["cut_u"] or 0.12)
        pts = P.reshape(-1, 3) - C
        u = pts / R
        surf = np.sqrt(np.clip(1 - u[:, 0] ** 2 - u[:, 1] ** 2, 0, 1))
        on_face = (u[:, 2] > surf - 0.08) & (u[:, 2] > 0.5)
        lo, hi = cut + 0.06, 0.50
        sel = on_face & (np.abs(u[:, 0]) < 0.35) & (u[:, 1] > lo) & (u[:, 1] < hi)
        gx = np.linspace(-0.35, 0.35, 15)
        gy = np.linspace(lo, hi, 8)
        H, _, _ = np.histogram2d(u[sel, 0], u[sel, 1], bins=[gx, gy])
        cover = float(np.mean(H > 0))
        eyes = on_face & (np.abs(u[:, 0]) < 0.45) & (u[:, 1] < cut - 0.12) & (u[:, 1] > cut - 0.40)
        eye_frac = float(eyes.mean()) if len(eyes) else 0.0
        need = 0.85 if fr["kind"] == "blunt" else (0.35 if fr["kind"] == "wispy" else 0.45)
        out["fringe"] = {"pass": cover >= need and eye_frac < 0.01, "value": round(cover, 3),
                         "eyes": round(eye_frac, 4), "expect": f"forehead cover >= {need}, eyes clear"}

    fade = intent.get("fade")
    if fade:
        # Chord-free length (curls add arc): straight-line root-to-tip distance is not used here;
        # arc length is what the clippers set.
        lens = np.array([_arc(c) for c in G])                 # metric
        top_u = hl + fade["width"] if "width" in fade else np.full_like(hl, fade["top"])
        sides = np.abs(np.degrees(az)) > 60
        low = sides & (U0n[:, 1] < hl + 0.25 * (top_u - hl))
        above = sides & (U0n[:, 1] > top_u + 0.05)
        top = U0n[:, 1] > 0.75
        ls = float(np.median(lens[low])) if low.any() else 0.0
        la = float(np.median(lens[above])) if above.any() else float(np.median(lens[top]))
        lt = float(np.median(lens[top])) if top.any() else 0.0
        if fade.get("hard"):
            ok = ls < 0.008 and la > 0.03 and lt > 0.03
            expect = "undercut: clipped band < 8 mm, hair above it > 3 cm"
        else:
            ok = ls < 0.012 and la > 2.0 * ls and lt > 1.5 * ls and lt > 0.015
            expect = "graded: hairline band < 1.2 cm, longer above it and on top"
        out["fade"] = {"pass": bool(ok), "value": round(ls, 4), "above": round(la, 4), "top": round(lt, 4),
                       "expect": expect}

    lift = intent.get("lift") or 0.0
    if lift > 0.015:
        # Quiff / pompadour: how high the front-top hair stands off the scalp.
        pts = P.reshape(-1, 3) - C
        uu = pts / R
        rr = np.linalg.norm(uu, axis=1)
        front = (uu[:, 2] / rr > 0.3) & (uu[:, 1] / rr > 0.35)
        h = float(np.percentile((rr[front] - 1.0) * R.mean(), 95)) if front.any() else 0.0     # metric
        out["lift"] = {"pass": h > 0.5 * lift, "value": round(h, 4), "expect": f"front stands > {0.5 * lift * 100:.1f} cm"}

    cu = intent.get("curl")
    if cu:
        ratios = []
        for c in G:
            arc = _arc(c)
            if arc > 0.03:
                ratios.append(arc / max(np.linalg.norm(c[-1] - c[0]), 1e-6))
        r = float(np.median(ratios)) if ratios else 1.0
        out["curl"] = {"pass": r > 1.25, "value": round(r, 3), "expect": "arc / chord > 1.25"}

    sl = intent.get("strand_len")
    if sl:
        if intent.get("curl"):
            # Curls add arc length; the cut length is measured along the curl's centreline
            # (a moving average over one curl period).
            seg = float(np.median(np.linalg.norm(np.diff(G, axis=1), axis=2)))
            w = max(1, int(round(intent["curl"]["period"] / max(seg, 1e-6))))
            ker = np.ones(w) / w
            cl = [np.stack([np.convolve(c[:, k], ker, mode="valid") for k in range(3)], axis=1) if len(c) > w else c
                  for c in G]
            # "valid" averaging drops half a window at each end: add that length back.
            lens = np.array([_arc(c) for c in cl]) + (w - 1) * seg
        else:
            lens = np.array([_arc(c) for c in G])
        top = U0n[:, 1] > 0.75
        lt = float(np.median(lens[top])) if top.any() else 0.0
        out["strand_length"] = {"pass": 0.8 * sl[0] <= lt <= 1.2 * sl[1], "value": round(lt, 4),
                                "expect": f"top strands {sl[0]:.2f}-{sl[1]:.2f} m"}

    tie_u = intent.get("tie_u")
    if tie_u is not None:
        T = np.asarray(tie_u) / np.linalg.norm(tie_u) * R
        dmin = np.linalg.norm(G - T, axis=2).min(axis=1)
        gathered = float(np.mean(dmin < 0.02 * hs))
        # Tail tightness 6-10 cm below the tie.
        pts = P.reshape(-1, 3) - C
        uu = pts / R
        off_head = np.linalg.norm(uu, axis=1) > 1.0 + 0.015 / R.mean()     # tail, not scalp hair
        band = (pts[:, 1] < T[1] - 0.06 * hs) & (pts[:, 1] > T[1] - 0.10 * hs) & (pts[:, 2] < T[2]) & off_head
        spread = float(np.percentile(np.linalg.norm(pts[band][:, [0, 2]] - np.median(pts[band][:, [0, 2]], 0), axis=1), 90)) / hs \
            if band.sum() > 20 else 1.0
        if intent.get("bun"):
            # Everything long enough to tie goes through the tie and stays wound in the bun
            # (clipped undercut stubble is not tied).
            longg = np.linalg.norm(np.diff(G, axis=1), axis=2).sum(axis=1) > 0.05 * hs
            gathered = float(np.mean(dmin[longg] < 0.02 * hs)) if longg.any() else 0.0
            tail = [c[np.argmin(np.linalg.norm(c - T, axis=1)):] for c in G[longg]]
            reach = float(np.percentile([np.linalg.norm(t - T, axis=1).max() for t in tail if len(t)], 95)) / hs \
                if tail else 1.0
            out["bun"] = {"pass": gathered > 0.9 and reach < 0.075, "value": round(gathered, 3),
                          "reach": round(reach, 4), "expect": "> 90% of guides through the tie, bun within 7.5 cm"}
        else:
            out["ponytail"] = {"pass": gathered > 0.9 and spread < 0.045, "value": round(gathered, 3),
                               "tail_spread": round(spread, 4),
                               "expect": "> 90% of guides through the tie, tail < 4.5 cm"}

    if envelope:
        # Silhouette vs the reference sheet (same measure as test_hair_from_reference): per 1 cm
        # row where both have hair, outermost |x| within 1.5 cm and front/back z within 2 cm.
        pts = (P.reshape(-1, 3) - C) / hs
        tbl = {k: dict((round(float(y), 2), v) for y, v in envelope.get(k, [])) for k in ("half_width", "front", "back")}
        rows, ok, deficit = 0, 0, []
        below_y = -float(hg_skull()[1])       # rows under the skull's lowest point: hanging hair
        d_up, d_dn, ok_dn, n_dn = [], [], 0, 0
        for y in np.arange(0.16, -0.60, -0.01):
            yk = round(float(y), 2)
            msk = np.abs(pts[:, 1] - y) < 0.005
            if msk.sum() < 20 or yk not in tbl["half_width"]:
                continue
            rows += 1
            deficit.append(tbl["half_width"][yk] - np.abs(pts[msk, 0]).max())
            (d_dn if yk < below_y else d_up).append(deficit[-1])
            good = abs(np.abs(pts[msk, 0]).max() - tbl["half_width"][yk]) < 0.015
            if yk in tbl["front"] and yk in tbl["back"]:
                good &= max(abs(pts[msk, 2].min() - tbl["back"][yk]), abs(pts[msk, 2].max() - tbl["front"][yk])) < 0.02
            ok += bool(good)
            if yk < below_y:
                n_dn += 1
                ok_dn += bool(good)
        frac = ok / rows if rows else 1.0
        out["envelope"] = {"pass": frac >= 0.8, "value": round(1.0 - frac, 3), "rows": rows,
                           # + = hair narrower than the reference (head-relative metres)
                           "width_deficit": round(float(np.median(deficit)) * hs, 4) if deficit else 0.0,
                           # The same gap split by where it is: volume moves the rows on and above the
                           # skull, spread the rows of hair hanging below it.
                           "width_deficit_above": round(float(np.median(d_up)) * hs, 4) if d_up else 0.0,
                           "width_deficit_below": round(float(np.median(d_dn)) * hs, 4) if d_dn else 0.0,
                           "rows_below": n_dn, "rows_ok_below": ok_dn,
                           "expect": ">= 80% of rows within 1.5 cm (width) / 2 cm (depth)"}
    return out


def _dense_surface(V, F, spacing):
    """Points over every triangle at about `spacing` apart (barycentric grid)."""
    P = [V]
    A, B, C = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    e = np.maximum.reduce([np.linalg.norm(B - A, axis=1), np.linalg.norm(C - B, axis=1), np.linalg.norm(A - C, axis=1)])
    n = np.clip(np.ceil(e / spacing).astype(int), 1, 12)
    for k in np.unique(n):
        sel = n == k
        if k <= 1:
            P.append((A[sel] + B[sel] + C[sel]) / 3)
            continue
        for i in range(k + 1):
            for j in range(k + 1 - i):
                w1, w2 = i / k, j / k
                P.append(A[sel] * (1 - w1 - w2) + B[sel] * w1 + C[sel] * w2)
    return np.vstack(P)
