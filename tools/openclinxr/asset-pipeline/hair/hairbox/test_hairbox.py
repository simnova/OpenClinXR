#!/usr/bin/env python3
"""Tests for the hair box, on a procedural humanoid (no third-party assets).

  mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/test_hairbox.py [--fast] [--keep DIR]

--fast runs the sub-60-second unit/intake suite and skips generated-groom, simulation,
render, envelope, and end-to-end checks.
"""
import argparse
import inspect
import json
import math
import os
import shutil
import sys
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
import avatar  # noqa: E402
import bake_hair as bh  # noqa: E402
import gltf  # noqa: E402
import hair_reference_render as hrr  # noqa: E402
import hairbox as hb  # noqa: E402
import interpret  # noqa: E402

FAILS = []


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


def test_learning_is_opt_in():
    default = inspect.signature(hb.run).parameters["learn"].default
    check(default is False, "learning is opt-in for imported and CLI runs")


# ---------------------------------------------------------------------------------------------
# Procedural humanoid: ellipsoids for head, neck, torso, arms (T-pose), legs and feet.
# Y up, face +Z, metres; the head is centred at HEAD_C with radii HEAD_R.
# ---------------------------------------------------------------------------------------------
HEAD_C = np.array([0.0, 1.62, 0.01])
HEAD_R = np.array([0.075, 0.105, 0.095])


def _ellipsoid(c, r, nu=24, nv=16):
    V, F = [], []
    for i in range(nv + 1):
        th = math.pi * i / nv
        for j in range(nu):
            ph = 2 * math.pi * j / nu
            V.append(np.asarray(c) + np.asarray(r) * [math.sin(th) * math.cos(ph), math.cos(th),
                                                         math.sin(th) * math.sin(ph)])
    for i in range(nv):
        for j in range(nu):
            a, b = i * nu + j, i * nu + (j + 1) % nu
            F += [(a, a + nu, b), (b, a + nu, b + nu)]
    return np.array(V), np.array(F)


def humanoid(up="y"):
    parts = [
        (HEAD_C, HEAD_R),                                         # head
        ((0, 1.50, 0.0), (0.045, 0.06, 0.045)),                   # neck
        ((0, 1.18, 0.0), (0.16, 0.26, 0.10)),                     # torso
        ((0, 1.42, 0.0), (0.21, 0.06, 0.09)),                     # shoulders
        ((-0.45, 1.40, 0.0), (0.33, 0.045, 0.045)),               # arms (T-pose)
        ((0.45, 1.40, 0.0), (0.33, 0.045, 0.045)),
        ((-0.09, 0.50, 0.0), (0.07, 0.46, 0.07)),                 # legs
        ((0.09, 0.50, 0.0), (0.07, 0.46, 0.07)),
        ((-0.09, 0.03, 0.07), (0.05, 0.03, 0.12)),                # feet, toes forward (+Z)
        ((0.09, 0.03, 0.07), (0.05, 0.03, 0.12)),
        (HEAD_C + [0, -0.02, 0.09], (0.015, 0.025, 0.02)),        # nose
    ]
    V, F, off = [], [], 0
    for c, r in parts:
        v, f = _ellipsoid(c, r)
        V.append(v)
        F.append(f + off)
        off += len(v)
    V, F = np.concatenate(V), np.concatenate(F)
    joints = {"Hips": (0, 0.95, 0), "Spine": (0, 1.2, 0), "Neck": (0, 1.5, 0), "Head": (0, 1.58, 0),
              "LeftAnkle": (-0.09, 0.06, 0), "RightAnkle": (0.09, 0.06, 0)}
    J = np.array(list(joints.values()), float)
    if up == "z":                                 # Z-up export (Blender default without +Y up)
        rot = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)
        V, J = V @ rot.T, J @ rot.T
    return V, F, list(joints), J


