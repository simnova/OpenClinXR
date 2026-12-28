#!/usr/bin/env python3
"""Focused tests for generate.py: straight axis composition, rejection, seed/colour
propagation, independence from learned state, shared writer and JSON encoding.

    mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/test_generate.py
"""
import copy
import hashlib
import inspect
import json
import math
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "strand-hair"))

import bake_hair as bh  # noqa: E402
import generate as gen  # noqa: E402
import hair_groom as hg  # noqa: E402
import hairbox as hb  # noqa: E402
import numpy as np  # noqa: E402
import short_cut as sc  # noqa: E402

FAILS = []


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


def req(description, seed=7, color="#927a5e", avatar="apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb"):
    r = {"version": 1, "avatar": avatar, "description": description, "seed": seed}
    if color is not None:
        r["color"] = color
    return r


SS = req("shoulder-length straight light brown hair with a side part")
SC = req("shoulder-length straight light brown hair with a center part")
LS = req("long straight light brown hair with a side part")
LC = req("long straight light brown hair with a center part")
CROP = req("short tapered crop with close sides and a short nape")
SIDE_SWEPT = req("short side-swept hair with tapered sides")
COILS = req("short tightly coiled hair with tapered sides")
MATRIX = {"SS": SS, "SC": SC, "LS": LS, "LC": LC}

# Effective shipped-bob parameters from the A1 build manifest (build.params).
A1_SS_PARAMS = {
    "clump": 0.1, "color": "#927a5e", "curl": None, "fade": None, "floor": -0.24,
    "fringe": None, "frizz": 0.0012, "front_shift": 0.0, "guides": 300,
    "hairline_density": 1.0, "hairline_mul": 0.7, "hem": 0.04, "length": "shoulder",
    "length_mul": 1.0, "part_half": 0.0008, "part_x": 0.32, "points": 20,
    "pull_back": 0.25, "seed": 7, "short_style": False, "skull_inflate": 0.0,
    "spread": 0.0, "strand_len": None, "style": "side-part", "tie_u": None,
    "volume": 0.008, "wave": 0.0, "width_mul": 1.0,
}


def test_matrix_recipes():
    want = {
        "SS": ("shoulder", "side", "side-part", -0.24, 0.04, 0.32, 0.25),
        "SC": ("shoulder", "center", "center-part", -0.24, 0.04, 0.0, 0.30),
        "LS": ("long", "side", "side-part", -0.36, 0.06, 0.32, 0.25),
        "LC": ("long", "center", "center-part", -0.36, 0.06, 0.0, 0.30),
    }
    pb = gen._load_tracked_playbook()
    for label, request in MATRIX.items():
        recipe = gen.resolve_recipe(dict(request))
        length, part, style, floor, hem, _part_x, _pull = want[label]
        want_axes = {
            "texture": "straight", "length": length, "part": part,
            "color": "#927a5e", "color_source": "request_override"}
        want_drape = "back" if length == "long" else None
        if want_drape:
            want_axes["drape"] = "back"
        check(recipe["kind"] == "straight" and recipe["axes"] == want_axes
              and recipe.get("drape") == want_drape,
              f"{label}: canonical axes texture/length/part/colour + drape={want_drape}")
        check(recipe["style"] == style and recipe["floor"] == floor and recipe["hem"] == hem
              and recipe["seed"] == 7 and recipe["color"] == "#927a5e",
              f"{label}: style/floor/hem/seed/colour resolved")
        check([lod["strands"] for lod in recipe["lods"]] == [40000, 10000, 2500]
              and recipe["lods"][-1]["max_distance_m"] is None,
              f"{label}: 40k/10k/2.5k LODs, unbounded distance JSON null")
        check(recipe["overrides"] == {"frizz": 0.0012, "guides": 300, "hairline_mul": 0.7,
                                      "part_half": 0.0008, "points": 20, "volume": 0.008}
              and recipe["clump"] == 0.10
              and recipe["finishing"] == {"smooth": 25, "clearance_m": 0.0025, "frizz": 0.0012}
              and recipe["iterations"] == 1 and recipe["learning"] is False
              and recipe["prior_used"] is False,
              f"{label}: shared A1 defaults, one iteration, no learning/priors")
        p, _interp, _key, had_prior = gen.bob_params(recipe, pb, {})
        check(not had_prior and p["part_x"] == _part_x and p["pull_back"] == _pull,
              f"{label}: existing style defaults for part position/pull-back, no prior")
    # The four recipes are independent compositions, not four copies of one recipe.
    recipes = [gen.resolve_recipe(dict(r)) for r in MATRIX.values()]
    check(len({json.dumps(r, sort_keys=True) for r in recipes}) == 4,
          "four matrix recipes are pairwise distinct")
    # Actor-independent: the avatar name never enters the resolved recipe.
    renamed = gen.resolve_recipe(req(MATRIX["LS"]["description"], avatar="someone-else.glb"))
    check(renamed == recipes[2], "resolved straight recipe does not depend on the avatar")
    check(gen.resolve_recipe(dict(SS)) == recipes[0], "recipe resolution is deterministic")
    original = copy.deepcopy(SS)
    gen.resolve_recipe(SS)
    check(SS == original, "resolve_recipe does not mutate the request")


def test_long_back_envelope():
    below_front = [[-0.035, 0.030], [-0.080, -0.015], [-0.120, -0.060],
                   [-0.160, -0.090], [-0.200, -0.108], [-0.250, -0.120], [-0.360, -0.120]]
    below_back = [[-0.100, -0.140], [-0.180, -0.150], [-0.260, -0.155], [-0.360, -0.150]]
    want_front = {
        "LS": [[0.12, 0.120], [0.03, 0.100], [0.0, 0.055]] + below_front,
        "LC": [[0.12, 0.118], [0.03, 0.098], [0.0, 0.050]] + below_front,
    }
    want_back = [[0.12, -0.130], [0.0, -0.138]] + below_back
    for label in ("LS", "LC"):
        env = gen.resolve_recipe(dict(MATRIX[label]))["envelope"]
        check(env == {"front": want_front[label], "back": want_back},
              f"{label}: drape=back envelope keeps style front Y>=0 / back above -0.10, appends generic rows")
        check("half_width" not in env, f"{label}: envelope does not override the style half-width")
    for label in ("SS", "SC"):
        recipe = gen.resolve_recipe(dict(MATRIX[label]))
        check(recipe.get("drape") is None and recipe.get("envelope") is None,
              f"{label}: shoulder recipe carries no back drape/envelope (preserved)")
    src = inspect.getsource(gen)
    check("capsule" not in src.lower(),
          "no captured capsule coordinates in the production generator")


def test_a1_ss_params_and_crop_preserved():
    pb = gen._load_tracked_playbook()
    p, _interp, _key, had_prior = gen.bob_params(gen.resolve_recipe(dict(SS)), pb, {})
    check(not had_prior and p == A1_SS_PARAMS,
          "SS effective parameters are exactly the A1 shipped-bob parameters")
    crop = gen.resolve_recipe(dict(CROP))
    check(crop["kind"] == "short" and crop["cut"] == "crop" and crop["cut_params"] == sc.CUTS["crop"]
          and crop["cut_params"]["top"] == 0.024 and crop["cut_params"]["side"] == 0.008,
          "crop recipe carries short_cut CUTS['crop'] parameters (A1 support preserved)")
    check(crop["finishing"] == {"smooth": 0, "clearance_m": 0.0004, "frizz": 0.0012}
          and crop["children"] == 40000 and crop["lods"][0]["strands"] == 40000
          and crop["skull_radius_scale"] == 0.92 and crop["hairline_bins"] == [-2.0] * 16,
          "crop recipe: brief finishing, static LODs, legacy radius correction and hairline")
    check(crop.get("drape") is None and crop.get("envelope") is None,
          "crop recipe carries no back drape/envelope (preserved)")
    check(crop["color"] == "#927a5e" and crop["color_source"] == "request_override"
          and crop["seed"] == 7 and crop["description"] == CROP["description"],
          "crop recipe records resolved colour/source, seed and original description")


