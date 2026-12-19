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

The non-straight descriptions are the short family from strand-hair/short_cut.py
CUTS, grown on the same Hairbox head frame via sc.build_crop (case, spacing and
hyphens normalized; colour resolved from the tracked playbook vocabulary or a
hex code in the description, with request.color taking precedence):
  * "short tapered crop with close sides and a short nape" -> CUTS["crop"]
    (aliases: "short tapered crop", "tapered crop", "short crop")
  * "short side-swept hair with tapered sides" -> CUTS["side-swept"]
    (aliases: "short side swept hair/cut", "side swept hair/cut", "short side swept")
  * "short tightly coiled hair with tapered sides" -> CUTS["coils"]
    (aliases: "short tightly coiled hair", "tightly coiled hair", "short tight coils",
    "tight coils/curls", "short coils/coiled hair")
Missing or contradictory colour/cut/texture axes, mixed long/short requests,
unsupported modifiers (fringe, fade, volume, part, swept-back) and gathered
styles are rejected with a ValueError.

Since generate-7 the straight part styles close the part at the crown in the
growth field itself (hair_groom PART_TRANSITION): inside a bounded strip
around the posterior part endpoint -> whorl-centre segment the lateral part
force is diminished and the tangent field rotates into posterior fall plus a
near-centre whorl swirl, with eleven staggered transition roots on the segment.
The short family is unchanged by that straight-only mechanism.

Since generate-8 the short family crown core is coherent (short_cut CROWN):
roots within 8 mm of the fitted whorl (the anatomical reference projected
onto the actor's own scalp) comb along one crossing stream instead of
radially away from the centre, blending into tangential flow and back to
the original outer comb by 30 mm. Straight recipes are unchanged.

Since generate-11 the gathered styles are built by Blender's own hair
nodes (gathered_nodes.py, found by the shared OPENCLINXR_BLENDER lookup)
and exported through the same writer/finisher: scalp guides slerp from
their roots to one tie point on the head, the tail (or bun, rolled with
the bundled Roll Hair Curves) is filled by Interpolate/Clump Hair Curves
on a disc at the tie, and this module selects which evaluated strands
become guides (paired scalp+tail strands at the tie, plus the short
hairline and single-front guides), resamples them, and writes the
.cxrhair. The child-collision lift for this family is capped (2.5 mm
total per point, mean-spread) so the Blender shape survives finishing;
other styles keep the historical lift byte-identical.
  * ponytail with tie height high / mid / low from the playbook tie
    lexicon (bare "ponytail" uses the style default tie), e.g. "long
    straight light brown hair pulled back into a mid-height ponytail"
  * bun with tie height high / mid / low (bare "bun" uses the style's
    high tie, "top knot" is high), e.g. "long straight light brown hair
    in a low bun"
Gathered writer defaults: clump 0.12, frizz 0.0012, 28 points, part_dot
0.5, width_mul 2.5; under 2,000 guides, under 2 MB. Texture defaults to
straight and length defaults to long when unstated (the adjustment
interpret.py already makes for these styles); a stated part, fringe,
fade, curl/wave texture, volume word, braid/updo, short/chin length or
a second gathered style is rejected. The .cxrhair format has no
hair-tie object: the gather point is covered by the tight bundle every
guide passes through at the tie, and the tail or coil starts at that
bundle. Every gathered build is validated before finishing
(validate_gathered): at least 90% of guides must pass within 30 mm of
the tie point immediately after their tie point, or the build is
refused. Straight and short recipes are unchanged by this family.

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
short cuts: smooth 0, clearance 0.0004 m, frizz from the recipe). The coils cut
is composed (A9): short_cut growth runs with its legacy per-guide curl zeroed,
then the existing Hairbox helical curl (playbook lexicon.curl.tight, spatially
coherent phase, hair_groom.apply_curl) is applied to guides longer than 15 mm
and frizz is 0.0002 m in the recipe, the writer and the finisher. The short
family grows on the opt-in extended head+posterior-neck surface
(ship_strand_hair.short_head_surface, same surface for growth, clearance and
finishing; straight paths keep the default head surface) with the shared
ear-to-nape taper recorded in short_cut.TAPER. Since generate-5 the short
family also writes per-child width scales (short_cut.child_width_scales,
the A15 rule in TAPER) through the existing width-pad channel; the child
tuples themselves are unchanged. Since generate-6 the short family resolves
ONE outline per actor from the original head surface with the A16 frontal
constraint (short_cut.frontal_measurement: vault = max(Y) - eye_y on the
original surface, frontScale = min(1.0, (2/3)*vault/0.071) applied to the six
eye-relative rows at 0-58 deg, ear-relative rows from 63 deg preserved); that
same resolved outline feeds extended-surface selection, growth and widths,
and the measured vault/scale are recorded in the manifest. Unbounded LOD distance stays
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
import shutil
import subprocess
import sys
import tempfile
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
import hair_reference_render as hrr  # noqa: E402
import hairbox as hb  # noqa: E402
import interpret as interp_mod  # noqa: E402
import ship_strand_hair as ship  # noqa: E402
import short_cut as sc  # noqa: E402

GENERATOR_VERSION = "generate-11"
CROP_DESCRIPTION = "short tapered crop with close sides and a short nape"

# Coils composition (A9): the tracked playbook tight-curl parameters are applied
# by the existing hair_groom.apply_curl with its spatially coherent phase
# (hair_groom.py:1011) instead of short_cut's independent per-guide legacy curl,
# which cancels between neighbouring guides when children blend them. Only
# guides whose uncurlled arc exceeds the minimum are curled, so tapered edges
# keep their short-cut growth; frizz drops to 0.20 mm so the shader frizz no
# longer overwhelms the structured guide curvature.
COILS_FRIZZ_M = 0.0002
COILS_CURL_MIN_ARC_M = 0.015
COILS_PHASE_METHOD = (
    "hair_groom.py:1011 spatial phase: "
    "ph = 2*pi*((2.3*u0+1.7*u2+1.1*u1) % 1.0) + rng.normal(0, 0.35), "
    "radius * rng.uniform(0.85, 1.15), period * rng.uniform(0.92, 1.08), "
    "u = unscaled ShellSkull.unit(root) from hg.build_shell"
)