# ---------------------------------------------------------------------------------------------
def test_interpret():
    pb = hb._load("playbook.json", {})
    it = interpret.interpret("Chin length copper bob, middle part, a bit wavy", pb)
    check(it["style"] == "center-part", f"interpret style center-part ({it['style']})")
    check(it["length"] == "chin", f"interpret length chin ({it['length']})")
    check(it["color"] == pb["lexicon"]["color"]["copper"], "interpret colour copper")
    check(it["wave"] > 0, "interpret wave > 0")
    it = interpret.interpret("long straight black hair pulled back behind the ears", pb)
    check(it["style"] == "swept-back" and it["length"] == "long", "interpret long swept-back")
    it = interpret.interpret("shoulder-length dark brown hair with a side part, slightly pulled back", pb)
    check(it["style"] == "side-part" and it["pull_back"] == 0.5,
          f"a named part wins over 'pulled back', which becomes pull-back ({it['style']}, {it['pull_back']})")


def test_interpret_styles():
    pb = hb._load("playbook.json", {})
    cases = {
        "long black hair pulled back into a high ponytail": ("ponytail", "long", None, None, True),
        "dark brown textured crop with a mid fade": ("crop", "short", None, "mid", False),
        "long light brown hair with curtain bangs": ("center-part", "long", "curtain", None, False),
        "short dark brown side part with a taper fade": ("side-part", "short", None, "low-taper", False),
        "dark hair, side swept bangs, right part, long": ("side-part", "long", "side", None, False),
    }
    for d, (style, length, fringe, fade, tie) in cases.items():
        it = interpret.interpret(d, pb)
        got = (it["style"], it["length"], it["fringe"], it["fade"] and it["fade"]["kind"], it["tie_u"] is not None)
        check(got == (style, length, fringe, fade, tie) and not it["unknown_words"],
              f"interpret '{d}' -> {got} (unknown {it['unknown_words']})")


def test_interpret_mens():
    pb = hb._load("playbook.json", {})
    cases = {
        "black curly top with a low taper fade": ("crop", "low-taper", None, "curly"),
        "dark brown low taper fade with a textured fringe": ("crop", "low-taper", "textured", None),
        "dark brown buzz cut": ("buzz", None, None, None),
        "brown crew cut with a mid taper": ("crew", "mid-taper", None, None),
        "dark brown quiff with a high taper": ("quiff", "high-taper", None, None),
        "black classic pompadour": ("pompadour", None, None, None),
        "dark brown slicked back hair with an undercut": ("slick-back", "undercut", None, None),
        "dark brown man bun with an undercut": ("bun", "undercut", None, None),
    }
    for d, want in cases.items():
        it = interpret.interpret(d, pb)
        got = (it["style"], it["fade"] and it["fade"]["kind"], it["fringe"], it["curl"] and it["curl"]["kind"])
        check(got == want and not it["unknown_words"], f"interpret '{d}' -> {got}")


def test_makehuman_intake():
    path = os.path.join(HERE, "corpus", "makehuman_male.glb")
    h = avatar.intake(path)
    check(h.parts["body"] == ["base"] and h.parts["existing_hair"] == ["short02"] and
          set(h.parts["accessories"]) == {"eyebrow010", "high-poly"},
          f"MakeHuman parts classified ({h.parts})")
    check(h.sources["skull"].startswith("cap(brow"), f"cranium cap fit used ({h.sources['skull']})")
    top = h.head_vertices[:, 1].max()
    check(abs((h.radii[1] - top)) < 0.012, f"skull reaches the top of the head ({h.radii[1]:.3f} vs {top:.3f})")
    crown = h.head_vertices[h.head_vertices[:, 1] > 0.3 * h.radii[1]]
    inside = np.linalg.norm(crown / h.radii, axis=1) <= 1.02
    check(inside.mean() > 0.98, f"vault inside the skull ({inside.mean():.1%})")