def test_short_family():
    want = {
        "crop": (CROP, 0.024, 0.008, 0.005, 0.0012),
        "side-swept": (SIDE_SWEPT, 0.038, 0.011, 0.006, 0.0012),
        # A9 coils: legacy curl zeroed and frizz 0.20 mm in the effective recipe;
        # the tracked CUTS entry itself is never mutated.
        "coils": (COILS, 0.016, 0.009, 0.005, 0.0002),
    }
    for cut_key, (request, top, side, nape, frizz) in want.items():
        recipe = gen.resolve_recipe(dict(request))
        want_cut = (dict(sc.CUTS[cut_key], curl=0.0, frizz=0.0002)
                    if cut_key == "coils" else sc.CUTS[cut_key])
        check(recipe["kind"] == "short" and recipe["cut"] == cut_key
              and recipe["cut_params"] == want_cut,
              f"{cut_key}: canonical description resolves to tracked CUTS[{cut_key!r}] parameters")
        check(recipe["cut_params"]["top"] == top and recipe["cut_params"]["side"] == side
              and recipe["cut_params"]["nape"] == nape,
              f"{cut_key}: top/side/nape lengths are the tracked CUTS values")
        check(recipe["finishing"] == {"smooth": 0, "clearance_m": 0.0004, "frizz": frizz}
              and recipe["frizz"] == frizz and recipe["clump"] == sc.CUTS[cut_key]["clump"],
              f"{cut_key}: finishing frizz/clump come from CUTS, smooth 0, clearance 0.0004 m")
        check(recipe["points"] == 10 and recipe["children"] == 40000
              and [lod["strands"] for lod in recipe["lods"]] == [40000, 14000, 4500]
              and recipe["lods"][-1]["max_distance_m"] is None
              and recipe["base_width_m"] == 0.00019 and recipe["tip_width"] == 0.3
              and recipe["skull_radius_scale"] == 0.92 and recipe["hairline_bins"] == [-2.0] * 16
              and recipe.get("drape") is None and recipe.get("envelope") is None,
              f"{cut_key}: static short LODs/widths, legacy radius correction and hairline preserved")
        check(recipe["seed"] == 7 and recipe["color"] == "#927a5e"
              and recipe["color_source"] == "request_override"
              and recipe["description"] == request["description"],
              f"{cut_key}: seed/colour/original description recorded in the recipe")
        if cut_key == "coils":
            curl = recipe.get("curl") or {}
            check(curl.get("radius_m") == 0.0035 and curl.get("period_m") == 0.011
                  and curl.get("min_arc_m") == 0.015 and curl.get("legacy_curl_m") == 0.0
                  and "hair_groom.py:1011" in curl.get("phase_method", "")
                  and curl.get("source") == "playbook.json lexicon.curl.tight",
                  "coils: tracked tight curl (0.0035/0.011), coherent phase method, 15 mm eligibility, legacy curl 0")
            check(sc.CUTS["coils"]["curl"] == 0.0016 and sc.CUTS["coils"]["frizz"] == 0.0016,
                  "coils: tracked short_cut CUTS entry is not mutated by recipe resolution")
        else:
            check(recipe.get("curl") is None, f"{cut_key}: no Hairbox curl spec (unchanged)")
    recipes = {k: gen.resolve_recipe(dict(v[0])) for k, v in want.items()}
    check(len({json.dumps(r, sort_keys=True) for r in recipes.values()}) == 3,
          "the three canonical short recipes are pairwise distinct")
    renamed = gen.resolve_recipe(req(COILS["description"], avatar="someone-else.glb"))
    check(renamed == recipes["coils"], "resolved short recipe does not depend on the avatar")
    check(gen.resolve_recipe(dict(COILS)) == recipes["coils"], "short recipe resolution is deterministic")
    original = copy.deepcopy(COILS)
    gen.resolve_recipe(COILS)
    check(COILS == original, "resolve_recipe does not mutate a short request")

    aliases = [
        ("short crop", "crop"),
        ("short tapered crop", "crop"),
        ("tapered crop", "crop"),
        ("short tapered crop with close sides and a short nape", "crop"),
        ("short side swept cut", "side-swept"),
        ("short side swept hair", "side-swept"),
        ("side swept hair with tapered sides", "side-swept"),
        (" SHORT  SIDE-SWEPT   HAIR WITH TAPERED SIDES ", "side-swept"),
        ("short tight coils", "coils"),
        ("tightly coiled hair", "coils"),
        ("short_tightly-coiled hair with tapered sides", "coils"),
        ("short coiled hair, black", "coils"),
    ]
    for description, cut_key in aliases:
        colour = None if "black" in description else "#927a5e"
        recipe = gen.resolve_recipe(req(description, color=colour))
        check(recipe["kind"] == "short" and recipe["cut"] == cut_key,
              f"short alias resolves to {cut_key}: {description!r}")
    # Colour precedence mirrors the straight axes: override > description hex > named.
    recipe = gen.resolve_recipe(req("short tapered crop, light brown", color="#927a5e"))
    check(recipe["color"] == "#927a5e" and recipe["color_source"] == "request_override",
          "short: request hex overrides a named colour in the description")
    recipe = gen.resolve_recipe(req("short tapered crop, light brown", color=None))
    check(recipe["color"] == "#8a6342" and recipe["color_source"] == "description_colour",
          "short: tracked named colour resolves without an override")
    recipe = gen.resolve_recipe(req("short crop #123abc", color=None))
    check(recipe["color"] == "#123abc" and recipe["color_source"] == "description_hex",
          "short: hex colour in the description resolves without an override")
    recipe = gen.resolve_recipe(req(COILS["description"], seed=11))
    check(recipe["seed"] == 11, "short: caller seed reaches the recipe")

    bad = [
        (req("short crop", color=None), "missing colour"),
        (req("short crop with tight coils"), "contradictory cuts"),
        (req("long short tapered crop, brown"), "mixed long/short"),
        (req("shoulder-length short crop"), "mixed shoulder/short"),
        (req("short tapered crop in a ponytail"), "gathered ponytail"),
        (req("short straight tightly coiled hair"), "straight texture on coils"),
        (req("short tapered curly crop"), "curly texture on crop"),
        (req("short crop with bangs"), "fringe modifier"),
        (req("short crop with a skin fade"), "fade modifier"),
        (req("short tapered crop with close sides and a short nape, thick"), "volume modifier"),
        (req("short crop with a side part"), "part modifier"),
        (req("short crop swept back"), "swept-back modifier"),
        (req("short crop mohawk"), "unknown word"),
        (req("short crop #12345"), "malformed hex colour"),
        (req("short crop black brown"), "contradictory named colours"),
        (req("short crop #123abc #111111"), "contradictory hex colours"),
        (req("short tightly coiled hair with tapered sides, wavy"), "wave texture on coils"),
    ]
    for bad_req, label in bad:
        try:
            gen.resolve_recipe(bad_req)
            check(False, f"invalid short request rejected: {label}")
        except ValueError:
            check(True, f"invalid short request rejected: {label}")
    for bad_req, label in [
        (req(COILS["description"], seed=-1), "short negative seed"),
        (req(COILS["description"], seed="7"), "short string seed"),
        (req(COILS["description"], seed=True), "short boolean seed"),
        ({k: v for k, v in req(COILS["description"]).items() if k != "seed"}, "short missing seed"),
    ]:
        try:
            gen.resolve_recipe(bad_req)
            check(False, f"malformed short request rejected: {label}")
        except ValueError:
            check(True, f"malformed short request rejected: {label}")


def test_aliases_and_reordering():
    cases = [
        ("HAIR with a CENTRE part, STRAIGHT and Long, Light-Brown", None, "long", "center", "#8a6342"),
        ("straight hair, brown, with a middle part, long", None, "long", "center", "#5a3a24"),
        ("long straight light-brown hair, parted in the middle", None, "long", "center", "#8a6342"),
        ("collarbone-length straight black hair, parted on the side", None, "shoulder", "side", "#1b1716"),
        ("chest-length straight hair with a side parting, dark brown", None, "long", "side", "#3b2a1e"),
        ("shoulder length straight hair with a deep part, dark brown", None, "shoulder", "side", "#3b2a1e"),
        ("lob-length straight brown hair with a center-part", None, "shoulder", "center", "#5a3a24"),
        ("shoulder-length straight #123abc hair with a side part", None, "shoulder", "side", "#123abc"),
    ]
    for description, _c, length, part, colour in cases:
        recipe = gen.resolve_recipe(req(description, color=None))
        check(recipe["axes"]["length"] == length and recipe["axes"]["part"] == part
              and recipe["axes"]["color"] == colour,
              f"alias/reordered phrase resolves: {description!r}")
    # Explicit hex override wins over a named colour.
    recipe = gen.resolve_recipe(req("long straight black hair with a side part", color="#927a5e"))
    check(recipe["axes"]["color"] == "#927a5e" and recipe["axes"]["color_source"] == "request_override",
          "request hex colour overrides the interpreted colour")
    # An explicit left/right part is a side part through the existing interpreter control.
    recipe = gen.resolve_recipe(req("long straight brown hair with a right part", color=None))
    pb = gen._load_tracked_playbook()
    p, _i, _k, _h = gen.bob_params(recipe, pb, {})
    check(recipe["axes"]["part"] == "side" and recipe["axes"].get("part_side") == "right" and p["part_x"] == -0.32,
          "right part resolves as side with the interpreter's part_side sign")


def test_seed_and_colour_propagation():
    for seed in (0, 1, 11, 2 ** 31):
        recipe = gen.resolve_recipe(req(LC["description"], seed=seed))
        check(recipe["seed"] == seed, f"seed {seed} reaches the recipe")
    pb = gen._load_tracked_playbook()
    p, _i, _k, _h = gen.bob_params(gen.resolve_recipe(req(SS["description"], seed=11)), pb, {})
    check(p["seed"] == 11 and p["color"] == "#927a5e" and p["clump"] == 0.10
          and p["guides"] == 300 and p["points"] == 20,
          "bob params: caller seed and colour, 300 guides, 20 points, clump 0.10")


def test_unsupported_rejected():
    bad_descriptions = [
        "long brown hair with a side part",                                    # missing texture
        "straight brown hair with a side part",                                # missing length
        "long straight brown hair",                                            # missing part
        "long curly brown hair with a side part",                              # curl
        "long wavy brown hair with a side part",                               # non-straight texture
        "long straight brown hair with a side part and blunt bangs",           # fringe
        "long straight brown hair with a side part and a fringe",              # fringe
        "long straight brown hair in a bun with a side part",                  # gathered + part
        "long straight brown hair tied back with a side part",                 # gathered
        "long straight brown hair with a side part, slightly pulled back",     # swept-back modifier
        "long straight brown hair with a side part and a taper fade",          # fade
        "long straight thick brown hair with a side part",                     # volume modifier
        "long straight brown mohawk hair with a side part",                    # unknown word
        "long shoulder-length straight brown hair with a side part",           # contradictory length
        "long straight brown hair with a side part and a center part",         # contradictory part
        "chin-length straight brown hair with a side part",                    # unsupported length
        "very long straight brown hair with a side part",                      # unsupported length
        "short straight brown hair with a side part",                          # unsupported length
        "long straight black brown hair with a side part",                     # contradictory colour
        "",
    ]
    for desc in bad_descriptions:
        try:
            gen.resolve_recipe(req(desc))
            check(False, f"invalid description rejected: {desc!r}")
        except ValueError:
            check(True, f"invalid description rejected: {desc!r}")
    no_colour = req("long straight hair with a side part", color=None)
    try:
        gen.resolve_recipe(no_colour)
        check(False, "missing colour axis rejected")
    except ValueError:
        check(True, "missing colour axis rejected")
    bad_requests = [
        (req(SS["description"], seed=-1), "negative seed"),
        (req(SS["description"], seed=True), "boolean seed"),
        (req(SS["description"], seed=1.5), "float seed"),
        (req(SS["description"], seed="7"), "string seed"),
        ({k: v for k, v in req(SS["description"]).items() if k != "seed"}, "missing seed"),
        (req(SS["description"], color="brown"), "named colour override"),
        (req(SS["description"], color="#927a5"), "short hex override"),
        (dict(SS, version=2), "version 2"),
        ({"description": SS["description"], "seed": 7}, "no avatar"),
        ("not a dict", "non-object request"),
    ]
    for bad_req, label in bad_requests:
        try:
            gen.resolve_recipe(bad_req)
            check(False, f"malformed request rejected: {label}")
        except ValueError:
            check(True, f"malformed request rejected: {label}")


def test_independence_from_hairbox_state():
    tracked = json.load(open(os.path.join(HERE, "playbook.json")))
    poison_priors = {"side-part|shoulder": {"runs": 9, "params": {
        "guides": 999, "volume": 0.02, "hairline_density": 2.5, "skull_inflate": 0.1,
        "length_mul": 1.5, "front_shift": -0.05, "width_mul": 2.0, "clump": 0.9, "spread": 0.4}},
        "side-part|*": {"runs": 9, "params": {"guides": 999, "volume": 0.02}}}
    with tempfile.TemporaryDirectory() as tmp:
        with open(os.path.join(tmp, "playbook.json"), "w") as f:
            json.dump(dict(tracked, defaults=dict(tracked["defaults"], guides=999, points=99)), f)
        with open(os.path.join(tmp, "priors.json"), "w") as f:
            json.dump(poison_priors, f)
        old_env = os.environ.get("HAIRBOX_STATE")
        os.environ["HAIRBOX_STATE"] = tmp
        try:
            check(gen._load_tracked_playbook() == tracked,
                  "tracked playbook loads directly, ignoring HAIRBOX_STATE")
            recipe = gen.resolve_recipe(dict(SS))
            check(recipe["axes"]["length"] == "shoulder" and gen._load_tracked_playbook()["defaults"]["guides"] == 500,
                  "recipe resolution is unchanged under a poisoned HAIRBOX_STATE")
            p, _interp, _key, had_prior = gen.bob_params(recipe, gen._load_tracked_playbook(), poison_priors)
            check(not had_prior and p == A1_SS_PARAMS,
                  "zero learned-prior use: poison priors cannot change SS parameters")
        finally:
            if old_env is None:
                os.environ.pop("HAIRBOX_STATE", None)
            else:
                os.environ["HAIRBOX_STATE"] = old_env


def test_shared_writer_and_json_encoding():
    src = inspect.getsource(gen)
    check("write_cxrhair" in src and "ship.finish" in src,
          "both paths go through bake_hair.write_cxrhair + ship_strand_hair.finish")
    check("struct.pack" not in src,
          "no second binary packer in generate.py (the only .cxrhair bytes read are its own raw build, for finishing)")
    check("nurse-v7" not in src and "priors.json" not in src and "hb._load" not in src,
          "no production dependency on the actor request or mutable learned state files")
    encoded = gen._jsonable([float("inf"), -float("inf"), 1.5, {"d": float("inf")}])
    check(encoded == [None, None, 1.5, {"d": None}]
          and json.loads(json.dumps(encoded, allow_nan=False)) == encoded,
          "unbounded LOD distance encodes as JSON null under allow_nan=False")
    try:
        gen._jsonable([float("nan")])
        check(False, "NaN is refused by the JSON encoder")
    except ValueError:
        check(True, "NaN is refused by the JSON encoder")
    check("allow_nan=False" in src, "manifests and attachments serialize with allow_nan=False")
    # Binary infinity is retained: the request LOD null becomes float inf for the writer.
    table = hb.lod_table(gen.resolve_recipe(dict(SS))["lods"], 40000, 300)
    check(len(table) == 3 and table[-1][4] == float("inf"),
          "binary LOD table retains infinity for the unbounded tier")


