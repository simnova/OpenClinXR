"""Phenotype -> CC0 redit chain. The one place recipe parameters depend on the actor.

Case-skin (free route only): the source is always CC0, the Vitruvian normal_base
step is gone (its mesh-transfer inputs are not staged), and there is no bake
(no provider render_edit). --source and --skip-normal-base do not exist here.

  python3 -m optimise.recipe --run <run> --from <skin dir relative to run> --out <chain.json>
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

# t17c = evolve-canthus-7e gen02/c2: all of H1-H8 hold under EYE_LOOK (item 18z66); the previous 6w gen03/c3 values
# failed H7L there (fitness 0.0799, item 18z67)
CANTHUS = {"caruncle": [1.7773, 2.8199, 0.9589], "target_caruncle": [-16.0, 29.981, 19.5325], "target_margin": [-3.9646, 21.764, 14.0], "rough_caruncle": 0.2537, "rough_margin": 0.4636, "rough_plica": 0.4636, "wet_core": 0.7345, "relief": 0.3297, "mottle": 3.699, "feather": 1.6487, "caruncle_smax": 3.6, "caruncle_chroma_k": 1.5}
SCLERA = {"med_gain": 0.6985, "med_to": 0.0235, "tint": [0.8, 0.5065, 0.4142], "plica_gain": 0.45, "plica_to": 0.0198}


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


def phenotype_params(plan: dict) -> dict:
    sex, age = plan.get("sex", "female"), float(plan.get("phenotype", {}).get("age", 34))
    return {"sheen_offset": round(-SHEEN_PER_DOUBLING * math.log2(sebum(sex, age)), 4),
            "pore_radius": pore_radius(sex), "pore_coarse": round(pore_coarse(age), 4)}


# Pore lattice, furrows, palm ridges (rounds 5-9). pore_map writes only its own maps.
PORE_EXTRAS = {"glabrous": True, "furrow_regions": True, "forearm_xl": 0.8, "palm_mesh": 12, "glabrous_mesh": True, "depth": 0.85}


def chain(plan: dict, src: str) -> dict:
    """CC0 chain, no provider bake: control base -> redit ops -> uv_pad."""
    pp = phenotype_params(plan)
    steps = [{"op": "full_skin_maps", "scalp_gain": 0.25, "scalp_blur": 3.5, "scalp_albedo_fine": 0.6},
             {"op": "lip_detail", "seed": 7, "lines": 0.0},
             # MakeHuman CC0 skins bake specular into the albedo: Robert nose tip L* 62.4 -> 56.1 (side 55.3) (t17r);
             # grow_q 98: young_caucasian_male2's tip highlight has a pale halo under q, core-only left it at
             # L* 55.6 vs 43 around; grown 44.2 (18z37)
             {"op": "highlight_clean", "grow_q": 98}]
    # H3 lid wrinkles ran at 3.4x the cheek's crease contrast; a CC0 base's lid lines are its painted age
    steps += [{"op": "lid_even"},
              {"op": "eyelid_clean", "crease": 1.0},
              {"op": "pore_map", "temple": True, "temple_x": 0.045,
               **{k: pp[f"pore_{k}"] for k in ("radius", "coarse") if pp[f"pore_{k}"] != 1.0}, **PORE_EXTRAS,
               # cheek/chin/forehead read pebbled at 1:1 on the older face (round 9, Robert a25); zone edges blended (round 10)
               "zone_depth": {"forehead": 0.7, "cheek": 0.7, "chin": 0.7}, "zone_iters": 48, "zone_blur": 30.0},
              {"op": "face_sheen", "gain": 1.0, **({"offset": pp["sheen_offset"]} if pp["sheen_offset"] else {})},
              {"op": "crease_clean"},
              {"op": "normal_lowband"},
              # CC0 base: painted abdomen folds (item 18z3)
              {"op": "crease_clean", "zone": "abdomen", "params": {"dmin": 0.9, "dlo": 0.5, "amin": 0.3, "lmin": 60, "k": 15}},
              {"op": "seam_fade", "unit": "forearm_hand_L-1", "other": "*", "cm": 12},
              {"op": "seam_fade", "unit": "forearm_hand_R-1", "other": "*", "cm": 12}]
    # canthus last among the albedo cleaners: at its old slot they cut caruncle-skin a* 6.0/6.4 -> 4.2/4.7 (H7, t22p)
    steps += [{"op": "canthus", "params": CANTHUS, "sclera": SCLERA},
              {"op": "side_lowband"},
              {"op": "edge_lowband", "zone": "spine_trunk", "width": 45.0, "rim": 6.0},
              {"op": "island_lowpass", "keep": 1.0, "chroma": [4.0, 96.0, 0.5], "lum": [4.0, 96.0, 0.45], "albedo_only": True, "spare_palm": True}]
    # thumb palm-seam line: narrow colour blend, then pad detail maps 8 texels and everything 1 (verdicts11)
    steps += [{"op": "palm_blend", "normal_fade": 0.7, "sigma": 2.0},
              {"op": "body_tone", "head": 1.0},   # CC0 body albedo sat grey against the plan tone (18z7)
              {"op": "finish"},
              {"op": "uv_pad", "inset": 8, "maps": ["normal", "pore-map", "pore-body", "furrow-map", "furrow-weight", "furrow-xl", "ridge-weight", "crease-mask"]},
              {"op": "uv_pad", "inset": 1}]
    return {"from": src, "phenotype": plan.get("phenotype", {}), "sex": plan.get("sex"), "derived": pp,
            "source": "cc0", "steps": steps}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--from", dest="src", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    plan = json.loads((Path(a.run) / "plan.json").read_text())
    Path(a.out).write_text(json.dumps(chain(plan, a.src), indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
