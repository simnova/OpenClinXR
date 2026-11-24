"""Limbus halfway radius (azimuthal-median encoded luminance) per eye disc of a Vitruvian iris PNG.
D/S windows scale with the expected iris radius R. Usage: python3 edge.py <png> <R>"""
import sys

import numpy as np
from PIL import Image

CENTRES = [(296.9, 723.9), (722.7, 302.5)]
img = np.array(Image.open(sys.argv[1]).convert("RGB")).astype(float)
R = float(sys.argv[2])
lum = 0.2126 * img[..., 0] + 0.7152 * img[..., 1] + 0.0722 * img[..., 2]
yy, xx = np.mgrid[0:img.shape[0], 0:img.shape[1]]
for cx, cy in CENTRES:
    ri = np.rint(np.hypot(xx - cx, yy - cy)).astype(int)
    med = {k: float(np.median(lum[ri == k])) for k in range(1, int(R * 1.5))}
    D = np.median([med[k] for k in range(int(R * 0.81), int(R * 0.85))])
    S = np.median([med[k] for k in range(int(R * 1.24), int(R * 1.32))])
    half = (D + S) / 2
    rc = next((k - 1) + (half - med[k - 1]) / (med[k] - med[k - 1])
              for k in range(int(R * 0.82), int(R * 1.24)) if med[k] >= half > med[k - 1])
    pupil = np.median([med[k] for k in range(1, 10)])
    pr = next(k for k in range(1, int(R)) if med[k] > pupil + 0.5 * (D - pupil))
    print(f"centre ({cx},{cy}) D {D:.1f} S {S:.1f} rc {rc:.2f} pupil_half_r {pr} rc/R {rc / R:.4f}")
