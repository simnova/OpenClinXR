#!/usr/bin/env python3
"""hair_groom.py — Procedural, styled guide grooms that read as a full head of hair.

Grooms the way a hairstylist works, so a few hundred guides (and tens of thousands of
interpolated strands) cover the scalp without bald patches or strands arching off it:

  * Skull: an ellipsoid (head-local metres, +Y up, face toward +Z). It is written into
    the .cxrhair SKUL chunk so the renderer collides with it, draws it, and tints its
    scalp with the hair colour under the hairline (the standard trick that hides the
    gaps between strands without millions of them).
  * Hairline: roots fill the whole scalp above a natural hairline (forehead, temples,
    above the ears, down to the nape), sampled evenly over the skull.
  * Comb field: each root's starting direction comes from the style: away from the part
    line, pulled back from the face, radiating from the crown whorl, plus gravity.
  * Growth: strands LIE ON the scalp (held at a small, growing layer height, never
    lifted along the normal) until the skull turns away underneath them, then hang
    under gravity — so hair falls naturally down the sides instead of rising off the top.
  * Style envelope: like front and side silhouettes on a stylist's reference sheet, each
    style limits where hair may go (|x| <= half-width(y), z within [back(y), front(y)]);
    guides are clamped inside it. Swept-back keeps hair behind the ears and off the face.

Styles: swept-back, side-part, center-part. Used by `bake_hair.py --demo --style ...`.
"""
import math

import numpy as np

SKULL_RADII = np.array([0.076, 0.100, 0.094])   # half-width, half-height, half-depth (m)
DOWN = np.array([0.0, -1.0, 0.0])

# Hairline: lowest root height on the unit skull (y of p / radii) by azimuth
# |atan2(x, z)| in degrees: forehead, temples, above the ears, behind the ears, nape.
HAIRLINE_DEG = [(0, 0.56), (25, 0.50), (50, 0.26), (75, 0.06), (95, -0.02),
                (115, -0.22), (145, -0.48), (180, -0.60)]

STYLES = {
    "swept-back": dict(
        part_x=None, pull_back=0.85, crown=(0.0, 0.62, -0.72), length=(0.20, 0.27), volume=0.010,
        coherent_fields=True,
        # Front / side silhouettes: (y, value) pairs in head metres.
        half_width=[(0.12, 0.070), (0.04, 0.094), (-0.05, 0.090), (-0.15, 0.078), (-0.35, 0.065)],
        front=[(0.12, 0.115), (0.03, 0.085), (0.0, -0.005), (-0.35, -0.02)],
        back=[(0.12, -0.130), (0.0, -0.140), (-0.15, -0.135), (-0.35, -0.120)],
    ),
    "side-part": dict(
        part_x=0.32, pull_back=0.25, crown=(0.08, 0.66, -0.70), length=(0.22, 0.30), volume=0.013,
        coherent_fields=True,
        half_width=[(0.12, 0.075), (0.04, 0.102), (-0.05, 0.106), (-0.20, 0.112), (-0.35, 0.112)],
        front=[(0.12, 0.120), (0.03, 0.100), (0.0, 0.055), (-0.35, 0.045)],
        back=[(0.12, -0.130), (0.0, -0.138), (-0.20, -0.132), (-0.35, -0.122)],
    ),
    "center-part": dict(
        part_x=0.0, pull_back=0.30, crown=(0.0, 0.66, -0.70), length=(0.22, 0.30), volume=0.012,
        coherent_fields=True,
        half_width=[(0.12, 0.074), (0.04, 0.100), (-0.05, 0.104), (-0.20, 0.110), (-0.35, 0.110)],
        front=[(0.12, 0.118), (0.03, 0.098), (0.0, 0.050), (-0.35, 0.042)],
        back=[(0.12, -0.130), (0.0, -0.138), (-0.20, -0.132), (-0.35, -0.122)],
    ),
    # Everything gathered tight to one tie point at the back of the head, then a tail.
    "ponytail": dict(
        part_x=None, pull_back=1.0, crown=(0.0, 0.62, -0.72), length=(0.5, 0.6), volume=0.008,
        tie=(0.0, 0.20, -0.98), tint_margin=0.002, width_mul=2.5, hairline_density=2.0,
        half_width=[(0.12, 0.070), (0.04, 0.092), (-0.05, 0.090), (-0.15, 0.080), (-0.60, 0.080)],
        front=[(0.12, 0.115), (0.03, 0.085), (0.0, -0.005), (-0.60, -0.02)],
        # Back hug plane for the hanging tail (grow_ponytail pulls soft toward
        # back+10 mm): ~2-3 cm behind the head/neck skin, settling against the
        # back -- not the -0.30 m the old table allowed, which let the tail stand
        # ~13 cm behind the head on its exit heading.
        back=[(0.12, -0.120), (0.0, -0.108), (-0.10, -0.100), (-0.30, -0.115), (-0.60, -0.120)],
    ),
    # Short textured crop: short strands combed forward over a short fringe.
    "crop": dict(
        part_x=None, pull_back=-0.55, crown=(0.0, 0.66, -0.70), length=(0.04, 0.07), volume=0.007,
        half_width=[(0.12, 0.080), (0.04, 0.100), (-0.05, 0.098), (-0.15, 0.090)],
        front=[(0.12, 0.125), (0.03, 0.112), (0.0, 0.100), (-0.15, 0.090)],
        back=[(0.12, -0.130), (0.0, -0.138), (-0.20, -0.132), (-0.35, -0.122)],
    ),
}

# Men's short styles. Sides are tapered by default where barbers would (default_fade).
_SHORT_ENV = dict(
    half_width=[(0.16, 0.085), (0.04, 0.100), (-0.05, 0.098), (-0.15, 0.090)],
    front=[(0.16, 0.125), (0.08, 0.135), (0.03, 0.125), (0.0, 0.105), (-0.15, 0.090)],
    back=[(0.16, -0.130), (0.0, -0.138), (-0.20, -0.132), (-0.35, -0.122)],
)
STYLES.update({
    "buzz": dict(part_x=None, pull_back=0.0, crown=(0.0, 0.66, -0.70), length=(0.004, 0.008), volume=0.0008,
                 **_SHORT_ENV),
    "crew": dict(part_x=None, pull_back=-0.25, crown=(0.0, 0.66, -0.70), length=(0.025, 0.045), volume=0.005,
                 lift=0.004, back_ratio=0.8, width_mul=1.8,
                 default_fade={"width": 0.28, "min_len": 0.004},
                 **_SHORT_ENV),
    "quiff": dict(part_x=None, pull_back=0.9, crown=(0.0, 0.66, -0.70), length=(0.07, 0.11), volume=0.008,
                  lift=0.035, back_ratio=0.35, width_mul=1.6, default_fade={"width": 0.30, "min_len": 0.004},
                  **_SHORT_ENV),
    "pompadour": dict(part_x=None, pull_back=1.0, crown=(0.0, 0.62, -0.72), length=(0.10, 0.14), volume=0.007,
                      lift=0.05, back_ratio=0.5, width_mul=1.6, default_fade={"width": 0.20, "min_len": 0.004},
                      **_SHORT_ENV),
    "slick-back": dict(part_x=None, pull_back=1.0, crown=(0.0, 0.62, -0.72), length=(0.09, 0.14), volume=0.004,
                       lift=0.010, back_ratio=0.6, **_SHORT_ENV),
    # Hair gathered to a high tie and coiled into a bun.
    "bun": dict(part_x=None, pull_back=1.0, crown=(0.0, 0.62, -0.72), length=(0.5, 0.6), volume=0.008,
                tie=(0.0, 0.80, -0.60), bun=True, tint_margin=0.006,
                half_width=[(0.20, 0.090), (0.04, 0.092), (-0.05, 0.090), (-0.15, 0.080)],
                front=[(0.20, 0.10), (0.12, 0.115), (0.03, 0.085), (0.0, -0.005), (-0.60, -0.02)],
                back=[(0.20, -0.20), (0.05, -0.15), (-0.60, -0.15)]),
})

# Modifiers any style can carry (set through groom(overrides=...)):
#   fringe:  None | "blunt" | "curtain" | "side"  -- front roots combed forward over the forehead,
#            cut at fringe_cut (unit-skull y; brows are near 0.0, the front hairline at 0.56)
#   fade:    None | {"width": unit y above the hairline, ...}  -- sides and
#            back graded from stubble at the hairline to full length (low/mid/high fade)
#            | {"width": unit y above the hairline, ...}  -- a taper: only a band along the
#            hairline (sideburns, behind the ears, nape) is graded
#            | {"top": ..., "hard": True}  -- undercut: no gradient, a clipped band under long hair
#   curl:    None | {"radius": m, "period": m}  -- helical curls (curly / coily texture)
#   lift:    metres of rise at the front hairline (quiff, pompadour)
#   tie:     unit-skull point for a ponytail (style "ponytail" sets one)
#   cover_full: bool (default False) -- tied styles: also grow extra uniform field roots over
#            the whole non-undercut scalp (down to the hairline, margin 0.0), so the gather
#            starts from the full scalp region instead of concentrating at the hairline rings.
#            Off by default: round-2 grooms keep their ring-dominated root mix.
#   cover_extra: int -- how many extra uniform roots cover_full adds (default: n_guides).
#   cover_grid_density: int -- tied styles: repeat a deterministic 5-degree temple/ear
#            lattice this many times, with sub-cell offsets. This supplies even high-temple
#            density where random roots and a side part can otherwise leave sparse cells.
#   side_hug: bool (default False) -- tied styles: side/back guides (|azimuth| > 50 deg,
#            temple/ear/nape) follow the scalp tangent like the front rim hug (held near
#            the scalp for the first stretch into the tie) instead of lifting straight to
#            their layer height. Off by default: only the front rim hugs.
#   sleek_hug: bool (default False) -- tied styles: every NON-rim guide hugs the scalp
#            at or below sleek_cap until it is close to the tie, then rises smoothly
#            into it (release is by distance to the tie, not distance from the root, so
#            the long top run stays flat and only the low-elevation approach climbs).
#            Supersedes side_hug for non-rim guides. Off by default.
#   sleek_cap: metres -- ceiling of the sleek hug above the scalp (default 0.002).
#   tie_radius: metres -- tied-style bundle radius at the band (default 0.007).
FRINGE_CUT = {"blunt": 0.14, "curtain": 0.10, "side": 0.12, "textured": 0.34, "wispy": 0.14}
# Point-cut depth (metres, tips only ever shorter): blunt bangs are cut straight across.
FRINGE_POINT_CUT = {"blunt": 0.0025, "curtain": 0.007, "side": 0.007, "textured": 0.010, "wispy": 0.014}
FRINGE_Z, FRINGE_X = 0.30, 0.62          # fringe section: roots with u.z > FRINGE_Z, |u.x| < FRINGE_X