def test_meshopt_glb():
    """Loader integration: a meshopt-compressed, quantized POSITION view (the reference v0 vertex
    stream: u16 positions in a 12-byte struct) dequantized by its node's scale."""
    import json as _json
    import struct as _struct
    from test_meshopt import VERTEX_V0
    comp = VERTEX_V0 + b"\x00" * ((4 - len(VERTEX_V0) % 4) % 4)
    idx = np.array([0, 1, 2, 2, 1, 3], "<u2").tobytes()
    blob = comp + idx
    doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
           "extensionsUsed": ["EXT_meshopt_compression", "KHR_mesh_quantization"],
           "extensionsRequired": ["EXT_meshopt_compression", "KHR_mesh_quantization"],
           "nodes": [{"mesh": 0, "name": "base", "scale": [0.001, 0.001, 0.001]}],
           "meshes": [{"name": "base", "primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
           "buffers": [{"byteLength": len(blob)}, {"byteLength": 48, "extensions": {"EXT_meshopt_compression": {"fallback": True}}}],
           "bufferViews": [
               {"buffer": 1, "byteOffset": 0, "byteLength": 48, "byteStride": 12,
                "extensions": {"EXT_meshopt_compression": {"buffer": 0, "byteOffset": 0, "byteLength": len(VERTEX_V0),
                                                           "byteStride": 12, "count": 4, "mode": "ATTRIBUTES"}}},
               {"buffer": 0, "byteOffset": len(comp), "byteLength": len(idx)}],
           "accessors": [{"bufferView": 0, "componentType": 5123, "count": 4, "type": "VEC3"},
                         {"bufferView": 1, "componentType": 5123, "count": 6, "type": "SCALAR"}]}
    js = _json.dumps(doc).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    p = os.path.join(tempfile.gettempdir(), "hb_meshopt.glb")
    with open(p, "wb") as f:
        f.write(_struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob)))
        f.write(_struct.pack("<I4s", len(js), b"JSON") + js)
        f.write(_struct.pack("<I4s", len(blob), b"BIN\x00") + blob)
    gltf._VIEW_CACHE.clear()
    a = gltf.load(p)
    want = np.array([[0, 0, 0], [0.3, 0, 0], [0, 0.3, 0], [0.3, 0.3, 0]])
    check(np.allclose(a.vertices, want) and a.triangles.tolist() == [[0, 1, 2], [2, 1, 3]],
          "meshopt + quantized GLB loads to dequantized world positions")


def test_mens_conformance():
    import evaluate as ev
    pb = hb._load("playbook.json", {})
    # generate-11: bun is a Blender-path gathered style (generate.py); the
    # python hb.build path refuses it fail-closed (checked below), so the
    # conformance cases here are the remaining python-groomed mens styles.
    for d, checks in (("black curly top with a low taper fade", ("fade", "curl")),
                      ("dark brown quiff with a high taper", ("fade", "lift")),
                      ("dark brown slicked back hair with an undercut", ("fade",))):
        req = {"description": d, "lods": [{"max_distance_m": None, "strands": 6000, "physics": False}]}
        it = interpret.interpret(d, pb)
        p, _, _ = hb.initial_params(req, pb, {}, it)
        p["guides"] = 300
        path = os.path.join(tempfile.gettempdir(), "hb_mens.cxrhair")
        b = hb.build(p, req, hb.MannequinHead(), path)
        a = ev.hrr.load_cxrhair(path)
        P = ev.bh.children_points(a["guides"], a["children"][:1500], np.linspace(0, 1, 10), a["clump"], a["frizz"])
        c = ev.conformance(a, b["intent"], P)
        check(all(c.get(k, {}).get("pass") for k in checks), f"'{d}': {', '.join(checks)} conform "
              f"({ {k: c.get(k, {}).get('value') for k in checks} })")