def _small_build_digest(request):
    pb = gen._load_tracked_playbook()
    recipe = gen.resolve_recipe(dict(request))
    p, _interp, _key, _prior = gen.bob_params(recipe, pb, {})
    p["guides"] = 60
    req_hb = {"description": request["description"],
              "lods": [{"max_distance_m": 0.6, "strands": 2000, "physics": True, "gravity": True},
                       {"max_distance_m": None, "strands": 500, "physics": False}]}
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "hair.cxrhair")
        hb.build(dict(p), req_hb, hb.MannequinHead(), path, envelope=recipe.get("envelope"))
        return hashlib.sha256(open(path, "rb").read()).hexdigest()


def test_deterministic_small_builds():
    """Seeded small builds replay byte-identically, and the matrix axes change the build."""
    ss1, ss2 = _small_build_digest(SS), _small_build_digest(SS)
    check(ss1 == ss2, "seeded SS small build is byte-identical across replays")
    lc1, lc2 = _small_build_digest(LC), _small_build_digest(LC)
    check(lc1 == lc2, "seeded LC small build is byte-identical across replays")
    check(ss1 != lc1, "SS and LC small builds differ (length and part are composed, not copied)")


def test_coherent_curl_helper():
    """_apply_coherent_curl: arc eligibility, root preservation, seeded replay."""
    spec = gen.resolve_recipe(dict(COILS))["curl"]
    shell = hg.ShellSkull(np.array([0.09, 0.11, 0.10]), (0.0, 0.0, 0.0), np.ones((36, 72)))
    root = np.array([0.0, 0.09, 0.05])
    direction = np.array([0.2, 1.0, 0.3])
    direction = direction / np.linalg.norm(direction)
    long_guide = root + np.outer(np.arange(10) * 0.003, direction)    # 27 mm arc
    short_guide = root + np.outer(np.arange(10) * 0.001, direction)   # 9 mm arc
    points = np.array([long_guide, short_guide])
    out, eligible = gen._apply_coherent_curl(points, shell, spec, np.random.default_rng(7))
    check(list(eligible) == [True, False],
          "coherent curl: only guides over the 15 mm arc are eligible")
    check(np.array_equal(out[:, 0], points[:, 0]),
          "coherent curl: roots are unchanged")
    check(np.array_equal(out[1], points[1]),
          "coherent curl: ineligible (tapered-edge) guides are unchanged")
    check(float(np.abs(out[0] - points[0]).max()) > 0.001 and np.isfinite(out).all(),
          "coherent curl: eligible guide gains finite helical curvature")
    replay, _ = gen._apply_coherent_curl(points, shell, spec, np.random.default_rng(7))
    check(np.array_equal(replay, out), "coherent curl: same seed replays byte-identically (helper level)")
    other, _ = gen._apply_coherent_curl(points, shell, spec, np.random.default_rng(8))
    check(not np.array_equal(other, out), "coherent curl: a different seed changes the curl")


def test_short_frontal_scale():
    """A16 dimensionless frontal constraint: vault-scaled eye-relative offsets,
    ear-relative rows from 63 deg unchanged, adults resolve to exactly 1.0."""
    import inspect as _insp2

    check(gen.GENERATOR_VERSION == "generate-14", "A16/A21: generator version is generate-14")
    check(sc.TAPER.get("frontal_reference_offset_m") == 0.071
          and abs(sc.TAPER.get("frontal_vault_fraction", 0) - 2 / 3) < 1e-15
          and sc.TAPER.get("frontal_angles_deg") == [0, 14, 28, 40, 50, 58]
          and "frontScale = min(1.0, (2/3)*vault/0.071)" in str(sc.TAPER.get("frontal_rule", "")),
          "A16: TAPER records the frontal rule, 71mm reference, 2/3 vault fraction, six angles")
    # Scale law: min(1, (2/3)*vault/0.071).
    peds_vault = 0.09636378039916356
    want_scale = min(1.0, (2 / 3) * peds_vault / 0.071)
    got_scale = sc.frontal_scale_for_vault(peds_vault)
    check(abs(got_scale - want_scale) < 1e-15 and abs(got_scale - 0.9048) < 1e-3,
          f"A16 scale: pediatric vault 96.36mm -> {got_scale:.6f} (approx 0.905)")
    adult_vaults = [0.11014959712823232, 0.11365720878044765, 0.1071716050306956,
                    0.10704887906710307, 0.11219323674837749, 0.11365682383378346,
                    0.10946171234051387, 0.10986928890148799]
    check(all(sc.frontal_scale_for_vault(v) == 1.0 for v in adult_vaults),
          "A16 scale: all eight shipped adult vaults resolve to exactly 1.0")
    check(sc.frontal_scale_for_vault(0.20) == 1.0 and sc.frontal_scale_for_vault(0.107) == 1.0
          and 0 < sc.frontal_scale_for_vault(0.10) < 1.0,
          "A16 scale: clipped at 1.0 above the vault threshold, below it inside (0,1)")
    # Vault measured on the original head surface triangles.
    tris = np.array([[[0.0, 0.0, 0.0], [0.01, peds_vault, 0.0], [0.0, 0.02, 0.01]]])
    meas = sc.frontal_measurement(tris, 0.0)
    check(abs(meas["vault_m"] - peds_vault) < 1e-15
          and abs(meas["front_scale"] - want_scale) < 1e-15
          and meas["reference_offset_m"] == 0.071
          and "original head surface" in meas["surface"]
          and abs(meas["displacement_at_0deg_m"] - 0.071 * (1 - want_scale)) < 1e-15,
          "A16 measurement: vault/front_scale/displacement recorded from max(Y)-eye_y")
    check(0.006 <= meas["displacement_at_0deg_m"] <= 0.008,
          "A16 measurement: pediatric frontal displacement at 0deg is 6-8mm")
    check(sc.frontal_measurement(tris, 0.0) == meas, "A16 measurement: deterministic replay")
    json.dumps(meas, allow_nan=False)
    check(True, "A16 measurement: JSON-safe under allow_nan=False")
    # Outline: six eye-relative rows scaled, posterior rows identical.
    eye_y, low_y, top_y = -0.017438250087579005, -0.05521043, -0.012
    ear_low = np.array([0.075, low_y, -0.026]); ear_high = np.array([0.075, top_y, 0.012])
    base = sc.outline(eye_y, ear_low, ear_high)
    scaled = sc.outline(eye_y, ear_low, ear_high, front_scale=got_scale)
    offsets = [0.071, 0.072, 0.076, 0.068, 0.047, 0.024]
    ok_front = all(abs(float(scaled[1][i] - eye_y) - offsets[i] * got_scale) < 1e-15 for i in range(6))
    ok_front_base = all(abs(float(base[1][i] - eye_y) - offsets[i]) < 1e-15 for i in range(6))
    check(ok_front and ok_front_base,
          "A16 outline: six frontal offsets are multiplied by frontScale (default 1.0 unchanged)")
    check(base.shape == (2, 19) and float(base[0][6]) == 63.0,
          "A16 outline: 19 rows, frontal six at 0-58deg, posterior starts at 63deg")
    check(np.array_equal(scaled[:, 6:], base[:, 6:]),
          "A16 outline: every row from 63deg onward is byte-identical under frontal scaling")
    check(abs(float(base[1][0] - scaled[1][0]) - 0.071 * (1 - got_scale)) < 1e-15
          and 0.006 <= float(base[1][0] - scaled[1][0]) <= 0.008,
          "A16 outline: 0deg hairline moves down by the 6-8mm displacement")
    check(np.array_equal(sc.outline(eye_y, ear_low, ear_high, front_scale=1.0), base),
          "A16 outline: explicit scale 1.0 reproduces the A15 outline exactly")
    for bad_scale in (0.0, -0.5, 1.5):
        try:
            sc.outline(eye_y, ear_low, ear_high, front_scale=bad_scale)
            check(False, f"A16 outline: invalid front_scale {bad_scale} rejected")
        except ValueError:
            check(True, f"A16 outline: invalid front_scale {bad_scale} rejected")
    # Recipes carry the rule via TAPER; straight recipes carry no frontal rule.
    for reqd in (CROP, SIDE_SWEPT, COILS):
        recipe = gen.resolve_recipe(dict(reqd))
        check(recipe["taper"] == sc.TAPER
              and recipe["taper"]["frontal_angles_deg"] == [0, 14, 28, 40, 50, 58],
              f"A16 frontal: {recipe['cut']} recipe records the shared frontal rule in TAPER")
    straight = gen.resolve_recipe(dict(SS))
    check("frontal" not in json.dumps(straight),
          "A16 frontal: straight recipe unchanged (no frontal rule leaked in)")
    # Wiring: one resolved outline from the original surface feeds surface
    # selection, growth and widths in both production entry points.
    check("frontal_measurement" in _insp2.getsource(gen.generate)
          and "front_scale" in _insp2.getsource(gen.generate),
          "A16 wiring: generate.py measures the vault on the original surface and scales the outline")
    params = _insp2.signature(sc.build_crop).parameters
    check("line" in params and "frontal" in params,
          "A16 wiring: build_crop accepts the caller-resolved outline + frontal record")
    check("frontal" in _insp2.getsource(sc.build_crop),
          "A16 wiring: build_crop records the frontal measurement in its info")


def test_short_taper():
    """A10 shared ear-to-nape taper: one record on every short recipe, ear-relative
    posterior outline, edge-coupled lengths, opt-in surface with unchanged default."""
    check(gen.GENERATOR_VERSION == "generate-14", "generator version bumped to generate-14 (A21; A16 taper mechanism unchanged)")
    tapers = []
    for reqd in (CROP, SIDE_SWEPT, COILS):
        recipe = gen.resolve_recipe(dict(reqd))
        check(recipe.get("taper") == sc.TAPER,
              f"{recipe['cut']}: recipe carries the shared short_cut TAPER record")
        tapers.append(json.dumps(recipe["taper"], sort_keys=True))
    check(len(set(tapers)) == 1, "one shared taper across all three short cuts (no per-cut constants)")
    check(gen.resolve_recipe(dict(SS)).get("taper") is None, "straight recipe carries no short taper")
    check(sc.TAPER["centre_below_ear_bottom_ear_heights"] == 0.25
          and sc.TAPER["neck_smooth_deg"] == [94.0, 128.0],
          "TAPER: centre 0.25 ear heights below ear bottom, azimuth blend 94-128 deg")
    eye_y, low_y, top_y = -0.020, -0.069, -0.012
    ear_low = np.array([0.08, low_y, 0.0]); ear_high = np.array([0.08, top_y, 0.0])
    line = sc.outline(eye_y, ear_low, ear_high)
    h = top_y - low_y
    at = lambda a: float(np.interp(a, *line))
    check(abs(at(0) - (eye_y + 0.071)) < 1e-12 and abs(at(79) - (top_y - 0.030)) < 1e-12,
          "outline: forehead/sideburn rows preserved")
    check(abs(at(180) - (low_y - 0.25 * h)) < 1e-12, "outline: centre finishes 0.25 ear heights below ear bottom")
    check(at(160) < low_y - 0.005, "outline: 160 deg is below the ear bottom")
    posterior = [at(a) for a in (103, 112, 122, 134, 146, 160, 172, 180)]
    check(all(b < a for a, b in zip(posterior, posterior[1:])),
          "outline: posterior contour descends monotonically behind the pinna to the nape")
    # Edge-coupled lengths at the posterior perimeter (crop nape length 5 mm base).
    p = np.array([[0.010, -0.060, -0.080]])
    lengths = lambda e: float(sc.lengths(p, np.array([e]), sc.CUTS["crop"], line, top_y, low_y)[0])
    check(lengths(0.0) < 0.001 and lengths(0.050) > 0.004 and lengths(0.0) < 0.3 * lengths(0.050),
          "lengths: posterior perimeter hair is short/close at the boundary, full nape inside")
    side_p = np.array([[0.080, -0.060, 0.010]])
    side_lengths = lambda e: float(sc.lengths(side_p, np.array([e]), sc.CUTS["crop"], line, top_y, low_y)[0])
    check(side_lengths(0.050) > side_lengths(0.0) > 0,
          "lengths: side perimeter also fades to the edge (no step at 108 deg in azimuth blend)")
    import inspect as _insp
    import ship_strand_hair as _ship
    check("def head_of(glb, head_to_model):" in _insp.getsource(_ship),
          "ship.head_of default signature/ behaviour unchanged (opt-in selector is separate)")
    check(callable(_ship.short_head_surface), "ship.short_head_surface opt-in selector exists")


