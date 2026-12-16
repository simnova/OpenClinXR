#!/usr/bin/env python3
"""hair_reference_render.py — CPU reference of the Metal hair renderer (shaders/hair.metal).

Renders a .cxrhair groom the way `serve --scene --hair` will, so the look, LOD switching,
sub-pixel coverage and self-shadowing can be checked without a Mac:

  * strands rebuilt from the rest-pose guides (hair_build_strands)
  * ribbons at least one pixel wide, coverage = true width / drawn width, resolved through
    4 samples per pixel like 4x MSAA alpha-to-coverage (hair_vert)
  * the per-frame sun hair shadow map and Beer-Lambert self-shadowing (hair_shadow_vert,
    hair_self_shadow), dual shifted Kajiya-Kay, wrapped diffuse, root occlusion (hair_frag)
  * the mannequin head (hand_frag), exposure 1.12 + ACES filmic + sRGB like the resolve pass

It does not run the physics (see test_hair_sim.py) or the Sponza world, and splats
ribbons as dense point samples rather than rasterizing triangles.

  python3 tools/hair_reference_render.py demo.cxrhair --out hair_ref.png
  python3 tools/hair_reference_render.py demo.cxrhair --distances 0.45,1.2,4 --res 720

Keep in step with internal/encoder/shaders/hair.metal and hair_darwin.m.
"""
import argparse
import math
import os
import struct
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bake_hair as bh  # noqa: E402

# Constants mirrored from hair_darwin.m / scene_darwin.m / pbr_scene.metal
SUN_DIR = np.array([0.32, 0.88, 0.25]) / np.linalg.norm([0.32, 0.88, 0.25])
SUN_INTENSITY = 1.15
SUN_RAD = np.array([3.6, 3.25, 2.75]) * SUN_INTENSITY
ABSORPTION = 140.0
EXPOSURE = 1.12
HEAD_COLOR = np.array([0.62, 0.45, 0.36])
SCALP_HAIR_GAIN = 2.2   # scalp tint = hair albedo x this (shaded like roots in shadow)
SS = 2  # 2x2 samples per pixel ~ 4x MSAA


def load_cxrhair(path):
    with open(path, "rb") as f:
        hdr = struct.unpack(bh.HEADER_FMT, f.read(64))
        _, version, G, P, C, nl = hdr[:6]
        base_w, tip_w, clump, frizz = hdr[6:10]
        g4 = np.frombuffer(f.read(G * P * 16), dtype="<f4").reshape(G, P, 4)
        guides = g4[:, :, :3].astype(np.float64)
        free = g4[:, :, 3].astype(np.float64)
        children = [struct.unpack(bh.CHILD_FMT, f.read(24)) for _ in range(C)]
        children = [(c[0], c[1], c[2], c[4], c[5], c[6], c[7]) for c in children]
        lods = [struct.unpack(bh.LOD_FMT, f.read(24))[:5] for _ in range(nl)]
        tail = f.read(96)
        shel = f.read()
    skull = None
    if len(tail) == 96 and tail[:4] == b"SKUL":
        v = struct.unpack(bh.SKULL_FMT, tail)
        skull = dict(c=np.array(v[1:4]), r=np.array(v[4:7]), hairline=np.array(v[7:23]), tint=v[23])
        if shel[:4] == b"SHEL":
            ne, na = struct.unpack("<II", shel[4:12])
            skull["k"] = np.frombuffer(shel[12:12 + 4 * ne * na], dtype="<f4").reshape(ne, na).astype(np.float64)
    return dict(guides=guides, children=children, lods=lods, base_w=base_w, tip_w=tip_w,
                clump=clump, frizz=frizz, skull=skull, free=free)


