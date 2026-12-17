#!/usr/bin/env python3
"""Unified seeded strand-hair entry point: one request compiler, shared writer/finisher.

    mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/generate.py <request.json> --out <dir>

Request:
    {"version": 1, "avatar": "<glb path>", "description": "<hair description>",
     "seed": 7, "color": "#927a5e"}

Straight hair is composed from independent axes (see _compile_straight_axes), validated
against the tracked playbook lexicon and the existing interpreter:

    texture  straight only
    length   shoulder-length (shoulder/collarbone/lob) or long (long/chest)
    part     side (side part/parting, parted on the side) or
             centre aliases (center/centre/middle part, parted in the middle)
    colour   a colour named or hex-coded in the description, overridden by request.color
    seed     an explicit nonnegative integer

Case, spacing and hyphens are normalized. Missing or contradictory axes and unsupported
modifiers (curls/waves, fringe/bangs, fades, volume words, swept-back/pull-back and every
gathered form such as ponytail/bun/tied back) are rejected with a ValueError.

The one preserved non-straight description is the A1 crop:
  * "short tapered crop with close sides and a short nape" -> strand-hair/short_cut.py
    CUTS["crop"], grown on the same Hairbox head frame.

Long straight hair records drape=back in the resolved recipe: the existing
style front rows at Y>=0 and back rows above Y=-0.10 are kept, and the generic
canonical front_below_equator / back_below_nape silhouette rows below are
appended, then supplied to hb.build(envelope=...) so the bulk falls down the
back at head-metre scale (hair_groom scales the tables per axis). Shoulder and
crop recipes carry no drape/envelope and are unchanged.

Straight defaults are the generic A1 shipped-bob effective parameters (300 guides,
20 points, 40k/10k/2.5k LOD children, volume .008, hairline multiplier .7, part
half-width .0008, clump .10, frizz .0012), independent of any actor. The tracked
playbook.json beside this file is loaded directly (HAIRBOX_STATE is ignored), priors
are always empty, learning is off and exactly one build iteration runs, so a build
cannot depend on mutable learned state. Part position and pull-back come from the
existing hair_groom style defaults via hairbox.initial_params.

Both paths write through bake_hair.write_cxrhair and finish through
ship_strand_hair.finish (straight: smooth 25, clearance 0.0025 m, frizz 0.0012;
crop: smooth 0, clearance 0.0004 m, frizz from CUTS). Unbounded LOD distance stays
binary infinity in the .cxrhair and is JSON null in manifests, which are serialized
with allow_nan=False. No existing .cxrhair is ever loaded, and no actor name selects
a style. Each output directory holds hair.cxrhair, manifest.json and strand-hair.json.
"""
import argparse
import copy
import hashlib
import json
import math
import os
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
HAIR_DIR = os.path.dirname(HERE)
STRAND_DIR = os.path.join(HAIR_DIR, "strand-hair")
for _p in (HERE, HAIR_DIR, STRAND_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import numpy as np  # noqa: E402

import avatar as av_mod  # noqa: E402
import bake_hair as bh  # noqa: E402
import hair_groom as hg  # noqa: E402
import hairbox as hb  # noqa: E402
import interpret as interp_mod  # noqa: E402
import ship_strand_hair as ship  # noqa: E402
import short_cut as sc  # noqa: E402

GENERATOR_VERSION = "generate-2"
CROP_DESCRIPTION = "short tapered crop with close sides and a short nape"
CROP_FINISHING = {"smooth": 0, "clearance_m": 0.0004, "frizz": None}  # frizz resolved from CUTS["crop"]

# Generic straight defaults: the effective A1 shipped-bob parameters, actor-independent.
STRAIGHT_CLUMP = 0.10  # shipped binary value; the historical raw manifest records 0.35
STRAIGHT_FINISHING = {"smooth": 25, "clearance_m": 0.0025, "frizz": 0.0012}
STRAIGHT_LODS = [
    {"gravity": True, "max_distance_m": 0.6, "physics": True, "strands": 40000},
    {"gravity": False, "max_distance_m": 2.0, "physics": True, "strands": 10000},
    {"max_distance_m": None, "physics": False, "strands": 2500},
]
STRAIGHT_OVERRIDES = {
    "frizz": 0.0012,
    "guides": 300,
    "hairline_mul": 0.7,
    "part_half": 0.0008,
    "points": 20,
    "volume": 0.008,
}
_PLAYBOOK_PATH = os.path.join(HERE, "playbook.json")

# Generic long-hair back drape (A5): canonical head-metre silhouette rows appended
# below the existing style rows. These are style-description parameters consumed
# by hair_groom._profile/groom per-axis scaling; no actor/body coordinates enter.
LONG_FRONT_BELOW_EQUATOR = [
    [-0.035, 0.030],
    [-0.080, -0.015],
    [-0.120, -0.060],
    [-0.160, -0.090],
    [-0.200, -0.108],
    [-0.250, -0.120],
    [-0.360, -0.120],
]
LONG_BACK_BELOW_NAPE = [
    [-0.100, -0.140],
    [-0.180, -0.150],
    [-0.260, -0.155],
    [-0.360, -0.150],
]


def _long_back_envelope(style):
    """Effective front/back envelope for drape=back: keep the style's front rows
    at Y>=0 and its back rows above Y=-0.10, append the generic back rows below.
    Half-width is deliberately not supplied, so the style half-width is kept."""
    st = hg.STYLES[style]
    front = [[float(y), float(v)] for y, v in st["front"] if y >= 0]
    front += copy.deepcopy(LONG_FRONT_BELOW_EQUATOR)
    back = [[float(y), float(v)] for y, v in st["back"] if y > -0.10]
    back += copy.deepcopy(LONG_BACK_BELOW_NAPE)
    return {"front": front, "back": back}

# Tokens that name a gathered style without naming a playbook style phrase. Several are
# interpreter filler words ("tied", "back"), so they need this explicit gate.
_GATHERED_TOKENS = {"gathered", "tied", "tie", "ponytail", "pony", "bun", "knot", "updo",
                    "braid", "braids", "braided", "plait", "plaits"}
_LENGTH_WORDS = {"shoulder": "shoulder", "long": "long"}


def _normalize(description):
    text = " " + description.lower().replace("-", " ").replace("_", " ") + " "
    return " ".join(text.split()).strip(" .")


def _norm_text(description):
    return " " + " ".join(str(description).lower().replace("-", " ").replace("_", " ").split()) + " "


def _phrase_norm(phrase):
    return " ".join(str(phrase).lower().replace("-", " ").replace("_", " ").split())


def _phrase_hits(text, phrases):
    """Normalized phrases present in normalized text, longest first."""
    hits = []
    for phrase in phrases:
        p = _phrase_norm(phrase)
        if p and re.search(r"(?<![a-z])" + re.escape(p) + r"(?![a-z])", text):
            hits.append(p)
    return sorted(set(hits), key=lambda p: (-len(p), p))


def _load_tracked_playbook():
    """The playbook.json tracked beside this file. HAIRBOX_STATE is never consulted."""
    with open(_PLAYBOOK_PATH, encoding="utf-8") as f:
        return json.load(f)


def _jsonable(value):
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, np.ndarray):
        return [_jsonable(v) for v in value.tolist()]
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating, float)):
        f = float(value)
        if math.isinf(f):
            return None  # unbounded LOD distance: JSON null (binary infinity is untouched)
        if math.isnan(f):
            raise ValueError("non-finite NaN value cannot be recorded in a manifest")
        return f
    return value