def test_short_child_width_taper():
    """A15 per-child width taper: one anatomical rule over the weighted guide
    root, shared by all short cuts, encoded only via the existing width pad."""
    import math
    import struct

    check(gen.GENERATOR_VERSION == "generate-14", "A15/A16/A21: generator version is generate-14")
    check(sc.TAPER.get("width_min_scale") == 0.18
          and sc.TAPER.get("width_gap_m") == [0.0, 0.018]
          and sc.TAPER.get("width_neck_smooth_deg") == [94.0, 128.0]
          and "widthScale" in str(sc.TAPER.get("width_rule", ""))
          and abs(sc.TAPER.get("width_min_effective_m", 0) - 0.0000342) < 1e-12,
          "A15: TAPER records min scale 0.18, 0-18mm gap, 94-128deg neck blend, 0.0342mm floor")
    eye_y, low_y, top_y = -0.020, -0.069, -0.012
    ear_low = np.array([0.08, low_y, 0.0]); ear_high = np.array([0.08, top_y, 0.0])
    line = sc.outline(eye_y, ear_low, ear_high)

    def root_at(az_deg, gap, r=0.10):
        az = math.radians(az_deg)
        y = float(np.interp(az_deg, *line)) + gap
        return [r * math.sin(az), y, r * math.cos(az)]

    def scale_at(az_deg, gap):
        return float(sc.width_scales_for_roots(np.array([root_at(az_deg, gap)]), line)[0])

    check(abs(scale_at(180, 0.0) - 0.18) < 1e-12,
          "A15 width: posterior boundary root (gap 0) gets the 0.18 minimum")
    check(abs(scale_at(180, -0.005) - 0.18) < 1e-12,
          "A15 width: below-outline root is clipped to gap 0 (still 0.18 posterior)")
    check(abs(scale_at(180, 0.018) - 1.0) < 1e-12 and abs(scale_at(180, 0.050) - 1.0) < 1e-12,
          "A15 width: full width at >=18mm interior distance")
    check(abs(scale_at(180, 0.009) - 0.59) < 1e-12,
          "A15 width: mid-gap (9mm) posterior root is 0.18+0.82*0.5=0.59")
    check(abs(scale_at(94, 0.0) - 1.0) < 1e-12 and abs(scale_at(128, 0.0) - 0.18) < 1e-12
          and abs(scale_at(111, 0.0) - 0.59) < 1e-12,
          "A15 width: azimuth blend 94deg=1.0, 111deg=0.59, 128deg=0.18 at gap 0")
    check(abs(scale_at(111, 0.018) - 1.0) < 1e-12,
          "A15 width: interior root is full width at every azimuth")
    check(abs(scale_at(0, 0.0) - 1.0) < 1e-12 and abs(scale_at(40, 0.0) - 1.0) < 1e-12
          and abs(scale_at(79, 0.0) - 1.0) < 1e-12,
          "A15 width: anterior/side boundary stays full width through the temple")
    blend = [scale_at(a, 0.0) for a in (94, 100, 111, 120, 128)]
    check(all(b < a for a, b in zip(blend, blend[1:])),
          "A15 width: gap-0 scale falls monotonically across the ear-to-nape blend")

    # Weighted guide root: stored weights (w0, w1, 1-w0-w1), not the primary guide.
    guides = np.array([root_at(180, 0.036), root_at(180, 0.0), root_at(180, 0.0)])
    children = [(0, 1, 2, 0.25, 0.25, 123, 0.9),
                (0, 1, 2, 1.0, 0.0, 124, 1.0),
                (1, 1, 1, 1.0, 0.0, 125, 1.0)]
    snapshot = copy.deepcopy(children)
    guides_snapshot = guides.copy()
    got_roots = sc.weighted_child_roots(guides, children)
    want_roots = np.array([root_at(180, 0.009), root_at(180, 0.036), root_at(180, 0.0)])
    check(np.allclose(got_roots, want_roots, atol=1e-12),
          "A15 width: child root is the w0/w1/(1-w0-w1) weighted blend of its three guides")
    got_scales = sc.child_width_scales(guides, children, line)
    check(np.allclose(got_scales, [0.59, 1.0, 0.18], atol=1e-12),
          "A15 width: mixed child scales from its weighted root (0.59), not its primary guide (1.0)")
    check(children == snapshot and np.array_equal(guides, guides_snapshot)
          and all(len(c) == 7 for c in children),
          "A15 width: seven-element child tuple preserved, inputs not mutated")
    replay = sc.child_width_scales(guides, children, line)
    check(np.array_equal(replay, got_scales), "A15 width: deterministic replay of child width scales")

    for reqd in (CROP, SIDE_SWEPT, COILS):
        recipe = gen.resolve_recipe(dict(reqd))
        check(recipe["taper"] == sc.TAPER
              and recipe["base_width_m"] == 0.00019
              and recipe["taper"]["width_min_scale"] == 0.18,
              f"A15 width: {recipe['cut']} recipe records the shared width rule in TAPER")
    straight = gen.resolve_recipe(dict(SS))
    check(straight.get("taper") is None and "width_min_scale" not in json.dumps(straight),
          "A15 width: straight recipe unchanged (no short width rule leaked in)")
    src_gen = inspect.getsource(gen.generate)
    check("child_widths" in src_gen and "width_scales_for_roots" in inspect.getsource(sc.build_crop)
          and callable(sc.child_width_scales),
          "A15 width: short path passes scales via bh.write_cxrhair(child_widths=...) from build_crop")

    # Existing width-pad channel round-trips the rule's scales and a written binary.
    for w in (0.18, 0.59, 1.0):
        check(abs(bh.child_width_scale(bh.child_width_pad(w)) - w) <= 0.5 / 32768 + 1e-12,
              f"A15 width-pad: scale {w} round-trips at pad resolution")
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "tiny.cxrhair")
        tiny_guides = np.array([[[0.0, 0.0, 0.0], [0.0, 0.01, 0.0]],
                                [[0.01, 0.0, 0.0], [0.01, 0.01, 0.0]]])
        tiny_children = [(0, 1, 0, 0.5, 0.5, 7, 1.0), (1, 0, 1, 0.25, 0.25, 8, 0.9)]
        bh.write_cxrhair(path, tiny_guides, tiny_children,
                         [[0, 2, 1, 1.0, float("inf"), 1.0]], 0.00019, 0.3, 0.35, 0.0012,
                         child_widths=[0.18, 1.0])
        raw = open(path, "rb").read()
        base = 64 + 2 * 2 * 16
        pads = [struct.unpack_from("<H", raw, base + 24 * i + 6)[0] for i in range(2)]
        decoded = [bh.child_width_scale(p) for p in pads]
        check(abs(decoded[0] - 0.18) <= 1 / 32768 and decoded[1] == 1.0,
              "A15 width-pad: written child records carry the decoded width scales")


