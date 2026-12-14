#!/usr/bin/env python3
"""Dark limbal ring baked into the -r114 Vitruvian iris PNGs (eye plan Step 11, item 18z56).

The skin station's opt-in --eye-limbus (skin/minimax-h3/blender/eyes.py eye_limbus, LIMBUS dark 0.35 /
inner 0.92 / edge 0.96 / outer 1.04, adopted 18z54) applied in numpy on the eye-UV texture, so the shipped
GLBs carry it. d = distance from each eye centre / 113.8 px (the -r114 iris edge), in linear light:
  d < inner:            unchanged (pupil stamp and iris bytes kept)
  inner <= d <= 1.0:    mix(c, ring(theta), smoothstep(edge, 1.0, d)) x mix(1, dark, smoothstep(inner, 1.0, d))
  1.0 < d < outer:      mix(ring(theta) x dark, sclera(theta), smoothstep(1.0, outer, d))
  d >= outer:           unchanged (sclera bytes kept)
ring(theta) = the texture sampled at d RING_D on the same ray (the shader's IrisSection4Color stand-in, the
iris's own edge colour); sclera(theta) = sampled at d SCLERA_D, past the photo's own limbus ramp, as the
shader mixes to the flat EyeWhiteColor. Writes vitruvian-iris-<colour>-r114l.png and manifest.json
"limbus_r114l" (sources, shas, params).

  python3 tools/openclinxr/asset-pipeline/eyes/vitruvian_limbus_r114l.py

--mode multiply (item 18z74, operator: the green ring reads grey, blend it as a darkening mask): the photo's
own limbus band (d 0.90..1.00, OKLab C 5.3 -> 1.1 on green) is what RING_D 0.94 sampled, so the ring was grey.
Multiply covers it with the iris shifted outward by feather (iris(d) = texture at min(d - feather, 1 - feather)
on the same ray, so fibres continue; a single sample per ray drew radial streaks) and darkens it:
  1 - feather <= d <= 1.0:  mix(c, iris(theta), smoothstep(1 - feather, 1 - feather / 2, d)) x mix(1, dark, smoothstep(1 - feather, 1.0, d))
  1.0 < d < outer:          mix(iris(theta) x dark, sclera(theta), smoothstep(1.0, outer, d))
Writes -r<R>m PNGs and manifest "limbus_r<R>m".
"""

import hashlib
import json
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vitruvian_derive_iris_radius import R_NEW, bilinear, resample  # noqa: E402
from vitruvian_eye_resample import DST_CENTRES, linear_to_srgb, srgb_to_linear  # noqa: E402