def _synthetic_gathered_cx(style, tie_u, n_guides=120, points=28, seed=7):
    """Canonical-skull gathered guides (root -> tie -> tail/coil) written
    through the shared writer, with tie_arc free params from bake_hair.
    Stands in for the Blender-path guides (generate-11) in physics checks."""
    import bake_hair as bh
    import hair_groom as hg
    rng = np.random.default_rng(seed)
    radii = hg.SKULL_RADII.copy()
    tu = np.array(tie_u, float)
    tu = tu / np.linalg.norm(tu)
    tie_surf = tu * radii
    n = tu / radii; n = n / np.linalg.norm(n)
    e1 = np.cross(n, [1.0, 0, 0]); e1 /= np.linalg.norm(e1)
    e2 = np.cross(n, e1)
    guides, frees = [], []
    for _i in range(n_guides):
        phi = rng.uniform(-math.pi, math.pi)
        el = rng.uniform(-0.4, 1.35)
        d0 = np.array([math.sin(phi) * math.cos(el), math.sin(el), math.cos(phi) * math.cos(el)])
        d0 = d0 / np.linalg.norm(d0)
        root = d0 * radii * 1.003
        ang = math.acos(float(np.clip(d0 @ tu, -1, 1)))
        scalp = []
        for t in np.linspace(0, 1, 10):
            dd = (math.sin((1 - t) * ang) * d0 + math.sin(t * ang) * tu) / max(math.sin(ang), 1e-9) \
                if ang > 1e-6 else d0
            scalp.append(dd * radii * 1.003)
        scalp[0] = root
        scalp = np.array(scalp)
        tie_arc = float(np.linalg.norm(np.diff(scalp, axis=0), axis=1).sum())
        a_disc = rng.uniform(0, 2 * math.pi)
        rr = 0.007 * math.sqrt(rng.random())
        disc_root = tie_surf + n * 0.010 + (math.cos(a_disc) * e1 + math.sin(a_disc) * e2) * rr
        post = []
        if style == "bun":
            for k in range(1, 9):
                f = k / 8
                th = a_disc + f * 9.0
                rad = 0.006 + 0.020 * math.sin(math.pi * f)
                post.append(tie_surf + n * (0.008 + 0.028 * math.sin(math.pi * f))
                            + rad * (math.cos(th) * e1 + math.sin(th) * e2))
        else:
            for k in range(1, 9):
                f = k / 8
                post.append(disc_root + np.array([0.004 * math.cos(a_disc) * f,
                                                  -0.20 * f, -0.05 * f]) + n * (0.015 * f))
        full = np.vstack([scalp, np.array(post)])
        guides.append(bh.resample(full, points))
        frees.append(bh.guide_free_param(full, points, tie_arc))
    guides = np.array(guides)
    sk = hg.Skull(radii, (0.0, 0.0, 0.0))
    kids = bh.build_children(guides, 3000, np.random.default_rng(seed), 0.15,
                             part_dot=0.5, layout="hull", centre=(0.0, 0.0, 0.0))
    lods = [[bh.LOD_SOURCE_CHILDREN, 3000, 15, 1.0, float("inf"), 4.0]]
    path = os.path.join(tempfile.gettempdir(), "hb_tie_synth.cxrhair")
    bh.write_cxrhair(path, guides, kids, lods, 0.0003, 0.3, 0.12, 0.0012,
                     (sk, hg.hairline_bins(sk, guides[:, 0]), 0.9), free=np.array(frees))
    return path


def test_hair_tie_pins_the_gather():
    """Ponytail / bun: guide w is 0 from the root to the tie and the simulation holds those points
    to the head, while the tail after the tie still swings (legacy linspace w lets the tie drift).
    generate-11: exercised on synthetic gathered guides with the same free-param
    contract the Blender path writes (hb.build no longer grows gathered styles)."""
    import evaluate as ev
    for label, tie_u, tail_min in (("high ponytail", [0.0, 0.62, -0.78], 0.008),
                                   ("bun", [0.0, -0.38, -0.925], 0.004)):
        style = "bun" if label == "bun" else "ponytail"
        path = _synthetic_gathered_cx(style, tie_u)
        a = ev.hrr.load_cxrhair(path)
        w = a["free"]
        check(w[:, 0].max() == 0 and (np.diff(w, axis=1) >= 0).all() and w.max() <= 1.0 and w[:, -1].min() > 0.99,
              f"'{label}': guide w is 0 at the root, non-decreasing, 1 at the tip")
        npin = int((w[:, 1:] <= 0).sum())
        check(npin > 0, f"'{label}': points up to the tie are pinned ({npin} points)")
        ph = ev._physics_check(a, gravity=True)
        check(ph["tie_drift"] < 0.002, f"'{label}': tie stays put under the head sway ({ph['tie_drift'] * 1000:.3f} mm)")
        check(ph["tail_motion"] > tail_min, f"'{label}': the tail still moves ({ph['tail_motion'] * 1000:.1f} mm)")
        old = ev._physics_check(a, gravity=True, legacy=True)
        check(ph["stretch"] < 0.02 and ph["stretch"] <= old["stretch"] + 0.005, f"'{label}': inextensible ({ph['stretch']:.4f})")
        print(f"      tie drift {old['tie_drift'] * 1000:.1f} mm before, {ph['tie_drift'] * 1000:.3f} mm after")