def test_part_endpoint_transition():
    """A20 generate-7: part banks close into the whorl through one bounded
    capsule in comb_direction plus staggered transition roots. Both part
    configurations, endpoint support, flow continuity, partless/short unchanged."""
    hg.HAIRLINE_K = 1.0
    check(gen.GENERATOR_VERSION == "generate-14", "A20/A21: generator version is generate-14 (A20 straight mechanism unchanged)")
    trans = hg.PART_TRANSITION
    check(trans["lateral_full_m"] == 0.020 and trans["lateral_zero_m"] == 0.044
          and trans["roots"] == 11 and 1.0 in trans["centreline_t"],
          "A20/H5: transition constants (20/44mm capsule falloff, 11 roots incl. whorl centre)")
    sk = hg.Skull()
    # Recipes: every straight recipe carries the record; short recipes do not.
    for label, request in MATRIX.items():
        recipe = gen.resolve_recipe(dict(request))
        rec = recipe.get("part_endpoint_transition")
        check(rec is not None and rec["lateral_full_m"] == trans["lateral_full_m"]
              and rec["roots"] == 11 and "endpoint" in rec["mechanism"],
              f"A20 {label}: straight recipe records the part-endpoint transition")
        check(abs(rec["endpoint_unit"][2] - (hg.STYLES[recipe["style"]]["crown"][2] + 0.10)) < 1e-12
              and abs(rec["endpoint_unit"][0] - hg.STYLES[recipe["style"]]["part_x"]) < 1e-12,
              f"A20 {label}: recipe endpoint is xu=part_x, zu=crown_z+0.10 from the style")
    for request in (CROP, SIDE_SWEPT, COILS):
        recipe = gen.resolve_recipe(dict(request))
        check("part_endpoint_transition" not in recipe and recipe["kind"] == "short",
              f"A20 {recipe['cut']}: short recipe unchanged (no part transition record)")
    check(gen.resolve_recipe(dict(SS)) == gen.resolve_recipe(dict(SS)),
          "A20: straight recipe with transition record is deterministic")

    for style, want_feat in (("side-part", 277), ("center-part", 280)):
        st = dict(hg.STYLES[style])
        geom = hg._part_transition_geometry(sk, st)
        check(geom is not None and 0.015 < geom["seg_len"] < 0.025,
              f"A20 {style}: endpoint->whorl segment derived from style+skull (15-25mm)")
        crown_raw = np.asarray(st["crown"], float)
        check(np.allclose(geom["whorl_unit"], crown_raw / np.linalg.norm(crown_raw)),
              f"A20 {style}: whorl centre is the normalized crown direction")
        # Transition roots: count, determinism, surface, support along the segment.
        roots = hg._part_transition_roots(sk, st)
        check(len(roots) == 11 and np.array_equal(roots, hg._part_transition_roots(sk, st)),
              f"A20 {style}: 11 deterministic staggered transition roots")
        unit_norms = np.linalg.norm(roots / sk.r, axis=1)
        check(np.allclose(unit_norms, 1.0, atol=1e-9),
              f"A20 {style}: transition roots lie on the ellipsoid surface")
        check(any(np.allclose(p, geom["whorl"], atol=1e-12) for p in roots),
              f"A20 {style}: a transition root sits exactly at the whorl centre")
        d_end = np.linalg.norm(roots - geom["endpoint"], axis=1)
        mid = (geom["endpoint"] + geom["whorl"]) / 2
        d_mid = np.linalg.norm(roots - mid, axis=1)
        check(float(d_end.min()) < 0.005 and float(d_mid.min()) < 0.008,
              f"A20 {style}: transition roots support the endpoint (<5mm) and segment midpoint (<8mm)")
        rel = roots - geom["endpoint"]
        s_along = rel @ geom["seg_dir"]
        d_lat = np.linalg.norm(rel - np.outer(s_along, geom["seg_dir"]), axis=1)
        check(bool((s_along >= -0.001).all()) and bool((s_along <= geom["seg_len"] + 0.001).all())
              and float(d_lat.max()) <= 0.0085,
              f"A20 {style}: transition roots stay on the segment (lateral <=8.5mm incl. 7mm offsets)")
        feat = hg.feature_roots(sk, dict(st))
        check(len(feat) == want_feat,
              f"A20 {style}: canonical feature-root count is {want_feat} (banks/whorl unchanged + 11)")
        check(all(float(np.linalg.norm(feat - p, axis=1).min()) < 1e-9 for p in roots),
              f"A20 {style}: feature_roots includes every transition root")
        sampled = hg.sample_roots(sk, 300, np.random.default_rng(7))
        check(len(roots) / (len(sampled) + len(feat)) <= 0.03,
              f"A20 {style}: transition roots are within the 3% guide budget")
        # Comb field: anterior part preserved, transition parallel posterior.
        def comb(p_unit, side):
            st2 = dict(st); st2["_side"] = side; st2["_mode"] = None
            return hg.comb_direction(sk, st2, np.asarray(p_unit, float) * sk.r)
        px = st["part_x"]
        for dx, side in ((-0.15, -1.0), (0.15, 1.0)):
            xu = px + dx; zu = 0.0; yu = float(np.sqrt(1 - xu * xu - zu * zu))
            f = comb([xu, yu, zu], side)
            check(side * f[0] > 0.6,
                  f"A20 {style}: anterior part divergence preserved at dx={dx:+.2f} (fx={f[0]:+.2f})")
        mu = mid / sk.r; mu = mu / np.linalg.norm(mu)
        normal = mu / sk.r; normal = normal / np.linalg.norm(normal)
        lat = np.cross(geom["seg_dir"], normal); lat = lat / np.linalg.norm(lat)
        f_west = hg.comb_direction(sk, dict(st, _side=-1.0, _mode=None), mid - lat * 0.010)
        f_east = hg.comb_direction(sk, dict(st, _side=1.0, _mode=None), mid + lat * 0.010)
        check(float(f_west @ f_east) > 0.75,
              f"A20 {style}: west/east combing converges at the segment midpoint (dot={float(f_west @ f_east):.2f})")
        for nm, pt in (("endpoint", geom["endpoint"]), ("segmid", mid), ("whorl", geom["whorl"])):
            for off in (-0.010, 0.010):
                side = 1.0 if ((pt + lat * off) / sk.r)[0] >= px else -1.0
                f = hg.comb_direction(sk, dict(st, _side=side, _mode=None), pt + lat * off)
                check(f[2] < -0.4 and f[1] < -0.3 and abs(f[0]) < 0.55,
                      f"A20 {style}: {nm} off={off*1000:+.0f}mm combs posterior, not lateral/forward ({np.round(f, 2)})")
        # At full capsule weight the _side (part bank) no longer matters.
        p_mid_off = mid + lat * 0.010
        f_neg = hg.comb_direction(sk, dict(st, _side=-1.0, _mode=None), p_mid_off)
        f_pos = hg.comb_direction(sk, dict(st, _side=1.0, _mode=None), p_mid_off)
        check(float(f_neg @ f_pos) > 0.99,
              f"A20 {style}: lateral part force is diminished inside the capsule (side-invariant comb)")
        # Directional continuity after surface snapping (radial offsets project back).
        q, n = sk.project(p_mid_off)
        f0 = hg.comb_direction(sk, dict(st, _side=1.0, _mode=None), p_mid_off)
        for d in (-0.003, 0.003):
            f1 = hg.comb_direction(sk, dict(st, _side=1.0, _mode=None), p_mid_off + n * d)
            check(float(f0 @ f1) > 0.98,
                  f"A20 {style}: comb direction is snap-invariant at segmid+10mm (offset {d*1000:+.0f}mm)")
        # Manifest intent propagation through a canonical groom.
        info = {}
        hg.groom(style, 60, seed=7, info=info)
        intent = info["intent"]["part_whorl_transition"]
        check(intent is not None and intent["roots"] == 11
              and abs(intent["segment_length_m"] - geom["seg_len"]) < 1e-12
              and np.allclose(intent["endpoint_unit"], geom["endpoint_unit"]),
              f"A20 {style}: groom intent records the fitted transition for the manifest")
        json.dumps(intent, allow_nan=False)
        check(True, f"A20 {style}: transition intent is JSON-safe under allow_nan=False")
    # Partless styles: no geometry, no roots, intent None (short family path untouched).
    for style in ("swept-back", "crop"):
        check(hg._part_transition_geometry(sk, dict(hg.STYLES[style])) is None
              and len(hg._part_transition_roots(sk, dict(hg.STYLES[style]))) == 0,
              f"A20: partless style {style!r} has no part transition")
    info = {}
    hg.groom("swept-back", 60, seed=7, info=info)
    check(info["intent"]["part_whorl_transition"] is None,
          "A20: partless groom intent carries no transition (unchanged)")


def test_short_crown_field():
    """A21 generate-8: coherent crown core for the short family.

    On a synthetic spherical scalp the comb must be the crossing direction at
    the centre, tangential (not radial) through the core ring, finite/unit/
    tangent everywhere, neighbour-continuous outside the tiny in-core branch
    ray, and bit-identical to the legacy outer comb beyond the outer radius.
    Recipes carry the actor-independent CROWN record; straight recipes do not.
    """
    import inspect as _insp3

    check(gen.GENERATOR_VERSION == "generate-14", "A21: generator version is generate-14")
    check(sc.CROWN["core_full_m"] == 0.008 and sc.CROWN["outer_full_m"] == 0.030
          and sc.CROWN["whorl_reference_m"] == sc.WHORL_REFERENCE == [0.010, 0.088, -0.048]
          and "crossing" in sc.CROWN["rule"] and "vortex" in sc.CROWN["rule"],
          "A21: CROWN records 8mm core, 30mm outer, anatomical reference, crossing->vortex->outer rule")
    json.dumps(sc.CROWN, allow_nan=False)
    check(True, "A21: CROWN record is JSON-safe")

    uw = np.array([0.1, 0.85, -0.45]); uw = uw / np.linalg.norm(uw)
    W = 0.09 * uw
    ref = W + 0.005 * uw
    e1w = np.array([0.0, 0.0, -1.0]); e1w = e1w - (e1w @ uw) * uw; e1w /= np.linalg.norm(e1w)
    e2w = np.cross(uw, e1w)
    xs = np.arange(-0.040, 0.0401, 0.002)
    gx, gy = np.meshgrid(xs, xs)
    pts = W[None, :] + gx.ravel()[:, None] * e2w[None, :] + gy.ravel()[:, None] * e1w[None, :]
    roots = pts / np.linalg.norm(pts, axis=1)[:, None] * 0.09
    normals = roots / 0.09
    comb = sc.crown_comb(roots, normals, W, reference=ref)
    r = np.linalg.norm(roots - W, axis=1)
    check(np.isfinite(comb).all(), "A21: crown comb finite everywhere incl. the whorl centre")
    dev = np.abs(np.linalg.norm(comb, axis=1) - 1.0).max()
    tang = np.abs(np.einsum("ij,ij->i", comb, normals)).max()
    check(dev < 1e-9 and tang < 1e-9, f"A21: crown comb unit and tangent (dev {dev:.2e}, tang {tang:.2e})")
    cen = int(np.argmin(r))
    check(float(comb[cen] @ e1w) > 0.999, "A21: comb at the fitted whorl is the crossing direction")
    back = np.array([0.0, 0.0, -1.0])
    e1 = back[None, :] - np.einsum("ij,ij->i", np.tile(back, (len(roots), 1)), normals)[:, None] * normals
    e1 = e1 / np.maximum(np.linalg.norm(e1, axis=1), 1e-12)[:, None]
    core_dot = np.einsum("ij,ij->i", comb, e1)
    check(float(core_dot[r <= 0.002].min()) > 0.85,
          "A21: within 2mm of the whorl the comb stays on the crossing stream (no opposing neighbours)")
    rel = roots - W
    radial = rel - np.einsum("ij,ij->i", rel, normals)[:, None] * normals
    radial = radial / np.maximum(np.linalg.norm(radial, axis=1), 1e-12)[:, None]
    rad_new = np.einsum("ij,ij->i", comb, radial)
    old = sc.crown_outer_comb(roots, normals, reference=ref)
    old = old / np.linalg.norm(old, axis=1)[:, None]
    rad_old = np.einsum("ij,ij->i", old, radial)
    band = (r >= 0.0005) & (r < 0.010)
    check(float(np.abs(rad_new[band]).mean()) < 0.35 and float(rad_old[band].mean()) > 0.85,
          f"A21: radial divergence removed in 0-10mm (new |radial| {np.abs(rad_new[band]).mean():.3f} "
          f"vs legacy {rad_old[band].mean():.3f})")
    ring = (r >= 0.007) & (r <= 0.009)
    check(float(np.abs(rad_new[ring]).mean()) < 0.40,
          "A21: comb is tangential (vortex), not radial, at the 8mm core ring")
    outer_m = r >= sc.CROWN["outer_full_m"]
    check(np.abs(comb[outer_m] - old[outer_m]).max() < 1e-12,
          "A21: comb is bit-identical to the legacy outer comb beyond 30mm (bounded influence)")
    C = comb.reshape(len(xs), len(xs), 3)
    dots = []
    for a, b in ((C[:, :-1], C[:, 1:]), (C[:-1], C[1:])):
        dots.append(np.einsum("ijk,ijk->ij", a, b))
    rr = r.reshape(len(xs), len(xs))
    far_ok = np.ones_like(dots[0], bool)
    pairs_r = []
    pairs_r.append(0.5 * (rr[:, :-1] + rr[:, 1:]))
    pairs_r.append(0.5 * (rr[:-1] + rr[1:]))
    far = [p >= 0.006 for p in pairs_r]
    mind = min(float(d[f].min()) for d, f in zip(dots, far))
    check(mind > 0.3, f"A21: neighbour continuity beyond 6mm from the whorl (min dot {mind:.3f} on 2mm grid)")
    check(np.array_equal(comb, sc.crown_comb(roots, normals, W, reference=ref)),
          "A21: crown comb replay is deterministic")
    # Fitted whorl: closest scalp point to the anatomical reference.
    tris = np.array([[[-0.1, 0.0, -0.1], [-0.1, 0.0, 0.1], [0.1, 0.0, 0.1]],
                     [[-0.1, 0.0, -0.1], [0.1, 0.0, 0.1], [0.1, 0.0, -0.1]]], float)
    fw = sc.fitted_whorl(tris)
    check(abs(float(fw[1])) < 1e-12 and np.allclose(fw, [0.010, 0.0, -0.048], atol=1e-9),
          "A21: fitted whorl is the reference projected onto the scalp triangles")
    rec = sc.crown_record(tris)
    json.dumps(rec, allow_nan=False)
    check(rec["whorl_fitted_m"] == [float(v) for v in fw] and rec["core_full_m"] == 0.008,
          "A21: crown_record carries the fitted whorl for the manifest, JSON-safe")
    check("fitted_whorl" in _insp3.getsource(sc.grow) and "crown_record" in _insp3.getsource(sc.build_crop),
          "A21 wiring: grow fits the whorl, build_crop records the crown")
    for reqd in (CROP, SIDE_SWEPT, COILS):
        recipe = gen.resolve_recipe(dict(reqd))
        check(recipe.get("crown") == sc.CROWN and "whorl_fitted_m" not in recipe["crown"],
              f"A21 {recipe['cut']}: recipe carries the actor-independent CROWN record (no fitted whorl)")
    straight = gen.resolve_recipe(dict(SS))
    check("crown" not in straight and "whorl_fitted" not in json.dumps(straight),
          "A21: straight recipe unchanged (no crown record leaked in)")


