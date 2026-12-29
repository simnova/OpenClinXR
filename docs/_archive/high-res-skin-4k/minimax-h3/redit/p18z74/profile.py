"""Item 18z74: OKLab radial profile (median over theta) of an iris PNG around both eye centres.

  python3 profile.py <png> [radius=126] [--d 0.5,0.7,...]
Prints d, L*100, C*100, hue deg for each d; "mid" = d 0.6..0.8 mean.
"""
import os
import sys

import numpy as np
from PIL import Image

EYES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../eyes")
sys.path.insert(0, os.path.abspath(EYES))
from vitruvian_eye_resample import DST_CENTRES, linear_to_oklab, srgb_to_linear  # noqa: E402


def profile(path, r=126.0, ds=None):
    src8 = path if isinstance(path, np.ndarray) else np.array(Image.open(path).convert("RGB"))
    if "--resample" in sys.argv and not isinstance(path, np.ndarray):
        from vitruvian_derive_iris_radius import resample
        src8 = resample(src8, r)
    img = srgb_to_linear(src8.astype(np.float64) / 255.0)
    lab = linear_to_oklab(img.reshape(-1, 3)).reshape(img.shape)
    H, W, _ = img.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    ds = ds if ds is not None else np.round(np.arange(0.50, 1.125, 0.02), 3)
    rows = []
    for d in ds:
        sel = np.zeros((H, W), bool)
        for cx, cy in DST_CENTRES:
            dd = np.hypot(xx - cx, yy - cy) / r
            sel |= np.abs(dd - d) < 0.01
        v = lab[sel]
        L, a, b = np.median(v[:, 0]), np.median(v[:, 1]), np.median(v[:, 2])
        rows.append((float(d), L * 100, np.hypot(a, b) * 100, np.degrees(np.arctan2(b, a)) % 360))
    return rows


def mid(rows):
    m = [r for r in rows if 0.6 <= r[0] <= 0.8]
    return tuple(np.mean([r[i] for r in m]) for i in range(1, 4))


if __name__ == "__main__":
    rows = profile(sys.argv[1], float(sys.argv[2]) if len(sys.argv) > 2 else 126.0)
    for d, L, C, h in rows:
        print(f"{d:.2f}  L {L:5.1f}  C {C:5.1f}  h {h:5.1f}")
    print("mid L %.1f C %.1f h %.1f" % mid(rows))
