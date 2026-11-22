"""Phenotype + source -> redit chain. The one place recipe parameters depend on the actor.

  python3 -m optimise.recipe --run <run> --from <skin dir relative to run> [--source h3|cc0] --out <chain.json>
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

# evolve-canthus-6w gen03/c3: all of H1-H8 hold under white-light colour scoring (item 17n)
CANTHUS = {"caruncle": [1.7773, 2.8199, 0.9], "target_caruncle": [-7.6035, 30.6855, 20.5859], "target_margin": [-3.9646, 21.2707, 14.0], "rough_caruncle": 0.2581, "rough_margin": 0.4636, "rough_plica": 0.4636, "wet_core": 0.7292, "relief": 0.2292, "mottle": 3.699, "feather": 1.6487, "caruncle_smax": 3.6}
SCLERA = {"med_gain": 0.5796, "med_to": 0.023, "tint": [0.8, 0.4774, 0.4], "plica_gain": 0.45, "plica_to": 0.0198}


# Tara (female, 34) is the graded reference: both functions return the identity for her.
# Sebum, cheek: men 84 vs women 49 ug/cm2 at all ages (Luebberding 2013, n=300); men flat with age,
# women decline after menopause (Pochi 1979; Zouboulis review). Female curve 1.0 to 45, 0.6 at 65: inferred shape.
def sebum(sex: str, age: float) -> float:
    return 84 / 49 if sex == "male" else 1.0 - 0.4 * min(max((age - 45) / 20, 0), 1)


# Roughness target shift per doubling of sebum. Inferred scale: male = -0.031 on every face zone.
SHEEN_PER_DOUBLING = 0.04


# Enlarged-pore COUNT rises with age, step 30s -> 40s then plateau (Lee 2018, n=434, no sex difference):
# age raises the coarse-lattice share (x1.3 by 45, inferred). Pore size tracks sebum and sex (Roh 2006, n=60):
# male radius x1.05, the weak Roh effect. Depth x radius x1.155 (first pass) pebbled the forehead at 1:1.
def pore_coarse(age: float) -> float:
    return 1 + 0.3 * min(max((age - 35) / 10, 0), 1)


def pore_radius(sex: str) -> float:
    return 1.05 if sex == "male" else 1.0


# Body terminal hair (density = fur.blend Set Hair Curve Profile density, its templates use 0.2-0.3).
# Androgen-dependent: men carry terminal hair on forearms, legs, and in most adults chest and abdomen;
# back and shoulder hair rises after ~40 (Randall 2008, Dermatol Ther). Women: forearm vellus to light terminal,
# Ferriman-Gallwey sites near zero (Yildiz 2010). Region densities: inferred from the templates.
def fur(sex: str, age: float) -> dict:
    if sex != "male":
        return {"forearms": 0.1}
    back = round(0.15 * min(max((age - 40) / 20, 0), 1), 3)
    return {"forearms": 0.3, "hands": 0.06, "arms": 0.2, "lower_legs": 0.3, "thighs": 0.2,
            "chest": 0.4, "belly": 0.3, **({"back": back} if back else {})}


# Strand style: women's forearm hair is shorter, finer and less pigmented (vellus to light terminal).
# (length x template, radius m, lighten 0..1 toward the skin): inferred, graded on Tara closeup_L.
# strand height above skin x (1 - 0.75): template arm guides stand 12 mm (median) off the surface; at 0.75 the
# Robert upper-arm silhouette halo p95 is 23 px (~4 mm) vs 82 px unflattened (item 17b)
FUR_FLATTEN = 0.75


def fur_style(sex: str) -> dict:
    return {"length": 1.0, "radius": 0.0001, "lighten": 0.0, "flatten": FUR_FLATTEN} if sex == "male" else \
           {"length": 0.5, "radius": 0.00005, "lighten": 0.5, "flatten": FUR_FLATTEN}


def phenotype_params(plan: dict) -> dict:
    sex, age = plan.get("sex", "female"), float(plan.get("phenotype", {}).get("age", 34))
    return {"sheen_offset": round(-SHEEN_PER_DOUBLING * math.log2(sebum(sex, age)), 4),
            "pore_radius": pore_radius(sex), "pore_coarse": round(pore_coarse(age), 4)}


def chain(plan: dict, src: str, source: str) -> dict:
    pp = phenotype_params(plan)
    steps = []
    if source == "cc0":
        steps += [{"op": "full_skin_maps", "scalp_gain": 0.25, "scalp_blur": 3.5, "scalp_albedo_fine": 0.6},
                  {"op": "lip_detail", "seed": 7, "lines": 0.0},
                  # MakeHuman CC0 skins bake specular into the albedo: Robert nose tip L* 62.4 -> 56.1 (side 55.3) (t17r)
                  {"op": "highlight_clean"}]
    # H3 lid wrinkles ran at 3.4x the cheek's crease contrast; a CC0 base's lid lines are its painted age
    steps += [{"op": "eyelid_clean", "crease": 0.4 if source == "h3" else 1.0},
              {"op": "pore_map", "temple": True, "temple_x": 0.045, **{k: pp[f"pore_{k}"] for k in ("radius", "coarse") if pp[f"pore_{k}"] != 1.0}},
              {"op": "face_sheen", "gain": 1.0, **({"offset": pp["sheen_offset"]} if pp["sheen_offset"] else {})},
              {"op": "crease_clean"},
              *([] if source == "h3" else [{"op": "normal_lowband"}]),
              {"op": "seam_fade", "unit": "forearm_hand_L-1", "other": "*", "cm": 12},
              {"op": "seam_fade", "unit": "forearm_hand_R-1", "other": "*", "cm": 12}]
    if source == "h3":
        # last, 16-bit: 8-bit rounding of the smoothed band terraces under the rim light (t22c)
        steps += [{"op": "island_lowpass"}, {"op": "island_lowpass", "keep": 1.0, "orient": 2.0},
                  {"op": "island_lowpass", "keep": 1.0, "chroma": [4.0, 48.0, 0.4]},
                  *({"op": "seam_fade", "unit": f"forearm_hand_{s}-0", "other": f"forearm_hand_{s}-1", "cm": 6, "local": True} for s in "LR"),
                  {"op": "normal_lowband", "keep": 0.0, "gain": 4.0, "bits16": True},
                  {"op": "island_lowpass", "keep": 1.0, "chroma": [4.0, 96.0, 0.5], "lum": [4.0, 96.0, 0.45], "spare_palm": True, "albedo_only": True},
                  {"op": "normal_lowband", "zone": "perioral", "s_hi": 16.0, "keep": 0.0, "gain": 2.0, "bits16": True, "weighted": True},
                  # faint cheek pigment lines both sides (t22h); albedo only, the normal stays 16-bit
                  {"op": "crease_clean", "params": {"dmin": 1.0, "lmin": 25.0, "dlo": 0.67}, "albedo_only": True},
                  # second pass on the cleaned albedo lifts the shallower lines the first left (t22j)
                  {"op": "crease_clean", "params": {"dmin": 0.75, "lmin": 25.0, "dlo": 0.67}, "albedo_only": True},
                  # regions/lips.png is 87% perioral skin; excluding only the vermilion clears the corner ripple fan (t22k)
                  {"op": "normal_lowband", "zone": "perioral", "s_hi": 16.0, "keep": 0.0, "gain": 2.0, "bits16": True, "weighted": True, "vermilion": True},
                  # lateral canthal painted shadow: L* and a*/b* 0.6..6 mm band near the eyes, albedo only (t22m)
                  {"op": "eyelid_clean", "reach": 0.0, "crease": 0.5, "band_hi": 6.0, "crease_chroma": 0.3, "albedo_only": True},
                  # third cheek pass: short lines (lmin 12) the 25-texel passes skip (t22n)
                  {"op": "crease_clean", "params": {"dmin": 0.75, "lmin": 12.0, "dlo": 0.5}, "albedo_only": True}]
    # both sources end near-flat in normal.png (std ~1.5/255); layer the Vitruvian scan detail under it (t22o)
    steps += [{"op": "normal_base"}]
    # canthus last: at its old slot the albedo cleaners after it cut caruncle-skin a* 6.0/6.4 -> 4.2/4.7 (H7 fails, t22p)
    steps += [{"op": "canthus", "params": CANTHUS, "sclera": SCLERA}]
    return {"from": src, "phenotype": plan.get("phenotype", {}), "sex": plan.get("sex"), "derived": pp,
            "source": source, "steps": steps}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--from", dest="src", required=True)
    ap.add_argument("--source", choices=["h3", "cc0"], default="cc0")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    plan = json.loads((Path(a.run) / "plan.json").read_text())
    Path(a.out).write_text(json.dumps(chain(plan, a.src, a.source), indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
