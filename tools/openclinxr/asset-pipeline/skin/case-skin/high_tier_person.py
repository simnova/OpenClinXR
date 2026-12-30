#!/usr/bin/env python3
"""One person's 4K skin pack from their finished case-skin run and the GLB they ship in.

  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/high_tier_person.py \\
    --glb <person.glb> --case-skin-work <case_skin work dir> --stem <stem> --out <pack dir>

Seconds per person: the slow case-skin run is an input. The factory calls this for people made from
a case; high_tier.py calls it for the shipped cast. The skin relief comes from the asset store, or
from its published git blob, and is checked against data/skin-relief.json either way.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
RELIEF = HERE / "data" / "skin-relief.json"
RELIEF_CACHE = REPO / ".openclinxr-local/skin-high/relief"
STORE = Path(os.environ.get("OPENCLINXR_ASSET_STORE", "/Volumes/files/openclinxr-assets/store"))
MAPS = ("albedo.png", "normal.png", "roughness.png")


def relief(name: str) -> Path:
    pin = json.loads(RELIEF.read_text())[name]
    cached = RELIEF_CACHE / f"{name}.png"
    for path in (STORE / "sha256" / pin["sha256"] / "normal.png", cached):
        if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == pin["sha256"]:
            return path
    ref = f"refs/openclinxr-assets/{pin['gitBlob']}"
    subprocess.run(["git", "fetch", "--no-tags", "origin", f"{ref}:{ref}"], cwd=REPO, check=True)
    data = subprocess.run(["git", "cat-file", "blob", pin["gitBlob"]], cwd=REPO, capture_output=True, check=True).stdout
    if hashlib.sha256(data).hexdigest() != pin["sha256"]:
        raise SystemExit(f"high_tier_person: the published {name} relief does not match its record")
    cached.parent.mkdir(parents=True, exist_ok=True)
    cached.write_bytes(data)
    return cached


def finished_skin(work: Path) -> tuple[Path, Path]:
    """The last skin step and the face mask of a case-skin run."""
    steps = sorted(p for p in (work / "run/redit").glob("*") if (p / MAPS[0]).is_file())
    mask = work / "run/regions/face-mask.png"
    if not steps or not mask.is_file():
        raise SystemExit(f"high_tier_person: {work} holds no finished case-skin run")
    return steps[-1], mask


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--glb", required=True, help="the person as shipped; tone comes from this skin")
    ap.add_argument("--case-skin-work", required=True, help="work folder of the case-skin run")
    ap.add_argument("--stem", required=True, help="the person's GLB name without .glb")
    ap.add_argument("--out", required=True, help="folder for the 4K pack")
    ap.add_argument("--mix", type=float, default=0.5, help="share of the scanned relief in the skin's shading")
    ap.add_argument("--cavity", type=float, default=0.04, help="how much pores darken the colour")
    ap.add_argument("--cavity-sigma", type=float, default=2.5, help="largest pore, in texels")
    ap.add_argument("--matte", type=float, default=0.18, help="how much dry skin loses its shine")
    ap.add_argument("--min-roughness", type=float, default=0.44, help="shiniest the skin may get")
    ap.add_argument("--env-map-intensity", type=float, default=0.85, help="strength of room reflections")
    ap.add_argument("--licence", default="CC0-1.0", help="licence label written into the pack")
    a = ap.parse_args()
    skin, mask = finished_skin(Path(a.case_skin_work).resolve())
    with tempfile.TemporaryDirectory(prefix="skin-high-") as maps:
        for argv in (
            ("high_tier_detail.py", "--src", skin, "--glb", Path(a.glb).resolve(), "--relief", relief("face"),
             "--body-relief", relief("body"), "--face-mask", mask, "--out", maps,
             "--mix", a.mix, "--cavity", a.cavity, "--cavity-sigma", a.cavity_sigma),
            ("build_high_tier.py", "--src", maps, "--out", Path(a.out).resolve(), "--stem", a.stem,
             "--source-label", "case-skin-4096-plus-cc0-vitruvian-relief", "--licence", a.licence,
             "--matte", a.matte, "--min-roughness", a.min_roughness, "--env-map-intensity", a.env_map_intensity),
        ):
            subprocess.run([sys.executable, HERE / argv[0], *map(str, argv[1:])], check=True)


if __name__ == "__main__":
    main()
