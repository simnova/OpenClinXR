#!/usr/bin/env python3
"""CPU mirror of hair.metal `hair_simulate`, used to check the physics before it runs
on a GPU: guides must stay inextensible, outside the head, finite, and settle after
the head stops moving.

  python3 tools/test_hair_sim.py      # needs numpy (+ scipy for the demo groom)

Keep this in step with internal/encoder/shaders/hair.metal.
"""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bake_hair  # noqa: E402
import hair_groom  # noqa: E402

# Defaults that hair_darwin.m passes to the kernel.
SUBSTEP = 1.0 / 180.0
KEEP = 0.985
FTL = 0.9
GRAVITY = 9.81
STIFF_ROOT, STIFF_TIP = 0.20, 0.005


def model_matrix(pos, yaw, pitch, scale):
    cy, sy = math.cos(yaw), math.sin(yaw)
    cp, sp = math.cos(pitch), math.sin(pitch)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]])
    M = np.eye(4)
    M[:3, :3] = Ry @ Rx * scale
    M[:3, 3] = pos
    return M


def shell_k(k, d):
    """Bilinear lookup of the head-shell grid k[n_el, n_az] along unit directions d (N, 3);
    mirrors hair.metal shell_k and hair_groom.ShellSkull._kat."""
    ne, na = k.shape
    az = np.arctan2(d[:, 0], d[:, 2])
    el = np.arcsin(np.clip(d[:, 1], -1, 1))
    fa = (az + np.pi) / (2 * np.pi) * na - 0.5
    fe = np.clip((el + np.pi / 2) / np.pi * ne - 0.5, 0, ne - 1)
    fa0 = np.floor(fa)
    wa = fa - fa0
    a0 = (fa0.astype(int) + na) % na
    a1 = (a0 + 1) % na
    e0 = np.minimum(np.floor(fe).astype(int), ne - 2)
    we = fe - e0
    top = k[e0, a0] * (1 - wa) + k[e0, a1] * wa
    bot = k[e0 + 1, a0] * (1 - wa) + k[e0 + 1, a1] * wa
    return top * (1 - we) + bot * we


def simulate(rest, pos, prev, M, t, wind, skull, dt=SUBSTEP, w=None):
    """skull = (centre, radii[, k]) in head-local space, collision radii incl. 1 mm clearance;
    k is the optional head-shell grid (n_el, n_az), scaling the radii per direction.
    w (G, P) is the free parameter the kernel reads from the guide's w component (default
    linspace(0, 1, P)): 0 pins a point to the head like the root (a ponytail's gather up to the
    tie), then it ramps to 1 and drives wind and the stiffness ramp.
    Vectorized over guides; loops over points exactly like the kernel."""
    G, P, _ = rest.shape
    if w is None:
        w = np.broadcast_to(np.linspace(0.0, 1.0, P), (G, P))
    pin = np.asarray(w) <= 0.0
    pin[:, 0] = True
    target = rest @ M[:3, :3].T + M[:3, 3]
    pred = np.empty_like(pos)
    xold = pos.copy()
    pred[:, 0] = target[:, 0]
    grav = np.array([0.0, -GRAVITY, 0.0])
    g_idx = np.arange(G)
    for i in range(1, P):
        s = np.asarray(w[:, i], dtype=np.float64)
        gust = 0.55 + 0.45 * np.sin(t * wind[3] + g_idx * 0.37 + s * 2.1)
        acc = grav + (gust * s)[:, None] * wind[:3]
        p, q = pos[:, i], prev[:, i]
        pi = p + (p - q) * KEEP + acc * dt * dt
        k = (STIFF_ROOT + (STIFF_TIP - STIFF_ROOT) * s)[:, None]
        pred[:, i] = np.where(pin[:, i, None], target[:, i], pi + (target[:, i] - pi) * k)
    corr = np.zeros((G, P + 1, 3))
    sc, sr = skull[0], skull[1]
    kgrid = skull[2] if len(skull) > 2 and skull[2] is not None else None
    Minv = np.linalg.inv(M)
    for i in range(1, P):
        L = np.linalg.norm(target[:, i] - target[:, i - 1], axis=1)[:, None]
        d = pred[:, i] - pred[:, i - 1]
        dl = np.linalg.norm(d, axis=1, keepdims=True)
        d = d / np.maximum(dl, 1e-7)
        c = pred[:, i - 1] + d * L
        lp = c @ Minv[:3, :3].T + Minv[:3, 3]
        e3 = (lp - sc) / sr
        el = np.linalg.norm(e3, axis=1, keepdims=True)
        dirn = e3 / np.maximum(el, 1e-6)
        kk = shell_k(kgrid, dirn)[:, None] if kgrid is not None else 1.0
        inside = (el < kk) & (el > 1e-6)
        lp_out = sc + dirn * kk * sr
        c = np.where(inside, lp_out @ M[:3, :3].T + M[:3, 3], c)
        # Re-impose the segment length after the collision push (keeps strands inextensible).
        e = c - pred[:, i - 1]
        c = pred[:, i - 1] + e / np.maximum(np.linalg.norm(e, axis=1, keepdims=True), 1e-7) * L
        c = np.where(pin[:, i, None], pred[:, i], c)      # held to the head: nothing to correct
        corr[:, i] = c - pred[:, i]
        pred[:, i] = c
    new_prev = xold + FTL * corr[:, 1:P + 1]
    new_prev = np.where(pin[:, :, None], pred, new_prev)      # pinned points carry no velocity
    return pred, new_prev