def _validate_seed(request):
    if "seed" not in request or request.get("seed") is None:
        raise ValueError("request.seed is required: an explicit nonnegative integer")
    seed = request["seed"]
    if not isinstance(seed, int) or isinstance(seed, bool):
        raise ValueError(f"request.seed must be an int, got {seed!r}")
    if seed < 0:
        raise ValueError(f"request.seed must be nonnegative, got {seed}")
    return seed


def _validate_color_override(request):
    color = request.get("color")
    if color is None:
        return None
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(color)):
        raise ValueError(f"request.color must be #rrggbb, got {color!r}")
    return str(color).lower()


def _category_hits(text, categories):
    """Category -> hits, longest phrase first, overlapping phrases counted once.

    This is the interpreter's longest-phrase rule made explicit per category: e.g.
    "very long" is one very-long hit, not a long hit plus a very-long hit, while
    "long shoulder-length" keeps two non-overlapping length hits (contradictory).
    """
    found = []
    for name, phrases in categories.items():
        for phrase in phrases:
            p = _phrase_norm(phrase)
            for m in re.finditer(r"(?<![a-z])" + re.escape(p) + r"(?![a-z])", text):
                found.append((m.start(), m.end(), name, p))
    found.sort(key=lambda t: (-(t[1] - t[0]), t[0], t[2]))
    taken, out = [], {}
    for start, end, name, p in found:
        if any(start < e and s < end for s, e in taken):
            continue
        taken.append((start, end))
        out.setdefault(name, [])
        if p not in out[name]:
            out[name].append(p)
    return out