# Short-family cut phrases (normalized forms: lowercase, hyphens/underscores as
# spaces) mapping onto the tracked strand-hair/short_cut.py CUTS keys. The first
# phrase of each list is its canonical table description.
SHORT_CUTS = {
    "crop": [
        "short tapered crop with close sides and a short nape",
        "short tapered crop with close sides",
        "tapered crop with close sides and a short nape",
        "short tapered crop",
        "tapered crop",
        "short crop",
    ],
    "side-swept": [
        "short side swept hair with tapered sides",
        "side swept hair with tapered sides",
        "short side swept hair",
        "side swept hair",
        "short side swept cut",
        "side swept cut",
        "short side swept",
        "side swept",
    ],
    "coils": [
        "short tightly coiled hair with tapered sides",
        "tightly coiled hair with tapered sides",
        "short tightly coiled hair",
        "tightly coiled hair",
        "short tight coils",
        "tight coils",
        "short tight curls",
        "tight curls",
        "short tight coil",
        "tight coil",
        "short coils",
        "short coiled hair",
        "tightly coiled",
        "coiled hair",
    ],
}
_SHORT_FILLER = {"hair", "cut", "haircut", "with", "and", "a", "the", "in", "on",
                 "color", "colour"}
_SHORT_LONG_TOKENS = {"long", "shoulder", "collarbone", "lob", "chest", "waist",
                      "hip", "chin", "jaw", "length", "pixie", "bob"}
_SHORT_LONG_PHRASES = ["very long", "mid back", "back length", "above the ears",
                       "ear length"]
_SHORT_PART_TOKENS = {"part", "parting", "parted", "center", "centre", "middle", "back"}
_SHORT_FRINGE_TOKENS = {"fringe", "bangs", "bang"}
_SHORT_WAVY_TOKENS = {"wavy", "wave", "waves"}
_SHORT_CURL_TOKENS = {"curly", "curls", "coil", "coils", "coiled", "coily", "kinky",
                      "ringlets", "ringlet"}
_SHORT_COIL_EXTRA_TOKENS = {"curly", "coily", "kinky", "ringlets", "ringlet"}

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

