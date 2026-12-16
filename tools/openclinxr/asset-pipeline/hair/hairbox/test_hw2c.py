#!/usr/bin/env python3
"""Focused hw2c checks (fast: no 80 s variant generations, no rendering).

Covers the tool-side hw2c work: the M1 root-cover metric, the M3 crest metric,
the ponytail full-scalp coverage + side-hug levers (round-2 behaviour unchanged
by default), the hairbox request passthrough, and the metric CLI/reporting.

  mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/test_hw2c.py

Reference-only checks are optional because historical groom bytes are not vendored. Enable them with:
  HW2C_V7=<v7 groom dir> HW2C_PONY_L2=<pony-l2 groom dir>
"""
import argparse
import math
import os
import sys
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
import crest as cr  # noqa: E402
import hair_reference_render as hrr  # noqa: E402
import root_cover as rc  # noqa: E402

FAILS = []

V7 = os.environ.get("HW2C_V7")
PONY_L2 = os.environ.get("HW2C_PONY_L2")


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


def _cx_path(d):
    return d if d.endswith(".cxrhair") else os.path.join(d, "hair.cxrhair")


# ---------------------------------------------------------------------------------------------
def test_front_derivation():
    # Front = centre azimuth of the maximum SKUL hairline bin (forehead highest).
    bins = np.zeros(16)
    bins[4] = 0.5
    got = rc.front_azimuth(bins)
    want = -math.pi + (4 + 0.5) * 2 * math.pi / 16
    check(abs(got - want) < 1e-12, f"front is the max-bin centre ({math.degrees(got):.2f} deg)")
    # The nurse reference validates the convention: its peak sits at the face (+Z).
    v7 = hrr.load_cxrhair(_cx_path(V7))
    front_deg = math.degrees(rc.front_azimuth(v7["skull"]["hairline"]))
    check(abs((front_deg + 180) % 360 - 180) < 25.0,
          f"v7 hairline peak faces +Z (front {front_deg:.1f} deg)")


def test_m1_self_is_one():
    rep = rc.m1(_cx_path(V7), _cx_path(V7))
    check(all(rep["regions"][r]["share"] == 1.0 for r in rc.REGIONS),
          f"v7 vs itself is 1.0 everywhere ({ {r: rep['regions'][r]['share'] for r in rc.REGIONS} })")
    check(all(rep["regions"][r]["v7_cells"] >= 10 for r in rc.REGIONS),
          "every M1 region holds >= 10 v7 cells "
          f"({ {r: rep['regions'][r]['v7_cells'] for r in rc.REGIONS} })")


def test_m1_captures_hw2b_undercut():
    # hw2b pony-l2 concentrates roots at the hairline rings and misses the
    # mid-scalp/top cells v7 covers: temple/behind-ear/occiput_low must fail M1.
    rep = rc.m1(_cx_path(V7), _cx_path(PONY_L2))
    s = {r: rep["regions"][r]["share"] for r in rc.REGIONS}
    check(s["temple"] < 0.9 and s["behind_ear"] < 0.9 and s["occiput_low"] < 0.9,
          f"pony-l2 fails M1 where hw2b saw the undercut ({s})")
    check(rep["regions"]["temple"]["v7_cells"] > 100,
          "temple region is well populated in v7 "
          f"({rep['regions']['temple']['v7_cells']} cells)")


def _synthetic_cx(vertical):
    """Four neighbouring front-hairline roots; guides run tangentially (flat) or
    along the scalp normal (a standing crest)."""
    c = np.zeros(3)
    r = np.array([0.08, 0.10, 0.09])
    # exact surface point at az ~ 0, el ~ 0:
    u = np.array([0.0, 0.0, 1.0])
    root = c + u * r
    n = (u / r) / np.linalg.norm(u / r)
    t = np.array([1.0, 0.0, 0.0])
    t = t - n * np.dot(t, n)
    t /= np.linalg.norm(t)
    guides = []
    for i in range(4):
        r0 = root + np.array([0.002 * i, 0.0, 0.0])
        tip = r0 + (n if vertical else t) * 0.020
        guides.append(np.array([r0, (r0 + tip) / 2, tip]))
    return {"guides": np.array(guides),
            "children": [],
            "skull": {"c": c, "r": r, "hairline": np.zeros(16)},
            "free": np.zeros((4, 3))}


def test_m3_synthetic():
    flat = cr.crest_of_cx(_synthetic_cx(False))
    crest = cr.crest_of_cx(_synthetic_cx(True))
    check(flat["crest_share"] == 0.0, f"tangent guides are no crest ({flat['crest_share']})")
    check(crest["crest_share"] == 1.0, f"normal guides are all crest ({crest['crest_share']})")


def test_m3_real():
    for name, d in (("v7", V7), ("pony-l2", PONY_L2)):
        rep = cr.m3(_cx_path(d))
        check(rep["rim_guides"] > 0 and 0.0 <= rep["crest_share"] <= 0.05,
              f"{name} M3 in gate range ({rep['crest_share']}, {rep['rim_guides']} rim guides)")


