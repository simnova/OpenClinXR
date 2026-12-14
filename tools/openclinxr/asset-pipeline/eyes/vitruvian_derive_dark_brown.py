#!/usr/bin/env python3
"""dark_brown Vitruvian iris, derived from the committed brown texture (eye plan Step 7).

The resample's EXR sources are not on every machine, so dark_brown is derived from
vitruvian-iris-brown.png: inside each iris disc (pupil excluded) OKLab L and chroma are
scaled, hue kept, so the fibre structure is the brown one at a lower lightness. The weight
is 1 out to the iris radius and falls by smoothstep to 0 across the outer half of the limbus
band, so the pupil stamp and the sclera stay byte-identical (asserted). Writes the PNG and a
"dark_brown" entry in manifest.json (outputs + colours, with the source sha).

  python3 tools/openclinxr/asset-pipeline/eyes/vitruvian_derive_dark_brown.py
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
    IRIS_R,
    LIMBUS_W,
    PUPIL_R,
    linear_to_oklab,
    linear_to_srgb,
    oklab_to_linear,
    srgb_to_linear,
)

DIR = "tools/openclinxr/asset-pipeline/eyes/vitruvian"
SRC = os.path.join(DIR, "vitruvian-iris-brown.png")
OUT = os.path.join(DIR, "vitruvian-iris-dark_brown.png")
# L and chroma multipliers on OKLab (hue untouched). assets.IRIS dark_brown/brown major is 0.45 in
# linear RGB, about 0.77 in OKLab L; Lscale/Cscale are graded in render (item 18z45).
PARAMS = {"Lscale": 0.72, "Cscale": 0.85}


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def main():
    src = np.array(Image.open(SRC).convert("RGB")).astype(np.float64) / 255.0
    lab = linear_to_oklab(srgb_to_linear(src))
    H, W, _ = src.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    w = np.zeros((H, W))
    r_out = IRIS_R + LIMBUS_W / 2
    for cx, cy in DST_CENTRES:
        rd = np.hypot(xx - cx, yy - cy)
        t = np.clip((r_out - rd) / (r_out - IRIS_R), 0, 1)
        e = np.where(rd <= PUPIL_R, 0.0, t * t * (3 - 2 * t))
        w = np.maximum(w, e)
    L = lab[..., 0] * (1 - w * (1 - PARAMS["Lscale"]))
    k = 1 - w * (1 - PARAMS["Cscale"])
    out_lab = np.stack([L, lab[..., 1] * k, lab[..., 2] * k], axis=-1)
    srgb = np.clip(np.round(linear_to_srgb(np.clip(oklab_to_linear(out_lab), 0, None)) * 255), 0, 255).astype(np.uint8)
    src8 = np.array(Image.open(SRC).convert("RGB"))
    keep = w == 0
    srgb[keep] = src8[keep]
    changed = (srgb != src8).any(-1)
    inside = np.zeros((H, W), bool)
    for cx, cy in DST_CENTRES:
        rd = np.hypot(xx - cx, yy - cy)
        assert not changed[rd <= PUPIL_R].any(), "pupil changed"
        inside |= rd < r_out
    assert not changed[~inside].any(), "sclera changed"
    Image.fromarray(srgb).save(OUT)
    mp = os.path.join(DIR, "manifest.json")
    with open(mp) as f:
        m = json.load(f)
    m["outputs"]["dark_brown"] = {"path": OUT, "sha256": sha256(OUT)}
    m["colours"]["dark_brown"] = {"derived": {"generator": "tools/openclinxr/asset-pipeline/eyes/vitruvian_derive_dark_brown.py",
                                              "from": SRC, "from_sha256": sha256(SRC), **PARAMS,
                                              "weight": f"1 for {PUPIL_R} < r <= {IRIS_R}, smoothstep to 0 at {r_out}"}}
    with open(mp, "w") as f:
        json.dump(m, f, indent=2)
        f.write("\n")
    print(json.dumps({"out": OUT, "changed_px": int(changed.sum()), **m["outputs"]["dark_brown"]}))


if __name__ == "__main__":
    main()