# Gathered styles (generate-11): Blender builds the strands
# (gathered_nodes.py); this module selects guides from the evaluated
# strands and writes them with the shared writer. These are the writer
# parameters only (children/width/frizz/points), actor-independent.
# Budget: at most GATHERED_MAX_GUIDES guides x 28 points (under 2 MB
# with the standard 40k/10k/2.5k LOD children). Finishing: ponytail
# tails smooth like the straight family; the bun keeps its rolled shape
# (smooth 0). The child lift is capped for this family (see
# build_gathered_cxrhair) so the Blender shape survives.
GATHERED_OVERRIDES = {
    "clump": 0.12,
    "frizz": 0.0012,
    "part_dot": 0.5,
    "points": 28,
    "width_mul": 2.5,
}
GATHERED_OVERRIDES_BUN = dict(GATHERED_OVERRIDES)
GATHERED_MAX_GUIDES = 2000
GATHERED_PAIRED_GUIDES = 1500     # scalp+tail paired guides target (before shorts/singles)
GATHERED_CENTRE_QUOTA = 80        # midline-crossing scalp guides guaranteed in the selection
GATHERED_EDGE_QUOTA = 120         # hairline-band scalp guides guaranteed in the selection
GATHERED_LIFT_CAP_M = 0.0025      # total child-lift cap for the Blender-shaped guides
GATHERED_FINISHING = {
    "ponytail": {"smooth": 25, "clearance_m": 0.0025, "frizz": 0.0012},
    "bun": {"smooth": 0, "clearance_m": 0.0025, "frizz": 0.0012},
}
_GATHERED_FILLER = {"gathered", "pull", "into", "up"}
_GATHERED_UNSUPPORTED_TOKENS = {"braid", "braids", "braided", "plait", "plaits", "updo"}
# Playbook tie kinds per gathered style: kind -> height label.
_GATHERED_TIE_KINDS = {
    "ponytail": {"high": "high", "mid": "mid", "low": "low"},
    "bun": {"bun-high": "high", "bun-mid": "mid", "bun-low": "low"},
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


def _short_norm(description):
    """Short-family normalization: lowercase, hyphens/underscores as spaces,
    other punctuation dropped, whitespace collapsed. Hex colours survive."""
    text = str(description).lower().replace("-", " ").replace("_", " ")
    text = re.sub(r"[^a-z0-9# ]", " ", text)
    return " ".join(text.split())


def _compile_short(description, playbook, color_override):
    """Validate a short-family description against SHORT_CUTS.

    Returns (canonical cut key, resolved colour, colour source), or None when no
    short-family phrase is present (the caller then applies the straight
    compiler unchanged). A present cut phrase with missing/contradictory axes,
    mixed long/short wording, or unsupported modifiers raises ValueError.
    Colour resolution mirrors the straight axes: request.color override, else a
    hex code in the description, else the tracked playbook colour vocabulary.
    """
    cleaned = _short_norm(description)
    text = " " + cleaned + " "
    hits = {cut: _phrase_hits(text, phrases) for cut, phrases in SHORT_CUTS.items()}
    if re.search(r"(?<![a-z])sideswept(?![a-z])", text):
        hits["side-swept"] = hits.get("side-swept", []) + ["sideswept"]
    hits = {cut: found for cut, found in hits.items() if found}
    if not hits:
        return None
    if len(hits) > 1:
        raise ValueError(f"contradictory cut axes {sorted(hits)}: state exactly one short cut")
    cut_key = next(iter(hits))
    lex = playbook["lexicon"]

    hexes = re.findall(r"#[0-9a-f]{6}", cleaned)
    remainder = cleaned
    for h in hexes:
        remainder = remainder.replace(h, " ")
    if "#" in remainder:
        raise ValueError("malformed colour in description: hex colours must be #rrggbb")
    if re.search(r"[0-9]", remainder):
        raise ValueError("unsupported digits in description (malformed colour or modifier)")
    tokens = set(re.findall(r"[a-z]+", remainder))

    if tokens & _GATHERED_TOKENS:
        raise ValueError(f"unsupported gathered modifier {sorted(tokens & _GATHERED_TOKENS)}: gathered requests are not supported")
    long_phrases = _phrase_hits(text, _SHORT_LONG_PHRASES)
    if (tokens & _SHORT_LONG_TOKENS) or long_phrases:
        raise ValueError("mixed long/short request: state a short cut without a longer length")
    if tokens & _SHORT_FRINGE_TOKENS:
        raise ValueError(f"unsupported fringe modifier {sorted(tokens & _SHORT_FRINGE_TOKENS)}: fringe/bangs requests are not supported")
    if "fade" in tokens or _phrase_hits(text, ["taper fade"]):
        raise ValueError("unsupported fade modifier: fade requests are not supported (tapered sides are the cut itself)")
    volume_hits = _phrase_hits(text, list(lex.get("volume", {})))
    if volume_hits:
        raise ValueError(f"unsupported volume modifier {volume_hits}: volume is fixed by the cut parameters")
    if tokens & _SHORT_PART_TOKENS:
        raise ValueError(f"unsupported part/swept-back modifier {sorted(tokens & _SHORT_PART_TOKENS)}: the short cuts carry no part or swept-back axis")
    if tokens & _SHORT_WAVY_TOKENS:
        raise ValueError("unsupported wave texture: the short cuts are crop, side-swept or coiled only")
    if "straight" in tokens:
        raise ValueError("contradictory texture 'straight': state a short cut (crop, side-swept or coils) without straight")
    if cut_key != "coils" and (tokens & _SHORT_CURL_TOKENS):
        raise ValueError(f"contradictory curl texture {sorted(tokens & _SHORT_CURL_TOKENS)} for cut {cut_key!r}")
    if cut_key == "coils" and (tokens & _SHORT_COIL_EXTRA_TOKENS):
        raise ValueError(f"unsupported curl modifier {sorted(tokens & _SHORT_COIL_EXTRA_TOKENS)} for cut 'coils'")

    named = _distinct_colours(text, lex["color"])
    if len(named) > 1:
        raise ValueError(f"contradictory colour axes {sorted(named)}: state exactly one colour")
    named_colour = next(iter(named)) if named else None
    desc_hexes = sorted(set(hexes))
    if len(desc_hexes) > 1:
        raise ValueError(f"contradictory colour axes: multiple hex colours {desc_hexes} in description")
    desc_hex = desc_hexes[0] if desc_hexes else None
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

    allowed = set(_SHORT_FILLER)
    for phrase in SHORT_CUTS[cut_key]:
        allowed.update(re.findall(r"[a-z]+", phrase))
    allowed.add("sideswept")
    for phrase in lex["color"]:
        allowed.update(re.findall(r"[a-z]+", _phrase_norm(phrase)))
    unknown = sorted(tokens - allowed)
    if unknown:
        raise ValueError(f"unsupported or unrecognized words {unknown} in description")
    return cut_key, colour, colour_source


def _compile_gathered(description, playbook, interp, color_override):
    """Validate a gathered (ponytail/bun) description and resolve its axes.

    Returns None when no ponytail/bun style phrase is present (the caller then
    applies the straight compiler unchanged, which keeps rejecting bare
    tied-back/swept-back and other gathered words). A present gathered style
    with contradictory or unsupported axes raises ValueError.

    Axes: style (exactly one of ponytail, bun), tie height (high/mid/low from
    the playbook tie lexicon, else the hair_groom style default), texture
    (straight; unstated defaults to straight, the only gathered texture),
    length (shoulder/long/very-long; unstated defaults to long, as the
    interpreter already does for these styles), colour (mirrors the straight
    axes). A stated part, fringe, fade, volume word, braid/updo or a second
    gathered style is rejected.
    """
    lex = playbook["lexicon"]
    text = _norm_text(description)
    tokens = set(re.findall(r"[a-z]+", text))
    pony_hits = _phrase_hits(text, lex["style"].get("ponytail", []))
    bun_hits = _phrase_hits(text, lex["style"].get("bun", []))
    if not pony_hits and not bun_hits:
        return None
    if pony_hits and bun_hits:
        raise ValueError("contradictory gathered styles: state exactly one of ponytail, bun")
    style = "ponytail" if pony_hits else "bun"
    if tokens & _GATHERED_UNSUPPORTED_TOKENS:
        raise ValueError(
            f"unsupported gathered modifier {sorted(tokens & _GATHERED_UNSUPPORTED_TOKENS)}: "
            "braids/updos are not supported (ponytail and bun are)")

    # Texture: straight only (unstated = straight, the gathered default).
    curl_hits = {kind: _phrase_hits(text, spec["words"]) for kind, spec in lex.get("curl", {}).items()}
    curl_hits = {k: v for k, v in curl_hits.items() if v}
    if curl_hits:
        raise ValueError(f"unsupported curl modifier {sorted(curl_hits)}: only straight texture is supported")
    other_texture = sorted(name for name in lex.get("texture", {})
                           if name != "straight" and _phrase_hits(text, [name]))
    if other_texture:
        raise ValueError(f"unsupported texture {other_texture}: only straight texture is supported")
    if interp.get("wave"):
        raise ValueError("unsupported non-straight texture: only straight texture is supported")

    # Length: shoulder/long/very-long stated, else the long default.
    length_hits = _category_hits(text, {name: spec["words"] for name, spec in lex["length"].items()})
    if len(length_hits) > 1:
        raise ValueError(f"contradictory length axes {sorted(length_hits)}: state at most one length")
    if length_hits:
        length = next(iter(length_hits))
        if length in ("short", "chin"):
            raise ValueError(f"unsupported length {length!r}: a gathered style needs at least shoulder-length hair")
    else:
        length = "long"

    # Part/fringe/fade/volume: gathered hair is pulled back to the tie with
    # no part or fringe; volume is fixed by the gathered defaults.
    style_hits = {name: _phrase_hits(text, words) for name, words in lex["style"].items()}
    part_side_hits = {name: _phrase_hits(text, words) for name, words in lex.get("part_side", {}).items()}
    if style_hits.get("side-part") or style_hits.get("center-part") or any(part_side_hits.values()):
        raise ValueError("contradictory part axis: a gathered style is pulled back to one tie and carries no part")
    if interp.get("fringe"):
        raise ValueError(f"unsupported fringe modifier {interp['fringe']!r}: fringe/bangs requests are not supported")
    if interp.get("fade"):
        raise ValueError("unsupported fade modifier: fade/taper requests are not supported")
    volume_hits = _phrase_hits(text, list(lex.get("volume", {})))
    if volume_hits or interp.get("volume") is not None:
        raise ValueError(f"unsupported volume modifier {volume_hits}: volume is fixed by the gathered defaults")

    # Tie height from the playbook tie lexicon, per style; a tie phrase for
    # the other gathered style is contradictory.
    tie_specs = lex.get("tie", {})
    matched = []
    for other_style, kinds in _GATHERED_TIE_KINDS.items():
        for kind, height in kinds.items():
            if kind not in tie_specs:
                continue
            if _phrase_hits(text, tie_specs[kind]["words"]):
                if other_style != style:
                    raise ValueError(
                        f"contradictory gathered styles: tie phrase {kind!r} belongs to {other_style!r}, "
                        f"not {style!r}")
                matched.append((kind, height, [float(v) for v in tie_specs[kind]["u"]]))
    if len({height for _kind, height, _u in matched}) > 1:
        raise ValueError(f"contradictory tie heights {[k for k, _h, _u in matched]}: state exactly one tie height")
    if matched:
        _kind, tie_height, tie_u = matched[0]
        tie_source = "description"
    else:
        tie_height, tie_u, tie_source = None, [float(v) for v in hg.STYLES[style]["tie"]], "style_default"

    # Unrecognized words (hex fragments belong to the colour axis, as in the
    # straight compiler).
    hex_codes = re.findall(r"#[0-9a-f]{6}", str(description).lower())
    unknown = [w for w in interp.get("unknown_words", [])
               if w not in _GATHERED_FILLER and not any(w in code for code in hex_codes)]
    if unknown:
        raise ValueError(f"unsupported or unrecognized words {unknown} in description")

    # Interpreter agreement: the resolved axes are what the build will use.
    if interp.get("style") != style:
        raise ValueError(f"gathered style {style!r} does not match the interpreter reading {interp.get('style')!r}")
    if interp.get("length") != length:
        raise ValueError(f"length axis {length!r} does not match the interpreter reading {interp.get('length')!r}")
    spec = lex["length"][length]
    if interp.get("floor") != spec["floor"] or interp.get("hem") != spec.get("hem", 0.04):
        raise ValueError("length floor/hem do not match the playbook length specification")
    if interp.get("tie_u") is not None and [float(v) for v in interp["tie_u"]] != tie_u:
        raise ValueError(f"tie axis {tie_u!r} does not match the interpreter reading {interp.get('tie_u')!r}")

    # Colour: mirrors the straight axes.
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

    return {
        "style": style,
        "tie_height": tie_height,
        "tie_u": tie_u,
        "tie_source": tie_source,
        "length": length,
        "floor": spec["floor"],
        "hem": spec.get("hem", 0.04),
        "color": colour,
        "color_source": colour_source,
    }


def validate_gathered(guides, free, skull_c, skull_r, tie_u, tie_tol_m=0.03):
    """Check a gathered groom's guides against its tie point and scalp.

    `guides`/`free` are the stored (G, P, 3) / (G, P) arrays in head-local
    metres; `skull_c`/`skull_r`/`tie_u` locate the tie on the fitted skull
    (T = c + unit(tie_u) * r). Metrics (JSON-safe):

      * distance of every guide's closest point to the tie, and of the
        point immediately after it -- the gather must pass through the tie
        bundle and the tail/coil must leave from there, not jump after a
        5 cm shift (the last pinned free==0 point is not the bundle: the
        sleek exit arc pins well past it);
      * fractions within `tie_tol_m` of the tie point (both must be >= 0.90,
        else ValueError: the groom does not touch its tie);
      * guide-root unit-norm stats (roots on the fitted scalp sit at 1.0);
      * root-region coverage shares on a 15-degree azimuth/elevation grid
        (temple / above_ear / behind_ear / occiput_low / front / crown),
        each cell that lies above the hairline and inside the region must
        hold a root.

    Returns the metrics dict; raises ValueError only for the tie-touch
    contract, so a shifted tail (the broken-groom test) fails closed while
    coverage/root stats stay recorded evidence for the caller.
    """
    guides = np.asarray(guides, float)
    free = np.asarray(free, float)
    if guides.ndim != 3 or guides.shape[0] == 0 or guides.shape[2] != 3:
        raise ValueError("validate_gathered: guides must be a non-empty (G, P, 3) array")
    if free.shape != guides.shape[:2]:
        raise ValueError("validate_gathered: free must match the guides (G, P) shape")
    c = np.asarray(skull_c, float)
    r = np.asarray(skull_r, float)
    tu = np.asarray(tie_u, float)
    tu = tu / (np.linalg.norm(tu) + 1e-12)
    tie_point = c + tu * r

    # The tie bundle is each guide's closest point to T (the sleek exit arc
    # pins free==0 well past it, so the pin end is not the bundle).
    idx = np.arange(len(guides))
    dists = np.linalg.norm(guides - tie_point, axis=2)
    tie_idx = np.argmin(dists, axis=1)
    d_tie = dists[idx, tie_idx]
    nxt = np.minimum(tie_idx + 1, guides.shape[1] - 1)
    d_next = dists[idx, nxt]
    has_next = tie_idx + 1 < guides.shape[1]
    frac_tie = float(np.mean(d_tie <= tie_tol_m))
    frac_next = float(np.mean(d_next[has_next] <= tie_tol_m)) if has_next.any() else 0.0

    roots = guides[:, 0]
    u = (roots - c) / r
    norms = np.linalg.norm(u, axis=1)
    un = u / np.maximum(norms[:, None], 1e-12)
    az = np.degrees(np.arctan2(un[:, 0], un[:, 2]))
    el = np.degrees(np.arcsin(np.clip(un[:, 1], -1.0, 1.0)))

    cell = 15.0
    iaz = np.floor((az + 180.0) / cell).astype(int).clip(0, int(360 / cell) - 1)
    iel = np.floor((el + 90.0) / cell).astype(int).clip(0, int(180 / cell) - 1)
    covered_cells = set(zip(iaz.tolist(), iel.tolist()))

    def _region(name, azc, elc):
        d = abs((azc + 180.0) % 360.0 - 180.0)
        if name == "temple":
            return 50.0 <= d <= 110.0 and elc > 10.0
        if name == "above_ear":
            return 80.0 <= d <= 110.0 and -10.0 <= elc <= 10.0
        if name == "behind_ear":
            return 110.0 <= d <= 140.0 and -15.0 <= elc <= 15.0
        if name == "occiput_low":
            return d >= 130.0 and -55.0 <= elc <= -15.0
        if name == "front":
            return d <= 45.0 and 15.0 <= elc <= 75.0
        return 45.0 <= elc <= 75.0  # crown (polar row el>75 excluded: its
        # azimuth wedges meet at the pole and no finite root set fills each)

    regions = {}
    for name in ("temple", "above_ear", "behind_ear", "occiput_low", "front", "crown"):
        expected = []
        for a in range(int(360 / cell)):
            azc = -180.0 + (a + 0.5) * cell
            hl = float(hg.hairline_at(np.radians(azc)))
            for e in range(int(180 / cell)):
                elc = -90.0 + (e + 0.5) * cell
                if _region(name, azc, elc) and np.sin(np.radians(elc)) > hl - 0.15:
                    expected.append((a, e))
        hit = sum(1 for cell_key in expected if cell_key in covered_cells)
        regions[name] = {
            "cells": len(expected),
            "covered": hit,
            "share": float(hit / len(expected)) if expected else 1.0,
        }

    metrics = {
        "guides": int(len(guides)),
        "points": int(guides.shape[1]),
        "tie_tol_m": float(tie_tol_m),
        "tie_point_m": [float(v) for v in tie_point],
        "tie_point_dist_median_m": float(np.median(d_tie)),
        "tie_point_dist_p90_m": float(np.percentile(d_tie, 90)),
        "post_tie_dist_median_m": float(np.median(d_next[has_next])) if has_next.any() else 0.0,
        "post_tie_dist_p90_m": float(np.percentile(d_next[has_next], 90)) if has_next.any() else 0.0,
        "frac_at_tie_within_tol": frac_tie,
        "frac_post_tie_within_tol": frac_next,
        "root_unit_norm_median": float(np.median(norms)),
        "root_unit_norm_p05": float(np.percentile(norms, 5)),
        "root_unit_norm_p95": float(np.percentile(norms, 95)),
        "regions": regions,
    }
    if frac_tie < 0.90 or frac_next < 0.90:
        raise ValueError(
            f"gathered strands do not touch the tie: frac_at_tie_within_tol={frac_tie:.3f}, "
            f"frac_post_tie_within_tol={frac_next:.3f} (tol {tie_tol_m} m, "
            f"post-tie p90 {metrics['post_tie_dist_p90_m']:.3f} m)")
    return metrics


def _part_transition_recipe(style):
    """Actor-independent part->whorl transition record for a straight style.

    Constants come from hair_groom.PART_TRANSITION; endpoint/whorl are the
    unit-skull directions derived from the resolved style alone (the fitted
    skull positions are recorded per build in the manifest intent)."""
    geom = hg._part_transition_geometry(hg.Skull(), hg.STYLES[style])
    if geom is None:
        return None
    rec = dict(hg.PART_TRANSITION)
    rec["endpoint_unit"] = [float(v) for v in geom["endpoint_unit"]]
    rec["whorl_unit"] = [float(v) for v in geom["whorl_unit"]]
    rec["mechanism"] = (
        "bounded strip around posterior part endpoint (zu=crown_z+0.10, xu=part_x) to "
        "whorl centre (normalized crown): lateral part force blended out, tangent "
        "rotated to posterior fall plus near-centre swirl; staggered transition roots")
    return rec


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
    base = {"seed": seed, "color": color_override, "description": str(description)}
    playbook = _load_tracked_playbook()
    short = _compile_short(str(description), playbook, color_override)
    if short is not None:
        cut_key, colour, colour_source = short
        cut = dict(sc.CUTS[cut_key])
        curl_spec = None
        if cut_key == "coils":
            # Effective coils parameters: lengths/lift/sweep/clump/root sampling
            # stay the tracked CUTS values; the legacy independent-phase curl is
            # zeroed (growth receives a copy with curl=0) and frizz becomes
            # 0.0002 m everywhere. The replacement curl is the tracked playbook
            # tight curl applied later by hg.apply_curl (see _apply_coherent_curl).
            tight = playbook["lexicon"]["curl"]["tight"]
            cut = dict(cut, curl=0.0, frizz=COILS_FRIZZ_M)
            curl_spec = {
                "source": "playbook.json lexicon.curl.tight",
                "radius_m": float(tight["radius"]),
                "period_m": float(tight["period"]),
                "phase_method": COILS_PHASE_METHOD,
                "min_arc_m": COILS_CURL_MIN_ARC_M,
                "legacy_curl_m": 0.0,
                "projection": "unscaled ShellSkull returned by hg.build_shell "
                              "(serialized SKUL keeps the 0.92 radius correction separately)",
            }
        recipe = dict(base)
        recipe.update({
            "kind": "short",
            "cut": cut_key,
            "cut_params": cut,
            "color": colour,
            "color_source": colour_source,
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
            "finishing": {"smooth": 0, "clearance_m": 0.0004, "frizz": cut["frizz"]},
            "taper": dict(sc.TAPER),
            "crown": copy.deepcopy(sc.CROWN),
        })
        if curl_spec is not None:
            recipe["curl"] = curl_spec
        return recipe
    interp = interp_mod.interpret(str(description), playbook)
    gathered = _compile_gathered(str(description), playbook, interp, color_override)
    if gathered is not None:
        gstyle = gathered["style"]
        recipe = dict(base)
        recipe.update({
            "kind": "gathered",
            "style": gstyle,
            "axes": {
                "texture": "straight",
                "length": gathered["length"],
                "color": gathered["color"],
                "color_source": gathered["color_source"],
                "gathered": gstyle,
                "tie_height": gathered["tie_height"],
            },
            "tie_u": gathered["tie_u"],
            "tie_height": gathered["tie_height"],
            "tie_source": gathered["tie_source"],
            "length": gathered["length"],
            "floor": gathered["floor"],
            "hem": gathered["hem"],
            "color": gathered["color"],
            "interpretation": _jsonable(interp),
            "lods": copy.deepcopy(STRAIGHT_LODS),
            "overrides": dict(GATHERED_OVERRIDES_BUN if gstyle == "bun" else GATHERED_OVERRIDES),
            "clump": 0.12,
            "finishing": dict(GATHERED_FINISHING[gstyle]),
            "iterations": 1,
            "learning": False,
            "prior_used": False,
            "playbook": "playbook.json (tracked beside generate.py; HAIRBOX_STATE ignored)",
            "generic_defaults": "Blender gathered_nodes strands + shared writer parameters, actor-independent",
            "builder": "blender_gathered_nodes",
            "blender_script": "gathered_nodes.py",
            "guide_budget": {"max_guides": GATHERED_MAX_GUIDES, "paired_guides": GATHERED_PAIRED_GUIDES,
                             "centre_quota": GATHERED_CENTRE_QUOTA, "edge_quota": GATHERED_EDGE_QUOTA},
            "child_lift_cap_m": GATHERED_LIFT_CAP_M,
            "hair_tie": "none: the .cxrhair format has no tie object; the bundle every guide "
                        "passes through at the tie disc covers the gather point",
        })
        return recipe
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
        "part_endpoint_transition": _part_transition_recipe(style),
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
    if recipe.get("kind") == "gathered":
        # The recipe tie is authoritative (the interpreter only carries the
        # ponytail tie heights natively); hb.build forwards it as the groom tie.
        p["style"] = recipe["style"]
        p["tie_u"] = list(recipe["tie_u"])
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


def _apply_coherent_curl(points, shell, spec, rng):
    """Apply hg.apply_curl to guides whose uncurlled arc exceeds spec min_arc_m.

    Replicates hair_groom.groom's curl call (hair_groom.py:1007-1013) exactly:
    coherent spatial phase from the root's ellipsoid-unit coordinates, seeded
    phase jitter, and per-guide radius/period variation drawn in that order.
    `shell` is the unscaled ShellSkull from hg.build_shell, used for curl
    projection only. Roots are never moved (apply_curl starts at the root).
    Returns (curled_points, eligible_mask).
    """
    pts = np.array(points, float)
    arc = np.linalg.norm(np.diff(pts, axis=1), axis=2).sum(axis=1)
    eligible = arc > float(spec["min_arc_m"])
    out = pts.copy()
    for i in np.flatnonzero(eligible):
        u = shell.unit(pts[i, 0])
        ph = 2 * np.pi * ((2.3 * u[0] + 1.7 * u[2] + 1.1 * u[1]) % 1.0) + rng.normal(0, 0.35)
        out[i] = hg.apply_curl(shell, pts[i],
                               float(spec["radius_m"]) * rng.uniform(0.85, 1.15),
                               float(spec["period_m"]) * rng.uniform(0.92, 1.08), ph)
    return out, eligible


def resolve_blender():
    """Find Blender by the shared station lookup: OPENCLINXR_BLENDER if it
    exists, else /opt/homebrew/bin/blender, else `blender` on PATH, else the
    macOS app bundles the hair stations use. Raises SystemExit if none exist."""
    env = os.environ.get("OPENCLINXR_BLENDER")
    if env and os.path.isfile(env):
        return env
    if os.path.isfile("/opt/homebrew/bin/blender"):
        return "/opt/homebrew/bin/blender"
    found = shutil.which("blender")
    if found:
        return found
    for cand in ("/Applications/Blender.app/Contents/MacOS/Blender",
                 os.path.join(os.path.expanduser("~"), "Applications",
                              "Blender-5.2.2.app", "Contents", "MacOS", "Blender")):
        if os.path.isfile(cand):
            return cand
    raise SystemExit("Blender not found: set OPENCLINXR_BLENDER to the Blender binary "
                     "(same lookup the other Blender stations use)")


def _run_gathered_blender(recipe, avatar_path, workdir, head=None):
    """Run gathered_nodes.py headless; return (npz path, meta dict, log lines)."""
    blender = resolve_blender()
    script = os.path.join(HERE, "gathered_nodes.py")
    export_path = os.path.join(workdir, "evaluated.npz")
    tie_u = ",".join(repr(float(v)) for v in recipe["tie_u"])
    # --threads 1: parallel hair interpolation is not byte-deterministic
    # (strand counts varied run to run); single-threaded evaluation is.
    cmd = [blender, "--threads", "1", "--background", "--factory-startup", "--python", script, "--",
           "--body", os.path.abspath(avatar_path), "--out-dir", workdir,
           "--style", recipe["style"], "--tie-u", tie_u,
           "--tie-height", recipe["tie_height"] or "mid",
           "--length", recipe["length"], "--seed", str(int(recipe["seed"])),
           "--views", "", "--export", export_path]
    if head is not None:
        tu = np.asarray(recipe["tie_u"], float)
        tu = tu / np.linalg.norm(tu)
        tie_gltf = head.to_glb(tu * np.asarray(head.radii, float))
        cmd += ["--tie-point-gltf", ",".join(repr(float(v)) for v in tie_gltf)]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1200)
    lines = [ln for ln in (proc.stdout + proc.stderr).splitlines()
             if any(k in ln for k in ("WAVY_HAIRLINE", "STRAND_FILTER", "MEASURE", "EXPORT_META",
                                      "EXPORT_DONE", "GATHERED_DONE", "SCALP_EVAL", "TAIL_EVAL",
                                      "TIE local_mm", "CENTRE_ROOTS", "SHORT_GUIDES", "SINGLE_GUIDES"))]
    if proc.returncode != 0 or not os.path.isfile(export_path):
        raise SystemExit("gathered Blender stage failed (rc=%d):\n%s"
                         % (proc.returncode, "\n".join((proc.stdout + proc.stderr).splitlines()[-40:])))
    data = np.load(export_path)
    meta = json.loads(str(data["meta_json"]))
    meta["blender_path"] = blender
    return export_path, meta, lines