def _distinct_colours(text, lexicon_color):
    """Distinct resolved colour hexes named in the text (overlapping phrases counted once)."""
    found = []
    for phrase, hex_value in lexicon_color.items():
        p = _phrase_norm(phrase)
        for m in re.finditer(r"(?<![a-z])" + re.escape(p) + r"(?![a-z])", text):
            found.append((m.start(), m.end(), p, hex_value))
    found.sort(key=lambda t: (-(t[1] - t[0]), t[0]))
    taken, hexes = [], set()
    for start, end, _p, hex_value in found:
        if any(start < e and s < end for s, e in taken):
            continue
        taken.append((start, end))
        hexes.add(hex_value.lower())
    return hexes


def _compile_straight_axes(description, playbook, interp, color_override):
    """Validate the supported straight axes and return canonical resolved axes.

    Raises ValueError naming the offending axis for missing/contradictory axes and for
    unsupported modifiers. Detection uses the tracked playbook lexicon; `interp` is the
    existing interpreter's reading of the same text and must agree with it.
    """
    lex = playbook["lexicon"]
    text = _norm_text(description)
    tokens = set(re.findall(r"[a-z]+", text))

    # Texture: straight only. Curl groups and non-straight textures are unsupported.
    texture_hits = {name: _phrase_hits(text, [name]) for name in lex.get("texture", {})}
    curl_hits = {kind: _phrase_hits(text, spec["words"]) for kind, spec in lex.get("curl", {}).items()}
    curl_hits = {k: v for k, v in curl_hits.items() if v}
    if curl_hits:
        raise ValueError(f"unsupported curl modifier {sorted(curl_hits)}: only straight texture is supported")
    straight_hits = texture_hits.get("straight", [])
    other_texture = sorted(name for name, hits in texture_hits.items() if name != "straight" and hits)
    if other_texture:
        raise ValueError(f"unsupported texture {other_texture}: only straight texture is supported")
    if not straight_hits:
        raise ValueError("missing texture axis: description must state straight hair")

    # Length: exactly one of the shoulder/long playbook categories.
    length_hits = _category_hits(text, {name: spec["words"] for name, spec in lex["length"].items()})
    if not length_hits:
        raise ValueError("missing length axis: description must state shoulder-length or long hair")
    if len(length_hits) > 1:
        raise ValueError(f"contradictory length axes {sorted(length_hits)}: state exactly one of shoulder-length, long")
    length = next(iter(length_hits))
    if length not in _LENGTH_WORDS:
        raise ValueError(f"unsupported length {length!r}: supported lengths are shoulder-length and long")

    # Part: exactly one of side-part / center-part. An explicit part_side phrase is a side part.
    style_hits = {name: _phrase_hits(text, words) for name, words in lex["style"].items()}
    style_hits = {k: v for k, v in style_hits.items() if v}
    part_side_hits = {name: _phrase_hits(text, words) for name, words in lex.get("part_side", {}).items()}
    part_side_hits = {k: v for k, v in part_side_hits.items() if v}
    side_hits = bool(style_hits.get("side-part")) or bool(part_side_hits)
    center_hits = bool(style_hits.get("center-part"))
    if side_hits and center_hits:
        raise ValueError("contradictory part axes: state either a side part or a center part, not both")
    if not side_hits and not center_hits:
        raise ValueError("missing part axis: description must state a side part or a center/centre/middle part")
    part = "side" if side_hits else "center"
    other_styles = sorted(s for s in style_hits if s not in ("side-part", "center-part"))
    if other_styles:
        raise ValueError(f"unsupported style modifier {other_styles}: only a side or center part is supported")
    if interp.get("pull_back") is not None:
        raise ValueError("unsupported pull-back modifier: gathered/swept-back requests are not supported")

    # Unsupported modifiers carried by the interpreter.
    if interp.get("fringe"):
        raise ValueError(f"unsupported fringe modifier {interp['fringe']!r}: fringe/bangs requests are not supported")
    if interp.get("fade"):
        raise ValueError("unsupported fade modifier: fade/taper requests are not supported")
    if interp.get("tie_u") is not None:
        raise ValueError("unsupported gathered modifier: tied/ponytail requests are not supported")
    if tokens & _GATHERED_TOKENS:
        raise ValueError(f"unsupported gathered modifier {sorted(tokens & _GATHERED_TOKENS)}: gathered requests are not supported")
    volume_hits = _phrase_hits(text, list(lex.get("volume", {})))
    if volume_hits or interp.get("volume") is not None:
        raise ValueError(f"unsupported volume modifier {volume_hits}: volume is fixed by the straight defaults")
    # A hex colour in the description tokenizes into letter fragments the interpreter
    # reports as unknown words; those fragments belong to the colour axis, not a modifier.
    hex_codes = re.findall(r"#[0-9a-f]{6}", str(description).lower())
    unknown = [w for w in interp.get("unknown_words", []) if not any(w in code for code in hex_codes)]
    if unknown:
        raise ValueError(f"unsupported or unrecognized words {unknown} in description")
    if interp.get("wave"):
        raise ValueError("unsupported non-straight texture: only straight texture is supported")

    # Interpreter agreement: the axes above are what the build will actually use.
    expected_style = "side-part" if part == "side" else "center-part"
    if interp.get("style") != expected_style:
        raise ValueError(f"part axis {part!r} does not resolve to style {expected_style!r} (interpreter read {interp.get('style')!r})")
    if not interp.get("length_stated") or interp.get("length") != length:
        raise ValueError(f"length axis {length!r} does not match the interpreter reading {interp.get('length')!r}")
    spec = lex["length"][length]
    if interp.get("floor") != spec["floor"] or interp.get("hem") != spec.get("hem", 0.04):
        raise ValueError("length floor/hem do not match the playbook length specification")

    # Colour: hex in the description, else the named playbook colour, else the request override.
    desc_hex = re.search(r"#[0-9a-f]{6}", str(description).lower())
    desc_hex = desc_hex.group(0) if desc_hex else None
    named = _distinct_colours(text, lex["color"])
    if len(named) > 1:
        raise ValueError(f"contradictory colour axes {sorted(named)}: state exactly one colour")
    named_colour = next(iter(named)) if named else None
    if desc_hex and named_colour and desc_hex != named_colour and color_override is None:
        raise ValueError(f"contradictory colour axes: description hex {desc_hex} vs named colour {named_colour}")
    if color_override is not None:
        colour, colour_source = color_override, "request_override"
    elif desc_hex:
        colour, colour_source = desc_hex, "description_hex"
    elif named_colour:
        colour, colour_source = named_colour, "description_colour"
    else:
        raise ValueError("missing colour axis: name a colour in the description or set request.color")
    if not re.fullmatch(r"#[0-9a-f]{6}", colour):
        raise ValueError(f"resolved colour must be #rrggbb, got {colour!r}")

    axes = {
        "texture": "straight",
        "length": length,
        "part": part,
        "color": colour,
        "color_source": colour_source,
    }
    if length == "long":
        axes["drape"] = "back"
    if part_side_hits:
        axes["part_side"] = sorted(part_side_hits)[0]
    return axes, expected_style


