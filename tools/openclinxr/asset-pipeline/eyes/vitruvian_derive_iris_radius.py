#!/usr/bin/env python3
"""Vitruvian iris textures at the MPFB procedural iris radius (eye plan Step 11, item 18z50).

The committed vitruvian-iris-<colour>.png put the iris edge at 133.5 px of 1024; the MakeHuman
low-poly eye UV's MPFB iris edge is IrisToEyeWhiteRelation x EyeballSize = 0.39 x 0.285 x 1024
= 113.8 px (Step 0: 15.3 mm vs 12.8 mm iris on the posed eye). The EXR sources are not on every
machine, so this derives from the committed PNGs by a radial resample about each eye centre:
  r <= A:        uniform scale k = R_NEW / IRIS_R (pupil, iris, limbus band shrink together;
                 the skin station already shows the iris at this scale: eyes.vitruvian_iris s=1.173)
  A < r < R_ID:  linear from (A, (IRIS_R + LIMBUS_W)) to (R_ID, R_ID), sclera stretched outward
  r >= R_ID:     byte-identical (template outside the resampled sclera, asserted)
with A = k x (IRIS_R + LIMBUS_W), R_ID = DST_SCL_OUT + DST_SCL_FEATHER. Bilinear in linear light.
Writes vitruvian-iris-<colour>-r114.png and manifest.json "iris_radius_r114" (sources, shas).

  python3 tools/openclinxr/asset-pipeline/eyes/vitruvian_derive_iris_radius.py
"""

import hashlib
import json
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vitruvian_eye_resample import (
    DST_CENTRES,
    DST_SCL_FEATHER,
    DST_SCL_OUT,
    IRIS_R,
    LIMBUS_W,
    linear_to_srgb,
    srgb_to_linear,
)

DIR = "tools/openclinxr/asset-pipeline/eyes/vitruvian"
COLOURS = ("brown", "green", "blue", "hazel", "dark_brown")
R_NEW = 0.39 * 0.285 * 1024   # MPFB procedural iris edge in px (skin station eyes.IRIS_REL x EYEBALL_UV)
K = R_NEW / IRIS_R
A = K * (IRIS_R + LIMBUS_W)
R_ID = DST_SCL_OUT + DST_SCL_FEATHER


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def src_radius(r, r_new=R_NEW):
    k = r_new / IRIS_R
    a = k * (IRIS_R + LIMBUS_W)
    s_out = IRIS_R + LIMBUS_W
    return np.where(r <= a, r / k, np.where(r < R_ID, s_out + (r - a) * (R_ID - s_out) / (R_ID - a), r))


def bilinear(img, x, y):
    H, W, _ = img.shape
    x = np.clip(x, 0, W - 1.000001)
    y = np.clip(y, 0, H - 1.000001)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def resample(src8, r_new=R_NEW):
    """The resampled uint8 RGB array (the PNG derive() writes)."""
    lin = srgb_to_linear(src8.astype(np.float64) / 255.0)
    H, W, _ = src8.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    out = src8.copy()
    inside = np.zeros((H, W), bool)
    for cx, cy in DST_CENTRES:
        dx, dy = xx - cx, yy - cy
        r = np.hypot(dx, dy)
        m = r < R_ID
        inside |= m
        f = np.where(r > 0, src_radius(r, r_new) / np.maximum(r, 1e-9), IRIS_R / r_new)
        smp = bilinear(lin, cx + dx[m] * f[m], cy + dy[m] * f[m])
        out[m] = np.clip(np.round(linear_to_srgb(np.clip(smp, 0, 1)) * 255), 0, 255).astype(np.uint8)
    assert not (out != src8).any(-1)[~inside].any(), "pixels outside the resampled discs changed"
    return out


def derive(src_path, out_path, r_new=R_NEW):
    src8 = np.array(Image.open(src_path).convert("RGB"))
    out = resample(src8, r_new)
    Image.fromarray(out).save(out_path)
    return int((out != src8).any(-1).sum())


def main():
    """No argument: -r114 (item 18z50). --radius R (item 18z62): -r<R>, the unringed set the skin station draws
    (its --eye-limbus rings at render time)."""
    os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../.."))
    r_new = float(sys.argv[sys.argv.index("--radius") + 1]) if "--radius" in sys.argv else R_NEW
    tag = "r114" if r_new == R_NEW else f"r{r_new:g}"
    k, a = r_new / IRIS_R, r_new / IRIS_R * (IRIS_R + LIMBUS_W)
    mp = os.path.join(DIR, "manifest.json")
    with open(mp) as f:
        m = json.load(f)
    entry = {"generator": "tools/openclinxr/asset-pipeline/eyes/vitruvian_derive_iris_radius.py"
             + ("" if r_new == R_NEW else f" --radius {r_new:g}"),
             "iris_radius": round(r_new, 4), "scale": round(k, 6),
             "mapping": f"r <= {a:.2f}: r / {k:.6f}; {a:.2f} < r < {R_ID}: linear to identity; r >= {R_ID}: unchanged",
             "outputs": {}}
    for c in COLOURS:
        src = os.path.join(DIR, f"vitruvian-iris-{c}.png")
        out = os.path.join(DIR, f"vitruvian-iris-{c}-{tag}.png")
        changed = derive(src, out, r_new)
        entry["outputs"][c] = {"path": out, "sha256": sha256(out), "from": src, "from_sha256": sha256(src),
                               "changed_px": changed}
        print(json.dumps({"colour": c, **entry["outputs"][c]}))
    m[f"iris_radius_{tag}"] = entry
    with open(mp, "w") as f:
        json.dump(m, f, indent=2)
        f.write("\n")


if __name__ == "__main__":
    main()