def fit_sphere(pts):
    A = np.c_[2 * pts, np.ones(len(pts))]
    b = (pts ** 2).sum(axis=1)
    sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    c = sol[:3]
    return c, math.sqrt(sol[3] + c @ c)


def check_shell():
    """SHEL round trip (bake -> reference loader) and the kernel mirror's lookup / projection."""
    import tempfile
    import hair_reference_render as hrr
    rng = np.random.default_rng(3)
    k = 1.0 + 0.05 * rng.standard_normal((12, 24))
    k[:, :] = np.clip(k, 0.8, 1.2)
    sk = hair_groom.ShellSkull(hair_groom.SKULL_RADII, (0.0, 0.01, 0.0), k)
    curves, _ = hair_groom.groom("side-part", 40, seed=2)
    guides = np.stack([bake_hair.resample(c, 16) for c in curves])
    kids = [(0, 1, 2, 0.4, 0.3, 7, 1.0)]
    lods = [[0, 1, 4, 1.0, float("inf"), 4.0]]
    with tempfile.TemporaryDirectory() as d:
        for kk, tag in ((sk, "shell"), (hair_groom.Skull(), "plain")):
            path = os.path.join(d, tag + ".cxrhair")
            bake_hair.write_cxrhair(path, guides, kids, lods, 1e-4, 0.3, 0.3, 0.0,
                                    (kk, hair_groom.hairline_bins(kk, guides[:, 0]), 0.9))
            a = hrr.load_cxrhair(path)
            assert ("k" in a["skull"]) == (tag == "shell")
            if tag == "shell":
                assert np.allclose(a["skull"]["k"], k, atol=1e-6)
    # numpy lookup == the scalar one the groom uses, incl. the az seam and the poles
    dirs = rng.normal(size=(200, 3))
    dirs = np.vstack([dirs, [[0, 0, -1.0], [0, 1.0, 0], [0, -1.0, 0], [-1e-9, 0, -1.0]]])
    dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
    ref = np.array([sk._kat(x) for x in dirs])
    assert np.allclose(shell_k(k, dirs), ref, atol=1e-12), "shell_k differs from ShellSkull._kat"
    assert np.allclose(hrr.shell_kat(k, dirs), ref, atol=1e-12), "renderer shell lookup differs"
    # k == 1 everywhere is exactly the plain ellipsoid; a shell above the head pushes hair out
    r = sk.r + 0.001
    M = model_matrix(np.array([0.0, 1.6, -1.0]), 0, 0, 1.0)
    rest = guides - sk.c
    runs = {}
    for tag, grid in (("plain", None), ("ones", np.ones((6, 12))), ("proud", np.full((6, 12), 1.15))):
        pos = rest @ M[:3, :3].T + M[:3, 3]; prev = pos.copy()
        for f in range(20):
            pos, prev = simulate(rest, pos, prev, M, f * SUBSTEP, np.zeros(4), (np.zeros(3), r, grid))
        runs[tag] = pos
    assert np.array_equal(runs["plain"], runs["ones"]), "k = 1 must equal the ellipsoid"
    Mi = np.linalg.inv(M[:3, :3])
    ext = {t: np.linalg.norm(((runs[t] - M[:3, 3]) @ Mi.T)[:, 1:] / r, axis=2).mean() for t in ("plain", "proud")}
    assert ext["proud"] > ext["plain"] + 0.01, "a shell above the head must push the hair out"