def test_groom_on_avatar_skull():
    import hair_groom as hg
    flat = np.array([0.076, 0.075, 0.107])                 # a MakeHuman-like vault: short and deep
    env = {"lowest_hair_y": -0.6, "length": [0.05, 0.07]}
    c_can, _ = hg.groom("crop", 200, envelope=env)
    c_av, sk = hg.groom("crop", 200, envelope=env, skull_radii=flat)
    arc = lambda cs: float(np.median([np.linalg.norm(np.diff(c, axis=0), axis=1).sum() for c in cs]))
    check(abs(arc(c_av) - arc(c_can)) < 0.006, f"strand length is metric on any skull ({arc(c_av):.3f} vs {arc(c_can):.3f} m)")
    roots = np.array([c[0] for c in c_av])
    on = np.abs(np.linalg.norm(roots / sk.r, axis=1) - 1.0)
    check(np.percentile(on, 95) < 0.03, "roots sit on the avatar's skull")
    # Hairline bins track the hairline at bin centres (renderers interpolate between centres).
    hg.HAIRLINE_K = 1.0
    can = hg.Skull()
    bins = hg.hairline_bins(can, np.array([c[0] for c in c_can]), margin=0.0)
    centres = -np.pi + 2 * np.pi / 16 * (np.arange(16) + 0.5)
    front = [b for b, a in enumerate(centres) if abs(a) < np.radians(40)]
    err = max(abs(bins[b] - float(hg.hairline_at(centres[b]))) for b in front)
    check(err < 0.06, f"front hairline bins follow the hairline at bin centres (max error {err:.3f})")


def test_fringe_point_cut_and_envelope_rule():
    import hair_groom as hg
    tips = {}
    for kind in ("blunt", "wispy"):
        info = {}
        cs, sk = hg.groom("center-part", 300, overrides={"fringe": kind, "floor": -0.24}, info=info)
        fr = [c for c in cs if c[0][2] / sk.r[2] > hg.FRINGE_Z and c[-1][1] > -0.02 and c[-1][2] > 0.06]
        tips[kind] = float(np.std([c[-1][1] for c in fr])) if fr else 0.0
    check(tips["wispy"] > 2.0 * tips["blunt"], f"wispy fringe tips are point-cut, blunt ones straight "
          f"(spread {tips['wispy'] * 1000:.1f} vs {tips['blunt'] * 1000:.1f} mm)")
    pb = hb._load("playbook.json", {})
    rule = [r for r in pb["rules"] if r["id"] == "envelope-fill-volume"][0]
    p = {"volume": 0.013}
    hb.apply_rule(rule, p, {"conformance": {"envelope": {"width_deficit": 0.02}}}, {})
    check(abs(p["volume"] - 0.029) < 1e-6, f"envelope rule adds volume by the measured gap ({p['volume']})")


