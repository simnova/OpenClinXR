"""Hypothesis-driven evolutionary tuning of a procedural skin op ($0, unattended). Exploratory.

  python3 -m optimise.evolve --run <run> --base <skin dir> --out <dir> [--gens 6] [--lam 5] [--mu 3] [--samples 64]

Genome = canthus.py params + render_skin --canthus sclera params. Each generation: canthus.py per
child (parallel), one Blender call renders every child's closeup_face, every child is scored on
fixed screen-space ROIs from a mask render. Fitness = summed violation of the hypotheses below
(0 = all hold). Mutation is directed: genes tied to a failing hypothesis mutate at sigma 0.25 of
their range, the rest at 0.06. (mu + lambda) selection, uniform crossover of two parents.

Hypotheses (references are pixels the genome cannot touch). Lighting split (--score-light white, the default):
colour hypotheses H1 and H4-H8 read a white-light render of each child, H2 clipping and H3 read the lit render.
The lit rig's key light makes the subject-right corner brighter (unpainted caruncle L* 48.2 vs 33.1) and gives the
unpainted base a shading-only caruncle-skin a* of 3.11 (R) / 1.8 (L); under white light it is -0.33 / -0.02 with
caruncle L* 50.4 / 50.3 (evolve-canthus-3/mask, redit/p17n/lr.py). Under lit scoring H1 and H7 were coupled through
the light: paint that cleared H7L over-saturated the right (H1R). --score-light lit scores everything on the lit render.
  H1 colour   caruncle hue within 12 deg of the lips' hue (in-render mucosa reference; Gray's
              "reddish"), median chroma between the skin's median and the lips' p90 chroma. A lips-median ceiling
              (26.2, white) sat below the unpainted base caruncle (29.9 L / 28.2 R, redit/p17n/chroma.py), so H1 and
              H7 (+3 a*) had no joint solution; evolve-canthus-5w stalled at H1 chroma 0.44 / 0.30.
  H2 wet      caruncle median roughness (texels of the debug-mask caruncle) <= vermilion median
              roughness (tear film is at least as wet as lip; inferred), no clipped pixel (L* >= 99).
              Texel-domain: a render glint test (p99 - median L vs lips') moved p99 by ~1 L* between
              roughness 0.45 and 0.15 (rough-pair, 2026-11-21) and passed R in 0 of 48 children, so it
              measured light placement, which the genome does not control.
  H3 streak   lid-rim ring around the caruncle: max L* <= baseline render's max L* there + 3
              (baseline = the base skin, no canthus paint; t16d failed this by 12).
  H4 tint     medial sclera a* - central sclera a* in (1, caruncle a* - central a*).
  H5 banding  sclera a* profile from the caruncle outward (15 distance bins, bins < 50 px dropped)
              has <= max(1, the base render's count) sign changes of its slope. Bins of 14-52 px at the
              ends gave the unpainted base 2 changes (L) under the old 5 px floor; 32 of 36
              evolve-canthus-3 children failed H5L on that noise.
  H6 sides    |caruncle a* L - R| <= |skin a* L - R| + 3.
  H7 visible  per side, (caruncle - skin median a*) >= the unpainted base render's value + 3.
              Counterweight: plain skin passes H1 (skin hue 53.6 within 12 deg of vermilion 42.9)
              and the base already shows caruncle-skin a* of 1.6 (L) / 2.9 (R) from shading.
  H8 no magenta  per side, p5 hue of painted pixels (caruncle dilated 12 px, off sclera, a* > skin
              median + 4) >= floor = min(vermilion p5 hue 38.9, unpainted base's p5 there when it has
              >= 50 such pixels) - |p5 left half - p5 right half of the vermilion| (0.9). Shape test: H1 bounds the median only; t17a's median passed while
              its commissure tip read magenta (p5 33.9 L / 31.9 R; t16g, graded not magenta, 39.3/38.8).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

from lib import blender_run
from lib import skinlib as L
from lib.paths import STATION, local_store, repo_root
from optimise.recipe import CANTHUS, EYE_LOOK, SCLERA

HERE = STATION
ROOT = repo_root()  # was HERE.parents[3], the repo's tools/ folder: Blender ran with the wrong cwd
CAM = "closeup_face"
# body microrelief tile (item 16z): micro_height.py --lowcut 0.08 on "Human Materials 1 (CC0)" Material_normal,
# britdawgmasterfunk, Sketchfab, CC-BY-4.0; 100 mm per tile, std 0.1 pit units (6 um). Face unaffected.
MICRO = local_store() / "provider-cache/skin-micro/sketchfab-human-materials-1/derived/material-height-lc08.png"
MICRO_FLAGS = ["--micro", str(MICRO), "--micro-mm", "100", "--micro-amp", "0.1"] if MICRO.exists() else []
# Round-8 skin optics (P7, operator verdicts8): random-walk skin SSS, Weyrich 2006 radii, pit-modulated weight, F0 0.028
SSS_FLAGS = ["--sss-weight", "0.3", "--sss-method", "RANDOM_WALK_SKIN", "--sss-mfp", "1.82", "1.02", "0.65",
             "--sss-ior", "1.4", "--sss-cavity", "1.0", "--skin-ior", "1.4",
             # round-9 velvet (V3, operator verdicts9): sheen layer, slightly rougher, weaker specular; Robert read plasticky
             "--skin-sheen", "0.3", "--skin-rough-add", "0.05", "--skin-spec", "0.4"]
BOXES = {"R": (1000, 1180, 1290, 1460), "L": (1270, 1180, 1560, 1460)}   # medial corners, 2560 px frame
LIPS_BOX = (1000, 1880, 1560, 2160)
_U = [*BOXES.values(), LIPS_BOX]   # every score reads only these boxes: render their union (+32 px for the denoiser edge)
REGION = [str(v) for v in (min(b[0] for b in _U) - 32, min(b[1] for b in _U) - 32, max(b[2] for b in _U) + 32, max(b[3] for b in _U) + 32)]

# gene: (lo, hi, default, hypotheses it serves); defaults = t17c (evolve-canthus-7e gen02/c2, scored under EYE_LOOK, item 18z66)
GENES = {
    "car_u": (0.8, 2.6, 1.7773, "H1 H2 H3 H6"), "car_hw": (1.2, 3.0, 2.8199, "H1 H2 H3 H6"), "car_hh": (0.9, 2.2, 0.9589, "H1 H2 H3 H6"),
    "car_L": (-16.0, 6.0, -16.0, "H1 H7 H8"), "car_a": (12.0, 42.0, 29.981, "H1 H4 H7 H8"), "car_b": (6.0, 24.0, 19.5325, "H1 H8"),
    "rough_car": (0.15, 0.45, 0.2537, "H2 H3"), "wet_core": (0.0, 0.8, 0.7345, "H2 H3"), "relief": (0.0, 1.5, 0.3297, "H3"),
    "mottle": (0.0, 5.0, 3.699, "H1"), "feather": (0.8, 3.0, 1.6487, "H3"),
    "mar_L": (-8.0, 2.0, -3.9646, "H3"), "mar_a": (8.0, 26.0, 21.764, "H3"), "rough_mar": (0.3, 0.6, 0.4636, "H3"),
    "med_gain": (0.0, 0.8, 0.6985, "H4 H5"), "med_to": (0.019, 0.026, 0.0235, "H4 H5"),
    "tint_g": (0.30, 0.65, 0.5065, "H4"), "tint_b": (0.30, 0.60, 0.4142, "H4"),
    "plica_gain": (0.0, 0.7, 0.45, "H5"), "plica_to": (0.0190, 0.0215, 0.0198, "H5"),
}


def express(g: dict) -> tuple[dict, dict]:
    """Genome -> (canthus.py params, sclera.json)."""
    cp = {"caruncle": [g["car_u"], g["car_hw"], g["car_hh"]],
          "target_caruncle": [g["car_L"], g["car_a"], g["car_b"]],
          "target_margin": [g["mar_L"], g["mar_a"], 14.0],
          "rough_caruncle": g["rough_car"], "rough_margin": g["rough_mar"], "rough_plica": g["rough_mar"],
          "wet_core": g["wet_core"], "relief": g["relief"], "mottle": g["mottle"], "feather": g["feather"],
          "caruncle_smax": 3.6}   # recipe value (item 16t): 6.0 keeps a detached blob on the upper fold
    sc = {"med_gain": g["med_gain"], "med_to": g["med_to"], "tint": [0.80, g["tint_g"], g["tint_b"]],
          "plica_gain": g["plica_gain"], "plica_to": g["plica_to"]}
    return cp, sc


def recipe_genome() -> dict:
    """recipe.CANTHUS/SCLERA as a genome (inverse of express)."""
    c, s = CANTHUS, SCLERA
    return {"car_u": c["caruncle"][0], "car_hw": c["caruncle"][1], "car_hh": c["caruncle"][2],
            "car_L": c["target_caruncle"][0], "car_a": c["target_caruncle"][1], "car_b": c["target_caruncle"][2],
            "rough_car": c["rough_caruncle"], "wet_core": c["wet_core"], "relief": c["relief"], "mottle": c["mottle"],
            "feather": c["feather"], "mar_L": c["target_margin"][0], "mar_a": c["target_margin"][1],
            "rough_mar": c["rough_margin"], "med_gain": s["med_gain"], "med_to": s["med_to"], "tint_g": s["tint"][1],
            "tint_b": s["tint"][2], "plica_gain": s["plica_gain"], "plica_to": s["plica_to"]}


def lip_ref(skin: Path, run: Path) -> np.ndarray:
    """Vermilion texels only: lip-fields.png R (lip_detail.py's v) > 0.5. regions/lips.png alone
    also holds perioral skin (evolve-canthus-1 lips ROI was 94% of its box, chroma 25.9 vs skin 25)."""
    f = skin / "lip-fields.png"
    if f.exists():
        return L.read_rgb(f)[..., 0] > 0.5
    zone = L.read_gray(run / "regions" / "lips.png") > 0.5
    return zone & (L.to_lab(L.read_rgb(skin / "albedo.png"))[..., 1] > 25.0)


def py(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, *args], cwd=HERE, capture_output=True, text=True, check=True)


def render(run: Path, out: Path, skins: dict[str, Path], samples: int, extra: list[str], light: str = "lit") -> None:
    out.mkdir(parents=True, exist_ok=True)
    cmd = ["--phenotype", str(run / "base" / "phenotype.json"), "--out", str(out), "--res", "2560",
           "--samples", str(samples), "--light", light, "--turnaround", "--closeup", "--deform", "smooth",
           "--lip-detail", "0.7", "--pores", "1", "--pore-cavity", "0.15", "--pore-spec-occl", "0.8", "--pore-graze", "0.7", "--eyelashes", "03", "--mouth", "--jaw-close", "2", "--ear-sss", "0.5", "--pore-body-spacing", "1.0",
           *MICRO_FLAGS, *SSS_FLAGS, *EYE_LOOK, "--only", CAM, "--region", *REGION, *extra]
    for k, v in skins.items():
        cmd += ["--skin", f"{k}={v}"]
    blender_run.run(cmd, out / "blender.log", cwd=ROOT)


def lab_of(path: Path) -> np.ndarray:
    return L.to_lab(L.read_rgb(path))


def rois(mask_png: Path, base_png: Path) -> dict:
    """Fixed screen-space ROIs from the flat-colour mask render (canthus.py --debug + lips orange)."""
    m = L.read_rgb(mask_png)
    r, g, b = m[..., 0], m[..., 1], m[..., 2]
    green = (g > 0.6) & (r < 0.35) & (b < 0.35)
    orange = (r > 0.8) & (g > 0.3) & (g < 0.7) & (b < 0.25)
    base = lab_of(base_png)
    sat = np.hypot(base[..., 1], base[..., 2])
    sclera = (base[..., 0] > 62) & (sat < 12)
    out = {"lips": np.zeros(green.shape, bool), "car_tex": None, "lip_rough": None}
    x0, y0, x1, y1 = LIPS_BOX
    out["lips"][y0:y1, x0:x1] = orange[y0:y1, x0:x1]
    for side, (x0, y0, x1, y1) in BOXES.items():
        box = np.zeros(green.shape, bool)
        box[y0:y1, x0:x1] = True
        car = green & box
        k = np.ones((3, 3), np.uint8)
        near = cv2.dilate(car.astype(np.uint8), k, iterations=12).astype(bool)
        core = cv2.dilate(car.astype(np.uint8), k, iterations=2).astype(bool)
        sc = sclera & box
        ys, xs = np.where(car)
        cx, cy = xs.mean(), ys.mean()
        yy, xx = np.mgrid[0:green.shape[0], 0:green.shape[1]]
        dist = np.hypot(xx - cx, yy - cy)
        dsc = dist[sc]
        skin = box & ~sclera & ~cv2.dilate((car | sc).astype(np.uint8), k, iterations=20).astype(bool) & (base[..., 0] > 35)
        out[side] = {"car": car, "ring": near & ~core & ~sclera & (base[..., 0] > 35),
                     "sc_med": sc & (dist < np.percentile(dsc, 30)), "sc_cen": sc & (dist > np.percentile(dsc, 70)),
                     "sclera": sc, "dist": dist, "skin": skin}
    return out


def hue(lab: np.ndarray) -> float:
    return math.degrees(math.atan2(float(np.median(lab[:, 2])), float(np.median(lab[:, 1]))))


def chroma(lab: np.ndarray) -> float:
    return float(np.hypot(np.median(lab[:, 1]), np.median(lab[:, 2])))


def texel_rois(R: dict, mask_skin: Path, base: Path, run: Path) -> None:
    m = L.read_rgb(mask_skin / "albedo.png")
    R["car_tex"] = (m[..., 1] > 0.6) & (m[..., 0] < 0.35) & (m[..., 2] < 0.35)
    R["lip_rough"] = float(np.median(L.read_gray(base / "roughness.png")[lip_ref(base, run)]))


def painted_hue_p5(lab: np.ndarray, R: dict, side: str) -> tuple[float, int]:
    z = R[side]
    area = cv2.dilate(z["car"].astype(np.uint8), np.ones((3, 3), np.uint8), iterations=12).astype(bool) & ~z["sclera"]
    px = lab[area & (lab[..., 1] > np.median(lab[z["skin"]][:, 1]) + 4)]
    if len(px) == 0:
        return 180.0, 0
    return float(np.percentile(np.degrees(np.arctan2(px[:, 2], px[:, 1])), 5)), len(px)


def hue_floor(base_lab: np.ndarray, R: dict) -> dict:
    ys, xs = np.where(R["lips"])
    h = np.degrees(np.arctan2(base_lab[ys, xs, 2], base_lab[ys, xs, 1]))
    lip5 = float(np.percentile(h, 5))
    cx = np.median(xs)                  # tolerance: vermilion p5 hue, left half vs right half (0.9 deg)
    tol = abs(float(np.percentile(h[xs < cx], 5)) - float(np.percentile(h[xs >= cx], 5)))
    out = {"tol": tol}
    for side in ("L", "R"):
        b5, n = painted_hue_p5(base_lab, R, side)
        out[side] = (min(lip5, b5) if n >= 50 else lip5) - tol
    return out


def profile_changes(lab: np.ndarray, R: dict, side: str) -> int:
    z = R[side]
    d = z["dist"][z["sclera"]]
    a = lab[z["sclera"]][:, 1]
    idx = np.digitize(d, np.linspace(d.min(), d.max(), 16))
    prof = np.array([a[idx == i].mean() for i in range(1, 16) if (idx == i).sum() >= 50])
    sl = np.diff(cv2.GaussianBlur(prof.reshape(-1, 1).astype(np.float32), (1, 5), 1).ravel())
    sign = np.sign(sl[np.abs(sl) > 0.15])
    return int((np.diff(sign) != 0).sum()) if len(sign) > 1 else 0


def car_skin_da(lab: np.ndarray, R: dict) -> dict:
    return {s: float(np.median(lab[R[s]["car"]][:, 1]) - np.median(lab[R[s]["skin"]][:, 1])) for s in ("L", "R")}


def score(png: Path, R: dict, base_ring_max: dict, skin: Path, png_lit: Path | None = None) -> dict:
    lab = lab_of(png)
    lab_l = lab_of(png_lit) if png_lit else lab
    lips = lab[R["lips"]]
    lip_hue, lip_chroma = hue(lips), chroma(lips)
    lip_c90 = float(np.percentile(np.hypot(lips[:, 1], lips[:, 2]), 90))
    car_rough = float(np.median(L.read_gray(skin / "roughness.png")[R["car_tex"]]))
    v, meas = {}, {"lip_hue": round(lip_hue, 1), "lip_chroma": round(lip_chroma, 1), "lip_c90": round(lip_c90, 1),
                   "lip_rough": round(R["lip_rough"], 3), "car_rough": round(car_rough, 3)}
    v["H2"] = max(0.0, car_rough - R["lip_rough"]) / 0.05
    car_a = {}
    skin_a = {}
    for side in ("L", "R"):
        z = R[side]
        car, skin = lab[z["car"]], lab[z["skin"]]
        car_a[side], skin_a[side] = float(np.median(car[:, 1])), float(np.median(skin[:, 1]))
        h, c, sc_ = hue(car), chroma(car), chroma(skin)
        lo, hi = min(sc_, lip_c90), max(sc_, lip_c90)
        v[f"H1{side}"] = max(0.0, abs(h - lip_hue) - 12) / 12 + max(0.0, lo - c, c - hi) / 5
        glint = float(np.percentile(car[:, 0], 99) - np.median(car[:, 0]))
        v[f"H2{side}"] = float((lab_l[z["car"]][:, 0] >= 99).mean()) * 20
        ring_max = float(np.percentile(lab_l[z["ring"]][:, 0], 99.5))
        v[f"H3{side}"] = max(0.0, ring_max - (base_ring_max[side] + 3)) / 3
        a_med, a_cen = float(np.median(lab[z["sc_med"]][:, 1])), float(np.median(lab[z["sc_cen"]][:, 1]))
        d_sc, d_car = a_med - a_cen, car_a[side] - a_cen
        v[f"H4{side}"] = max(0.0, 1 - d_sc) / 2 + max(0.0, d_sc - d_car) / 2
        changes = profile_changes(lab, R, side)
        v[f"H5{side}"] = max(0, changes - max(1, R["base_changes"][side])) / 2
        meas[side] = {"car_hue": round(h, 1), "car_chroma": round(c, 1), "skin_chroma": round(sc_, 1),
                      "glint": round(glint, 1), "ring_max": round(ring_max, 1), "sclera_da": round(d_sc, 2),
                      "car_da": round(d_car, 2), "profile_changes": changes}
    v["H6"] = max(0.0, abs(car_a["L"] - car_a["R"]) - (abs(skin_a["L"] - skin_a["R"]) + 3)) / 3
    for side in ("L", "R"):
        d = car_a[side] - skin_a[side]
        v[f"H7{side}"] = max(0.0, R["base_da"][side] + 3 - d) / 3
        meas[side]["car_skin_da"] = round(d, 2)
        h5, _ = painted_hue_p5(lab, R, side)
        v[f"H8{side}"] = max(0.0, R["hue_floor"][side] - h5) / 3
        meas[side]["painted_hue_p5"] = round(h5, 1)
    return {"fitness": round(sum(v.values()), 4), "violations": {k: round(x, 3) for k, x in v.items()},
            "failed": sorted({k[:2] for k, x in v.items() if x > 0}), "measured": meas}


def mutate(g: dict, failed: list[str], rng: np.random.Generator) -> dict:
    out = dict(g)
    for k, (lo, hi, _, hyps) in GENES.items():
        hot = any(h in hyps.split() for h in failed)
        sigma = (0.25 if hot else 0.06) * (hi - lo)
        if hot or rng.random() < 0.3:
            out[k] = float(np.clip(g[k] + rng.normal(0, sigma), lo, hi))
    return out


def cross(a: dict, b: dict, rng: np.random.Generator) -> dict:
    return {k: (a[k] if rng.random() < 0.5 else b[k]) for k in GENES}


def build(run: Path, base: Path, d: Path, g: dict) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    cp, sc = express(g)
    (d / "genome.json").write_text(json.dumps(g, indent=1, sort_keys=True))
    (d / "params.json").write_text(json.dumps(cp))
    skin = d / "skin"
    py("-m", "ops.canthus", "--run", str(run), "--src", str(base), "--dst", str(skin), "--params", str(d / "params.json"))
    (skin / "sclera.json").write_text(json.dumps(sc))
    return skin


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--base", required=True, help="skin without canthus paint (control and source)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--gens", type=int, default=6)
    ap.add_argument("--lam", type=int, default=5)
    ap.add_argument("--mu", type=int, default=3)
    ap.add_argument("--samples", type=int, default=64)
    ap.add_argument("--seed", type=int, default=20261120)
    ap.add_argument("--score-light", choices=["white", "lit"], default="white")
    ap.add_argument("--genome", help="score one genome and exit: 'recipe' (recipe.CANTHUS/SCLERA) or a genome JSON")
    a = ap.parse_args()
    run, base, out = Path(a.run).resolve(), Path(a.base).resolve(), Path(a.out).resolve()
    rng = np.random.default_rng(a.seed)
    out.mkdir(parents=True, exist_ok=True)
    log = (out / "log.jsonl").open("a", encoding="utf-8")  # noqa: SIM115 - append log open for the whole run

    # fixed ROIs: flat-colour mask skin (canthus --debug, lips orange), white light; baseline render lit
    mk = out / "mask"
    if not (mk / f"mask-{CAM}.png").exists():
        py("-m", "ops.canthus", "--run", str(run), "--src", str(base), "--dst", str(mk / "skin"), "--debug")
        alb = L.read_rgb(mk / "skin" / "albedo.png")
        lips = lip_ref(base, run)
        alb[lips] = (1.0, 0.5, 0.0)
        L.write_png(mk / "skin" / "albedo.png", alb)
        render(run, mk, {"mask": mk / "skin", "base": base}, a.samples, ["--view", "Standard"], light="white")
    if not (mk / "lit" / f"base-{CAM}.png").exists():
        render(run, mk / "lit", {"base": base}, a.samples, ["--canthus"], light="both")
    white = a.score_light == "white"
    base_col = mk / "lit" / (f"base-{CAM}.png" if white else f"base-{CAM}_lit.png")
    R = rois(mk / f"mask-{CAM}.png", mk / f"base-{CAM}.png")
    texel_rois(R, mk / "skin", base, run)
    R["base_da"] = car_skin_da(lab_of(base_col), R)
    R["hue_floor"] = hue_floor(lab_of(base_col), R)
    R["base_changes"] = {s: profile_changes(lab_of(base_col), R, s) for s in ("L", "R")}
    base_lab = lab_of(mk / "lit" / f"base-{CAM}_lit.png")
    base_ring = {s: float(np.percentile(base_lab[R[s]["ring"]][:, 0], 99.5)) for s in ("L", "R")}
    log.write(json.dumps({"event": "rois", "base_ring_max": base_ring,
                          "px": {s: {k: int(R[s][k].sum()) for k in ("car", "ring", "sc_med", "sc_cen", "skin")} for s in ("L", "R")},
                          "lips_px": int(R["lips"].sum())}) + "\n")
    log.flush()

    pop: list[dict] = []
    start = {k: v[2] for k, v in GENES.items()}
    if a.genome:
        g = recipe_genome() if a.genome == "recipe" else {**start, **json.loads(Path(a.genome).read_text())}
        gd = out / f"genome-{Path(a.genome).stem}"
        skin = build(run, base, gd / "c0", g)
        render(run, gd / "r", {"c0": skin}, a.samples, ["--canthus"], light="both" if white else "lit")
        lit_png = gd / "r" / f"c0-{CAM}_lit.png"
        sc = score(gd / "r" / f"c0-{CAM}.png", R, base_ring, skin, lit_png) if white else score(lit_png, R, base_ring, skin)
        (gd / "c0" / "score.json").write_text(json.dumps(sc, indent=1))
        log.write(json.dumps({"event": "genome", "id": gd.name, "genome": g, "score": sc}) + "\n")
        L.emit({"genome": gd.name, "fitness": sc["fitness"], "failed": sc["failed"], "violations": sc["violations"]})
        return
    for gen in range(a.gens):
        if gen == 0:
            kids = [start] + [mutate(start, [], rng) for _ in range(a.lam - 1)]
        else:
            kids = []
            for _ in range(a.lam):
                p1, p2 = pop[rng.integers(len(pop))], pop[rng.integers(len(pop))]
                child = cross(p1["genome"], p2["genome"], rng) if rng.random() < 0.4 else dict(p1["genome"])
                kids.append(mutate(child, p1["score"]["failed"], rng))
        gd = out / f"gen{gen:02d}"
        with ThreadPoolExecutor(max_workers=min(a.lam, os.cpu_count() or 4)) as ex:
            skins = list(ex.map(lambda i: build(run, base, gd / f"c{i}", kids[i]), range(len(kids))))  # noqa: B023 - map is consumed inside this iteration
        render(run, gd / "r", {f"c{i}": s for i, s in enumerate(skins)}, a.samples, ["--canthus"], light="both" if white else "lit")
        for i, g in enumerate(kids):
            lit_png = gd / "r" / f"c{i}-{CAM}_lit.png"
            sc = score(gd / "r" / f"c{i}-{CAM}.png", R, base_ring, skins[i], lit_png) if white else score(lit_png, R, base_ring, skins[i])
            ind = {"gen": gen, "id": f"gen{gen:02d}/c{i}", "genome": g, "score": sc}
            (gd / f"c{i}" / "score.json").write_text(json.dumps(sc, indent=1))
            log.write(json.dumps({"event": "child", **ind}) + "\n")
            pop.append(ind)
        pop = sorted(pop, key=lambda x: x["score"]["fitness"])[:a.mu]
        best = pop[0]
        log.write(json.dumps({"event": "gen", "gen": gen, "best": best["id"], "fitness": best["score"]["fitness"],
                              "failed": best["score"]["failed"]}) + "\n")
        log.flush()
        print(json.dumps({"gen": gen, "best": best["id"], "fitness": best["score"]["fitness"],
                          "failed": best["score"]["failed"]}), flush=True)
        for old in gd.glob("c*/skin"):
            if f"{gd.name}/{old.parent.name}" not in {p["id"] for p in pop}:
                shutil.rmtree(old)             # keep only survivors' 4K maps
    (out / "best.json").write_text(json.dumps(pop[0], indent=1))
    L.emit({"best": pop[0]["id"], "fitness": pop[0]["score"]["fitness"], "failed": pop[0]["score"]["failed"]})


if __name__ == "__main__":
    main()