def _strands(pos, off):
    return [np.asarray(pos[int(off[i]):int(off[i + 1])], float) for i in range(len(off) - 1)
            if int(off[i + 1]) - int(off[i]) >= 2]


def build_gathered_guides(data, head, recipe):
    """Select guides from Blender evaluated strands (pure python, deterministic).

    Blender world (Z-up) -> glTF (x, z, -y) -> hairbox head-local. Scalp
    strands are sampled with centre-strip and hairline-band quotas, tail/bun
    strands are sampled uniformly (preserving disc density, hence bundle
    thickness), and the two sets are paired one-to-one by tie-point proximity
    (linear assignment on endpoint/root distance) into continuous
    root -> tie -> tip guides. Short hairline and single-front control
    strands become guides of their own. Returns (guides, free, stats)."""
    from scipy.optimize import linear_sum_assignment

    points = int(recipe["overrides"].get("points", 28))
    seed = int(recipe["seed"])
    rng = np.random.default_rng(seed + 900001)

    def to_local(P):
        P = np.asarray(P, float)
        if len(P) == 0:
            return P.reshape(0, 3)
        g = np.c_[P[:, 0], P[:, 2], -P[:, 1]]          # Blender world -> glTF
        return (g @ head.R.T) - head.centre           # glTF -> hairbox head-local

    scalp_all = [to_local(s) for s in _strands(data["scalp_pos"], data["scalp_off"])]
    tail = [to_local(s) for s in _strands(data["tail_pos"], data["tail_off"])]
    # Pairing pool: only full gather strands (endpoint at the tie disc).
    # Children of the short hairline guides end mid-scalp and must not be
    # paired to a tail root across the head; shorts/singles are guides of
    # their own below.
    tie_c = to_local(np.asarray(data["tie_centre"], float).reshape(1, 3))[0] \
        if "tie_centre" in data else np.median(tail[0], axis=0)
    scalp = [s for s in scalp_all if np.linalg.norm(s[-1] - tie_c) <= 0.030]
    scalp_pool_full = len(scalp)
    scalp = scalp or scalp_all
    shorts = [to_local(s) for s in _strands(data["short_pos"], data["short_off"])] \
        if "short_pos" in data else []
    singles = [to_local(s) for s in _strands(data["single_pos"], data["single_off"])] \
        if "single_pos" in data else []
    if not scalp or not tail:
        raise ValueError("gathered Blender export has no scalp/tail strands")
    n_pair = int(min(GATHERED_PAIRED_GUIDES, GATHERED_MAX_GUIDES - len(shorts) - len(singles),
                     len(scalp), len(tail)))
    if n_pair <= 0:
        raise ValueError("gathered guide budget exhausted by short/single guides")

    roots = np.array([s[0] for s in scalp])
    radii = np.asarray(head.radii, float)
    u = roots / radii
    un = u / np.maximum(np.linalg.norm(u, axis=1, keepdims=True), 1e-12)
    phi = np.degrees(np.arctan2(un[:, 0], un[:, 2]))            # 0 front, +-180 back (hairbox)
    # quotas: midline strip (front/crown) and the hairline band (8 mm over the curve)
    centre_pool = np.flatnonzero((np.abs(roots[:, 0]) < 0.004) & (roots[:, 2] > 0.0))
    hl_sin = np.array([float(hg.hairline_at(math.radians(p))) for p in phi])
    dh_mm = (un[:, 1] - hl_sin) * radii[1] * 1000.0
    edge_pool = np.flatnonzero((np.abs(phi) < 75.0) & (dh_mm >= 0.0) & (dh_mm < 8.0))
    chosen = []
    for pool, quota in ((centre_pool, GATHERED_CENTRE_QUOTA), (edge_pool, GATHERED_EDGE_QUOTA)):
        if len(pool):
            take = rng.choice(pool, size=min(quota, len(pool)), replace=False)
            chosen.extend(int(i) for i in take if int(i) not in chosen)
    rest = np.array([i for i in range(len(scalp)) if i not in set(chosen)], dtype=np.int64)
    if len(chosen) < n_pair and len(rest):
        chosen.extend(int(i) for i in rng.choice(rest, size=min(n_pair - len(chosen), len(rest)),
                                                 replace=False))
    chosen = np.array(chosen[:n_pair], dtype=np.int64)
    tail_pick = rng.choice(len(tail), size=n_pair, replace=False)

    ends = np.array([scalp[i][-1] for i in chosen])
    troots = np.array([tail[i][0] for i in tail_pick])
    cost = np.linalg.norm(ends[:, None, :] - troots[None, :, :], axis=2)
    ri, ci = linear_sum_assignment(cost)
    pair_dist = cost[ri, ci]

    guides, free = [], []
    for r_i, c_i in zip(ri, ci):
        sc = scalp[int(chosen[r_i])]
        seg = np.linalg.norm(np.diff(sc, axis=0), axis=1)
        tie_arc = float(seg.sum())
        full = np.vstack([sc, tail[int(tail_pick[c_i])][1:]])
        guides.append(bh.resample(full, points))
        free.append(bh.guide_free_param(full, points, tie_arc))
    # Short hairline guides legitimately end before the tie; keep their share
    # of the guide set under the validator's 10% allowance while preserving
    # azimuth coverage (evenly spaced subset of the shuffled edge pool).
    short_pool = len(shorts)
    if len(shorts) > 90:
        keep_idx = np.linspace(0, len(shorts) - 1, 90).round().astype(int)
        shorts = [shorts[i] for i in sorted(set(int(i) for i in keep_idx))]
    for extra in (shorts, singles):
        for s in extra:
            guides.append(bh.resample(s, points))
            free.append(bh.guide_free_param(s, points, None))
    guides = np.array(guides, dtype=np.float64)
    free = np.array(free, dtype=np.float64)
    stats = {
        "scalp_pool": int(len(scalp_all)), "scalp_pool_full": int(scalp_pool_full),
        "tail_pool": int(len(tail)),
        "short_guides": int(len(shorts)), "short_pool": int(short_pool),
        "single_guides": int(len(singles)),
        "paired_guides": int(len(ri)), "total_guides": int(len(guides)),
        "centre_quota_pool": int(len(centre_pool)), "edge_quota_pool": int(len(edge_pool)),
        "pair_dist_mm_median": float(np.median(pair_dist) * 1000.0),
        "pair_dist_mm_p90": float(np.percentile(pair_dist, 90) * 1000.0),
        "points": int(points),
    }
    if len(guides) > GATHERED_MAX_GUIDES:
        raise ValueError(f"gathered guides {len(guides)} exceed budget {GATHERED_MAX_GUIDES}")
    return guides, free, stats