def shell_kat(k, d):
    """Bilinear head-shell scale k[n_el, n_az] along unit directions d (N, 3); the same lookup as
    hair.metal shell_k, hair_groom.ShellSkull._kat and test_hair_sim.shell_k."""
    ne, na = k.shape
    fa = (np.arctan2(d[:, 0], d[:, 2]) + np.pi) / (2 * np.pi) * na - 0.5
    fe = np.clip((np.arcsin(np.clip(d[:, 1], -1, 1)) + np.pi / 2) / np.pi * ne - 0.5, 0, ne - 1)
    fa0 = np.floor(fa)
    wa = fa - fa0
    a0 = (fa0.astype(int) + na) % na
    a1 = (a0 + 1) % na
    e0 = np.minimum(np.floor(fe).astype(int), ne - 2)
    we = fe - e0
    return (k[e0, a0] * (1 - wa) + k[e0, a1] * wa) * (1 - we) + (k[e0 + 1, a0] * (1 - wa) + k[e0 + 1, a1] * wa) * we


def shell_normals(k, u, radii):
    """Outward world-space normals of the head shell at directions u (N, 3, need not be unit),
    by central differences of the surface d * k(d) along two tangents (hair.metal hair_head_vert,
    ShellSkull.project). The unit-space normal maps to the ellipsoid-scaled space as n / radii."""
    d = u / np.linalg.norm(u, axis=1, keepdims=True)
    a = np.cross(d, [0.0, 1.0, 0.0])
    la = np.linalg.norm(a, axis=1, keepdims=True)
    a = np.where(la < 1e-3, np.array([1.0, 0.0, 0.0]), a / np.maximum(la, 1e-12))
    b = np.cross(d, a)

    def pt(v):
        v = v / np.linalg.norm(v, axis=1, keepdims=True)
        return v * radii * shell_kat(k, v)[:, None]

    h = 0.02
    n = np.cross(pt(d + h * a) - pt(d - h * a), pt(d + h * b) - pt(d - h * b))
    ell = d / radii
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    n = np.where(ln < 1e-15, ell, n / np.maximum(ln, 1e-30))
    n = np.where((n * ell).sum(1, keepdims=True) < 0, -n, n)
    return n


def shell_hits(o, dd, k, march=8, bisect=10):
    """Rays o + t * dd in the skull's unit space against the star-shaped shell |p| = k(p / |p|).
    The shell lies between the spheres of radius k.min() and k.max(): march that bracket for the
    first crossing, then bisect. Returns (hit mask, t)."""
    a = (dd * dd).sum(1)
    b = 2 * (dd * o).sum(1)
    c0 = (o * o).sum() if o.ndim == 1 else (o * o).sum(1)
    hit = np.zeros(len(dd), bool)
    tt = np.zeros(len(dd))
    kmax, kmin = float(k.max()), float(k.min())
    disc = b * b - 4 * a * (c0 - kmax * kmax)
    cand = np.nonzero(disc > 0)[0]
    if not len(cand):
        return hit, tt
    ac, bc = a[cand], b[cand]
    t_in = (-bc - np.sqrt(disc[cand])) / (2 * ac)
    d_in = bc * bc - 4 * ac * (c0 - kmin * kmin)
    t_far = np.where(d_in > 0, (-bc - np.sqrt(np.maximum(d_in, 0))) / (2 * ac), -bc / (2 * ac))
    ddc = dd[cand]

    def f(t):
        p = o + t[:, None] * ddc
        r = np.linalg.norm(p, axis=1)
        return r - shell_kat(k, p / np.maximum(r, 1e-12)[:, None])

    lo, hi = t_in.copy(), t_far.copy()
    crossed = np.zeros(len(cand), bool)
    prev_t = t_in
    for i in range(1, march + 1):
        t = t_in + (t_far - t_in) * (i / march)
        new = (f(t) < 0) & ~crossed
        lo = np.where(new, prev_t, lo)
        hi = np.where(new, t, hi)
        crossed |= new
        prev_t = t
    for _ in range(bisect):
        mid = 0.5 * (lo + hi)
        neg = f(mid) < 0
        hi = np.where(neg, mid, hi)
        lo = np.where(neg, lo, mid)
    hit[cand[crossed]] = True
    tt[cand[crossed]] = hi[crossed]
    return hit, tt