# Hairline height scale for the current groom (set by groom() from overrides["hairline_k"]).
# 1.0 = canonical, relative to skull height. Realistic heads use 0.10 / r_y, which holds the
# hairline at the canonical *metric* height above the brow line: a MakeHuman vault is only
# ~7.5 cm tall, and a relative hairline there gives a 3.9 cm forehead.
HAIRLINE_K = 1.0


def hairline_at(phi):
    deg, val = zip(*HAIRLINE_DEG)
    h = np.interp(np.degrees(np.abs(phi)), deg, val)
    # Only the upper hairline (forehead, temples) is held at its metric height: below the skull's
    # equator a cranium-cap fit no longer follows the real head, and lowering the nape there puts
    # roots inside the neck.
    return np.clip(np.where(h > 0, h * HAIRLINE_K, h), -0.95, 0.85)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _profile(table, y):
    ys, vs = zip(*sorted(table))
    return float(np.interp(y, ys, vs))


class Skull:
    def __init__(self, radii=SKULL_RADII, centre=(0.0, 0.0, 0.0)):
        self.r = np.asarray(radii, float)
        self.c = np.asarray(centre, float)

    def unit(self, p):
        return (p - self.c) / self.r

    def project(self, p):
        """Radial projection onto the surface, and the surface normal there."""
        u = self.unit(p)
        s = u / (np.linalg.norm(u) + 1e-12)
        q = self.c + s * self.r
        n = s / self.r
        return q, n / np.linalg.norm(n)

    def inside(self, p, pad=0.0):
        q, n = self.project(p)
        return np.dot(p - q, n) < pad