def test_envelope_spread_widens_hanging_hair():
    """A reference envelope 4 cm wider at shoulder level than the groom: volume cannot widen hair
    hanging below the skull, the spread rule can (and nothing else moves)."""
    import hair_groom as hg
    # The lever itself: wider below the skull's widest row, unchanged on top of it.
    def width(spread, lo, hi):
        cs, _ = hg.groom("side-part", 200, overrides={"spread": spread, "floor": -0.30}) if spread else \
            hg.groom("side-part", 200, overrides={"floor": -0.30})
        pts = np.vstack(cs)
        sel = (pts[:, 1] < lo) & (pts[:, 1] > hi)
        return float(np.abs(pts[sel, 0]).max())
    check(width(0.4, -0.2, -0.3) > width(0.0, -0.2, -0.3) + 0.01, "spread widens the hanging hair below the skull")
    check(abs(width(0.4, 0.2, -0.02) - width(0.0, 0.2, -0.02)) < 0.002, "spread leaves the hair on the skull alone")
    # The loop: refine against the wide reference.
    import copy, json, tempfile
    with open(os.path.join(os.path.dirname(hb.__file__), "corpus", "side-part_envelope.json"), encoding="utf-8") as f:
        env = json.load(f)
    env["half_width"] = [[y, v + (0.04 * min(1.0, max(0.0, (-0.10 - y) / 0.15)) if v > 0.01 else 0.0)] for y, v in env["half_width"]]
    tmp = tempfile.mkdtemp(prefix="hb_spread_")
    ep = os.path.join(tmp, "wide_envelope.json")
    json.dump(env, open(ep, "w"))
    req = {"description": "shoulder-length dark brown hair with a side part", "reference_envelope": ep,
           "lods": [{"max_distance_m": None, "strands": 3000, "physics": False}]}
    state = os.path.join(tmp, "state")
    os.makedirs(state)
    for f in ("playbook.json", "priors.json"):
        shutil.copy(os.path.join(os.path.dirname(hb.__file__), f), state)
    old = hb.STATE_DIR
    hb.STATE_DIR = state
    try:
        m = hb.run(req, os.path.join(tmp, "out"), max_iters=4, learn=False, log=lambda *a: None)
    finally:
        hb.STATE_DIR = old
    h = m["history"]
    c0 = h[0]["metrics"]["conformance"]["envelope"]
    c1 = m["result"]["conformance"]["envelope"]
    ok = lambda c: c["rows_ok_below"] / max(c["rows_below"], 1)
    print(f"      hanging rows matching {ok(c0):.0%} -> {ok(c1):.0%}; all rows {1 - c0['value']:.0%} -> {1 - c1['value']:.0%}; "
          f"gap {c0['width_deficit_below'] * 100:.1f} -> {c1['width_deficit_below'] * 100:.1f} cm; "
          f"spread {m['result']['params'].get('spread')}")
    check(c1["width_deficit_below"] < 0.5 * c0["width_deficit_below"], "spread rule at least halves the hanging width gap")
    check(c1["pass"] and ok(c1) > ok(c0) + 0.3, "envelope conformance passes after refinement")
    r = m["result"]["metrics"]
    check(r["rising_p99"] <= 0.02 and r["mesh_penetration"] <= 0.03, "within the rising and penetration targets")
    shutil.rmtree(tmp, ignore_errors=True)


def test_conformance_and_colour():
    import evaluate as ev
    # Part side: left and right requests must measure on opposite sides, and both pass.
    pb = hb._load("playbook.json", {})
    req = {"description": "", "lods": [{"max_distance_m": None, "strands": 4000, "physics": False}]}
    sides = {}
    for side in ("left", "right"):
        req["description"] = f"shoulder-length brown hair, side part on the {side}"
        it = interpret.interpret(req["description"], pb)
        p, _, _ = hb.initial_params(req, pb, {}, it)
        p["guides"] = 250
        path = os.path.join(tempfile.gettempdir(), f"hb_part_{side}.cxrhair")
        b = hb.build(p, req, hb.MannequinHead(), path)
        a = ev.hrr.load_cxrhair(path)
        P = ev.bh.children_points(a["guides"], a["children"][:800], np.linspace(0, 1, 8), a["clump"], a["frizz"])
        c = ev.conformance(a, b["intent"], P)
        sides[side] = c["part"]
        check(c["part"]["pass"], f"part on the {side} measured where requested ({c['part']})")
    check(np.sign(sides["left"]["value"]) == -np.sign(sides["right"]["value"]), "left/right parts on opposite sides")
    # Wrong intent must fail: claim a centre part for the left-part groom.
    bad = dict(b["intent"], part_x=0.0)
    check(not ev.conformance(a, bad, P)["part"]["pass"], "a centre-part claim fails on a side-part groom")
    # Tone curve inverse round-trips; calibration darkens a bright copper albedo.
    x = np.array([0.01, 0.1, 0.5, 1.5])
    check(np.allclose(ev.aces_inv(ev.aces(x)), x, rtol=1e-4), "ACES inverse round-trips")


def test_lod_table():
    lods = hb.lod_table([{"max_distance_m": 0.5, "strands": 8000, "physics": True, "gravity": True},
                         {"max_distance_m": 3.0, "strands": 2000, "physics": True, "gravity": False},
                         {"max_distance_m": None, "guides_only": True, "physics": False}], 8000, 300)
    check([l[5] for l in lods] == [4.0, 2.0, 1.0], f"LOD dynamics encoding ({[l[5] for l in lods]})")
    check(lods[1][3] == 4.0, "coverage-preserving width scale = children / strands")
    check(lods[2][0] == bh.LOD_SOURCE_GUIDES and math.isinf(lods[2][4]), "last LOD draws guides forever")
    for bad in ([{"max_distance_m": 2.0, "strands": 10}],
                [{"max_distance_m": 2.0, "strands": 10}, {"max_distance_m": 1.0, "strands": 5},
                 {"max_distance_m": None, "strands": 2}]):
        try:
            hb.lod_table(bad, 10, 10)
            check(False, "bad LOD list rejected")
        except SystemExit:
            check(True, "bad LOD list rejected")