def hairline_threshold(bins, phi):
    """Circular linear interpolation of the 16 hairline bins (mirrors hair_head_frag)."""
    n = len(bins)
    x = (phi + math.pi) / (2 * math.pi) * n - 0.5
    i0 = np.floor(x).astype(int)
    f = x - i0
    return bins[i0 % n] * (1 - f) + bins[(i0 + 1) % n] * f


def fit_sphere(pts):
    A = np.c_[2 * pts, np.ones(len(pts))]
    sol, *_ = np.linalg.lstsq(A, (pts ** 2).sum(axis=1), rcond=None)
    c = sol[:3]
    return c, math.sqrt(sol[3] + c @ c)


def pcg_vec(v):
    v = (v.astype(np.uint64) * 747796405 + 2891336453) & 0xFFFFFFFF
    word = (((v >> ((v >> 28) + 4)) ^ v) * 277803737) & 0xFFFFFFFF
    return ((word >> 22) ^ word) & 0xFFFFFFFF


def strands_for_lod(asset, lod):
    src, n, seg, ws, _ = lod
    ts = np.linspace(0, 1, seg + 1)
    if src == bh.LOD_SOURCE_GUIDES:
        pts = np.stack([[bh.guide_at(asset["guides"], g, t) for t in ts] for g in range(n)])
    else:
        pts = bh.children_points(asset["guides"], asset["children"][:n], ts, asset["clump"], asset["frizz"])
    return pts, ts


