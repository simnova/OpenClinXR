"""Phenotype + source -> redit chain. The one place recipe parameters depend on the actor.

  python3 -m optimise.recipe --run <run> --from <skin dir relative to run> [--source h3|cc0] --out <chain.json>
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


# Skin shine, render_skin flags appended after evolve.SSS_FLAGS (the last value wins). Graded on two actors:
# Robert (male 52) picked V3 velvet (verdicts9), Tara (female 34) W2 = half velvet with the sheen tinted by Base
# Color (verdicts11; V3's white sheen read paler on her). Male -> V3, female -> W2: inferred from those two.
SHINE_MALE = ["--skin-sheen", "0.3", "--skin-rough-add", "0.05", "--skin-spec", "0.4"]
SHINE_FEMALE = ["--skin-sheen", "0.15", "--skin-rough-add", "0.025", "--skin-spec", "0.45", "--skin-sheen-tint", "1.0"]


def shine(plan: dict) -> list[str]:
    return SHINE_MALE if plan.get("sex") == "male" else SHINE_FEMALE


# Eye look, render_skin flags for every actor (eye plan gate 4, 18z63): Vitruvian photo iris at the 120 px edge (18z79),
# corneal catchlight, limbal ring; hue/edge/ring numbers live in blender/eyes.py. Parallax and vessels stay opt-in.
# --eye-key-angle 0.2: soft lid shadow on the sclera from an eye-only Key copy (item 18z89, operator choice 2026-11-27)
EYE_LOOK = ["--eye-look", "vitruvian", "--eye-catchlight", "--eye-limbus", "--eye-key-angle", "0.2"]


def bald(plan: dict) -> bool:
    """No scalp hair groom: the scan relief and the temple edge show on the scalp (robert-fix)."""
    return float(plan.get("phenotype", {}).get("hair_density", 0.0)) < 0.2


# Pore lattice, furrows, palm ridges (rounds 5-9). pore_map writes only its own maps, so one call serves both sources.
PORE_EXTRAS = {"glabrous": True, "furrow_regions": True, "forearm_xl": 0.8, "palm_mesh": 12, "glabrous_mesh": True, "depth": 0.85}
# Reference-photo bake (rounds 4-10): front at gain 2, sides at 1.5 on the faces turned toward their camera.
BAKE = {"face": {"gain": 2.0}, "face34L": {"gain": 1.5, "facing": [0.5, 0.8]}, "face34R": {"gain": 1.5, "facing": [0.5, 0.8]}}
BAKE_COMMON = {"srcdir": "src", "brow_dark": 4, "brow_dilate": 31, "scalp_mm": 60}


def chain(plan: dict, src: str, source: str, bake: dict | None = None) -> dict:
    """bake: {view: candidate sha prefix} from <run>/redit/bake.json; absent -> no bake, no normal_delta."""
    pp = phenotype_params(plan)
    steps = []
    if source == "cc0":
        steps += [{"op": "full_skin_maps", "scalp_gain": 0.25, "scalp_blur": 3.5, "scalp_albedo_fine": 0.6},
                  {"op": "lip_detail", "seed": 7, "lines": 0.0},
                  # MakeHuman CC0 skins bake specular into the albedo: Robert nose tip L* 62.4 -> 56.1 (side 55.3) (t17r);
                  # grow_q 98: young_caucasian_male2's tip highlight has a pale halo under q, core-only left it at
                  # L* 55.6 vs 43 around; grown 44.2 (18z37)
                  {"op": "highlight_clean", "grow_q": 98}]
    # H3 lid wrinkles ran at 3.4x the cheek's crease contrast; a CC0 base's lid lines are its painted age
    steps += [{"op": "eyelid_clean", "crease": 0.4 if source == "h3" else 1.0},
              {"op": "pore_map", "temple": True, "temple_x": 0.045,
               **{k: pp[f"pore_{k}"] for k in ("radius", "coarse") if pp[f"pore_{k}"] != 1.0}, **PORE_EXTRAS,
               # cheek/chin/forehead read pebbled at 1:1 on the older face (round 9, Robert a25); zone edges blended (round 10)
               **({"zone_depth": {"forehead": 0.7, "cheek": 0.7, "chin": 0.7}, "zone_iters": 48, "zone_blur": 30.0}
                  if source == "cc0" else {})},
              {"op": "face_sheen", "gain": 1.0, **({"offset": pp["sheen_offset"]} if pp["sheen_offset"] else {})},
              {"op": "crease_clean"},
              *([] if source == "h3" else [{"op": "normal_lowband"},
                                           # CC0 base: painted abdomen folds (item 18z3)
                                           {"op": "crease_clean", "zone": "abdomen", "params": {"dmin": 0.9, "dlo": 0.5, "amin": 0.3, "lmin": 60, "k": 15}}]),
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
    # both sources end near-flat in normal.png (std ~1.5/255); layer the Vitruvian scan detail under it (t22o).
    # Body variant off the head (orange peel), hand relief damped (pebbles); scalp relief damped for every actor
    # (Kevin, hair_density 0.58: side-of-head grain DoG1-4 std 1.33 -> 0.91, 18z38; a groom that dense shows scalp);
    # bald: also level the temple edge; the scan relief beside the nose renders as a line (verdicts12, Robert a34).
    steps += [{"op": "normal_base", **({"level": 0.12} if bald(plan) else {}), "body_base": "s4096pm",
               "scalp_detail": 0.4, "hand_detail": 0.5, "mix": 0.5,
               "fade_zones": ["nose", "bridge"], "fade_cm": 1.5, "fade_gain": 0.0}]
    # canthus last among the albedo cleaners: at its old slot they cut caruncle-skin a* 6.0/6.4 -> 4.2/4.7 (H7, t22p)
    steps += [{"op": "canthus", "params": CANTHUS, "sclera": SCLERA}]
    base_at = len(steps) - 1
    if bake:
        steps += [{"op": "bake", "view": v, "sha": bake[v], **BAKE_COMMON, **BAKE[v]} for v in BAKE if v in bake]
        # bake relief over the pre-bake base, nose/bridge at 0.3; the cheek/forehead delta fades to 0.15 beyond 1.5 cm
        # of the eyes, nose and mouth (verdicts11 soft blend, Robert a33)
        steps += [{"op": "normal_delta", "base": f"@{base_at}", "gain": 1.5, "scalp_gain": 0.25, "scalp_blur": 3.5,
                   "zones": ["bridge", "nose"], "zone_gain": 0.3, "zone_iters": 48,
                   "keep_zones": ["eyelid", "nose", "bridge", "mouth"], "keep_cm": 1.5, "far_gain": 0.15}]
    steps += [{"op": "side_lowband"}]
    if source == "cc0":
        steps += [{"op": "edge_lowband", "zone": "spine_trunk", "width": 45.0, "rim": 6.0},
                  {"op": "island_lowpass", "keep": 1.0, "chroma": [4.0, 96.0, 0.5], "lum": [4.0, 96.0, 0.45], "albedo_only": True, "spare_palm": True}]
    # thumb palm-seam line: narrow colour blend, then pad detail maps 8 texels and everything 1 (verdicts11)
    steps += [{"op": "palm_blend", "normal_fade": 0.7, "sigma": 2.0}]
    if source == "cc0":
        steps += [{"op": "body_tone", "head": 1.0}]   # CC0 body albedo sat grey against the plan tone (18z7)
    steps += [{"op": "uv_pad", "inset": 8, "maps": ["normal", "pore-map", "pore-body", "furrow-map", "furrow-weight", "furrow-xl", "ridge-weight", "crease-mask"]},
              {"op": "uv_pad", "inset": 1}]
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
    bake = Path(a.run) / "redit" / "bake.json"
    bake = json.loads(bake.read_text()) if bake.exists() else None
    Path(a.out).write_text(json.dumps(chain(plan, a.src, a.source, bake), indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