def resolve_recipe(request):
    """Request -> deterministic resolved recipe. The tracked playbook is the only file read."""
    if not isinstance(request, dict):
        raise ValueError("request must be a JSON object")
    if request.get("version", 1) != 1:
        raise ValueError(f"unsupported request version {request.get('version')!r} (expected 1)")
    if not request.get("avatar"):
        raise ValueError("request.avatar is required")
    description = request.get("description")
    if not description or not str(description).strip():
        raise ValueError("request.description is required")
    if not isinstance(description, str):
        raise ValueError(f"request.description must be a string, got {description!r}")
    seed = _validate_seed(request)
    color_override = _validate_color_override(request)
    normalized = _normalize(description)
    base = {"seed": seed, "color": color_override, "description": str(description)}
    if normalized == _normalize(CROP_DESCRIPTION):
        cut = dict(sc.CUTS["crop"])
        finishing = dict(CROP_FINISHING)
        finishing["frizz"] = cut["frizz"]
        recipe = dict(base)
        recipe.update({
            "kind": "crop",
            "cut": "crop",
            "cut_params": cut,
            "points": sc.POINTS,
            "children": sc.CHILDREN,
            "lods": [{"strands": k, "segments": seg, "width_scale": wide,
                      "max_distance_m": None if far == float("inf") else far, "dynamics": 1.0}
                     for k, seg, wide, far in sc.LODS],
            "base_width_m": 0.00019,
            "tip_width": 0.3,
            "clump": cut["clump"],
            "frizz": cut["frizz"],
            "skull_radius_scale": 0.92,
            "hairline_bins": [-2.0] * 16,
            "finishing": finishing,
        })
        return recipe
    playbook = _load_tracked_playbook()
    interp = interp_mod.interpret(str(description), playbook)
    axes, style = _compile_straight_axes(str(description), playbook, interp, color_override)
    envelope = _long_back_envelope(style) if axes.get("drape") == "back" else None
    recipe = dict(base)
    recipe.update({
        "kind": "straight",
        "axes": axes,
        "drape": axes.get("drape"),
        "envelope": envelope,
        "style": style,
        "length": axes["length"],
        "floor": interp["floor"],
        "hem": interp["hem"],
        "color": axes["color"],
        "interpretation": _jsonable(interp),
        "lods": copy.deepcopy(STRAIGHT_LODS),
        "overrides": dict(STRAIGHT_OVERRIDES),
        "clump": STRAIGHT_CLUMP,
        "finishing": dict(STRAIGHT_FINISHING),
        "iterations": 1,
        "learning": False,
        "prior_used": False,
        "playbook": "playbook.json (tracked beside generate.py; HAIRBOX_STATE ignored)",
        "generic_defaults": "A1 shipped-bob effective parameters, actor-independent",
    })
    return recipe