def test_straight_outline_smoothness():
    """H5: the shipped straight groom's front silhouette (ear to shoulder) must
    be smooth. Measured on the deployed nurse groom's children (the strands
    actually rendered): per 5 mm height bin, the outermost child x on each
    side; roughness is the mean/max absolute second difference of that
    profile. The pre-H5 shipped groom measured mean 1.85/1.48 mm and max
    14.2/5.2 mm (R/L) and fails; the H5 groom measures 0.76/1.12 and 2.0/2.8."""
    import struct as _struct
    root = os.path.abspath(os.path.join(HERE, *[".."] * 5))
    path = os.path.join(root, "apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.cxrhair")
    check(os.path.exists(path), "H5 outline: deployed nurse groom exists")
    if not os.path.exists(path):
        return
    data = open(path, "rb").read()
    _magic, _ver, G, P, N, _L, _w, _tip, clump, frizz = _struct.unpack_from("<4s5I4f", data, 0)
    guides = np.frombuffer(data, "<f4", G * P * 4, offset=64).reshape(G, P, 4)[:, :, :3].astype(float)
    off = 64 + G * P * 16
    children = []
    for i in range(N):
        c = _struct.unpack_from("<4H2fIf", data, off + i * 24)
        children.append((c[0], c[1], c[2], c[4], c[5], c[6], c[7]))
    pts = bh.children_points(guides, children, np.linspace(0, 1, P), float(clump), float(frizz)).reshape(-1, 3)
    for side, sgn in (("R", 1), ("L", -1)):
        prof = []
        for y in np.arange(0.03, -0.221, -0.005):
            m = (pts[:, 1] <= y) & (pts[:, 1] > y - 0.005) & (pts[:, 2] > -0.03) & (sgn * pts[:, 0] > 0.03)
            prof.append((pts[m, 0].max() if sgn > 0 else pts[m, 0].min()) if m.any() else np.nan)
        prof = np.array(prof)
        prof = prof[~np.isnan(prof)]
        sd = np.abs(np.diff(prof, n=2)) * 1000.0
        check(float(sd.mean()) <= 1.35 and float(sd.max()) <= 4.0,
              f"H5 outline {side}: children silhouette second-diff mean {sd.mean():.2f} mm max {sd.max():.2f} mm (limits 1.35/4.0)")


def test_straight_generated_metrics():
    """H5b: a generated loose-straight groom (generator functions, real nurse
    head) must hold coverage, outline smoothness, garment resting and tip
    shape together. Limits bracket the shipped files (full-build measures):
    skin coverage OLD 0.805 / H5 0.669 -> limit 0.74; front outline mean/p95
    OLD 1.85/4.89, H5 0.76/1.67 -> 1.35/3.2 (p95, not max: single-bin spikes
    from sparse child sampling are not silhouette roughness at full count);
    side outline max OLD 5.75, H5 14.73 -> 10.0; garment-inside share OLD
    0.286, H5 0.004 -> 0.12; tip bend (last segment) OLD max 32 deg, H5
    70 deg -> 30 deg. The H5 groom fails coverage here; the pre-H5 groom
    fails front outline (mean and p95)."""
    import struct as _struct
    import avatar as _av
    import hairbox as _hb
    import ship_strand_hair as _ship
    root = os.path.abspath(os.path.join(HERE, *[".."] * 5))
    avatar_path = os.path.join(root, SS["avatar"])
    check(os.path.exists(avatar_path), "H5b metrics: nurse avatar exists")
    if not os.path.exists(avatar_path):
        return
    pb = gen._load_tracked_playbook()
    recipe = gen.resolve_recipe(dict(SS))
    p, _interp, _key, _prior = gen.bob_params(recipe, pb, {})
    p["children"] = 40000
    req_hb = {"description": SS["description"], "avatar": avatar_path,
              "lods": [{"max_distance_m": 0.6, "strands": 40000, "physics": True, "gravity": True},
                       {"max_distance_m": None, "strands": 2000, "physics": False}],
              "overrides": dict(recipe["overrides"])}
    head = _av.intake(avatar_path)
    with tempfile.TemporaryDirectory() as tmp:
        raw_path = os.path.join(tmp, "raw.cxrhair")
        _hb.build(dict(p), req_hb, head, raw_path)
        glb = _ship.Glb(avatar_path)
        head_to_model = np.array(_hb._attach(head)["head_local_to_glb"], float)
        _bone, _bind, triangles = _ship.head_of(glb, head_to_model)
        garment = _ship.garment_triangles(glb, head_to_model)
        fin = recipe["finishing"]
        data, _lifted = _ship.finish(open(raw_path, "rb").read(), triangles,
                                     fin["frizz"], fin["smooth"], fin["clearance_m"],
                                     garment=garment if len(garment) else None)
    _magic, _ver, G, P, N, _L, _w, _tip, clump, frizz = _struct.unpack_from("<4s5I4f", data, 0)
    guides = np.frombuffer(data, "<f4", G * P * 4, offset=64).reshape(G, P, 4)[:, :, :3].astype(float)
    off = 64 + G * P * 16
    children = []
    for i in range(N):
        c = _struct.unpack_from("<4H2fIf", data, off + i * 24)
        children.append((c[0], c[1], c[2], c[4], c[5], c[6], c[7]))
    pts = bh.children_points(guides, children, np.linspace(0, 1, P), float(clump), float(frizz)).reshape(-1, 3)

    def _sd_backmost(profile):
        profile = np.asarray(profile, float)
        profile = profile[~np.isnan(profile)]
        return np.abs(np.diff(profile, n=2)) * 1000.0

    # Front outline smoothness (H5 test's profile, on generated children).
    for side, sgn in (("R", 1), ("L", -1)):
        prof = []
        for y in np.arange(0.03, -0.221, -0.005):
            m = (pts[:, 1] <= y) & (pts[:, 1] > y - 0.005) & (pts[:, 2] > -0.03) & (sgn * pts[:, 0] > 0.03)
            prof.append((pts[m, 0].max() if sgn > 0 else pts[m, 0].min()) if m.any() else np.nan)
        sd = _sd_backmost(prof)
        check(float(sd.mean()) <= 1.35 and float(np.percentile(sd, 95)) <= 3.2,
              f"H5b generated front outline {side}: mean {sd.mean():.2f} mm p95 {np.percentile(sd, 95):.2f} mm (limits 1.35/3.2)")
    # Side outline smoothness: backmost z per height bin.
    prof = []
    for y in np.arange(0.09, -0.221, -0.005):
        m = (pts[:, 1] <= y) & (pts[:, 1] > y - 0.005) & (np.abs(pts[:, 0]) > 0.03)
        prof.append(pts[m, 2].min() if m.any() else np.nan)
    sd = _sd_backmost(prof)
    check(float(sd.mean()) <= 2.0 and float(sd.max()) <= 10.0,
          f"H5b generated side outline: mean {sd.mean():.2f} mm max {sd.max():.2f} mm (limits 2.0/10.0)")
    # Coverage of the ear/temple skin band from a front camera (orthographic
    # +Z at 0.75 m: a skin vertex is hidden when a child point in its 3 mm
    # cell sits in front of it).
    verts = np.unique(triangles.reshape(-1, 3), axis=0)
    skin = verts[(np.abs(verts[:, 0]) > 0.055) & (verts[:, 1] > -0.075) & (verts[:, 1] < 0.025)]
    cell = 0.003
    zmax = {}
    for (kx, ky), z in zip(map(tuple, np.round(pts[:, :2] / cell).astype(int)), pts[:, 2]):
        if z > zmax.get((kx, ky), -9e9):
            zmax[(kx, ky)] = z
    hidden = np.array([zmax.get(tuple(np.round(s[:2] / cell).astype(int)), -9e9) > s[2] + 0.001 for s in skin])
    check(float(hidden.mean()) >= 0.74,
          f"H5b generated face-side coverage: {hidden.mean():.3f} of {len(skin)} skin verts hidden (limit 0.74)")
    # Share of below-neck guide points inside the garment shell.
    flat = guides.reshape(-1, 3)
    below = flat[flat[:, 1] < -0.12]
    hit, normal, _signed = _ship.closest(below, garment)
    centre = np.array([0.0, -0.25, 0.0])
    flip = np.einsum("ij,ij->i", normal, hit - centre) < 0
    normal = np.where(flip[:, None], -normal, normal)
    signed = np.einsum("ij,ij->i", below - hit, normal)
    dist = np.linalg.norm(below - hit, axis=1)
    inside = float(((signed < 0) & (dist < 0.025)).mean()) if len(below) else 0.0
    check(inside <= 0.12,
          f"H5b generated garment inside share: {inside:.3f} (limit 0.12)")
    # Biggest bend at the last segment (tip kink guard).
    v1 = guides[:, -1] - guides[:, -2]
    v2 = guides[:, -2] - guides[:, -3]
    cosang = np.einsum("ij,ij->i", v1, v2) / (np.linalg.norm(v1, axis=1) * np.linalg.norm(v2, axis=1) + 1e-12)
    bend = np.degrees(np.arccos(np.clip(cosang, -1, 1)))
    check(float(bend.max()) <= 30.0,
          f"H5b generated tip bend: max {bend.max():.1f} deg, p95 {np.percentile(bend, 95):.1f} deg (limit 30)")