class MeshSurface(Skull):
    """The Skull interface over a real head mesh. `r`, `c` and `unit()` stay the fitted
    ellipsoid's (comb field, hairline and silhouette tables are ellipsoid-relative), but
    `project()` returns the closest point of the mesh and a smoothed outward normal.

    Ears and other features that stand more than `ear` metres outside the ellipsoid are not
    part of the surface; the ellipsoid stands in for them, so hair flows over rather than into
    the folds. Below the equator the surface blends back to the ellipsoid so hanging hair is
    not pulled onto the neck."""

    def __init__(self, radii, centre, V, F, spacing=0.002, ear=0.010, smooth_k=24, shell=None):
        super().__init__(radii, centre)
        self.shell = shell          # optional ShellSkull: hanging hair below the cranium follows it
        from scipy.spatial import cKDTree
        V = np.asarray(V, float)
        F = np.asarray(F, np.int64)
        A, B, C = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
        fn = np.cross(B - A, C - A)
        vn = np.zeros_like(V)
        for k in range(3):
            np.add.at(vn, F[:, k], fn)             # area-weighted
        vn /= np.linalg.norm(vn, axis=1, keepdims=True) + 1e-20
        rad = V - self.c
        if np.sum(np.einsum("ij,ij->i", vn, rad) < 0) > 0.5 * len(V):
            vn = -vn
        e = np.maximum.reduce([np.linalg.norm(B - A, axis=1), np.linalg.norm(C - B, axis=1),
                               np.linalg.norm(A - C, axis=1)])
        nn = np.clip(np.ceil(e / spacing).astype(int), 1, 14)
        P, N = [V], [vn]
        for k in np.unique(nn):
            sel = np.nonzero(nn == k)[0]
            if k <= 1:
                w = [(1 / 3, 1 / 3)]
            else:
                w = [(i / k, j / k) for i in range(k + 1) for j in range(k + 1 - i)]
            for w1, w2 in w:
                w0 = 1 - w1 - w2
                P.append(V[F[sel, 0]] * w0 + V[F[sel, 1]] * w1 + V[F[sel, 2]] * w2)
                N.append(vn[F[sel, 0]] * w0 + vn[F[sel, 1]] * w1 + vn[F[sel, 2]] * w2)
        P, N = np.vstack(P), np.vstack(N)
        # Outside the ellipsoid by more than `ear`: a feature, not scalp.
        qe = self._ell_project(P)
        keep = np.einsum("ij,ij->i", P - qe[0], qe[1]) < ear
        # The ellipsoid stands in for the features, over the same directions.
        gone = P[~keep]
        if len(gone):
            s = self._ell_project(gone)
            # Stand in at the feature's own height (the ear's outer face), not the ellipsoid:
            # hair lies over an ear rather than inside it.
            off = np.einsum("ij,ij->i", gone - s[0], s[1])
            extra_p, extra_n = s[0] + s[1] * off[:, None], s[1]
        else:
            extra_p = extra_n = np.zeros((0, 3))
        P, N = P[keep], N[keep]
        t = cKDTree(P)
        _, nb = t.query(P, k=min(smooth_k, len(P)))
        Ns = N[nb].sum(axis=1)
        Ns /= np.linalg.norm(Ns, axis=1, keepdims=True) + 1e-20
        if len(extra_p):
            # thin the stand-ins to the sampling density
            sub = extra_p[:: max(1, len(extra_p) // 20000)]
            subn = extra_n[:: max(1, len(extra_p) // 20000)]
            P = np.vstack([P, sub])
            Ns = np.vstack([Ns, subn])
        self.P, self.N = P, Ns
        self.tree = cKDTree(P)

    def _ell_project(self, p):
        u = (p - self.c) / self.r
        s = u / (np.linalg.norm(u, axis=-1, keepdims=True) + 1e-12)
        q = self.c + s * self.r
        n = s / self.r
        return q, n / np.linalg.norm(n, axis=-1, keepdims=True)

    def project(self, p):
        _, i = self.tree.query(p)
        q, n = self.P[i], self.N[i]
        q = p - np.dot(p - q, n) * n               # onto the sample's tangent plane: no 2 mm steps
        # Below the equator the head stops being a cranium: hanging hair follows the ellipsoid
        # (the head shell when one was measured: ellipsoid-relative k fading to 1).
        w = smoothstep(-0.15, -0.55, self.unit(q)[1])
        if w > 0.0:
            qe, ne = Skull.project(self, p)
            if self.shell is not None:
                # The head shell where it stands proud of the ellipsoid (hanging hair must not lie
                # inside the head); where it is tighter, hair keeps the ellipsoid's clearance.
                qs, ns = self.shell.project(p)
                if np.linalg.norm(self.unit(qs)) > 1.0:
                    qe, ne = qs, ns
            q = (1 - w) * q + w * qe
            n = (1 - w) * n + w * ne
            n = n / np.linalg.norm(n)
        return q, n

    def snap(self, roots):
        """Roots onto the mesh itself (no blend to the ellipsoid: a root belongs on the skin)."""
        out = []
        for r in roots:
            _, i = self.tree.query(r)
            q, n = self.P[i], self.N[i]
            out.append(r - np.dot(r - q, n) * n)
        return np.array(out)


class ShellSkull(Skull):
    """Star-shaped scalp shell measured from an avatar's head mesh. `unit` is the ellipsoid's, so
    the comb field and hairline logic are unchanged; `project` lands on the shell: along the
    ellipsoid-relative radial direction, scaled by a per-direction factor k(az, el)."""

    def __init__(self, radii, centre, k):
        super().__init__(radii, centre)
        self.k = np.asarray(k, float)          # (n_el, n_az); el in [-pi/2, pi/2], az in [-pi, pi)

    def _kat(self, d):
        ne, na = self.k.shape
        az = np.arctan2(d[0], d[2])
        el = np.arcsin(np.clip(d[1], -1, 1))
        fa = (az + np.pi) / (2 * np.pi) * na - 0.5
        fe = np.clip((el + np.pi / 2) / np.pi * ne - 0.5, 0, ne - 1)
        a0 = int(np.floor(fa)); wa = fa - a0
        e0 = min(int(np.floor(fe)), ne - 2); we = fe - e0
        k = self.k
        top = k[e0, a0 % na] * (1 - wa) + k[e0, (a0 + 1) % na] * wa
        bot = k[e0 + 1, a0 % na] * (1 - wa) + k[e0 + 1, (a0 + 1) % na] * wa
        return top * (1 - we) + bot * we

    def _pt(self, d):
        d = d / np.linalg.norm(d)
        return self.c + d * self.r * self._kat(d)

    def project(self, p):
        u = self.unit(p)
        d = u / (np.linalg.norm(u) + 1e-12)
        q = self._pt(d)
        h = 0.02
        a = np.cross(d, [0.0, 1.0, 0.0])
        if np.linalg.norm(a) < 1e-6:
            a = np.array([1.0, 0, 0])
        a /= np.linalg.norm(a)
        b = np.cross(d, a)
        qa = self._pt(d + h * a) - self._pt(d - h * a)
        qb = self._pt(d + h * b) - self._pt(d - h * b)
        n = np.cross(qa, qb)
        nn = np.linalg.norm(n)
        if nn < 1e-15:
            n = d / self.r
        else:
            n = n / nn
            if np.dot(n, d / self.r) < 0:
                n = -n
        return q, n / np.linalg.norm(n)


def _ray_k(V, F, radii, centre, dirs):
    """Farthest crossing of the mesh along rays centre + t * (d * radii), per unit direction d of
    `dirs` (N, 3); returns t, which is the shell scale k there (NaN where a ray misses)."""
    A, B, C = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    e1, e2 = B - A, C - A
    org = A - centre
    out = np.full(len(dirs), np.nan)
    W = dirs * radii
    for i in range(0, len(W), 64):
        w = W[i:i + 64][:, None, :]                          # (R, 1, 3)
        pv = np.cross(w, e2[None])                           # (R, T, 3)
        det = np.einsum("rtk,tk->rt", pv, e1)
        ok = np.abs(det) > 1e-14
        inv = 1.0 / np.where(ok, det, 1.0)
        u = np.einsum("rtk,tk->rt", pv, -org) * inv
        qv = np.cross(-org[None], e1[None])                  # (1, T, 3): (c - A) x e1
        v = np.einsum("rtk,btk->rt", w, qv) * inv
        t = np.einsum("tk,btk->bt", e2, qv)[0][None] * inv
        hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 0)
        out[i:i + 64] = np.where(hit, t, -np.inf).max(axis=1)
    return np.where(np.isfinite(out), out, np.nan)


def build_shell(V, F, radii, centre=(0.0, 0.0, 0.0), n_az=72, n_el=36, margin=0.03, inset=0.0,
                blend=(-0.15, -0.55), sub=1):
    """Star-shaped head shell of a head mesh (head-local V, F) around the ellipsoid: k[n_el, n_az]
    from rays cast through every bin centre from the ellipsoid centre (farthest crossing, so
    eyes/mouth interiors do not count), capped at 1 + margin (keeps ears and nose out), pulled in
    by `inset` metres, filled from neighbours, and faded to the ellipsoid below the scalp (unit-y
    from blend[0] to blend[1], like MeshSurface). sub > 1 also casts rays at the bin's
    corners and keeps the lowest crossing, so the shell never stands off a concave patch between
    two bin centres."""
    radii = np.asarray(radii, float); centre = np.asarray(centre, float)
    V = np.asarray(V, float); F = np.asarray(F, np.int64)
    el = (np.arange(n_el) + 0.5) / n_el * np.pi - np.pi / 2
    az = (np.arange(n_az) + 0.5) / n_az * 2 * np.pi - np.pi
    offs = [(0.0, 0.0)] if sub <= 1 else [(0.0, 0.0), (-.35, -.35), (.35, -.35), (-.35, .35), (.35, .35)]
    ks = []
    for da, de in offs:
        E, Az = np.meshgrid(np.clip(el + de * np.pi / n_el, -np.pi / 2, np.pi / 2),
                            az + da * 2 * np.pi / n_az, indexing="ij")
        d = np.stack([np.cos(E) * np.sin(Az), np.sin(E), np.cos(E) * np.cos(Az)], axis=-1).reshape(-1, 3)
        ks.append(_ray_k(V, F, radii, centre, d).reshape(n_el, n_az))
    ks = np.stack(ks)
    ks = np.where(np.isnan(ks), np.inf, ks)
    k = ks.min(axis=0)
    k = np.where(np.isfinite(k), k, np.nan)
    k = np.minimum(k, 1.0 + margin)
    if inset:
        k = k - inset / np.mean(radii)
    # fill empty bins from neighbours (iterative dilation, wrap in azimuth)
    for _ in range(n_el):
        bad = np.isnan(k)
        if not bad.any():
            break
        pad = np.pad(k, ((1, 1), (0, 0)), constant_values=np.nan)
        nb = np.stack([pad[:-2], pad[2:], np.roll(k, 1, 1), np.roll(k, -1, 1)])
        with np.errstate(all="ignore"), __import__("warnings").catch_warnings():
            __import__("warnings").simplefilter("ignore")
            fillv = np.nanmean(nb, axis=0)  # all-NaN slices stay NaN
        k = np.where(bad, fillv, k)
    k = np.where(np.isnan(k), 1.0, k)
    w = np.clip((np.sin(el) - blend[1]) / (blend[0] - blend[1]), 0, 1)
    w = w * w * (3 - 2 * w)
    k = 1.0 + (k - 1.0) * w[:, None]
    return ShellSkull(radii, centre, np.clip(k, 0.3, 2.0))


# Part-to-whorl transition (A20, generate-7): the dense part banks end at the
# posterior endpoint (unit zu = crown zu + 0.10, xu = part_x) while the whorl
# centre is the normalized crown direction. Between them the old field kept
# opposing lateral part forces and let the whorl away+swirl term flip roots
# east/forward across the part line, so hull triangles there were rejected and
# a scalp wedge stayed exposed. Inside a bounded capsule around the
# endpoint->whorl segment (full within 14 mm of the segment line, zero beyond
# 26 mm; rising from 18 mm anterior to the endpoint to just posterior of it,
# falling away past the whorl) the lateral part force is smoothly diminished
# by blending toward the posterior fall field (plus a swirl that only acts
# within 18 mm of the whorl centre). Neighbouring roots in the capsule then
# comb the same way, so child triangles across the old seam are accepted.
PART_TRANSITION = {
    # Lateral falloff widened (full 20 mm, zero 44 mm; was 14/26): the westward
    # part flow rotated to posterior fall over only 12 mm at the capsule edge,
    # and that rotation line read as a hard-edged lighter lock in rear views.
    # The full-weight core still covers the endpoint->whorl segment, so the
    # crown closure is unchanged; the rotation is now spread over 24 mm.
    "lateral_full_m": 0.020,
    "lateral_zero_m": 0.044,
    "rise_m": [-0.018, 0.004],
    "fall_beyond_whorl_m": [0.012, 0.034],
    "swirl_full_m": 0.004,
    "swirl_zero_m": 0.018,
    "posterior_down": 1.2,
    "posterior_back": 0.7,
    "swirl_weight": 0.9,
    "centreline_t": [0.16, 0.38, 0.60, 0.82, 1.0],
    "lateral_t": [0.29, 0.52, 0.74],
    "lateral_offset_m": 0.007,
    "roots": 11,
}


def _part_transition_geometry(sk, st):
    """Endpoint/whorl segment on the fitted ellipsoid, or None for partless styles."""
    if st.get("part_x") is None or st.get("crown") is None:
        return None
    crown_raw = np.asarray(st["crown"], float)
    nrm = float(np.linalg.norm(crown_raw))
    if nrm < 1e-12:
        return None
    whorl_u = crown_raw / nrm
    zu_e = float(crown_raw[2] + 0.10)
    xu_e = float(st["part_x"])
    yy = 1.0 - xu_e * xu_e - zu_e * zu_e
    if yy <= 0:
        return None
    end_u = np.array([xu_e, np.sqrt(yy), zu_e])
    end_u = end_u / np.linalg.norm(end_u)
    endpoint = sk.c + end_u * sk.r
    whorl = sk.c + whorl_u * sk.r
    seg = whorl - endpoint
    seg_len = float(np.linalg.norm(seg))
    if seg_len < 1e-9:
        return None
    return {"endpoint_unit": end_u, "whorl_unit": whorl_u, "endpoint": endpoint,
            "whorl": whorl, "seg_dir": seg / seg_len, "seg_len": seg_len}


def _part_transition_intent(sk, st):
    """JSON-safe manifest record of the resolved endpoint/whorl transition, or None."""
    geom = _part_transition_geometry(sk, st)
    if geom is None:
        return None
    rec = dict(PART_TRANSITION)
    rec["endpoint_unit"] = [float(v) for v in geom["endpoint_unit"]]
    rec["whorl_unit"] = [float(v) for v in geom["whorl_unit"]]
    rec["endpoint_m"] = [float(v) for v in geom["endpoint"]]
    rec["whorl_m"] = [float(v) for v in geom["whorl"]]
    rec["segment_length_m"] = float(geom["seg_len"])
    return rec


def _part_transition_roots(sk, st):
    """Deterministic staggered roots through the endpoint->whorl transition.

    Centreline roots at fixed segment fractions (including the whorl centre
    itself) interleaved with +/-7 mm lateral pairs at offset fractions, all
    projected back onto the ellipsoid surface. Eleven roots, part styles only;
    the anterior part banks and the whorl rings are untouched."""
    geom = _part_transition_geometry(sk, st)
    if geom is None:
        return np.empty((0, 3), float)
    end_u, whorl_u = geom["endpoint_unit"], geom["whorl_unit"]
    mid_u = end_u + whorl_u
    mid_u = mid_u / (np.linalg.norm(mid_u) + 1e-12)
    normal = mid_u / sk.r
    normal = normal / (np.linalg.norm(normal) + 1e-12)
    lat = np.cross(geom["seg_dir"], normal)
    ln = float(np.linalg.norm(lat))
    if ln < 1e-9:
        return np.empty((0, 3), float)
    lat = lat / ln
    endpoint, whorl = geom["endpoint"], geom["whorl"]

    def surf(p):
        u = (np.asarray(p, float) - sk.c) / sk.r
        u = u / (np.linalg.norm(u) + 1e-12)
        return sk.c + u * sk.r

    pts = [surf(endpoint + (whorl - endpoint) * t) for t in PART_TRANSITION["centreline_t"]]
    for t in PART_TRANSITION["lateral_t"]:
        base = endpoint + (whorl - endpoint) * t
        for sgn in (-1.0, 1.0):
            pts.append(surf(base + lat * (sgn * PART_TRANSITION["lateral_offset_m"])))
    return np.asarray(pts, float)


def comb_direction(sk, st, p):
    """Style comb field at a scalp point: unit tangent the hair is combed toward."""
    q, n = sk.project(p)
    u = sk.unit(q)
    mode = st.get("_mode")
    if mode == "fringe":
        # Forward and down over the forehead. Curtain bangs open from the centre; a side fringe
        # sweeps across, away from the part.
        f = np.array([0.0, 0, 1.0]) + 0.8 * DOWN
        kind = st.get("fringe")
        if kind == "curtain":
            f += np.array([np.sign(u[0]) * 1.1 * smoothstep(0.0, 0.18, abs(u[0]) + 0.05), 0, 0])
        elif kind == "side":
            px = st.get("part_x") or 0.3
            f += np.array([-np.sign(px) * 0.9, 0, 0])
        f -= n * np.dot(f, n)
        return f / (np.linalg.norm(f) + 1e-12)
    if st.get("tie") is not None:
        t = np.asarray(st["tie"]) * sk.r + sk.c - q
        t -= n * np.dot(t, n)
        nt = np.linalg.norm(t)
        if nt > 1e-6:
            return t / nt
    crown = np.asarray(st["crown"]) * sk.r + sk.c
    front_of_crown = smoothstep(st["crown"][2] - 0.05, st["crown"][2] + 0.30, u[2])
    f = np.zeros(3)
    if st["part_x"] is not None:
        side = st.get("_side") or (1.0 if u[0] >= st["part_x"] else -1.0)
        near_top = smoothstep(0.15, 0.55, u[1])
        f += side * np.array([1.0, 0, 0]) * front_of_crown * near_top * (1 - st["pull_back"]) * 1.4
    # Pull back from the face: strongest at the front and the temples.
    f += np.array([0.0, 0, -1.0]) * st["pull_back"] * (0.4 + 0.6 * front_of_crown)
    # Behind the crown. Only the whorl itself (a few cm) radiates — with a spiral, as real
    # whorls do, so strands wrap around it instead of leaving a bare starburst. Below it the
    # hair falls straight down the back, leaning slightly to the centre line, so it never
    # splits left/right into a seam.
    away = p - crown
    dist = np.linalg.norm(away)
    away = away / (dist + 1e-9)
    w_whorl = 1.0 - smoothstep(st.get("whorl_r", 0.030), st.get("whorl_r", 0.030) * 2.2, dist)
    swirl = np.cross(n, away)
    centre = np.array([-np.clip(u[0], -1, 1) * 0.25, 0.0, 0.0])
    behind = (w_whorl * (0.8 * away + 0.9 * swirl) + (1 - w_whorl) * (1.2 * DOWN + centre))
    f += behind * (1 - front_of_crown)
    f += DOWN * 0.35
    # A20 part-to-whorl transition: inside the endpoint->whorl capsule, blend
    # the whole field (whose lateral part term is thereby diminished) toward
    # posterior fall, with only a near-centre swirl from the existing whorl.
    geom = _part_transition_geometry(sk, st)
    if geom is not None:
        rel = q - geom["endpoint"]
        s_along = float(np.dot(rel, geom["seg_dir"]))
        d_lat = float(np.linalg.norm(rel - s_along * geom["seg_dir"]))
        wl = smoothstep(PART_TRANSITION["rise_m"][0], PART_TRANSITION["rise_m"][1], s_along) * \
            (1.0 - smoothstep(geom["seg_len"] + PART_TRANSITION["fall_beyond_whorl_m"][0],
                              geom["seg_len"] + PART_TRANSITION["fall_beyond_whorl_m"][1], s_along))
        wt = 1.0 - smoothstep(PART_TRANSITION["lateral_full_m"], PART_TRANSITION["lateral_zero_m"], d_lat)
        w_trans = wl * wt
        if w_trans > 1e-9:
            post = PART_TRANSITION["posterior_down"] * DOWN + \
                np.array([0.0, 0.0, -PART_TRANSITION["posterior_back"]]) + centre
            away_w = q - geom["whorl"]
            dist_w = float(np.linalg.norm(away_w))
            if dist_w > 1e-9:
                ww = 1.0 - smoothstep(PART_TRANSITION["swirl_full_m"],
                                      PART_TRANSITION["swirl_zero_m"], dist_w)
                if ww > 0.0:
                    post = post + np.cross(n, away_w / dist_w) * (PART_TRANSITION["swirl_weight"] * ww)
            f = (1.0 - w_trans) * f + w_trans * post
    f -= n * np.dot(f, n)
    nf = np.linalg.norm(f)
    return f / nf if nf > 1e-9 else np.cross(n, [1.0, 0, 0])


def sample_roots(sk, n, rng, margin=0.02):
    m = n * 6
    i = np.arange(m) + 0.5
    phi = np.arccos(1 - 2 * i / m)
    th = math.pi * (1 + 5 ** 0.5) * i
    u = np.stack([np.cos(th) * np.sin(phi), np.cos(phi), np.sin(th) * np.sin(phi)], axis=1)
    az = np.arctan2(u[:, 0], u[:, 2])
    keep = u[:, 1] > hairline_at(az) + margin
    cand = u[keep]
    pick = rng.choice(len(cand), size=min(n, len(cand)), replace=False)
    return sk.c + cand[pick] * sk.r


def coverage_grid_roots(sk, repeats, margin=0.0):
    """Deterministic 5-degree roots through the temple and ear bands.

    A pulled-back style exposes these regions directly. Uniform random roots cover their
    area on average but can leave individual high-temple cells thin, especially compared
    with a side-part reference. The lattice is symmetric about the face direction and each
    repeat is offset inside (not outside) its cell, so it adds density without coincident
    roots or a one-sided ridge.
    """
    out = []
    repeats = max(0, int(repeats))
    if not repeats:
        return np.empty((0, 3), float)
    offsets = np.linspace(-1.25, 1.25, repeats) if repeats > 1 else np.array([0.0])
    cells = []
    # High temple: both sides, from side-front through just behind the ear.
    for az in np.arange(42.5, 117.6, 5.0):
        for sign in (-1.0, 1.0):
            for el in np.arange(12.5, 87.6, 5.0):
                cells.append((sign * az, el))
    # Ear-height band, including the rear edge that joins the lower occiput.
    for az in np.arange(82.5, 122.6, 5.0):
        for sign in (-1.0, 1.0):
            for el in (-7.5, -2.5, 2.5, 7.5):
                cells.append((sign * az, el))
    for az0, el0 in cells:
        for off in offsets:
            az = math.radians(az0 + off)
            el = math.radians(el0 - 0.35 * off)
            ce = math.cos(el)
            u = np.array([math.sin(az) * ce, math.sin(el), math.cos(az) * ce])
            if u[1] > hairline_at(az) + margin:
                out.append(sk.c + u * sk.r)
    return np.asarray(out, float)


def feature_roots(sk, st, hairline_margin=0.02):
    """Extra roots where guides would otherwise leave scalp showing: tight against both sides
    of the part line (a real part is a few mm wide, not one guide spacing) and in a spiral
    around the crown whorl, where the hair fans out."""
    out = []
    R = sk.r
    if st["part_x"] is not None:
        half = float(st.get("part_half", 0.0025)) / R[0]                      # 2.5 mm either side of the part, unit units
        for zu in np.linspace(st["crown"][2] + 0.10, 0.92, 44):
            for side in (-1.0, 1.0):
                xu = st["part_x"] + side * half
                yy = 1.0 - xu * xu - zu * zu
                if yy <= 0:
                    continue
                u = np.array([xu, np.sqrt(yy), zu])
                if u[1] > hairline_at(np.arctan2(u[0], u[2])) + hairline_margin:
                    out.append(sk.c + u * R)
    # Front hairline and temples: two tight rows just inside the hairline. Hair here is
    # combed away from the edge, so nothing else would ever lie over the first centimetre.
    dens = st.get("hairline_density", 1.0)
    # Styles that pull all hair away from the edge (ponytail) need rows all the way round, and
    # the first row right at the edge: nothing else ever lies over the hairline band.
    full = st.get("tie") is not None
    span = np.radians(180) if full else np.radians(80)
    rows = ((0.004, 0.0035 / dens), (0.016, 0.004 / dens), (0.030, 0.0045 / dens), (0.048, 0.005 / dens),
            (0.070, 0.006 / dens)) if full else \
        ((0.012, 0.004 / dens), (0.035, 0.005 / dens))
    if full and st.get("rim_join"):
        # Make the edge a continuation of the pulled-back field instead of an isolated rim:
        # rows bridge monotonically from the hairline into the sampled field. Three rows
        # (to 0.028 unit above the hairline) at the gathered density budget give the same
        # edge coverage as seven dense rows once children blend neighbouring guides, and
        # leave root budget for the uniform cover field over the crown.
        rows = ((0.004, 0.0035 / dens), (0.014, 0.0037 / dens), (0.028, 0.0043 / dens))
    if full and st.get("front_band_density"):
        # L3: add children-supporting guide rows through the 0-30 mm front band.  CXRHair v2
        # stores one global ribbon width, so local coverage is expressed as root/child density.
        boost = float(st["front_band_density"])
        rows = tuple((off, spacing / boost if off <= 0.22 else spacing) for off, spacing in rows)
    def _hash01(a, b):
        v = math.sin(a * 127.1 + b * 311.7) * 43758.5453
        return v - math.floor(v)
    for off, spacing in rows:
        phis = np.arange(-span, span, spacing / R[2])
        for ph in phis:
            yu = hairline_at(ph) + hairline_margin + off
            if full and off <= 0.0145:
                # Break the straight cap edge (tied styles): the two outermost
                # rim rows jitter by +-2 mm root-to-root instead of sitting on
                # one even contour, like the shipped styles' ragged short edge
                # hairs. Deterministic hash: no RNG draws are consumed.
                yu += (_hash01(float(ph), off) - 0.5) * 0.040
            if yu >= 0.99:
                continue
            ring = np.sqrt(1 - yu * yu)
            u = np.array([np.sin(ph) * ring, yu, np.cos(ph) * ring])
            out.append(sk.c + u * R)
    if full and not (st.get("fade") and st["fade"].get("hard")):
        # Sparse irregular wisp roots just below the hairline (front/temple/side,
        # |az|<=100 deg): short fine hairs combed back with the gather that break
        # the even border the rim rows would otherwise draw. Kept root shown have
        # deterministic irregular depths 1-4 mm below the hairline contour.
        for k, ph in enumerate(np.arange(-100.0, 100.0, 1.5)):
            h1 = _hash01(float(ph), 7.31)
            if h1 > 0.35:
                continue
            d = 0.008 + 0.030 * _hash01(float(ph), 3.77)
            yu = hairline_at(math.radians(float(ph))) + hairline_margin - d
            if yu <= -0.92 or yu >= 0.99:
                continue
            ring = math.sqrt(max(0.0, 1.0 - yu * yu))
            u = np.array([math.sin(math.radians(float(ph))) * ring, yu,
                          math.cos(math.radians(float(ph))) * ring])
            out.append(sk.c + u * R)
    if full and not (st.get("fade") and st["fade"].get("hard")):
        # Sideburn/temple extension (tied styles only): hair-bearing skin in
        # front of and above the ear extends below the forehead hairline
        # contour down to tragus height (unit y -0.34 at az 95 deg), tapering
        # back to the contour at az 55/125 deg. Without roots there, every
        # strand combs back from the contour above and the temple triangle
        # in front of the ear stays bare (the historic pc1/pc2 temple
        # failure); these rows sweep back over it to the tie like the rest
        # of the gather. An undercut tied style keeps its clipped sides.
        for sign in (-1.0, 1.0):
            for az_deg in np.arange(58.0, 124.0, 3.0):
                bump = math.sin(math.pi * (float(az_deg) - 55.0) / 70.0)
                depth_max = 0.50 * bump
                if depth_max < 0.04:
                    continue
                ph = sign * math.radians(float(az_deg))
                hl = hairline_at(ph) + hairline_margin
                for off in np.arange(0.040, depth_max, 0.040):
                    yu = hl - float(off)
                    if yu <= -0.92:
                        continue
                    ring = math.sqrt(max(0.0, 1.0 - yu * yu))
                    u = np.array([math.sin(ph) * ring, yu, math.cos(ph) * ring])
                    out.append(sk.c + u * R)
    if full and not (st.get("fade") and st["fade"].get("hard")):
        # Nape extension (tied styles only): a gathered strand combs UP and back
        # from its root, so unlike a hanging style nothing falls below the
        # lowest root line -- on the nurse head the shipped bob's nape roots end
        # only ~0.5 cm below the ear canal yet read covered because the hair
        # hangs, while gathered roots ending ~1 cm below left bare neck skin up
        # to a straight horizontal cut. Real nape hairlines run down behind the
        # ear and finish low on the neck, roughly 4-6 cm below the ear canal,
        # slightly lower in the middle. These rows run from just under the
        # existing hairline/sideburn bottom down to that nape line (unit y by
        # azimuth; -0.88 at the centre is ~4.3 cm below the canal on the nurse
        # skull, whose canal sits at unit y~-0.43), and comb up to the tie like
        # every other gathered root, covering the skin they pass over.
        nape_line = [(100.0, -0.55), (115.0, -0.68), (130.0, -0.78), (150.0, -0.85), (180.0, -0.88)]
        for sign in (-1.0, 1.0):
            az_list = [float(a) for a in np.arange(102.0, 180.0, 4.0)]
            if sign > 0:
                az_list.append(180.0)
            for az_deg in az_list:
                ph = sign * math.radians(az_deg)
                hl = hairline_at(ph) + hairline_margin
                start = hl
                if az_deg < 124.0:
                    bump = math.sin(math.pi * (az_deg - 55.0) / 70.0)
                    start = min(start, hl - 0.50 * bump)
                end = float(np.interp(az_deg, [a for a, _y in nape_line], [y for _a, y in nape_line]))
                yu = start - 0.055
                while yu >= end - 1e-9:
                    yu_j = yu + (_hash01(az_deg * sign, yu * 100.0) - 0.5) * 0.036
                    if yu_j > -0.92 and yu_j >= end - 0.02:
                        ring = math.sqrt(max(0.0, 1.0 - yu_j * yu_j))
                        u = np.array([math.sin(ph) * ring, yu_j, math.cos(ph) * ring])
                        out.append(sk.c + u * R)
                    yu -= 0.055
    fd = st.get("fade")
    if st.get("tie") is not None and fd and fd.get("hard"):
        # Tied hair over an undercut: the cut line is a hairline the long hair pulls away from,
        # so it gets hairline rows of its own.
        top = fd["top"]
        for off, spacing in ((0.006, 0.0035), (0.020, 0.004), (0.040, 0.005)):
            yu = top + off
            rr = math.sqrt(max(0.0, 1.0 - yu * yu))
            for phi in np.arange(np.radians(45), np.radians(315), spacing / (R[2] * max(rr, 0.2))):
                u = np.array([rr * math.sin(phi), yu, rr * math.cos(phi)])
                out.append(sk.c + u * R)
    if st.get("fringe"):
        # The fringe section's back edge splits forward from backward combing, like a part:
        # tight rows either side of it, and a second row inside the fringe.
        z0 = FRINGE_Z
        for dz in (-0.003, 0.003, 0.010):
            zu = z0 + dz / R[2]
            for xu in np.arange(-FRINGE_X, FRINGE_X, 0.0035 / R[0]):
                yy = 1.0 - xu * xu - zu * zu
                if yy <= 0:
                    continue
                u = np.array([xu, np.sqrt(yy), zu])
                if u[1] > hairline_at(np.arctan2(u[0], u[2])) + hairline_margin:
                    out.append(sk.c + u * R)
    crown = np.asarray(st["crown"], float)
    crown /= np.linalg.norm(crown)
    t1 = np.cross(crown, [1.0, 0, 0]); t1 /= np.linalg.norm(t1)
    t2 = np.cross(crown, t1)
    for ring, count in ((0.006, 8), (0.012, 14), (0.019, 20), (0.027, 26)):
        a = ring / R.mean()
        for k in range(count):
            th = 2 * np.pi * (k + 0.5 * (ring > 0.01)) / count
            u = crown * np.cos(a) + np.sin(a) * (np.cos(th) * t1 + np.sin(th) * t2)
            out.append(sk.c + u / np.linalg.norm(u) * R)
    # A20: staggered transition roots along the part endpoint -> whorl segment
    # (appended last, so every existing root keeps its order and RNG draws).
    for p in _part_transition_roots(sk, st):
        out.append(p)
    return np.asarray(out)


# A silhouette clamp that drives a strand deeper than this (m) into a mesh head is given up on.
ENVELOPE_DEEP = 0.02


def _spread_ramp(sk, p):
    """0 at the skull's widest row, 1 at 2.5 skull half-heights below it (smooth)."""
    return smoothstep(0.0, 2.5 * float(sk.r[1]), float(sk.c[1] - p[1]))


def _outside_body(body, sk, p, margin=0.006):
    """body: {"y0", "dy", "r": [rows][sectors]}, the avatar's outline below the neck (head-local,
    horizontal distance from the skull centre by azimuth sector). Pushes p out to the outline."""
    r = body["r"]
    i = int((p[1] - body["y0"]) / body["dy"])
    if i < 0 or i >= len(r):
        return p
    v = np.array([p[0] - sk.c[0], p[2] - sk.c[2]])
    n = len(r[i])
    j = int(((math.atan2(v[0], v[1]) + math.pi) / (2 * math.pi) * n)) % n
    rb = r[i][j]
    dist = float(np.linalg.norm(v))
    if rb <= 0 or dist >= rb + margin or dist < 1e-6:
        return p
    v = v / dist * (rb + margin)
    return np.array([v[0] + sk.c[0], p[1], v[1] + sk.c[2]])


def grow(sk, st, root, length, layer, rng, points=48):
    """Lie-on-the-scalp growth, then hang; clamped inside the style envelope."""
    step = length / (points - 1)
    p = root.copy()
    d = comb_direction(sk, st, p)
    pts = [p.copy()]
    travelled = 0.0
    arc = 0.0
    for _ in range(1, points):
        q, n = sk.project(p)
        hug = np.dot(n, DOWN) < 0.30          # scalp still supports the hair
        f = comb_direction(sk, st, q) if hug else DOWN
        if hug and st.get("_lift_h", 0.0) > 0.01 and travelled < 0.03:
            # A quiff is brushed forward and up off the hairline before it turns back over the
            # top, so the hairline itself is covered.
            f = f + np.array([0.0, 0.0, 1.4]) * (1.0 - travelled / 0.03)
        d = 0.72 * d + 0.28 * f + (0.0 if hug else 0.25) * DOWN
        spread = st.get("spread", 0.0)
        if spread and not hug:
            # Flare of the hanging section: sideways out of the head, growing with the distance
            # below the skull's widest row (the sides of the head set the direction, so the hair
            # in front and behind stays put).
            out = np.array([p[0] - sk.c[0], 0.0, p[2] - sk.c[2]])
            out /= np.linalg.norm(out) + 1e-12
            d = d + 0.5 * spread * _spread_ramp(sk, p) * abs(out[0]) * out
        if not hug and st.get("wave", 0.0) > 0:
            # Waves in the hanging hair: sway sideways around the head, ~5 cm wavelength.
            side = np.cross([0.0, 1.0, 0.0], p - sk.c)
            side /= np.linalg.norm(side) + 1e-12
            d = d + st["wave"] * 20.0 * np.sin(2 * np.pi * travelled / 0.05 + st.get("_phase", 0.0)) * side
        if hug:
            d -= n * np.dot(d, n)
        d /= np.linalg.norm(d) + 1e-12
        p = p + d * step
        travelled += step
        q, n = sk.project(p)
        h = layer * smoothstep(0.0, 0.035, travelled)   # rise to the layer height gently
        lift = st.get("_lift_h", 0.0)
        if lift and hug:
            # Quiff / pompadour: up off the front hairline fast, holding height over the top,
            # settling a little towards the tips.
            h += lift * smoothstep(0.0, 0.025, travelled) * (1.0 - 0.45 * smoothstep(0.03, length, travelled))
        if hug or np.dot(p - q, n) < h:
            p = q + n * h                                # on the scalp, at the layer height
        # Style envelope (front + side silhouettes).
        p_free = p
        y = p[1] - sk.c[1]
        hw = _profile(st["half_width"], y)
        if spread:
            hw *= 1.0 + spread * _spread_ramp(sk, p)      # the silhouette widens with the flare
        x = np.clip(p[0] - sk.c[0], -hw, hw)
        z = np.clip(p[2] - sk.c[2], _profile(st["back"], y), _profile(st["front"], y))
        p = np.array([x + sk.c[0], p[1], z + sk.c[2]])
        if spread and st.get("_body") is not None:
            p = _outside_body(st["_body"], sk, p)         # drape over the shoulders, not through
        q, n = sk.project(p)
        if np.dot(p - q, n) < h * 0.5:                   # envelope must never push into the head
            if isinstance(sk, MeshSurface) and np.linalg.norm(p - q) > ENVELOPE_DEEP:
                # The silhouette tables are ellipsoid-relative; on a real head mesh that stands
                # further out (a flat forehead, a boxy cranium) the clamp can drive the strand
                # centimetres into the head, where the nearest surface point is somewhere else
                # entirely and the strand jumps there. The surface wins: stay where it was.
                p = p_free
                q, n = sk.project(p)
                st["_conflict"] = True
            if np.dot(p - q, n) < h * 0.5:
                p = q + n * max(h * 0.5, 0.0008)
        arc += np.linalg.norm(p - pts[-1])
        if arc > length * 1.02:
            break                                        # clamps must not add length
        stop = st.get("_stop_y")
        if stop is None and "floor" in st:
            stop = st["floor"] + st.get("_floor_off", 0.0)
        if stop is not None and p[1] - sk.c[1] < stop:
            break                                        # reached this strand's hem
        pts.append(p.copy())
    return np.asarray(pts)


def grow_ponytail(sk, st, root, layer, rng, rim=False, side=False):
    """Gather: lie on the scalp, sleek, heading for the tie. Tail: from a small bundle at the tie,
    out from the head, then hanging, fanning out a little, down to this strand's hem.

    `rim` marks front-hairline guides (round-2 rim hug); `side` marks temple/ear/nape
    guides when the `side_hug` override is on. Both hold the strand near the scalp
    along its tangent run into the tie; the tie pin itself (w == 0 root -> tie) is set
    by the caller from the returned tie arc and is unaffected by hug heights."""
    T, nT = sk.project(np.asarray(st["tie"]) * sk.r + sk.c)
    pts = [root.copy()]
    p = root.copy()
    step = 0.006
    travelled = 0.0
    for _ in range(120):
        q, n = sk.project(p)
        t = T - q
        if np.linalg.norm(t) < 0.012:
            break
        dist = float(np.linalg.norm(t))
        t -= n * np.dot(t, n)
        p = q + t / (np.linalg.norm(t) + 1e-12) * step
        travelled += step
        q, n = sk.project(p)
        use_layer = layer
        if rim and st.get("rim_hug"):
            # The first 30 mm of a pulled-back edge follows the scalp tangent.  Hold it near
            # the scalp, then blend back to the ordinary layered field rather than making a
            # crest. The hold height keeps a per-guide share of the strand's own layer
            # (0.3x + 0.3 mm) instead of one flat cap, so neighbouring edge strands sit at
            # varied heights and the border breaks up instead of reading as a moulded rim.
            low = min(layer, 0.0003 + 0.30 * layer)
            use_layer = low + (layer - low) * smoothstep(0.030, 0.060, travelled)
        if rim and st.get("rim_clamp"):
            use_layer = min(use_layer, 0.0012)
        if not rim and st.get("sleek_hug"):
            # Sleek gather: hold near the scalp until close to the tie, then rise
            # smoothly into it. The climb happens at low skull elevation near the
            # tie, so the top run stays flat instead of ballooning to the full
            # layer height midway and diving back down (an S-bend that reads as a
            # puffy crown and resamples into sharp corners). sleek_rel widens the
            # release window; the occiput approach below the ear band rounds over
            # a longer arc instead of kinking into the tie.
            cap = min(layer, st.get("sleek_cap", 0.002))
            lo, hi = st.get("sleek_rel", (0.015, 0.060))
            near = 1.0 - smoothstep(lo, hi, dist)
            use_layer = cap + (layer - cap) * near
        elif side and st.get("side_hug"):
            # Side/nape hair runs up and back along the scalp into the tie (a longer run
            # than the front edge makes, so a longer hold).  Hold at or below 1 mm for
            # the first 40 mm, then blend to the ordinary layer by 80 mm.
            low = min(layer, 0.0010)
            use_layer = low + (layer - low) * smoothstep(0.040, 0.080, travelled)
        p = q + n * use_layer               # layered, not pinned: overlapping heights cover the scalp
        pts.append(p.copy())
    # Light Laplacian smoothing of the gather run (root and tie end kept): the
    # 6 mm projected steps kink where the surface samples jump, and children
    # inheriting those kinks read as wiry stray strands over the crown/back in
    # closeup. Two [0.25, 0.5, 0.25] passes; sag vs the surface is ~0.1 mm.
    for _ in range(2):
        if len(pts) > 3:
            pts = [pts[0]] + [0.25 * pts[i - 1] + 0.5 * pts[i] + 0.25 * pts[i + 1]
                              for i in range(1, len(pts) - 1)] + [pts[-1]]
    # Bundle: offset in the plane across the tail (7 mm by default; an elastic-tight gather).
    a = rng.uniform(0, 2 * np.pi)
    rad = st.get("tie_radius", 0.007) * np.sqrt(rng.random())
    e1 = np.cross(nT, [1.0, 0, 0]); e1 /= np.linalg.norm(e1)
    e2 = np.cross(nT, e1)
    spread = np.cos(a) * e1 + np.sin(a) * e2
    B = T + nT * 0.006 + spread * rad
    if st.get("sleek_hug") and not st.get("bun"):
        # (Bun: no exit arc -- the coil below starts back at the tie, so an arc
        # out into free flight would teleport the guide back to T.)
        # Exit arc: swing from the scalp tangent into the hanging tail over ~40 mm
        # of free flight, so the ~85 deg gather turn spreads over four 10 mm
        # segments instead of one sharp bundle corner (which
        # resamples into >25 deg joints and renders as a kink at every tie).
        # The arc stays in the low-elevation tie zone, so the top run is
        # unaffected; the tie pin covers the whole arc (tie_idx at its far end).
        A = pts[-1]
        u1 = B - A
        u1 /= np.linalg.norm(u1) + 1e-12
        e = 0.4 * nT + DOWN
        e /= np.linalg.norm(e)
        pts.append(B.copy())
        p = B.copy()
        for k in range(1, 5):
            w_ = k / 4.0
            w_ = w_ * w_ * (3 - 2 * w_)  # smoothstep ease into the tail heading
            d_ = (1 - w_) * u1 + w_ * e
            d_ /= np.linalg.norm(d_) + 1e-12
            p = p + d_ * 0.010
            pts.append(p.copy())
    else:
        p = B.copy()
        pts.append(p.copy())
    st["_tie_idx"] = len(pts) - 1           # the hair tie: everything up to here stays on the head
    if st.get("bun"):
        # Coil phase coherent over the scalp (smooth function of the root's unit
        # direction, as the curl phase is): neighbouring guides then wind round
        # the bun in step, so children blending them trace the coil surface
        # instead of chord-smearing between unrelated random phases.
        u_root = sk.unit(root)
        u_root = u_root / (np.linalg.norm(u_root) + 1e-12)
        phase = 2 * np.pi * ((0.9 * u_root[0] + 0.7 * u_root[2] + 0.5 * u_root[1]) % 1.0)
        pts += _bun_coil(T, nT, phase, rng.uniform(0.14, 0.22), rng)
        return np.asarray(pts)
    d = 0.4 * nT + DOWN
    d /= np.linalg.norm(d)
    stop = st.get("_stop_y", st.get("floor", -0.36))
    fan = 0.0
    for _ in range(80):
        d = 0.65 * d + 0.35 * DOWN
        d /= np.linalg.norm(d)
        drift = spread * 0.0012 if fan < 0.010 else 0.0
        fan += 0.0012 if fan < 0.010 else 0.0
        p = p + d * 0.012 + drift
        q, n = sk.project(p)
        if np.dot(p - q, n) < 0.003:
            p = q + n * 0.003
        # Back hug: soft pull toward the style back plane (+10 mm) so the tail
        # settles close behind the neck/back under gravity instead of standing
        # out on its exit heading; the pull is partial per step (no hard sheet).
        z_min = _profile(st["back"], p[1] - sk.c[1])
        hug_z = z_min + 0.010
        rel_z = p[2] - sk.c[2]
        if rel_z < hug_z:
            p[2] = sk.c[2] + hug_z + (rel_z - hug_z) * 0.4
        # Soft taper near the hem: converge toward the bundle axis over the last
        # ~9 cm so the end narrows instead of finishing as a broom of stiff
        # separate strands (the fan drift above is already capped at 10 mm).
        rem = (p[1] - sk.c[1]) - stop
        if 0.0 < rem < 0.09:
            p[0] += (B[0] - p[0]) * 0.10 * (1.0 - rem / 0.09)
        if p[1] - sk.c[1] < stop:
            break
        pts.append(p.copy())
    if st.get("sleek_hug") and len(pts) > 4:
        # Ease the root corner: the first step leaves the offset root seed while the
        # second already follows the projected scalp tangent; on short nape runs the
        # two meet at >25 deg. One Laplacian pass over the first interior points
        # (the root itself is kept: M1 and the scalp attachment are unchanged).
        pts = [p.copy() for p in pts]
        pts[1] = (pts[0] + 2 * pts[1] + pts[2]) / 4.0
        pts[2] = (pts[1] + 2 * pts[2] + pts[3]) / 4.0
    return np.asarray(pts)


def apply_curl(sk, c, radius, period, phase):
    """Helical curls about the strand's own path: offset r(s) (cos a N + sin a B), with N the
    scalp normal made perpendicular to the path, a = 2 pi s / period + phase. Starts straight at
    the root (r ramps over 8 mm); never inside the skull."""
    if len(c) < 3:
        return c
    seg = np.linalg.norm(np.diff(c, axis=0), axis=1)
    s_ = np.r_[0.0, np.cumsum(seg)]
    T = np.gradient(c, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-12
    out = c.copy()
    for i in range(1, len(c)):
        q, n = sk.project(c[i])
        N = n - T[i] * np.dot(n, T[i])
        if np.linalg.norm(N) < 1e-6:
            N = np.cross(T[i], [1.0, 0, 0])
        N /= np.linalg.norm(N)
        B = np.cross(T[i], N)
        a = 2 * np.pi * s_[i] / period + phase
        r = radius * smoothstep(0.0, 0.008, s_[i])
        p = c[i] + r * (np.cos(a) * N + np.sin(a) * B)
        q, n = sk.project(p)
        if np.dot(p - q, n) < 0.0015:
            p = q + n * 0.0015
        out[i] = p
    return out


def _bun_coil(T, nT, spread_angle, length, rng):
    """From the tie, wind round the bun axis (outward normal at the tie) as a pressed,
    rounded volume: the coil radius grows to the bun's (30-38 mm, so 6-8 cm wide with
    per-guide variation breaking a perfect disc edge), bulges out along the axis to
    30-40 mm deep at mid-coil and returns toward the head, and the strand end tucks
    back in near the axis -- tips end inside the coil mass instead of ringing its rim
    as loose frizz. Pooled over guides the bun is ~6.5-8 cm wide and ~4-5 cm deep,
    pressed against the head at the tie, with strands visibly spiralling round it."""
    e1 = np.cross(nT, [1.0, 0, 0]); e1 /= np.linalg.norm(e1)
    e2 = np.cross(nT, e1)
    R = 0.032 + 0.004 * rng.random()
    depth = 0.034 + 0.006 * rng.random()
    base = 0.005 + 0.002 * rng.random()
    pts, th, s_, step = [], spread_angle, 0.0, 0.006
    while s_ < length:
        f = min(1.0, s_ / length)
        r = 0.005 + (R - 0.005) * smoothstep(0.0, 0.35, f) * (1.0 - 0.78 * smoothstep(0.55, 1.0, f))
        h = base + depth * (math.sin(math.pi * f) ** 0.75)
        th += step / max(r, 0.005)
        # Bend the coil axis toward the head on its upper side: e1 points
        # down-forward in the profile plane, so -cos(th) is the up-component.
        # Pulling upper wraps ~20 mm back along nT presses the bun top against
        # the occiput (a flat tangent-plane coil leaves a background notch
        # between bun top and head hair in profile).
        h_adj = h - 0.020 * max(0.0, -math.cos(th)) * (r / R)
        pts.append(T + nT * h_adj + r * (np.cos(th) * e1 + np.sin(th) * e2))
        s_ += step
    return pts


def _arc_len(c):
    return float(np.linalg.norm(np.diff(c, axis=0), axis=1).sum())


def _surface_z(sk, y):
    yy = np.clip((y - sk.c[1]) / sk.r[1], -1, 1)
    return sk.c[2] + sk.r[2] * math.sqrt(max(0.0, 1 - yy * yy))


def groom(style="swept-back", n_guides=500, seed=7, points=48, envelope=None, overrides=None, info=None,
          skull_radii=None, surface=None, body=None):
    """envelope: optional dict from hair_from_reference.py (half_width/front/back/length)
    that replaces the style's silhouettes and length; the comb field still comes from style.

    skull_radii: groom directly on this skull (an avatar's), not the canonical one. Head-relative
    tables -- silhouettes, the hem floor, front_shift -- are given for the canonical skull and are
    scaled per axis here; strand lengths, layer heights, lift and curls stay metric, so hair is
    not stretched by the head's proportions."""
    if style not in STYLES:
        raise SystemExit(f"hair_groom: unknown style {style!r} (choose {', '.join(STYLES)})")
    st = dict(STYLES[style])
    if envelope:
        for k in ("half_width", "front", "back"):
            if envelope.get(k):
                st[k] = [tuple(p) for p in envelope[k]]
        if envelope.get("length"):
            st["length"] = tuple(envelope["length"])
        if envelope.get("lowest_hair_y") is not None:
            st["floor"] = float(envelope["lowest_hair_y"])
    # Tunables the hairbox harness sets: volume, spread, wave, part_x, hairline_density, front_shift.
    for k, v in (overrides or {}).items():
        st[k] = v
    st["_body"] = body        # outline of the avatar below the neck (only used with `spread`)
    if st.get("front_shift"):
        st["front"] = [(y, f + st["front_shift"]) for y, f in st["front"]]
    global HAIRLINE_K
    HAIRLINE_K = float(st.get("hairline_k", 1.0))
    rng = np.random.default_rng(seed)
    sk = Skull()
    if surface is not None:
        sk = surface
        skull_radii = surface.r
    if skull_radii is not None:
        if surface is None:
            sk = Skull(np.asarray(skull_radii, float))
        kx, ky, kz = sk.r / np.asarray(SKULL_RADII, float)
        st["half_width"] = [(y * ky, v * kx) for y, v in st["half_width"]]
        st["front"] = [(y * ky, v * kz) for y, v in st["front"]]
        st["back"] = [(y * ky, v * kz) for y, v in st["back"]]
        if "floor" in st:
            st["floor"] = st["floor"] * ky
        if st.get("lift"):
            st["lift"] = st["lift"] * ky      # a quiff's height is judged against the head
    fringe = st.get("fringe")
    fringe_cut = st.get("fringe_cut", FRINGE_CUT.get(fringe, 0.12)) if fringe else None
    if fringe:
        # Let the fringe lie in front of the forehead down to its cut line.
        ys = np.linspace(-0.35, 0.12, 48)
        cut_abs = fringe_cut * sk.r[1] - (0.06 if fringe == "curtain" else 0.0)
        st["front"] = [(float(y), max(_profile(st["front"], y),
                                      (_surface_z(sk, y) + 0.02) if y > cut_abs - 0.02 else -1.0))
                       for y in ys]
    fade = st.get("fade")
    if fade is None and st.get("default_fade") and not st.get("no_fade"):
        fade = st["default_fade"]
    roots = sample_roots(sk, n_guides, rng)
    extra = feature_roots(sk, st)
    if len(extra):
        roots = np.vstack([roots, extra])
    if st.get("tie") is not None and st.get("cover_full"):
        # Widen the gather to the full non-undercut scalp region: extra uniform field
        # roots down to the hairline itself (margin 0.0, not the 0.02 standoff), so the
        # mid-scalp/top cells the shipped bob covers grow hair instead of leaving the
        # gather concentrated at the dense hairline rings. Off unless requested.
        n_extra = st.get("cover_extra")
        if n_extra is None:
            n_extra = n_guides
        n_extra = int(n_extra)
        if n_extra > 0:
            cover = sample_roots(sk, n_extra, rng, margin=0.0)
            roots = np.vstack([roots, cover])
        grid = coverage_grid_roots(sk, st.get("cover_grid_density", 0), margin=0.0)
        if len(grid):
            roots = np.vstack([roots, grid])
    snapped = sk.snap(roots) if surface is not None else roots
    curves = []
    tie_arcs = []
    n_fringe = 0
    n_conflict = 0
    # Per-guide scalar fields (strand length, hem raggedness, layer height) are
    # drawn as before but smoothed over each root's nearest neighbours on the
    # scalp, so neighbouring guides share their length/hem/layer instead of
    # jumping guide-to-guide: independent draws made locks with hard edges,
    # shelf steps at the silhouette and single-wisp tips at the hem. The draws
    # still happen (in bulk, up front); only their assignment is coherent.
    # Loose straight styles only (explicit coherent_fields setting on the style):
    # every other family - gathered ponytail/bun included, however long - keeps
    # the original per-guide draws verbatim, so its random stream is unchanged.
    _coherent = bool(st.get("coherent_fields"))
    _len_f = _rag_f = _lay_f = None
    if _coherent:
        _n = len(roots)
        _len_f = rng.uniform(*st["length"], size=_n)
        _rag_f = np.abs(rng.normal(0.0, st.get("hem_ragged", 0.012), size=_n))
        _lay_f = rng.random(_n) ** 0.8
        _lay_raw = _lay_f.copy()
        _len_raw = _len_f.copy()
        if _n > 4:
            from scipy.spatial import cKDTree as _KD
            _nb = _KD(snapped).query(snapped, k=min(9, _n))[1][:, 1:]
            for _arr in (_len_f, _rag_f, _lay_f):
                for _ in range(2):
                    _arr[:] = 0.45 * _arr + 0.55 * _arr[_nb].mean(axis=1)
    for _gi, (r, rs) in enumerate(zip(roots, snapped)):
        u = sk.unit(r)
        # Snapping to the head can carry a root over the part line: it still combs its own way.
        st["_side"] = None if st.get("part_x") is None else (1.0 if u[0] >= st["part_x"] else -1.0)
        az = math.atan2(u[0], u[2])
        hl = hairline_at(az)
        # Shorter at the front hairline and nape so edges don't look chopped.
        edge = smoothstep(0.0, 0.25, u[1] - hl)
        if _coherent:
            # Crown band keeps its own length draw: smoothed lengths align the
            # crown-west sheet edge on one straight chord (the crown dent);
            # independent lengths stagger it along the ellipsoid curve.
            _lw = smoothstep(0.45, 0.65, u[1])
            _len = (1.0 - _lw) * float(_len_f[_gi]) + _lw * float(_len_raw[_gi])
        else:
            _len = rng.uniform(*st["length"])
        length = _len * (0.75 + 0.25 * edge)
        if fade and abs(math.degrees(az)) > 45:
            top = hl + fade["width"] if "width" in fade else fade["top"]
            if fade.get("hard"):
                # Undercut: clipped below the line, full length above it -- no gradient.
                if u[1] < top:
                    length = fade["min_len"] * rng.uniform(0.8, 1.2)
            else:
                # Fade / taper: stubble at the hairline, full length from `top` up.
                w = smoothstep(hl + 0.02, top, u[1])
                length = fade["min_len"] + (length - fade["min_len"]) * w
        if st.get("back_ratio") and abs(math.degrees(az)) > 60:
            # Men's short cuts: longest on top, scissored shorter down the back and sides.
            br = st["back_ratio"]
            length *= br + (1.0 - br) * smoothstep(0.15, 0.70, u[1])
        st["_lift_h"] = 0.0
        if st.get("lift") and u[2] > 0.15 and u[1] > hl:
            # Lift the front, fading out towards the temples (lifted temples stick out sideways).
            st["_lift_h"] = st["lift"] * smoothstep(0.15, 0.75, u[2]) * (1.0 - smoothstep(0.35, 0.65, abs(u[0]))) \
                * rng.uniform(0.75, 1.1)
        if _coherent:
            # Crown and face-side bands keep their own layer draw (smoothing
            # regresses the maxima that set the crown silhouette and raises the
            # minima that set the face-side inner edge beside the ears); the
            # face-side band then hugs the head, so the hair beside the face
            # lies close enough to cover the temple/ear skin from the front.
            _lf = float(_lay_f[_gi])
            _top = smoothstep(0.42, 0.65, u[1])
            _low = 1.0 - smoothstep(0.35, 0.55, u[1])
            _face = _low * max(smoothstep(20.0, 45.0, abs(math.degrees(az))),
                               smoothstep(0.30, 0.60, u[2]))
            _raw_w = max(_top, _face)
            _lf = (1.0 - _raw_w) * _lf + _raw_w * float(_lay_raw[_gi])
            # Crown band: one uniform layer, so the crown sheet lies on a
            # constant-offset ellipsoid and its outline stays one convex curve
            # (varying layer - smoothed or drawn - lets single guides sink
            # below the chord between their neighbours: the crown dent).
            _lf = (1.0 - _top) * _lf + _top * 0.72
            # Side band (outer silhouette temple-to-jaw): one uniform layer, so
            # the side sheet lies on a constant-offset surface instead of
            # scalloping guide-to-guide.
            _side = smoothstep(65.0, 85.0, abs(math.degrees(az))) * (1.0 - smoothstep(0.45, 0.65, u[1]))
            _lf = (1.0 - _side) * _lf + _side * 0.55
            # Face band: flat, low layer - uniform enough for a smooth inner
            # edge, low enough that the hair covers the temple/ear skin.
            _lf = (1.0 - _face) * _lf + _face * _lf * 0.12
            layer = 0.0012 + st["volume"] * _lf
        else:
            layer = 0.0012 + st["volume"] * (rng.random() ** 0.8)
        st["_phase"] = rng.uniform(0, 2 * np.pi) * 0.3
        # Natural hem: a soft U (hair from the front and sides ends higher than the back)
        # plus ragged tips, instead of every strand stopping at one blunt line.
        back = 0.5 * (1.0 - math.cos(az))          # 1 at the back, 0 at the front
        st["_floor_off"] = st.get("hem", 0.05) * (1.0 - back) + (
            float(_rag_f[_gi]) if _coherent else abs(rng.normal(0.0, st.get("hem_ragged", 0.012))))
        if _coherent:
            # Front hem taper: front guides end longest near 45 degrees azimuth
            # and up to 10 mm shorter towards the face centre and the sides, so
            # the front ends taper and vary instead of stopping in one calm line.
            _azd = abs(math.degrees(az))
            st["_floor_off"] += 0.010 * smoothstep(0.15, 0.45, float(u[2])) * min(abs(_azd - 45.0) / 45.0, 1.0)
        st["_mode"], st["_stop_y"] = None, None
        if fringe and u[2] > FRINGE_Z and abs(u[0]) < FRINGE_X and u[1] > hl:
            st["_mode"] = "fringe"
            cut = fringe_cut
            if fringe == "curtain":
                cut -= 1.1 * abs(u[0])             # longer towards the temples
            elif fringe == "side":
                px = st.get("part_x") or 0.3
                cut -= 0.5 * max(0.0, -np.sign(px) * u[0])   # longer on the side it sweeps to
            # Point cut: tips end higher by a random depth (never longer than the cut line).
            pc = FRINGE_POINT_CUT.get(fringe, 0.0025)
            st["_stop_y"] = cut * sk.r[1] + (rng.normal(0.0, pc) if fringe == "blunt" else abs(rng.normal(0.0, pc)))
            length = max(length, 0.16)
            n_fringe += 1
        if st.get("tie") is not None and st["_mode"] is None and length > 0.02:
            st["_stop_y"] = st.get("floor", -0.36) + abs(rng.normal(0.0, st.get("hem_ragged", 0.03)))
            st["_tie_idx"] = None
            rim = abs(math.degrees(az)) <= 100.0 and (u[1] - hl) * sk.r[1] <= 0.008
            side = bool(st.get("side_hug")) and not rim and abs(math.degrees(az)) > 50.0
            c = grow_ponytail(sk, st, rs + 0.0004 * sk.project(rs)[1], layer, rng, rim=rim, side=side)
            tie_idx = st["_tie_idx"]
        else:
            tie_idx = None
            st["_conflict"] = False
            c = grow(sk, st, rs + 0.0004 * sk.project(rs)[1], length, layer, rng, points)
            n_conflict += bool(st["_conflict"])
        if len(c) >= 4:            # roots at or below the target's lowest hair grow nothing
            if st.get("curl") and _arc_len(c) > 0.015:
                cu = st["curl"]
                # Phase varies smoothly over the scalp: children blend three neighbouring guides,
                # and unrelated phases would cancel the curls out.
                ph = 2 * np.pi * ((2.3 * u[0] + 1.7 * u[2] + 1.1 * u[1]) % 1.0) + rng.normal(0, 0.35)
                c = apply_curl(sk, c, cu["radius"] * rng.uniform(0.85, 1.15),
                               cu["period"] * rng.uniform(0.92, 1.08), ph)
            curves.append(c)
            # Arc length from the root to the hair tie (after curling): the baker pins the guide
            # up to there (guide w = 0) and ramps w from the tie to the tip.
            tie_arcs.append(None if tie_idx is None else _arc_len(c[:tie_idx + 1]))
    if info is not None:
        info["tie_arc"] = tie_arcs
        info["intent"] = {
            "style": style, "part_x": st.get("part_x"), "pull_back": st.get("pull_back"),
            "fringe": {"kind": fringe, "cut_u": fringe_cut, "guides": n_fringe} if fringe else None,
            "fade": dict(fade) if fade else None,
            "tie_u": list(st["tie"]) if st.get("tie") is not None else None,
            "bun": bool(st.get("bun")),
            "lift": st.get("lift", 0.0),
            "curl": dict(st["curl"]) if st.get("curl") else None,
            "hairline_k": HAIRLINE_K,
            "part_whorl_transition": _part_transition_intent(sk, st),
        }
        # Share of strands whose style silhouette drove them deep into a mesh head: the mesh and
        # the ellipsoid-relative tables disagree, and the caller may prefer the ellipsoid.
        info["envelope_conflict"] = n_conflict / max(len(roots), 1)
    if len(curves) < 3:
        raise SystemExit("hair_groom: the envelope leaves almost no room for hair (check lowest_hair_y)")
    return curves, sk


def hairline_bins(sk, roots, bins=16, margin=0.03):
    """Per-azimuth lowest root height on the unit skull (the scalp tint mask)."""
    u = np.array([sk.unit(r) / np.linalg.norm(sk.unit(r)) for r in roots])
    az = np.arctan2(u[:, 0], u[:, 2])
    # Renderers interpolate linearly between bin *centres*, so each bin holds the hairline near its
    # centre (roots within +-30% of a bin), not the lowest root anywhere in the bin -- that sits
    # at the bin's edge where the hairline slopes, and leaves tinted bare triangles between.
    w = 2 * math.pi / bins
    centres = -math.pi + w * (np.arange(bins) + 0.5)
    out = np.full(bins, np.nan)
    for b in range(bins):
        d = np.abs((az - centres[b] + math.pi) % (2 * math.pi) - math.pi)
        m = d < 0.3 * w
        if m.sum() < 3:
            m = d < 0.5 * w
        if m.any():
            out[b] = u[m, 1].min() - margin
    if np.isnan(out).all():
        return np.full(bins, -1.0)
    idx = np.arange(bins)
    good = ~np.isnan(out)
    out[~good] = np.interp(idx[~good], idx[good], out[good], period=bins)
    return out


def fit_skull(roots, aspect=SKULL_RADII / SKULL_RADII[1]):
    """Head-proportioned ellipsoid with the roots on its surface (for imported grooms)."""
    from scipy.optimize import least_squares

    def resid(q):
        c, s = q[:3], q[3]
        return np.linalg.norm((roots - c) / (s * aspect), axis=1) - 1.0

    c0 = roots.mean(axis=0) - np.array([0, 0.5 * np.ptp(roots[:, 1]), 0])
    s0 = 0.5 * np.ptp(roots[:, 1]) + 0.05
    sol = least_squares(resid, np.r_[c0, s0], loss="soft_l1", f_scale=0.01)
    return Skull(abs(sol.x[3]) * aspect, sol.x[:3])
