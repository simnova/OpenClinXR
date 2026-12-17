#!/usr/bin/env python3
"""Unified seeded strand-hair entry point (A1): one request compiler, two cuts, one writer.

    mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/generate.py <request.json> --out <dir>

Request:
    {"version": 1, "avatar": "<glb path>", "description": "<exact supported description>",
     "seed": 7, "color": "#927a5e"}

Exactly two descriptions are recognized; anything else is rejected explicitly:
  * "shoulder-length straight light brown hair with a side part" -> the tracked nurse-v7 bob
    recipe (requests/nurse-v7.json parameters and LODs, one build iteration, learning disabled,
    clump 0.10 as in the shipped binary rather than the historical raw manifest's 0.35).
  * "short tapered crop with close sides and a short nape" -> strand-hair/short_cut.py CUTS["crop"]
    grown on the same Hairbox head frame (its landmarks, outline, sampling, growth and child
    weights), with SKUL/SHEL built from Hairbox intake and the legacy 0.92 radius correction.

Both paths write through bake_hair.write_cxrhair and finish through ship_strand_hair.finish
(bob: smooth 25, clearance 0.0025 m, frizz 0.0012; crop: smooth 0, clearance 0.0004 m, frizz
from CUTS). No existing .cxrhair is ever loaded, and no actor name selects a style.
Each output directory holds the finished hair.cxrhair, manifest.json and strand-hair.json.
"""
import argparse
import hashlib
import json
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

GENERATOR_VERSION = "generate-1"
BOB_DESCRIPTION = "shoulder-length straight light brown hair with a side part"
CROP_DESCRIPTION = "short tapered crop with close sides and a short nape"
BOB_CLUMP = 0.10  # shipped binary value; the historical raw v7 manifest records 0.35
BOB_FINISHING = {"smooth": 25, "clearance_m": 0.0025, "frizz": 0.0012}
CROP_FINISHING = {"smooth": 0, "clearance_m": 0.0004, "frizz": None}  # frizz resolved from CUTS["crop"]
NURSE_V7_REQUEST = os.path.join(HERE, "requests", "nurse-v7.json")


def _normalize(description):
    text = " " + description.lower().replace("-", " ").replace("_", " ") + " "
    return " ".join(text.split()).strip(" .")


def _jsonable(value):
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, np.ndarray):
        return [_jsonable(v) for v in value.tolist()]
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating,)):
        return float(value)
    return value


def resolve_recipe(request):
    """Request -> deterministic resolved recipe. Pure: no avatar IO beyond the tracked v7 recipe."""
    if not isinstance(request, dict):
        raise ValueError("request must be a JSON object")
    if request.get("version", 1) != 1:
        raise ValueError(f"unsupported request version {request.get('version')!r} (expected 1)")
    if not request.get("avatar"):
        raise ValueError("request.avatar is required")
    description = request.get("description")
    if not description or not str(description).strip():
        raise ValueError("request.description is required")
    seed = request.get("seed", 7)
    if not isinstance(seed, int) or isinstance(seed, bool):
        raise ValueError(f"request.seed must be an int, got {seed!r}")
    color = request.get("color")
    if color is not None and not re.fullmatch(r"#[0-9a-fA-F]{6}", str(color)):
        raise ValueError(f"request.color must be #rrggbb, got {color!r}")
    normalized = _normalize(str(description))
    base = {"seed": seed, "color": color, "description": str(description)}
    if normalized == _normalize(BOB_DESCRIPTION):
        with open(NURSE_V7_REQUEST, encoding="utf-8") as f:
            v7 = json.load(f)
        recipe = dict(base)
        recipe.update({
            "kind": "bob",
            "source_recipe": "requests/nurse-v7.json",
            "nurse_v7": v7,
            "lods": v7["lods"],
            "overrides": v7["overrides"],
            "clump": BOB_CLUMP,
            "clump_note": "shipped binary 0.10; historical raw v7 manifest 0.35 (brief A1 S2)",
            "finishing": dict(BOB_FINISHING),
            "iterations": 1,
            "learning": False,
        })
        return recipe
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
    raise ValueError(
        f"unrecognized description {description!r}: supported descriptions are "
        f"{BOB_DESCRIPTION!r} and {CROP_DESCRIPTION!r}")


def bob_params(recipe, playbook, priors):
    """Resolve the bob build parameters from a recipe (one iteration, learning disabled)."""
    req = {"description": recipe["description"], "lods": recipe["lods"],
           "overrides": dict(recipe["overrides"])}
    interp = interp_mod.interpret(recipe["description"], playbook)
    p, key, had_prior = hb.initial_params(req, playbook, priors, interp)
    p["seed"] = int(recipe["seed"])
    if recipe.get("color"):
        p["color"] = recipe["color"]
    p["clump"] = float(recipe["clump"])
    p.pop("_budget", None)
    return p, interp, key, had_prior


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
        if recipe["kind"] == "bob":
            playbook = hb._load("playbook.json", {})
            priors = hb._load("priors.json", {})
            p, interp, prior_key, had_prior = bob_params(recipe, playbook, priors)
            if not recipe.get("color"):
                # Caller colour wins; otherwise the interpreted colour stands (recipe records null).
                pass
            else:
                recipe["color"] = p["color"]
            req_hb = {"description": recipe["description"], "avatar": avatar_path,
                      "lods": recipe["lods"], "overrides": dict(recipe["overrides"])}
            built = hb.build(p, req_hb, head, raw_path)
            build_params = {"params": _jsonable({k: p[k] for k in sorted(p)}),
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
        "source": (f"generate.py ({GENERATOR_VERSION}) bob from the text request: {recipe['description']}"
                   if recipe["kind"] == "bob" else
                   f"generate.py ({GENERATOR_VERSION}) short_cut.py crop, grown on the actor's own head"),
    }
    with open(os.path.join(out_dir, "strand-hair.json"), "w", encoding="utf-8") as f:
        json.dump({os.path.basename(avatar_path): entry}, f, indent=2)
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
        json.dump(manifest, f, indent=1, default=float)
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