def splat(pts, ts, project, width_world, min_px, res, ss=SS, chunk=400, sink=None):
    """Dense ribbon samples -> per-sample (key, depth, attrs). project(p) -> (x_px, y_px, depth, w).

    With sink=f, each chunk's samples go to f(key, depth, wp, T, t, strand) and nothing is
    kept, so memory stays flat however big the head is on screen."""
    S, NP, _ = pts.shape
    out = []
    for c0 in range(0, S, chunk):
        P = pts[c0:c0 + chunk]
        s_ids = np.arange(c0, c0 + len(P))
        x, y, z, w = project(P.reshape(-1, 3))
        x, y, z, w = (a.reshape(len(P), NP) for a in (x, y, z, w))
        # Cull strands entirely outside the frame (or behind the camera) before sampling them.
        margin = 4.0
        vis = (x.max(axis=1) >= -margin) & (x.min(axis=1) <= res + margin) & \
              (y.max(axis=1) >= -margin) & (y.min(axis=1) <= res + margin) & (w.min(axis=1) > 0)
        if not vis.all():
            if not vis.any():
                continue
            P, s_ids = P[vis], s_ids[vis]
            x, y, z, w = x[vis], y[vis], z[vis], w[vis]
        a0 = np.stack([x[:, :-1], y[:, :-1]], -1)
        a1 = np.stack([x[:, 1:], y[:, 1:]], -1)
        seglen = np.linalg.norm(a1 - a0, axis=-1)
        nsteps = np.maximum(1, np.ceil(seglen * ss * 1.2)).astype(np.int64)
        # Segments entirely off-frame (long tails, hair below the crop) produce no visible
        # samples: skip them. The margin covers the widest ribbon half-width.
        mg = 16.0
        x0, x1, y0, y1 = x[:, :-1], x[:, 1:], y[:, :-1], y[:, 1:]
        off = (np.maximum(x0, x1) < -mg) | (np.minimum(x0, x1) > res + mg) | \
              (np.maximum(y0, y1) < -mg) | (np.minimum(y0, y1) > res + mg) | \
              ((w[:, :-1] <= 0) & (w[:, 1:] <= 0))
        nsteps[off] = 0
        nsteps = nsteps.ravel()
        if nsteps.sum() == 0:
            continue
        seg_idx = np.repeat(np.arange(nsteps.size), nsteps)
        start = np.repeat(np.cumsum(nsteps) - nsteps, nsteps)
        f = (np.arange(seg_idx.size) - start + 0.5) / nsteps[seg_idx]
        si, ki = np.divmod(seg_idx, NP - 1)
        lerp = lambda A: A[si, ki] * (1 - f) + A[si, ki + 1] * f  # noqa: E731
        sx, sy, sz, sw = lerp(x), lerp(y), lerp(z), lerp(w)
        wp = P[si, ki] * (1 - f)[:, None] + P[si, ki + 1] * f[:, None]
        T = P[si, ki + 1] - P[si, ki]
        T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-12
        t = ts[ki] * (1 - f) + ts[ki + 1] * f
        d2 = np.stack([x[si, ki + 1] - x[si, ki], y[si, ki + 1] - y[si, ki]], -1)
        d2 /= np.linalg.norm(d2, axis=1, keepdims=True) + 1e-9
        perp = np.stack([-d2[:, 1], d2[:, 0]], -1)
        true_px = width_world(t) / np.maximum(sw, 1e-4)
        draw_px = np.maximum(true_px, min_px)
        cov = np.clip(true_px / draw_px, 0, 1)
        m = np.maximum(1, np.ceil(draw_px * ss)).astype(np.int64)
        rep = np.repeat(np.arange(m.size), m)
        j = np.arange(rep.size) - np.repeat(np.cumsum(m) - m, m)
        off = (j - (m[rep] - 1) / 2) / ss
        px = sx[rep] + perp[rep, 0] * off
        py = sy[rep] + perp[rep, 1] * off
        ix = np.floor(px * ss).astype(np.int64)
        iy = np.floor(py * ss).astype(np.int64)
        ok = (ix >= 0) & (iy >= 0) & (ix < res * ss) & (iy < res * ss) & (sw[rep] > 0)
        strand = s_ids[si][rep]
        # alpha-to-coverage: a sample survives with probability = coverage (hashed, stable)
        h = pcg_vec((ix * 73856093 ^ iy * 19349663 ^ strand * 83492791) & 0xFFFFFFFF) / 4294967296.0
        ok &= h < cov[rep]
        r = rep[ok]
        sample = (iy[ok] * res * ss + ix[ok], sz[r], wp[r], T[r], t[r], strand[ok])
        if sink is not None:
            sink(*sample)
        else:
            out.append(sample)
    if sink is not None:
        return None
    return [np.concatenate(a) for a in zip(*out)] if out else None


def zresolve(key, depth, n):
    order = np.lexsort((depth, key))
    k = key[order]
    first = np.ones(len(k), bool)
    first[1:] = k[1:] != k[:-1]
    return order[first]


SKIN = np.array([0.62, 0.45, 0.36])


def _raster_mesh(V, F, project, n_ss, zbuf, img, self_shadow):
    """Small z-buffered triangle rasterizer for the avatar head (flat Lambert + hair shadow)."""
    x, y, w, _ = project(V)
    X, Y = x * SS, y * SS
    centroid = V.mean(axis=0)
    for tri in F:
        if np.any(w[tri] <= 1e-4):
            continue
        a, b, c = V[tri]
        n = np.cross(b - a, c - a)
        nl = np.linalg.norm(n)
        if nl < 1e-12:
            continue
        n /= nl
        if np.dot(n, (a + b + c) / 3 - centroid) < 0:
            n = -n
        px, py = X[tri], Y[tri]
        x0, x1 = int(max(np.floor(px.min()), 0)), int(min(np.ceil(px.max()), n_ss - 1))
        y0, y1 = int(max(np.floor(py.min()), 0)), int(min(np.ceil(py.max()), n_ss - 1))
        if x0 > x1 or y0 > y1:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        d = (py[1] - py[2]) * (px[0] - px[2]) + (px[2] - px[1]) * (py[0] - py[2])
        if abs(d) < 1e-9:
            continue
        l0 = ((py[1] - py[2]) * (gx - px[2]) + (px[2] - px[1]) * (gy - py[2])) / d
        l1 = ((py[2] - py[0]) * (gx - px[2]) + (px[0] - px[2]) * (gy - py[2])) / d
        l2 = 1 - l0 - l1
        inside = (l0 >= 0) & (l1 >= 0) & (l2 >= 0)
        if not inside.any():
            continue
        depth = l0 * w[tri[0]] + l1 * w[tri[1]] + l2 * w[tri[2]]
        idx = (gy.astype(int) * n_ss + gx.astype(int))[inside]
        dz = depth[inside]
        closer = dz < zbuf[idx]
        if not closer.any():
            continue
        idx, dz = idx[closer], dz[closer]
        hs = self_shadow(((a + b + c) / 3)[None, :])[0]
        lam = 0.30 + 0.85 * max(float(n @ SUN_DIR), 0.0) * hs
        zbuf[idx] = dz
        img[idx] = SKIN * lam