def _synthetic_evaluated(style, tie_u, seed=1234):
    """Synthetic Blender-world evaluated strands on the canonical skull, in
    the gathered_nodes export shape. Scalp strands run root -> tie over the
    ellipsoid; tail strands hang from the tie disc with a tapering bundle;
    bun strands coil round the tie axis. Deterministic (seeded jitter)."""
    rng = np.random.default_rng(seed)
    radii = hg.SKULL_RADII.copy()
    tu = np.array(tie_u, float)
    tu = tu / np.linalg.norm(tu)                       # hairbox axes (x, y-up, z-front)
    tie_surf = tu * radii
    # orthonormal disc basis at the tie
    n = (tu / radii)
    n = n / np.linalg.norm(n)
    e1 = np.cross(n, [1.0, 0, 0]); e1 /= np.linalg.norm(e1)
    e2 = np.cross(n, e1)
    hg.HAIRLINE_K = 1.0
    scalp = []
    for phi_deg in range(-178, 179, 4):
        phi = math.radians(phi_deg)
        hl = float(hg.hairline_at(phi))
        for el_deg in range(-80, 86, 4):
            el = math.radians(el_deg)
            if math.sin(el) < hl - 0.08:
                continue
            d0 = np.array([math.sin(phi) * math.cos(el), math.sin(el), math.cos(phi) * math.cos(el)])
            d0 = d0 + rng.normal(0, 0.02, 3)
            d0 = d0 / np.linalg.norm(d0)
            root = d0 * radii * float(rng.uniform(1.001, 1.004))
            ang = math.acos(float(np.clip(d0 @ tu, -1, 1)))
            if ang < 0.05:
                continue
            pts = []
            for t in np.linspace(0, 1, 9):
                dd = (math.sin((1 - t) * ang) * d0 + math.sin(t * ang) * tu) / math.sin(ang)
                pts.append(dd * radii * 1.003)
            pts[0] = root
            scalp.append(np.array(pts))
    tail = []
    for _i in range(2600):
        a = rng.uniform(0, 2 * math.pi)
        rr = 0.011 * math.sqrt(rng.random())
        root = tie_surf + n * 0.012 + (math.cos(a) * e1 + math.sin(a) * e2) * rr
        pts = [root]
        length = float(rng.uniform(0.16, 0.22))
        steps = 8
        for k in range(1, steps + 1):
            f = k / steps
            prof = 0.008 + 0.013 * math.sin(math.pi * min(f * 1.2, 1.0)) * (1 - 0.55 * f)
            off = (math.cos(a) * e1 + math.sin(a) * np.array([0.0, 0.0, -1.0])) * prof * (rr / 0.011)
            if style == "bun":
                th = a + f * 9.0
                rad = 0.006 + 0.020 * math.sin(math.pi * f)
                pts.append(tie_surf + n * (0.010 + 0.030 * math.sin(math.pi * f))
                           + rad * (math.cos(th) * e1 + math.sin(th) * e2))
            else:
                disc_off = np.array([math.cos(a) * rr, 0.3 * rr * math.sin(a), -math.sin(a) * rr])
                pts.append(tie_surf + n * (0.012 + 0.035 * f) + disc_off * (1.0 - 0.55 * f)
                           + np.array([0.004 * math.cos(a) * f, -length * f, -0.05 * f]))
        tail.append(np.array(pts))
    shorts = []
    for _i in range(40):
        phi_d = float(rng.uniform(-60, 60))
        phi = math.radians(phi_d)
        hl = float(hg.hairline_at(phi))
        el = math.asin(min(max(hl + float(rng.uniform(0.0, 0.06)), -1), 1))
        d0 = np.array([math.sin(phi) * math.cos(el), math.sin(el), math.cos(phi) * math.cos(el)])
        root = d0 * radii * 1.002
        ang = math.acos(float(np.clip(d0 @ tu, -1, 1)))
        pts = []
        for t in np.linspace(0, 0.12, 5):
            dd = (math.sin((1 - t) * ang) * d0 + math.sin(t * ang) * tu) / max(math.sin(ang), 1e-9)
            pts.append(dd * radii * 1.002)
        pts[0] = root
        shorts.append(np.array(pts))

    def to_blender(P):
        return np.c_[P[:, 0], -P[:, 2], P[:, 1]]       # hairbox -> Blender world

    def pack(strands):
        ss = [to_blender(s) for s in strands]
        return np.concatenate(ss), np.concatenate([[0], np.cumsum([len(s) for s in ss])]).astype(np.int64)

    sp, so = pack(scalp)
    tp, to = pack(tail)
    shp, sho = pack(shorts)
    return {"scalp_pos": sp, "scalp_off": so, "tail_pos": tp, "tail_off": to,
            "short_pos": shp, "short_off": sho,
            "single_pos": np.zeros((0, 3)), "single_off": np.array([0]),
            "tie_centre": np.c_[tie_surf[0], -tie_surf[2], tie_surf[1]]}


def _small_gathered_build(description):
    """Mannequin-head build through the production gathered writer path:
    synthetic evaluated strands -> guide selection/pairing -> .cxrhair.
    LOD strands are scaled down for speed (production values asserted
    separately); points/tie/seed/colour are the recipe's own.
    Returns (recipe, cx dict, sha256)."""
    import hair_reference_render as hrr

    recipe = gen.resolve_recipe(req(description))
    recipe["lods"] = [{"max_distance_m": 0.6, "strands": 2000, "physics": True, "gravity": True},
                      {"max_distance_m": None, "strands": 500, "physics": False}]
    data = _synthetic_evaluated(recipe["style"], recipe["tie_u"])
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "hair.cxrhair")
        guides, free, _stats, _frozen = gen.build_gathered_guides(data, hb.MannequinHead(), recipe)
        gen.build_gathered_cxrhair(recipe, hb.MannequinHead(), path, guides, free, frozen=_frozen)
        data_bytes = open(path, "rb").read()
        return recipe, hrr.load_cxrhair(path), hashlib.sha256(data_bytes).hexdigest()


def test_gathered_command_keeps_a_negative_tie_point():
    """A tie point that starts with a minus sign must not read as another option."""
    seen = []

    def stop(cmd, **_kwargs):
        seen.append(cmd)
        raise RuntimeError("stop before Blender")

    class Head:
        radii = (0.08, 0.1, 0.12)

        def to_glb(self, point):
            return point

    recipe = dict(tie_u=[-0.1, 0.2, -0.9], style="bun", tie_height="low", length="long", seed=1)
    run, find = gen.subprocess.run, gen.resolve_blender
    gen.subprocess.run, gen.resolve_blender = stop, lambda: "blender"
    try:
        gen._run_gathered_blender(recipe, "avatar.glb", "work", head=Head())
    except RuntimeError:
        pass
    finally:
        gen.subprocess.run, gen.resolve_blender = run, find
    for name in ("--tie-u", "--tie-point-gltf"):
        check(name not in seen[0], f"gathered: {name} and its value are one argument")
        check(any(a.startswith(f"{name}=") for a in seen[0]), f"gathered: {name} is passed")