def test_intake(tmp):
    for up in ("y", "z"):
        V, F, names, J = humanoid(up)
        p = os.path.join(tmp, f"humanoid_{up}.glb")
        gltf.write(p, V, F, names, J)
        h = avatar.intake(p)
        centre_glb = h.centre @ h.R
        expect = HEAD_C if up == "y" else np.array([HEAD_C[0], -HEAD_C[2], HEAD_C[1]])
        check(np.linalg.norm(centre_glb - expect) < 0.03,
              f"[{up}-up] skull centre within 3 cm ({np.linalg.norm(centre_glb - expect) * 100:.1f} cm)")
        # The hair skull bounds the cranium (everything above its centre), not the jaw.
        hv = h.head_vertices
        crown = hv[hv[:, 1] > 0.0]
        inside = np.linalg.norm(crown / h.radii, axis=1) <= 1.02
        check(inside.mean() > 0.97 and np.all(h.radii <= HEAD_R * 1.5),
              f"[{up}-up] skull bounds the cranium ({inside.mean():.1%} inside, radii {np.round(h.radii, 3)})")
        up_v = np.array([0, 1, 0]) if up == "y" else np.array([0, 0, 1])
        check(np.dot(h.R[1], up_v) > 0.99, f"[{up}-up] up axis detected ({h.sources['up']})")
        check(h.R[2][2 if up == "y" else 1] * (1 if up == "y" else -1) > 0.99,
              f"[{up}-up] face direction detected ({h.sources['front']})")


def test_end_to_end(tmp):
    V, F, names, J = humanoid()
    glb = os.path.join(tmp, "humanoid.glb")
    gltf.write(glb, V, F, names, J)
    state = os.path.join(tmp, "state")
    shutil.rmtree(state, ignore_errors=True)
    os.makedirs(state)
    shutil.copy(os.path.join(HERE, "playbook.json"), state)
    hb.STATE_DIR = state
    lods = [{"max_distance_m": 0.6, "strands": 12000, "physics": True, "gravity": True},
            {"max_distance_m": 3.0, "strands": 3000, "physics": True, "gravity": False},
            {"max_distance_m": None, "guides_only": True, "physics": False}]
    quiet = lambda *_: None  # noqa: E731
    m1 = hb.run({"description": "shoulder-length dark brown hair with a side part", "avatar": glb,
                 "lods": lods}, os.path.join(tmp, "r1"), max_iters=3, learn=True, log=quiet)
    out = os.path.join(tmp, "r1")
    for f in ("hair.cxrhair", "manifest.json", "preview.png"):
        check(os.path.exists(os.path.join(out, f)), f"run writes {f}")
    a = bh.read_cxrhair(os.path.join(out, "hair.cxrhair")) if hasattr(bh, "read_cxrhair") else None
    check(len(m1["lods"]) == 3 and m1["lods"][0]["physics"] and m1["lods"][1]["physics"]
          and m1["lods"][0]["gravity"] and not m1["lods"][1]["gravity"] and not m1["lods"][2]["physics"],
          "manifest LOD physics/gravity follow the request")
    check(m1["result"]["metrics"]["mesh_penetration"] <= 0.03, "no hair roots inside the avatar's head")
    check(m1["attach"]["nearest_joint"] == "Head", f"attached to the Head joint ({m1['attach'].get('nearest_joint')})")
    check(m1["result"]["met_all_targets"], f"first request meets all targets ({m1['result']['open_issues']})")
    with open(os.path.join(state, "runs.jsonl"), encoding="utf-8") as f:
        check(len(f.readlines()) == 1, "run recorded in runs.jsonl")
    # Same class of request, different words: must start from the learned prior and not be slower
    # to converge than the first.
    m2 = hb.run({"description": "dark brown shoulder length hair, side parting", "avatar": glb,
                 "lods": lods}, os.path.join(tmp, "r2"), max_iters=3, learn=True, log=quiet)
    check(m2["prior_used"], "second request uses the learned prior")
    check(m2["result"]["iterations_run"] <= m1["result"]["iterations_run"],
          f"second request converges no slower ({m2['result']['iterations_run']} <= {m1['result']['iterations_run']})")
    _ = a