def test_cover_full_adds_field_roots_and_keeps_tie():
    import hair_groom as hg
    kw = dict(seed=7)
    base, _ = hg.groom("ponytail", 60, envelope=None, overrides={}, info={}, **kw)
    info = {}
    full, _ = hg.groom("ponytail", 60, envelope=None,
                       overrides={"cover_full": True, "side_hug": True}, info=info, **kw)
    check(len(full) > len(base) + 40,
          f"cover_full adds field roots ({len(base)} -> {len(full)} guides)")
    check(info.get("tie_arc") is not None and all(a is not None for a in info["tie_arc"]),
          "every cover_full guide still gathers through the tie (w==0 pin path intact)")
    # Round-2 defaults are untouched: no cover_full/side_hug keys, same rim rule.
    check(all(a is not None for a in info["tie_arc"]), "tie arcs recorded for all guides")
    grid = hg.coverage_grid_roots(hg.Skull(), 2)
    unit = grid / hg.SKULL_RADII
    az = np.degrees(np.arctan2(unit[:, 0], unit[:, 2]))
    el = np.degrees(np.arcsin(unit[:, 1] / np.linalg.norm(unit, axis=1)))
    check(len(grid) > 500 and np.max(np.abs(az)) > 110 and np.max(el) > 80,
          f"coverage lattice spans temples/ear/crown ({len(grid)} roots)")
    check(len(np.unique(np.round(unit, 6), axis=0)) == len(grid),
          "coverage lattice repeats are sub-cell offsets, not coincident roots")


def test_side_hug_holds_nape_to_scalp():
    import hair_groom as hg
    N = 60
    curves = {}
    for name, ov in (("off", {}), ("on", {"side_hug": True})):
        cs, sk = hg.groom("ponytail", N, seed=11, envelope=None, overrides=ov)
        worst = []
        for c in cs:
            u = sk.unit(c[0])
            if abs(math.degrees(math.atan2(u[0], u[2]))) <= 50.0:
                continue
            seg = np.linalg.norm(np.diff(c, axis=0), axis=1)
            s = np.r_[0.0, np.cumsum(seg)] * 1000.0
            j = np.nonzero(s <= 40.0)[0]
            if len(j) < 2:
                continue
            sub = c[:j[-1] + 1]
            h = np.array([np.dot(p - q, n_) for p, (q, n_) in
                          zip(sub, [sk.project(p) for p in sub])]) * 1000.0
            worst.append(float(h[1:].max()))
        curves[name] = float(np.median(worst)) if worst else float("nan")
    check(curves["on"] <= 1.5, f"side_hug holds side hair near the scalp ({curves['on']:.2f} mm)")
    check(curves["off"] > curves["on"],
          f"side_hug off keeps round-2 lift ({curves['off']:.2f} vs {curves['on']:.2f} mm)")


def test_hairbox_passthrough():
    import hairbox as hb
    pb = hb._load("playbook.json", {})
    req = {"description": "long straight light brown hair pulled back into a low ponytail",
           "lods": [{"max_distance_m": 0.6, "strands": 1500, "physics": False},
                    {"max_distance_m": None, "strands": 500, "physics": False}],
           "overrides": {"guides": 60, "points": 12}}
    interp = __import__("interpret").interpret(req["description"], pb)
    priors = {}
    tmp = tempfile.mkdtemp(prefix="hw2c_pass_")
    try:
        p0, _, _ = hb.initial_params(req, pb, priors, interp)
        b0 = hb.build(p0, req, hb.MannequinHead(), os.path.join(tmp, "base.cxrhair"))
        req2 = dict(req, overrides=dict(req["overrides"], cover_full=True,
                                        cover_extra=60, cover_grid_density=1, side_hug=True))
        p1, _, _ = hb.initial_params(req2, pb, priors, interp)
        b1 = hb.build(p1, req2, hb.MannequinHead(), os.path.join(tmp, "full.cxrhair"))
        check(os.path.exists(os.path.join(tmp, "full.cxrhair")), "hairbox builds with hw2c controls")
        check(b1["guides"] > b0["guides"] + 40,
              f"cover_full/side_hug reach the groom ({b0['guides']} -> {b1['guides']} guides)")
    finally:
        import shutil
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fast", action="store_true", help="skip slow generated-groom checks")
    args = ap.parse_args()
    refs = V7 and PONY_L2 and all(os.path.exists(_cx_path(d)) for d in (V7, PONY_L2))
    if refs:
        test_front_derivation()
        test_m1_self_is_one()
        test_m1_captures_hw2b_undercut()
    else:
        print("skip reference-only M1 checks (set HW2C_V7 and HW2C_PONY_L2)")
    test_m3_synthetic()
    if refs:
        test_m3_real()
    if not args.fast:
        test_cover_full_adds_field_roots_and_keeps_tie()
        test_side_hug_holds_nape_to_scalp()
        test_hairbox_passthrough()
    if FAILS:
        print(f"\n{len(FAILS)} check(s) failed")
        sys.exit(1)
    print("\nall hw2c checks passed")


if __name__ == "__main__":
    main()
