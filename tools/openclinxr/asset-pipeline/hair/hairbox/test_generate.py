#!/usr/bin/env python3
"""Focused tests for generate.py: recipe selection, seed propagation, rejection, shared writer.

    mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/test_generate.py
"""
import hashlib
import inspect
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "strand-hair"))

import generate as gen  # noqa: E402
import hairbox as hb  # noqa: E402

FAILS = []


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


BOB = {"version": 1, "avatar": "apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb",
       "description": "shoulder-length straight light brown hair with a side part",
       "seed": 7, "color": "#927a5e"}
CROP = dict(BOB, description="short tapered crop with close sides and a short nape")


def test_recipe_selection():
    bob = gen.resolve_recipe(dict(BOB))
    v7 = json.load(open(os.path.join(HERE, "requests", "nurse-v7.json")))
    check(bob["kind"] == "bob" and bob["lods"] == v7["lods"] and bob["overrides"] == v7["overrides"],
          "bob recipe carries the tracked nurse-v7 LODs and overrides")
    check(bob["clump"] == 0.10 and bob["finishing"] == {"smooth": 25, "clearance_m": 0.0025, "frizz": 0.0012}
          and bob["iterations"] == 1 and bob["learning"] is False,
          "bob recipe: clump 0.10, one iteration, learning off, brief finishing")
    crop = gen.resolve_recipe(dict(CROP))
    check(crop["kind"] == "crop" and crop["cut_params"]["top"] == 0.024 and crop["cut_params"]["side"] == 0.008,
          "crop recipe carries short_cut CUTS['crop'] parameters")
    check(crop["finishing"] == {"smooth": 0, "clearance_m": 0.0004, "frizz": 0.0012}
          and crop["children"] == 40000 and crop["lods"][0]["strands"] == 40000
          and crop["skull_radius_scale"] == 0.92 and crop["hairline_bins"] == [-2.0] * 16,
          "crop recipe: brief finishing, static LODs, legacy radius correction and hairline")
    check(gen.resolve_recipe(dict(BOB)) == bob and gen.resolve_recipe(dict(CROP)) == crop,
          "recipe resolution is deterministic")


def test_seed_propagation():
    for desc, want in ((BOB, 7), (CROP, 8)):
        req = dict(desc, seed=want)
        check(gen.resolve_recipe(req)["seed"] == want, f"seed {want} reaches the {desc['description'][:12]} recipe")
    pb = hb._load("playbook.json", {})
    p, interp, _key, _prior = gen.bob_params(gen.resolve_recipe(dict(BOB, seed=11)), pb, {})
    check(p["seed"] == 11 and p["color"] == "#927a5e" and p["clump"] == 0.10
          and p["guides"] == 300 and p["points"] == 20,
          "bob params: caller seed and colour, v7 guides/points, clump 0.10")


def test_unsupported_rejected():
    for bad in ("long curly hair", "a ponytail", "shoulder-length hair", ""):
        try:
            gen.resolve_recipe(dict(BOB, description=bad))
            check(False, f"unrecognized description rejected: {bad!r}")
        except ValueError:
            check(True, f"unrecognized description rejected: {bad!r}")
    for bad_req, label in ((dict(BOB, version=2), "version 2"), (dict(BOB, seed="7"), "string seed"),
                           (dict(BOB, color="brown"), "named colour"), ({"description": BOB["description"]}, "no avatar")):
        try:
            gen.resolve_recipe(bad_req)
            check(False, f"malformed request rejected: {label}")
        except ValueError:
            check(True, f"malformed request rejected: {label}")


def test_shared_writer():
    src = inspect.getsource(gen)
    check("write_cxrhair" in src and "ship.finish" in src,
          "both paths go through bake_hair.write_cxrhair + ship_strand_hair.finish")
    check("struct.pack" not in src,
          "no second binary packer in generate.py (the only .cxrhair bytes read are its own raw build, for finishing)")


def test_deterministic_bob_build():
    """One small build twice with the resolved params (seed set by generate) is byte-identical."""
    pb = hb._load("playbook.json", {})
    p, _interp, _key, _prior = gen.bob_params(gen.resolve_recipe(dict(BOB, seed=7)), pb, {})
    p["guides"] = 60
    req = {"description": BOB["description"],
           "lods": [{"max_distance_m": 0.6, "strands": 2000, "physics": True, "gravity": True},
                    {"max_distance_m": None, "strands": 500, "physics": False}]}
    digests = []
    for _ in range(2):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "hair.cxrhair")
            hb.build(dict(p), req, hb.MannequinHead(), path)
            digests.append(hashlib.sha256(open(path, "rb").read()).hexdigest())
    check(digests[0] == digests[1], "seeded bob build is byte-identical across replays")


def main():
    test_recipe_selection()
    test_seed_propagation()
    test_unsupported_rejected()
    test_shared_writer()
    test_deterministic_bob_build()
    if FAILS:
        print(f"\n{len(FAILS)} check(s) failed")
        sys.exit(1)
    print("\nall generate checks passed")


if __name__ == "__main__":
    main()