def main():
    check_shell()
    curves, sk = hair_groom.groom("side-part", 200, seed=5)
    rest = np.stack([bake_hair.resample(c, 32) for c in curves])
    skull = (sk.c, sk.r + 0.001)
    seg_rest = np.linalg.norm(np.diff(rest, axis=1), axis=2)

    head_pos = np.array([0.0, 1.6, -1.0])
    M = model_matrix(head_pos, 0, 0, 1.0)
    pos = rest @ M[:3, :3].T + M[:3, 3]
    prev = pos.copy()
    wind = np.array([0.6, 0.0, 0.25, 1.7])
    fps, steps = 90, 2
    max_stretch = 0.0
    tips = []
    for frame in range(fps * 6):
        t = frame / fps
        moving = t < 3.0
        yaw = math.radians(35) * math.sin(2.2 * t) if moving else 0.0
        pitch = math.radians(12) * math.sin(3.1 * t + 1) if moving else 0.0
        M = model_matrix(head_pos, yaw, pitch, 1.0)
        w = wind if moving else np.array([0, 0, 0, 1.7])
        for sub in range(steps):
            pos, prev = simulate(rest, pos, prev, M, t + sub * SUBSTEP, w, skull)
        assert np.isfinite(pos).all(), f"NaN at frame {frame}"
        seg = np.linalg.norm(np.diff(pos, axis=1), axis=2)
        max_stretch = max(max_stretch, float(np.max(np.abs(seg - seg_rest) / seg_rest)))
        tips.append(pos[:, -1].copy())
    # Collision: guide points must stay (almost) outside the skull ellipsoid.
    Minv = np.linalg.inv(M)
    lp = pos @ Minv[:3, :3].T + Minv[:3, 3]
    e = np.linalg.norm((lp - sk.c) / sk.r, axis=2)
    penetration = float(np.max(np.maximum(1.0 - e, 0))) * float(sk.r.min())
    # Settling: tip speed in the last 0.5 s vs while the head was moving.
    tips = np.asarray(tips)
    speed = np.linalg.norm(np.diff(tips, axis=0), axis=2).mean(axis=1) * fps
    moving_speed = speed[fps:3 * fps].mean()
    settled_speed = speed[-fps // 2:].mean()
    rest_world = rest @ M[:3, :3].T + M[:3, 3]
    droop = float(np.mean(np.linalg.norm(pos[:, -1] - rest_world[:, -1], axis=1)))
    print(f"max segment stretch {max_stretch:.2%}, max penetration {penetration * 1000:.2f} mm, "
          f"tip speed moving {moving_speed:.3f} m/s -> settled {settled_speed:.4f} m/s, "
          f"tip offset from groom at rest {droop * 100:.1f} cm")
    assert max_stretch < 0.02, "guides stretch"
    assert penetration < 0.003, "guides enter the head"
    assert moving_speed > 0.05, "hair does not respond to head motion"
    assert settled_speed < 0.1 * moving_speed, "hair does not settle"
    assert droop < 0.06, "hair sags far from the groom at rest"
    print("PASS hair_simulate mirror")


if __name__ == "__main__":
    main()