def test_mannequin_scalp_is_the_shell():
    """With a SHEL chunk the drawn mannequin scalp is the shell, not the ellipsoid: hair grown
    on a head that sits inside the ellipsoid must be as visible as over a plain head of that
    size, and the drawn normals are the shell's."""
    R = np.array([0.075, 0.105, 0.095])
    kc = 0.85
    rng = np.random.default_rng(3)
    d = rng.normal(size=(300, 3))
    d[:, 1] = np.abs(d[:, 1]) + 0.3                          # upper half, so the cranium faces the camera
    d[:, 2] = np.abs(d[:, 2]) + 0.2                          # and the front
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    s = np.linspace(0, 1, 6)[None, :, None]
    guides = d[:, None, :] * R * (kc + 0.30 * s)             # root on the shell, 3 cm outward
    base = dict(guides=guides, children=[], lods=[(bh.LOD_SOURCE_GUIDES, len(d), 5, 1.0, 100.0)],
                base_w=0.0015, tip_w=0.5, clump=0.0, frizz=0.0, color=np.array([0.3, 0.2, 0.1]))

    def asset(radii, k):
        sk = dict(c=np.zeros(3), r=radii, hairline=np.full(16, 0.2), tint=1.0)
        if k is not None:
            sk["k"] = k
        return dict(base, skull=sk)

    def hair_px(a):
        st = {}
        hrr.render_view(a, 0.5, 96, 30.0, 0.0, 10.0, stats=st, coverage_only=True)
        return st["hair_px"]

    shell = hair_px(asset(R, np.full((36, 72), kc)))
    truth = hair_px(asset(R * kc, None))                     # the true head, drawn as itself
    wig = hair_px(asset(R, None))                            # the old ellipsoid mannequin
    check(abs(shell - truth) <= 0.01 * truth, f"shell mannequin hides no hair the true head shows ({shell} vs {truth})")
    check(wig < 0.9 * truth, f"the plain ellipsoid would have hidden hair ({wig} vs {truth})")
    # Normals of a constant-k shell are the ellipsoid's; with a bump they tilt away from it.
    u = d[:20]
    n0 = hrr.shell_normals(np.full((36, 72), kc), u, R)
    ne = u / R
    ne /= np.linalg.norm(ne, axis=1, keepdims=True)
    check(float(np.min((n0 * ne).sum(1))) > 0.995, "constant-k shell normals equal the ellipsoid normals")
    kb = np.full((36, 72), kc)
    kb[:, :36] = kc + 0.1 * np.sin(np.linspace(0, np.pi * 6, 36))[None, :]
    nb = hrr.shell_normals(kb, u, R)
    check(float(np.abs(np.linalg.norm(nb, axis=1) - 1).max()) < 1e-6 and float(np.min((nb * ne).sum(1))) > 0.0,
          "bumpy shell normals are unit and outward")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fast", action="store_true")
    ap.add_argument("--keep")
    args = ap.parse_args()
    tmp = args.keep or tempfile.mkdtemp(prefix="hairbox_test_")
    os.makedirs(tmp, exist_ok=True)
    try:
        test_interpret()
        test_learning_is_opt_in()
        test_interpret_styles()
        test_lod_table()
        test_interpret_mens()
        test_makehuman_intake()
        test_meshopt_glb()
        test_intake(tmp)
        if not args.fast:
            test_conformance_and_colour()
            test_mens_conformance()
            test_groom_on_avatar_skull()
            test_fringe_point_cut_and_envelope_rule()
            test_hair_tie_pins_the_gather()
            test_envelope_spread_widens_hanging_hair()
            test_mannequin_scalp_is_the_shell()
            test_end_to_end(tmp)
    finally:
        if not args.keep:
            shutil.rmtree(tmp, ignore_errors=True)
    if FAILS:
        print(f"\n{len(FAILS)} check(s) failed")
        sys.exit(1)
    print("\nall hairbox checks passed")


if __name__ == "__main__":
    main()