DIR = "tools/openclinxr/asset-pipeline/eyes/vitruvian"
COLOURS = ("brown", "green", "blue", "hazel", "dark_brown")
LIMBUS = {"dark": 0.35, "inner": 0.92, "edge": 0.96, "outer": 1.04}
LIMBUS_M = {"dark": 0.6, "feather": 0.12, "outer": 1.04}
RING_D, SCLERA_D = 0.94, 1.08


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def smoothstep(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def ring(src8, P=LIMBUS, r_new=R_NEW):
    lin = srgb_to_linear(src8.astype(np.float64) / 255.0)
    H, W, _ = src8.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    out = src8.copy()
    band = np.zeros((H, W), bool)
    for cx, cy in DST_CENTRES:
        dx, dy = xx - cx, yy - cy
        d = np.hypot(dx, dy) / r_new
        m = (d >= P["inner"]) & (d < P["outer"])
        band |= m
        dm = d[m][:, None]
        ux, uy = dx[m] / (d[m] * r_new), dy[m] / (d[m] * r_new)
        rc = bilinear(lin, cx + ux * RING_D * r_new, cy + uy * RING_D * r_new)
        sc = bilinear(lin, cx + ux * SCLERA_D * r_new, cy + uy * SCLERA_D * r_new)
        c = lin[m]
        k = P["dark"]
        inside = (c + (rc - c) * smoothstep(P["edge"], 1.0, dm)) * (1 + (k - 1) * smoothstep(P["inner"], 1.0, dm))
        past = rc * k + (sc - rc * k) * smoothstep(1.0, P["outer"], dm)
        v = np.where(dm <= 1.0, inside, past)
        out[m] = np.clip(np.round(linear_to_srgb(np.clip(v, 0, 1)) * 255), 0, 255).astype(np.uint8)
    assert not (out != src8).any(-1)[~band].any(), "pixels outside the limbal annulus changed"
    return out


def ring_multiply(src8, P=LIMBUS_M, r_new=R_NEW):
    lin = srgb_to_linear(src8.astype(np.float64) / 255.0)
    H, W, _ = src8.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    out = src8.copy()
    band = np.zeros((H, W), bool)
    lo = 1.0 - P["feather"]
    for cx, cy in DST_CENTRES:
        dx, dy = xx - cx, yy - cy
        d = np.hypot(dx, dy) / r_new
        m = (d >= lo) & (d < P["outer"])
        band |= m
        dm = d[m][:, None]
        ux, uy = dx[m] / (d[m] * r_new), dy[m] / (d[m] * r_new)
        di = np.minimum(d[m] - P["feather"], lo) * r_new  # the iris shifted outward by feather, fibres kept
        ic = bilinear(lin, cx + ux * di, cy + uy * di)
        sc = bilinear(lin, cx + ux * SCLERA_D * r_new, cy + uy * SCLERA_D * r_new)
        c = lin[m]
        k = P["dark"]
        inside = (c + (ic - c) * smoothstep(lo, 1.0 - P["feather"] / 2, dm)) * (1 + (k - 1) * smoothstep(lo, 1.0, dm))
        past = ic * k + (sc - ic * k) * smoothstep(1.0, P["outer"], dm)
        v = np.where(dm <= 1.0, inside, past)
        out[m] = np.clip(np.round(linear_to_srgb(np.clip(v, 0, 1)) * 255), 0, 255).astype(np.uint8)
    assert not (out != src8).any(-1)[~band].any(), "pixels outside the limbal annulus changed"
    return out


def main():
    """No argument: -r114 PNG -> -r114l (item 18z56). --radius R (item 18z61): the 133.5 px original resampled to
    R in memory (vitruvian_derive_iris_radius.resample), ringed at R, written as -r<R>l only. --mode multiply
    (item 18z74) writes -r<R>m. --scratch DIR [--dark K] writes there and leaves the manifest alone (probes)."""
    os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../.."))
    arg = lambda k: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else None  # noqa: E731
    r_new = float(arg("--radius")) if arg("--radius") else R_NEW
    multiply = arg("--mode") == "multiply"
    scratch = arg("--scratch")
    P = dict(LIMBUS_M, dark=float(arg("--dark"))) if scratch and arg("--dark") else LIMBUS_M
    tag = ("r114" if r_new == R_NEW else f"r{r_new:g}") + ("m" if multiply else "l")
    mp = os.path.join(DIR, "manifest.json")
    with open(mp) as f:
        m = json.load(f)
    entry = {"generator": "tools/openclinxr/asset-pipeline/eyes/vitruvian_limbus_r114l.py"
             + ("" if r_new == R_NEW else f" --radius {r_new:g}") + (" --mode multiply" if multiply else ""),
             "iris_radius": round(r_new, 4), "sclera_d": SCLERA_D, "outputs": {}}
    entry.update({"limbus_multiply": P} if multiply else {"limbus": LIMBUS, "ring_d": RING_D})
    for c in COLOURS:
        src = os.path.join(DIR, f"vitruvian-iris-{c}-r114.png" if r_new == R_NEW else f"vitruvian-iris-{c}.png")
        out = os.path.join(scratch or DIR, f"vitruvian-iris-{c}-{tag}.png")
        src8 = np.array(Image.open(src).convert("RGB"))
        base = src8 if r_new == R_NEW else resample(src8, r_new)
        res = ring_multiply(base, P, r_new=r_new) if multiply else ring(base, r_new=r_new)
        Image.fromarray(res).save(out)
        entry["outputs"][c] = {"path": out, "sha256": sha256(out), "from": src, "from_sha256": sha256(src),
                               "changed_px": int((res != src8).any(-1).sum())}
        print(json.dumps({"colour": c, **entry["outputs"][c]}))
    if scratch:
        return
    m[f"limbus_{tag}"] = entry
    with open(mp, "w") as f:
        json.dump(m, f, indent=2)
        f.write("\n")


if __name__ == "__main__":
    main()