def bob_params(recipe, playbook, priors=None):
    """Resolve straight build parameters: one iteration, no priors, learning disabled.

    `priors` is accepted for call-site compatibility but never used: learned priors are
    deliberately not consulted, so HAIRBOX_STATE cannot change a build.
    """
    req = {"description": recipe["description"], "lods": recipe["lods"],
           "overrides": dict(recipe["overrides"])}
    interp = interp_mod.interpret(recipe["description"], playbook)
    p, key, _had_prior = hb.initial_params(req, playbook, {}, interp)
    p["seed"] = int(recipe["seed"])
    if recipe.get("color"):
        p["color"] = recipe["color"]
    p["clump"] = float(recipe["clump"])
    p.pop("_budget", None)
    return p, interp, key, False


def _resolve_avatar(request, request_path):
    raw = str(request["avatar"])
    if os.path.isabs(raw):
        return raw
    candidates = [os.path.abspath(raw),
                  os.path.join(os.path.dirname(os.path.abspath(request_path)), raw),
                  os.path.join(HERE, *[".."] * 5, raw)]
    for c in candidates:
        if os.path.exists(c):
            return os.path.abspath(c)
    return os.path.abspath(raw)


def _load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def generate(request_path, out_dir):
    t0 = time.time()
    # Deterministic build regardless of shell env used for hairbox A/B experiments.
    for var in ("NOMESH", "NOSHELL", "NOGROOMSHELL"):
        os.environ.pop(var, None)
    request = _load_json(request_path)
    recipe = resolve_recipe(request)
    avatar_path = _resolve_avatar(request, request_path)
    if not os.path.exists(avatar_path):
        raise SystemExit(f"avatar not found: {avatar_path}")
    avatar_bytes = open(avatar_path, "rb").read()
    avatar_sha = hashlib.sha256(avatar_bytes).hexdigest()

    head = av_mod.intake(avatar_path)
    attach = hb._attach(head)
    head_to_model = np.array(attach["head_local_to_glb"], float)
    glb = ship.Glb(avatar_path)
    bone, bind, triangles = ship.head_of(glb, head_to_model)
    head_local_to_bone = [round(float(x), 6) for x in (bind @ head_to_model).flatten()]

    os.makedirs(out_dir, exist_ok=True)
    raw_path = os.path.join(out_dir, "_raw.cxrhair")
    build_params = {}
    counts = {}
    lifted = None
    try:
        if recipe["kind"] in ("straight", "bob"):
            playbook = _load_tracked_playbook()
            p, interp, prior_key, had_prior = bob_params(recipe, playbook, {})
            if recipe.get("color"):
                p["color"] = recipe["color"]
            req_hb = {"description": recipe["description"], "avatar": avatar_path,
                      "lods": recipe["lods"], "overrides": dict(recipe["overrides"])}
            envelope = copy.deepcopy(recipe.get("envelope")) if recipe.get("envelope") else None
            built = hb.build(p, req_hb, head, raw_path, envelope=envelope)
            build_params = {"params": _jsonable({k: p[k] for k in sorted(p)}),
                            "drape": recipe.get("drape"), "envelope": _jsonable(envelope),
                            "interpretation": _jsonable(interp), "prior_key": prior_key,
                            "prior_used": bool(had_prior), "built_radii_m": _jsonable(built["radii"]),
                            "intent": _jsonable(built.get("intent"))}
            counts = {"guides": int(built["guides"]), "children": int(built["children"]),
                      "lods": _jsonable(built["lods"])}
            fin = recipe["finishing"]
            data, lifted = ship.finish(open(raw_path, "rb").read(), triangles,
                                        fin["frizz"], fin["smooth"], fin["clearance_m"])
        else:
            cut = dict(recipe["cut_params"])
            rng = np.random.default_rng(int(recipe["seed"]))
            points, children, info = sc.build_crop(glb, triangles, head_to_model, cut, rng)
            radii = np.array(head.radii, float)
            shell = hg.build_shell(head.head_vertices, head.head_triangles, radii,
                                   (0.0, 0.0, 0.0), inset=hb.SHELL_INSET)
            # Legacy 0.92 radius correction on the SKUL radii, SHEL k unchanged (as short_cut packed it).
            skull = hg.ShellSkull(radii * recipe["skull_radius_scale"], (0.0, 0.0, 0.0), shell.k)
            bh.write_cxrhair(raw_path, points, children, sc.bake_lods(), recipe["base_width_m"],
                             recipe["tip_width"], recipe["clump"], recipe["frizz"],
                             skull=(skull, np.array(recipe["hairline_bins"], float), 0.9))
            build_params = {"cut": cut, "info": info,
                            "intake_radii_m": _jsonable(radii),
                            "skull_radii_m": _jsonable(radii * recipe["skull_radius_scale"])}
            counts = {"guides": int(info["guides"]), "children": int(info["children"]),
                      "points": int(recipe["points"])}
            fin = recipe["finishing"]
            data, lifted = ship.finish(open(raw_path, "rb").read(), triangles,
                                        fin["frizz"], fin["smooth"], fin["clearance_m"])
    finally:
        if os.path.exists(raw_path):
            os.remove(raw_path)

    artifact_sha = hashlib.sha256(data).hexdigest()
    with open(os.path.join(out_dir, "hair.cxrhair"), "wb") as f:
        f.write(data)
    entry = {
        "file": "hair.cxrhair",
        "color": recipe.get("color") or build_params.get("params", {}).get("color"),
        "headBone": bone,
        "headLocalToBone": head_local_to_bone,
        "source": (f"generate.py ({GENERATOR_VERSION}) straight compiled from the text request: {recipe['description']}"
                   if recipe["kind"] in ("straight", "bob") else
                   f"generate.py ({GENERATOR_VERSION}) short_cut.py crop, grown on the actor's own head"),
    }
    with open(os.path.join(out_dir, "strand-hair.json"), "w", encoding="utf-8") as f:
        json.dump({os.path.basename(avatar_path): entry}, f, indent=2, allow_nan=False)
        f.write("\n")
    manifest = {
        "generator": {"name": "hairbox/generate.py", "version": GENERATOR_VERSION,
                      "writer": "bake_hair.write_cxrhair", "finisher": "ship_strand_hair.finish"},
        "request": request,
        "recipe": _jsonable(recipe),
        "seed": int(recipe["seed"]),
        "avatar": {"path": avatar_path, "sha256": avatar_sha, "bytes": len(avatar_bytes)},
        "intake": _jsonable(getattr(head, "sources", {})),
        "head_transform": {"attach": _jsonable(attach), "head_local_to_bone": head_local_to_bone,
                           "head_bone": bone},
        "build": build_params,
        "finishing": _jsonable(recipe["finishing"]),
        "lifted_points": lifted,
        "counts": counts,
        "artifact": {"file": "hair.cxrhair", "bytes": len(data), "sha256": artifact_sha},
        "entry": entry,
        "elapsed_seconds": round(time.time() - t0, 3),
    }
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1, allow_nan=False)
        f.write("\n")
    print(json.dumps({"kind": recipe["kind"], "guides": counts["guides"],
                      "children": counts["children"], "bytes": len(data),
                      "sha256": artifact_sha, "lifted_points": lifted,
                      "elapsed_seconds": manifest["elapsed_seconds"]}))
    return manifest


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("request")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    generate(args.request, args.out)


if __name__ == "__main__":
    main()