def build_gathered_cxrhair(recipe, head, path, guides, free):
    """Write a gathered .cxrhair from selected guides (shared writer, capped lift)."""
    clump = float(recipe["overrides"].get("clump", 0.12))
    frizz_base = float(recipe["overrides"].get("frizz", 0.0012))
    width_mul = float(recipe["overrides"].get("width_mul", 1.0))
    part_dot = float(recipe["overrides"].get("part_dot", 0.5))
    radii = np.asarray(head.radii, float)
    canon = hg.SKULL_RADII
    scale = radii / canon
    children = max(int(l["strands"]) for l in recipe["lods"] if not l.get("guides_only"))
    rng = np.random.default_rng(int(recipe["seed"]))
    # Bun tips must stay tucked inside the coil: full length jitter puts
    # child tips all over the ball surface (fuzzy halo). Ponytail keeps the
    # standard jitter (uneven tail ends are wanted there).
    _lj = 0.05 if recipe["style"] == "bun" else 0.15
    kids = bh.build_children(guides, children, rng, _lj, part_dot=part_dot,
                             layout="hull", centre=(0.0, 0.0, 0.0))
    lods = hb.lod_table(recipe["lods"], children, len(guides))
    area_ratio = (radii[0] * radii[1] + radii[1] * radii[2] + radii[0] * radii[2]) / \
                 (canon[0] * canon[1] + canon[1] * canon[2] + canon[0] * canon[2])
    budget_comp = float(np.clip(40000.0 / children, 1.0, 2.5))
    width = 0.00012 * area_ratio * budget_comp * width_mul
    shell = None
    if len(head.head_triangles):
        shell = hg.build_shell(head.head_vertices, head.head_triangles, radii, (0.0, 0.0, 0.0),
                               inset=hb.SHELL_INSET)
    sk = shell if shell is not None else hg.Skull(radii, (0.0, 0.0, 0.0))
    if str(getattr(head, "sources", {}).get("skull", "")).startswith("cap("):
        hg.HAIRLINE_K = float(np.clip(canon[1] / radii[1], 0.7, 1.45))
    else:
        hg.HAIRLINE_K = 1.0
    tint_margin = hg.STYLES[recipe["style"]].get("tint_margin", 0.03)
    hl = hg.hairline_bins(sk, guides[:, 0], margin=tint_margin)
    # No tint shading without strands: clamp front+temple+behind-ear bins to
    # the hairline curve (tint then stops at the roots; cf. the H4 front clamp).
    for b in range(len(hl)):
        centre = -np.pi + (b + 0.5) * 2 * np.pi / len(hl)
        if abs(np.degrees(centre)) <= 120.0:
            hl[b] = max(hl[b], float(hg.hairline_at(centre)) + 0.02 - tint_margin)
    frizz = frizz_base * float(scale.mean())
    lift_stats = {"points_lifted": 0}
    if len(head.head_triangles):
        before = guides.copy()
        guides, nlift = hb.lift_guides_off_mesh(
            guides, kids, clump, frizz, head.head_vertices, head.head_triangles, head.neck_y,
            max_total_lift_m=GATHERED_LIFT_CAP_M, spread="mean")
        disp = np.linalg.norm(guides - before, axis=2) * 1000.0
        crown = (before[:, :, 1] > 0.03) & (before[:, :, 2] > 0.0)
        cd = disp[crown] if crown.any() else disp.reshape(-1)
        lift_stats = {
            "points_lifted": int(nlift), "cap_m": GATHERED_LIFT_CAP_M,
            "disp_mm_max": float(disp.max()), "disp_mm_p99": float(np.percentile(disp, 99)),
            "crown_disp_mm_max": float(cd.max()), "crown_disp_mm_p99": float(np.percentile(cd, 99)),
        }
    bh.write_cxrhair(path, guides, kids, lods, width, 0.3, clump, frizz, (sk, hl, 0.9), free=free)
    intent = {"style": recipe["style"], "tie_u": list(recipe["tie_u"]),
              "bun": recipe["style"] == "bun", "builder": "blender_gathered_nodes"}
    return {"guides": int(len(guides)), "children": int(children), "lods": lods,
            "radii": radii, "intent": intent, "lift": lift_stats}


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
        if recipe["kind"] == "gathered":
            # Blender-path gathered build (generate-11): Blender strands ->
            # selected guides -> shared writer -> ship.finish (same format).
            with tempfile.TemporaryDirectory(prefix="gathered-blender-") as workdir:
                _npz, meta, blog = _run_gathered_blender(recipe, avatar_path, workdir, head=head)
                gdata = np.load(_npz)
                guides, free, gstats = build_gathered_guides(gdata, head, recipe)
                built = build_gathered_cxrhair(recipe, head, raw_path, guides, free)
            build_params = {"builder": "blender_gathered_nodes", "blender_meta": _jsonable(meta),
                            "blender_log": blog, "guide_selection": _jsonable(gstats),
                            "lift": _jsonable(built.get("lift")),
                            "built_radii_m": _jsonable(built["radii"]),
                            "intent": _jsonable(built.get("intent"))}
            # Fail closed before finishing if the tail/coil does not
            # start at the tie; the metrics are recorded in the manifest.
            raw = hrr.load_cxrhair(raw_path)
            build_params["gathered_validation"] = _jsonable(validate_gathered(
                raw["guides"], raw["free"], raw["skull"]["c"], raw["skull"]["r"],
                recipe["tie_u"]))
            counts = {"guides": int(built["guides"]), "children": int(built["children"]),
                      "lods": _jsonable(built["lods"])}
            fin = recipe["finishing"]
            data, lifted = ship.finish(open(raw_path, "rb").read(), triangles,
                                        fin["frizz"], fin["smooth"], fin["clearance_m"])
        elif recipe["kind"] in ("straight", "bob"):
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
            # Straight hair hangs onto the torso: finish against the head and
            # rest below-neck points on the actor's garment surface.
            garment = ship.garment_triangles(glb, head_to_model)
            data, lifted = ship.finish(open(raw_path, "rb").read(), triangles,
                                        fin["frizz"], fin["smooth"], fin["clearance_m"],
                                        garment=garment if len(garment) else None)
        else:
            cut = dict(recipe["cut_params"])
            rng = np.random.default_rng(int(recipe["seed"]))
            # Coils: growth receives a copy with the legacy independent-phase
            # curl zeroed (no double curling); the coherent Hairbox curl below
            # replaces it. Children/roots are sampled inside build_crop from
            # the same RNG sequence either way, so they are unchanged.
            build_cut = dict(cut)
            if recipe["cut"] == "coils":
                build_cut["curl"] = 0.0
            # Short family only: extended head+posterior-neck surface, shared by
            # growth (build_crop), clearance (grow) and finishing (below).
            # A16: vault measured on the ORIGINAL head triangles above; the one
            # resolved outline feeds surface selection, growth and widths.
            _eye, _low, _high = sc.landmarks(glb, triangles, head_to_model)
            _frontal = sc.frontal_measurement(triangles, _eye)
            _line = sc.outline(_eye, _low, _high, _frontal["front_scale"])
            _bone, _bind, ext_triangles, surface_info = ship.short_head_surface(
                glb, head_to_model, _line)
            points, children, info, widths = sc.build_crop(glb, ext_triangles, head_to_model, build_cut, rng,
                                                           line=_line, frontal=_frontal)
            radii = np.array(head.radii, float)
            shell = hg.build_shell(head.head_vertices, head.head_triangles, radii,
                                   (0.0, 0.0, 0.0), inset=hb.SHELL_INSET)
            # Legacy 0.92 radius correction on the SKUL radii, SHEL k unchanged (as short_cut packed it).
            skull = hg.ShellSkull(radii * recipe["skull_radius_scale"], (0.0, 0.0, 0.0), shell.k)
            curl_info = None
            if recipe["cut"] == "coils":
                # Curl projection uses the actual unscaled ShellSkull above;
                # the serialized 0.92-corrected skull stays separate.
                points, eligible = _apply_coherent_curl(points, shell, recipe["curl"], rng)
                curl_info = dict(recipe["curl"])
                curl_info.update({
                    "eligible_guides": int(eligible.sum()), "guides": int(len(eligible)),
                    "eligible_fraction": float(eligible.mean()),
                    "seed": int(recipe["seed"]), "generator_version": GENERATOR_VERSION,
                })
            # A15: per-child width scales go through the existing width-pad
            # channel only; guides, children, seeds and weights are untouched
            # (coils curl above never moves a root, so widths stay valid).
            bh.write_cxrhair(raw_path, points, children, sc.bake_lods(), recipe["base_width_m"],
                             recipe["tip_width"], recipe["clump"], recipe["frizz"],
                             skull=(skull, np.array(recipe["hairline_bins"], float), 0.9),
                             child_widths=widths)
            build_params = {"cut": cut, "info": info, "surface": _jsonable(surface_info),
                            "frontal": _jsonable(_frontal),
                            "taper": _jsonable(recipe.get("taper")),
                            "width_distribution": _jsonable(info.get("width_distribution")),
                            "intake_radii_m": _jsonable(radii),
                            "skull_radii_m": _jsonable(radii * recipe["skull_radius_scale"])}
            if curl_info is not None:
                build_params["curl"] = _jsonable(curl_info)
            counts = {"guides": int(info["guides"]), "children": int(info["children"]),
                      "points": int(recipe["points"])}
            fin = recipe["finishing"]
            data, lifted = ship.finish(open(raw_path, "rb").read(), ext_triangles,
                                        fin["frizz"], fin["smooth"], fin["clearance_m"])
    finally:
        if os.path.exists(raw_path):
            os.remove(raw_path)

    artifact_sha = hashlib.sha256(data).hexdigest()
    with open(os.path.join(out_dir, "hair.cxrhair"), "wb") as f:
        f.write(data)
    if recipe["kind"] in ("straight", "bob"):
        entry_source = (f"generate.py ({GENERATOR_VERSION}) straight compiled from the text request: "
                        f"{recipe['description']}")
    elif recipe["kind"] == "gathered":
        entry_source = (f"generate.py ({GENERATOR_VERSION}) gathered {recipe['style']} compiled from the text "
                        f"request: {recipe['description']}")
    else:
        entry_source = (f"generate.py ({GENERATOR_VERSION}) short_cut.py {recipe['cut']}, "
                        "grown on the actor's own head")
    entry = {
        "file": "hair.cxrhair",
        "color": recipe.get("color") or build_params.get("params", {}).get("color"),
        "headBone": bone,
        "headLocalToBone": head_local_to_bone,
        "source": entry_source,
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