def render_view(asset, dist, res, fov_deg, yaw_deg=0.0, pitch_deg=0.0, lod_bias=1.0,
                head_color=None, background=None, stats=None, lod_index=None, mesh=None,
                coverage_only=False):
    """mesh: optional (vertices, triangles) of the avatar head in the groom's head-local frame
    (skull centre at the origin), drawn instead of relying on the mannequin alone.
    coverage_only: fill `stats` (hair_px, scalp_visible) and skip shading and the hair shadow
    map — ~5x faster; returns (None, lod_index, lod)."""
    guides = asset["guides"]
    if asset["skull"] is not None:
        c_local, radii = asset["skull"]["c"], asset["skull"]["r"]
    else:
        c_local, r_local = fit_sphere(guides[:, 0])
        radii = np.full(3, r_local * 0.98)
    kgrid = asset["skull"].get("k") if asset["skull"] is not None else None   # baked head shell
    # Head centre at the origin, face toward +Z; camera orbits it.
    g_off = -c_local
    lods = asset["lods"]
    li = next((i for i, l in enumerate(lods) if dist <= l[4] * lod_bias), len(lods) - 1)
    if lod_index is not None:
        li = lod_index
    lod = lods[li]
    pts, ts = strands_for_lod(asset, lod)
    pts = pts + g_off
    width0 = asset["base_w"] * lod[3]
    tipw = asset["tip_w"]
    width_world = lambda t: width0 * (1 - t + tipw * t)  # noqa: E731

    focal = (res / 2) / math.tan(math.radians(fov_deg) / 2)
    yw, pt = math.radians(yaw_deg), math.radians(pitch_deg)
    zc = np.array([math.sin(yw) * math.cos(pt), math.sin(pt), math.cos(yw) * math.cos(pt)])
    cam = zc * dist
    xc = np.cross([0.0, 1.0, 0.0], zc); xc /= np.linalg.norm(xc)
    yc = np.cross(zc, xc)

    def project_cam(p):
        v = p - cam
        w = -(v @ zc)
        return res / 2 + focal * (v @ xc) / w, res / 2 - focal * (v @ yc) / w, w, w / focal

    # --- hair shadow map (ortho around the groom, like hair_light_vp) ---
    R = float(np.max(np.linalg.norm(guides.reshape(-1, 3) - c_local, axis=1))) + asset["frizz"] + 0.02
    zx = SUN_DIR
    up = np.array([1.0, 0, 0]) if abs(zx[1]) > 0.95 else np.array([0.0, 1, 0])
    xa = np.cross(up, zx); xa /= np.linalg.norm(xa)
    ya = np.cross(zx, xa)
    eye = zx * 2 * R
    SR = 512
    texel = 2 * R / SR

    def light_coords(p):
        v = p - eye
        return v @ xa, v @ ya, (-(v @ zx) - R) / (2 * R)

    def project_light(p):
        lx, ly, lz = light_coords(p)
        # texel coordinates; w = metres per texel so width / w = texels (hair_shadow_vert)
        return (lx / R * 0.5 + 0.5) * SR, (-ly / R * 0.5 + 0.5) * SR, lz, np.full(len(p), texel)

    shadow = np.ones(SR * SR)
    if not coverage_only:
        splat(pts, ts, project_light, lambda t: np.maximum(width_world(t), texel), 0.0, SR, ss=1,
              sink=lambda key, dep, *_: np.minimum.at(shadow, key, dep))
    shadow = shadow.reshape(SR, SR)

    def self_shadow(wp):
        lx, ly, lz = light_coords(wp)
        u = lx / R * 0.5 + 0.5
        v = -ly / R * 0.5 + 0.5
        acc = np.zeros(len(wp))
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                tx = np.clip(((u + dx / SR) * SR).astype(int), 0, SR - 1)
                ty = np.clip(((v + dy / SR) * SR).astype(int), 0, SR - 1)
                thick = np.maximum(lz - shadow[ty, tx], 0) * 2 * R
                acc += np.exp(-thick * ABSORPTION)
        return acc / 9

    # --- camera splat + z resolve, chunk by chunk into per-pixel nearest-sample buffers ---
    N_SS = res * SS
    bz = np.full(N_SS * N_SS, np.inf)
    bwp = np.zeros((N_SS * N_SS, 3))
    bT = np.zeros((N_SS * N_SS, 3))
    bt = np.zeros(N_SS * N_SS)
    bs = np.zeros(N_SS * N_SS, dtype=np.int64)

    def cam_sink(key, dep, wp, T, t, strand):
        win = zresolve(key, dep, 0)
        key, dep = key[win], dep[win]
        closer = dep < bz[key]
        idx = key[closer]
        sel = win[closer]
        bz[idx] = dep[closer]
        bwp[idx], bT[idx], bt[idx], bs[idx] = wp[sel], T[sel], t[sel], strand[sel]

    splat(pts, ts, project_cam, width_world, 1.0, res, sink=cam_sink)
    hk = np.nonzero(np.isfinite(bz))[0]
    s = (hk, bz[hk], bwp[hk], bT[hk], bt[hk], bs[hk]) if len(hk) else None
    img = np.zeros((N_SS * N_SS, 3))
    zbuf = np.full(N_SS * N_SS, np.inf)

    # mannequin skull (the head shell when the asset has one, else the analytic ellipsoid;
    # hair_head_frag shading: scalp tint + hair shadow)
    ys, xs = np.mgrid[0:N_SS, 0:N_SS]
    px_ = ((xs + 0.5) / SS - res / 2).reshape(-1)
    py_ = (-((ys + 0.5) / SS - res / 2)).reshape(-1)
    dirs = px_[:, None] * xc + py_[:, None] * yc - focal * zc
    dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
    o = cam / radii
    dd = dirs / radii
    if kgrid is None:
        a = (dd * dd).sum(1); b = 2 * (dd @ o); cq = o @ o - 1
        disc = b * b - 4 * a * cq
        hit = disc > 0
        tt = (-b[hit] - np.sqrt(disc[hit])) / (2 * a[hit])
    else:
        # The scalp occluder is the head shell: a star-shaped surface hugging the real head.
        hit, tt = shell_hits(o, dd, kgrid)
        tt = tt[hit]
    hp = cam + dirs[hit] * tt[:, None]
    if kgrid is None:
        nrm = hp / radii ** 2
        nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
    else:
        nrm = shell_normals(kgrid, hp / radii, radii)   # the shell's own normal, not the ellipsoid's
    diff = np.maximum(nrm @ SUN_DIR, 0)
    base = np.tile(HEAD_COLOR if head_color is None else np.asarray(head_color), (len(hp), 1))
    if asset["skull"] is not None:
        u = hp / radii
        if kgrid is not None:
            u /= np.linalg.norm(u, axis=1, keepdims=True)  # direction on the unit skull (|u| = k on a shell)
        th = hairline_threshold(asset["skull"]["hairline"], np.arctan2(u[:, 0], u[:, 2]))
        sm = np.clip((u[:, 1] - (th - 0.05)) / 0.10, 0, 1)
        mask = sm * sm * (3 - 2 * sm) * asset["skull"]["tint"]
        grows = mask > 0.5
        if asset.get("scalp_exclude") is not None:     # e.g. a fade's stubble zone, meant to show
            grows &= ~asset["scalp_exclude"](u)
        scalp_px = np.nonzero(hit)[0][grows]           # skull samples that grow (visible) hair
        base = base * (1 - mask[:, None]) + (asset["color"] * SCALP_HAIR_GAIN)[None, :] * mask[:, None]
    else:
        mask = np.zeros(len(hp))
    hs = self_shadow(hp)
    # Skin is lit like hand_frag; tinted scalp is lit like hair roots in shadow, so gaps
    # between strands read as depth in the hair instead of bald patches.
    skin_light = 0.30 + 0.85 * diff * hs
    scalp_light = 0.35 + 0.45 * diff * hs
    img[hit] = base * (skin_light * (1 - mask) + scalp_light * mask)[:, None]
    zbuf[hit] = tt * (dirs[hit] @ -zc)  # view depth

    if mesh is not None and not coverage_only:
        _raster_mesh(np.asarray(mesh[0]) - c_local, mesh[1], project_cam, N_SS, zbuf, img, self_shadow)
    if s is not None:
        key, dep, wp, T, t, strand = s          # already one nearest sample per pixel
        front = dep < zbuf[key]
        key, wp, T, t, strand = key[front], wp[front], T[front], t[front], strand[front]
        zbuf[key] = dep[front]
        if stats is not None:
            stats["hair_px"] = int(front.sum())
        if stats is not None and asset["skull"] is not None:
            covered = np.zeros(N_SS * N_SS, bool)
            covered[key] = True
            # Share of the hair-growing scalp in view that no strand covers (bald look).
            stats["scalp_visible"] = float(np.mean(~covered[scalp_px])) if len(scalp_px) else 0.0
            if stats.get("want_mask"):
                m = np.zeros(N_SS * N_SS, np.uint8)
                m[scalp_px] = 1
                m[scalp_px[~covered[scalp_px]]] = 2    # 1 = covered scalp, 2 = bare scalp
                stats["scalp_mask"] = m.reshape(N_SS, N_SS)
        if coverage_only:
            return None, li, lod
        # hair_frag
        Nn = wp / (np.linalg.norm(wp, axis=1, keepdims=True) + 1e-9)   # head centre is the origin
        L = SUN_DIR
        V = cam - wp; V /= np.linalg.norm(V, axis=1, keepdims=True)
        H = L + V; H /= np.linalg.norm(H, axis=1, keepdims=True)
        tint = pcg_vec((strand * 2654435761 + 17) & 0xFFFFFFFF ^ (9 * 0x9E3779B9 & 0xFFFFFFFF)) / 4294967296.0
        sm = np.clip((Nn @ L + 0.45) / 0.6, 0, 1)
        self_s = self_shadow(wp) * (0.25 + 0.75 * sm * sm * (3 - 2 * sm))
        root_ao = 0.55 + 0.45 * np.clip(t / 0.35, 0, 1) ** 2 * (3 - 2 * np.clip(t / 0.35, 0, 1))
        color = asset["color"]
        albedo = color[None, :] * (0.88 + 0.24 * tint)[:, None]
        diffuse = 0.25 + 0.75 * np.clip(Nn @ L, 0, 1)

        def kk(Tv, e):
            th = (Tv * H).sum(1)
            sin_th = np.sqrt(np.maximum(1 - th * th, 0))
            sm = np.clip(th + 1, 0, 1); sm = sm * sm * (3 - 2 * sm)
            return sm * sin_th ** e

        T1 = T + Nn * (0.10 + 0.06 * tint)[:, None]; T1 /= np.linalg.norm(T1, axis=1, keepdims=True)
        T2 = T - Nn * 0.12; T2 /= np.linalg.norm(T2, axis=1, keepdims=True)
        spec1 = kk(T1, 120.0)
        spec2 = kk(T2, 24.0) * (0.6 + 0.4 * tint)
        direct = (albedo * diffuse[:, None] + 1.0 * (spec1[:, None] * 0.10 + spec2[:, None] * 1.2 * albedo)) \
            * SUN_RAD * self_s[:, None]
        amb = albedo * np.array([0.30, 0.34, 0.42]) * (0.55 + 0.45 * np.clip(Nn[:, 1], 0, 1))[:, None]
        multi = albedo * SUN_RAD * 0.30 * (0.35 + 0.65 * np.sqrt(self_s))[:, None]
        img[key] = (direct + amb + multi) * root_ao[:, None]
        if stats is not None:
            # Light gain per channel excluding the white primary highlight: rendered hair radiance
            # ~= gain * albedo. Used to calibrate albedo so lit hair reads as the requested colour.
            g = ((diffuse + spec2 * 1.2)[:, None] * SUN_RAD * self_s[:, None]
                 + np.array([0.30, 0.34, 0.42]) * (0.55 + 0.45 * np.clip(Nn[:, 1], 0, 1))[:, None]
                 + SUN_RAD * 0.30 * (0.35 + 0.65 * np.sqrt(self_s))[:, None]) \
                * (root_ao * (0.88 + 0.24 * tint))[:, None]
            stats["hair_gain"] = np.median(g, axis=0)
            hair_lin = img[key] * EXPOSURE
            stats["hair_median_lin"] = np.median(hair_lin, axis=0)

    bg = np.array([0.20, 0.21, 0.24]) if background is None else np.asarray(background)
    img[np.isinf(zbuf)] = bg
    img = img.reshape(N_SS, N_SS, 3).reshape(res, SS, res, SS, 3).mean(axis=(1, 3))  # MSAA resolve
    x = img * EXPOSURE
    x = np.clip((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1)
    srgb = np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(np.maximum(x, 0), 1 / 2.4) - 0.055)
    return (srgb * 255).astype(np.uint8), li, lod


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("hair")
    ap.add_argument("--out", default="hair_ref.png")
    ap.add_argument("--views", default="0:0:0.45,0:0:1.2,0:0:4.0",
                    help="comma list of yaw:pitch:distance (deg, deg, m), one panel each")
    ap.add_argument("--res", type=int, default=640, help="panel size in pixels")
    ap.add_argument("--fov", type=float, default=37.0,
                    help="panel field of view; 37 deg over 640 px matches the Quest 3's pixel size (~104 deg / 1792 px)")
    ap.add_argument("--color", default="#3b2a1e")
    args = ap.parse_args()

    from PIL import Image, ImageDraw

    asset = load_cxrhair(args.hair)
    h = args.color.lstrip("#")
    c = np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)])
    asset["color"] = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    panels = []
    for view in args.views.split(","):
        yaw, pitch, d = (float(v) for v in view.split(":"))
        im, li, lod = render_view(asset, d, args.res, args.fov, yaw, pitch)
        pil = Image.fromarray(im)
        what = "guides" if lod[0] == bh.LOD_SOURCE_GUIDES else "strands"
        label = f"yaw {yaw:.0f} pitch {pitch:.0f}  {d:.2f} m  LOD{li}: {lod[1]:,} {what}"
        ImageDraw.Draw(pil).text((8, 8), label, fill=(235, 235, 235))
        panels.append(pil)
        print(label)
    sheet = Image.new("RGB", (args.res * len(panels), args.res))
    for i, p in enumerate(panels):
        sheet.paste(p, (i * args.res, 0))
    sheet.save(args.out)
    print(f"Wrote {args.out}")


if __name__ == "__main__":
    main()