def test_gathered_family():
    """generate-9/10 gathered styles: ponytail/bun request acceptance, tie
    heights, deterministic small builds, scalp-region root coverage, tie
    touch (validate_gathered) and the broken-groom refusal."""
    check(gen.GENERATOR_VERSION == "generate-14", "gathered: generator version is generate-14")
    hg.HAIRLINE_K = 1.0
    cases = [
        # (description, style, tie_height, tie_u, length)
        ("long straight light brown hair pulled back into a mid-height ponytail",
         "ponytail", "mid", [0.0, 0.31, -0.95], "long"),
        ("long straight light brown hair pulled back into a low ponytail",
         "ponytail", "low", [0.0, -0.1, -0.99], "long"),
        ("long straight light brown hair pulled back into a high ponytail",
         "ponytail", "high", [0.0, 0.62, -0.78], "long"),
        ("long straight light brown hair in a ponytail",
         "ponytail", None, list(hg.STYLES["ponytail"]["tie"]), "long"),
        ("long straight light brown hair in a low bun",
         "bun", "low", [0.0, -0.38, -0.925], "long"),
        ("long straight light brown hair in a bun",
         "bun", None, list(hg.STYLES["bun"]["tie"]), "long"),
        ("long straight light brown hair in a top knot",
         "bun", "high", [0.0, 0.8, -0.6], "long"),
        ("a mid-height ponytail", "ponytail", "mid", [0.0, 0.31, -0.95], "long"),
        ("a low bun", "bun", "low", [0.0, -0.38, -0.925], "long"),
        ("shoulder-length straight light brown hair in a low bun",
         "bun", "low", [0.0, -0.38, -0.925], "shoulder"),
    ]
    for description, style, height, tie_u, length in cases:
        recipe = gen.resolve_recipe(req(description))
        check(recipe["kind"] == "gathered" and recipe["style"] == style
              and recipe["tie_height"] == height and recipe["tie_u"] == tie_u
              and recipe["length"] == length and recipe["seed"] == 7
              and recipe["color"] == "#927a5e",
              f"gathered accepted: {description!r} -> {style}/{height} tie {tie_u}")
        check(recipe["overrides"] == (gen.GATHERED_OVERRIDES_BUN if style == "bun"
                                      else gen.GATHERED_OVERRIDES)
              and recipe["finishing"] == gen.GATHERED_FINISHING[style]
              and [lod["strands"] for lod in recipe["lods"]] == [40000, 10000, 2500]
              and recipe["clump"] == 0.12 and recipe["iterations"] == 1
              and recipe["learning"] is False and recipe.get("taper") is None
              and recipe.get("builder") == "blender_gathered_nodes"
              and recipe.get("guide_budget", {}).get("max_guides") == 2000
              and "part_endpoint_transition" not in recipe,
              f"gathered {style}: Blender builder/writer overrides/finishing/LODs, no short/straight records")
        spec = gen._load_tracked_playbook()["lexicon"]["length"][length]
        check(recipe["floor"] == spec["floor"] and recipe["hem"] == spec["hem"],
              f"gathered {style}: floor/hem from the playbook length")
    # Colour precedence mirrors the straight axes.
    recipe = gen.resolve_recipe(req("long straight light brown hair in a low bun", color="#123abc"))
    check(recipe["color"] == "#123abc" and recipe["axes"]["color_source"] == "request_override",
          "gathered: request hex overrides a named colour")
    recipe = gen.resolve_recipe(req("long straight light brown hair in a low bun", color=None))
    check(recipe["color"] == "#8a6342" and recipe["axes"]["color_source"] == "description_colour",
          "gathered: tracked named colour resolves without an override")
    # The Blender gathered recipe carries style/tie/seed/colour and the
    # writer parameters into the build (bob_params is straight-only now).
    recipe = gen.resolve_recipe(req(cases[0][0], seed=11))
    check(recipe["seed"] == 11 and recipe["color"] == "#927a5e" and recipe["style"] == "ponytail"
          and list(recipe["tie_u"]) == cases[0][3]
          and recipe["overrides"]["points"] == 28 and recipe["overrides"]["clump"] == 0.12
          and recipe["child_lift_cap_m"] == gen.GATHERED_LIFT_CAP_M,
          "gathered recipe: tie/style/seed/colour/writer params reach the Blender build")
    # Rejections: contradictory or unsupported gathered axes.
    bad = [
        (req("long straight brown hair in a high ponytail and a low bun"), "ponytail and bun together"),
        (req("long straight brown hair in a bun with a side part"), "bun with a part"),
        (req("long straight brown hair in a ponytail with a center part"), "ponytail with a part"),
        (req("long straight brown hair in a ponytail with bangs"), "ponytail with fringe"),
        (req("long straight brown hair in a ponytail with a taper fade"), "ponytail with fade"),
        (req("long straight thick brown hair in a ponytail"), "ponytail with volume word"),
        (req("long curly brown hair in a ponytail"), "curly ponytail"),
        (req("long wavy brown hair in a low bun"), "wavy bun"),
        (req("short straight brown hair in a ponytail"), "short ponytail"),
        (req("chin-length straight brown hair in a low bun"), "chin-length bun"),
        (req("long straight brown hair in a high ponytail low ponytail"), "contradictory tie heights"),
        (req("long straight brown hair in a braid"), "braid"),
        (req("a low bun", color=None), "missing colour"),
        (req("long straight black brown hair in a low bun"), "contradictory colours"),
    ]
    for bad_req, label in bad:
        try:
            gen.resolve_recipe(bad_req)
            check(False, f"gathered rejected: {label}")
        except ValueError:
            check(True, f"gathered rejected: {label}")

    # Small deterministic builds on the mannequin skull: tie touch, root
    # regions covered, roots on the scalp.
    pony_recipe, pony_cx, pony_sha = _small_gathered_build(cases[0][0])
    _r, _cx, pony_sha2 = _small_gathered_build(cases[0][0])
    check(pony_sha == pony_sha2, "gathered ponytail: seeded small build is byte-identical across replays")
    bun_recipe, bun_cx, _bun_sha = _small_gathered_build(cases[4][0])
    for label, recipe, cx in (("ponytail", pony_recipe, pony_cx), ("bun", bun_recipe, bun_cx)):
        hg.HAIRLINE_K = 1.0
        m = gen.validate_gathered(cx["guides"], cx["free"], cx["skull"]["c"], cx["skull"]["r"],
                                  recipe["tie_u"])
        # generate-12: no short/single guides are written, so every guide is
        # a paired scalp->tie->tail strand and the tie fraction is ~1.
        check(m["frac_at_tie_within_tol"] >= 0.90 and m["frac_post_tie_within_tol"] >= 0.90
              and m["tie_point_dist_p90_m"] < 0.02 and m["post_tie_dist_p90_m"] < 0.03,
              f"gathered {label}: guides pass through the tie bundle and leave from it "
              f"(frac {m['frac_at_tie_within_tol']:.3f}/{m['frac_post_tie_within_tol']:.3f})")
        check(all(m["regions"][r]["share"] == 1.0
                  for r in ("temple", "above_ear", "behind_ear", "occiput_low")),
              f"gathered {label}: temple/above-ear/behind-ear/occiput-low root regions fully covered")
        check(m["regions"]["front"]["share"] >= 0.9 and m["regions"]["crown"]["share"] >= 0.9,
              f"gathered {label}: front/crown root regions covered (>=90% of cells)")
        check(0.99 < m["root_unit_norm_median"] < 1.01
              and 0.99 < m["root_unit_norm_p05"] and m["root_unit_norm_p95"] < 1.02,
              f"gathered {label}: roots lie on the scalp (unit-norm median {m['root_unit_norm_median']:.4f})")
        json.dumps(m, allow_nan=False)
        check(True, f"gathered {label}: validation metrics are JSON-safe")
    # Broken groom: tail shifted 5 cm away from the tie must fail the check.
    tu = np.asarray(pony_recipe["tie_u"], float)
    tu = tu / np.linalg.norm(tu)
    tie_point = pony_cx["skull"]["c"] + tu * pony_cx["skull"]["r"]
    broken = pony_cx["guides"].copy()
    nearest = np.argmin(np.linalg.norm(broken - tie_point, axis=2), axis=1)
    for i in range(len(broken)):
        broken[i, nearest[i] + 1:] += np.array([0.0, 0.0, -0.05])
    try:
        gen.validate_gathered(broken, pony_cx["free"], pony_cx["skull"]["c"], pony_cx["skull"]["r"],
                              pony_recipe["tie_u"])
        check(False, "gathered broken groom (tail shifted 5 cm from tie) fails validate_gathered")
    except ValueError:
        check(True, "gathered broken groom (tail shifted 5 cm from tie) fails validate_gathered")

    # generate-12 checks on the built guides: nape roots reach the nape
    # hairline, root-tint sentinel bins, round tapering tail, bun volume
    # in the tie basis, and the guide-count cost budget.
    hg.HAIRLINE_K = 1.0
    for label, cx in (("ponytail", pony_cx), ("bun", bun_cx)):
        g = cx["guides"]
        u = (g[:, 0] - cx["skull"]["c"]) / cx["skull"]["r"]
        un = u / np.linalg.norm(u, axis=1, keepdims=True)
        az = np.abs(np.degrees(np.arctan2(un[:, 0], un[:, 2])))
        nape_hl = float(hg.hairline_at(math.radians(180.0)))
        check(float(un[az >= 165, 1].min()) <= nape_hl + 0.10,
              f"gathered {label}: lowest centre-nape root reaches the nape hairline "
              f"(got {float(un[az >= 165, 1].min()):.3f}, hairline {nape_hl:.3f})")
        bins = cx["skull"]["hairline"]
        # generate-12 round 3: hl sentinel -2 in every bin (shipped short
        # family convention): renderer shades scalp from roots and
        # hairlineDensity = 1, so front-band children draw full length.
        check(bool(np.all(np.asarray(bins) <= -1.5)),
              f"gathered {label}: hairline bins are the -2 root-tint sentinel")
    g = pony_cx["guides"]
    fr = pony_cx["free"]
    _arc = np.linalg.norm(np.diff(g, axis=1), axis=2).sum(axis=1)
    _tidx = np.array([int(np.max(np.nonzero(f <= 0)[0])) if (f <= 0).any() else 0 for f in fr])
    _long = [i for i in range(len(g)) if _arc[i] > 0.08 and _tidx[i] + 2 < g.shape[1]]
    mid = np.array([g[i, _tidx[i] + (g.shape[1] - _tidx[i]) // 2] for i in _long])
    end = np.array([g[i, -1] for i in _long])
    tail = np.concatenate([g[i, _tidx[i] + 1:] for i in _long])
    _tw = float(np.percentile(mid[:, 0], 95) - np.percentile(mid[:, 0], 5))
    _td = float(np.percentile(mid[:, 2], 95) - np.percentile(mid[:, 2], 5))
    _ew = float(np.percentile(end[:, 0], 95) - np.percentile(end[:, 0], 5))
    check(float(np.median(tail[:, 2])) <= -0.05 and float(np.abs(tail[:, 0]).max()) <= 0.06
          and _td / max(_tw, 1e-9) >= 0.5 and _ew < _tw,
          f"gathered ponytail: round tapering tail behind the neck "
          f"(depth/width {_td / max(_tw, 1e-9):.2f}, x width mid {_tw * 1000:.0f} "
          f"-> end {_ew * 1000:.0f} mm)")
    tu_b = np.array(bun_recipe["tie_u"], float)
    tu_b = tu_b / np.linalg.norm(tu_b)
    nT = tu_b / bun_cx["skull"]["r"]
    nT = nT / np.linalg.norm(nT)
    e1 = np.cross(nT, [1.0, 0, 0]); e1 /= np.linalg.norm(e1)
    e2 = np.cross(nT, e1)
    T = bun_cx["skull"]["c"] + tu_b * bun_cx["skull"]["r"]
    g = bun_cx["guides"]; fr = bun_cx["free"]
    _arcb = np.linalg.norm(np.diff(g, axis=1), axis=2).sum(axis=1)
    _idx = np.array([int(np.max(np.nonzero(f <= 0)[0])) if (f <= 0).any() else 0 for f in fr])
    coil = np.concatenate([g[i, _idx[i] + 1:] for i in range(len(g))
                           if _arcb[i] > 0.08 and _idx[i] + 1 < g.shape[1]])
    rel = coil - T
    width = max(float(np.percentile(rel @ e1, 97) - np.percentile(rel @ e1, 3)),
                float(np.percentile(rel @ e2, 97) - np.percentile(rel @ e2, 3)))
    depth = float(np.percentile(rel @ nT, 97) - np.percentile(rel @ nT, 3))
    check(0.040 <= width <= 0.090 and 0.020 <= depth <= 0.065,
          f"gathered bun: volume width {width * 1000:.0f} mm, depth {depth * 1000:.0f} mm in the tie basis")
    check(len(pony_cx["guides"]) <= 2000 and gen.GATHERED_OVERRIDES["points"] <= 32
          and len(pony_cx["guides"][0]) == gen.GATHERED_OVERRIDES["points"],
          f"gathered cost budget: {len(pony_cx['guides'])} guides (<=2000) x {len(pony_cx['guides'][0])} points")


def _small_gathered_build_req(request):
    """Small synthetic gathered build from a full request dict (style-name
    requests included); see _small_gathered_build for the path."""
    import hair_reference_render as hrr

    recipe = gen.resolve_recipe(dict(request))
    recipe["lods"] = [{"max_distance_m": 0.6, "strands": 2000, "physics": True, "gravity": True},
                      {"max_distance_m": None, "strands": 500, "physics": False}]
    data = _synthetic_evaluated(recipe["style"], recipe["tie_u"])
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "hair.cxrhair")
        guides, free, _stats, _frozen = gen.build_gathered_guides(data, hb.MannequinHead(), recipe)
        gen.build_gathered_cxrhair(recipe, hb.MannequinHead(), path, guides, free, frozen=_frozen)
        return recipe, hrr.load_cxrhair(path), hashlib.sha256(open(path, "rb").read()).hexdigest()


def test_gathered_style_names():
    """generate-14 (styles added in generate-13): low_ponytail/low_bun are selectable by style name + seed
    (no description needed), agree-checked against any description, build
    byte-identically twice, and are off for every shipped actor."""
    check(hg.STYLES["low_ponytail"]["tie"] == (0.0, -0.10, -0.99)
          and hg.STYLES["low_bun"]["tie"] == (0.0, -0.38, -0.925) and hg.STYLES["low_bun"]["bun"],
          "style names: low_ponytail/low_bun style records carry the low ties")
    for name, style in (("low_ponytail", "ponytail"), ("low_bun", "bun")):
        r = gen.resolve_recipe({"version": 1, "avatar": SS["avatar"], "style": name, "seed": 11})
        check(r["kind"] == "gathered" and r["style"] == style and r["tie_height"] == "low"
              and r["style_name"] == name and r["seed"] == 11,
              f"style names: {name} + seed resolves to {style}/low gathered recipe")
        _r1, _cx1, sha1 = _small_gathered_build_req(
            {"version": 1, "avatar": SS["avatar"], "style": name, "seed": 11})
        _r2, _cx2, sha2 = _small_gathered_build_req(
            {"version": 1, "avatar": SS["avatar"], "style": name, "seed": 11})
        check(sha1 == sha2, f"style names: {name} seeded small build is byte-identical across replays")
    for bad_req, label in (
        ({"version": 1, "avatar": SS["avatar"], "style": "low_bun", "seed": 7,
          "description": "long straight light brown hair pulled back into a low ponytail"},
         "low_bun name with ponytail description"),
        ({"version": 1, "avatar": SS["avatar"], "style": "low_ponytail", "seed": 7,
          "description": "long straight light brown hair pulled back into a mid-height ponytail"},
         "low_ponytail name with mid tie description"),
        ({"version": 1, "avatar": SS["avatar"], "style": "mohawk", "seed": 7}, "unknown style name"),
        ({"version": 1, "avatar": SS["avatar"], "style": "low_bun"}, "style name without seed"),
    ):
        try:
            gen.resolve_recipe(bad_req)
            check(False, f"style names rejected: {label}")
        except ValueError:
            check(True, f"style names rejected: {label}")
    root = os.path.abspath(os.path.join(HERE, *[".."] * 5))
    entries = json.load(open(os.path.join(
        root, "apps/ui-xr/public/generated-humanoids/strand-hair.json")))
    check(all("low_ponytail" not in str(v) and "low_bun" not in str(v) for v in entries.values()),
          "style names: off for every shipped actor (no shipped strand-hair entry uses them)")


def main():
    test_short_frontal_scale()
    test_short_child_width_taper()
    test_short_taper()
    test_matrix_recipes()
    test_long_back_envelope()
    test_a1_ss_params_and_crop_preserved()
    test_short_family()
    test_gathered_command_keeps_a_negative_tie_point()
    test_gathered_family()
    test_gathered_style_names()
    test_coherent_curl_helper()
    test_aliases_and_reordering()
    test_seed_and_colour_propagation()
    test_unsupported_rejected()
    test_independence_from_hairbox_state()
    test_shared_writer_and_json_encoding()
    test_part_endpoint_transition()
    test_straight_outline_smoothness()
    test_straight_generated_metrics()
    test_short_crown_field()
    test_deterministic_small_builds()
    if FAILS:
        print(f"\n{len(FAILS)} check(s) failed")
        sys.exit(1)
    print("\nall generate checks passed")


if __name__ == "__main__":
    main()
