"""Seamless height tile from a tangent-space normal tile (Frankot-Chellappa, FFT).

  python3 -m pipeline.micro_height --normal <tile normal.png> --out <height.png> [--lowcut 0.02] [--size 1024]

The tile is periodic, so the FFT integral is seamless. Output: 16-bit grey, mean 0.5, the
height scaled so its std is 0.125 (render_skin --micro-amp sets the depth in pit units).
--lowcut drops spatial frequencies below that fraction of Nyquist (the tile's broad swell,
which on a body would read as lumps). Source in use: "Human Materials 1 (CC0)" by
britdawgmasterfunk, Sketchfab, licensed CC-BY-4.0 (credit kept in the cache's license.txt).
"""
from __future__ import annotations

import argparse
import json

import cv2
import numpy as np


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--normal", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--lowcut", type=float, default=0.02)
    ap.add_argument("--size", type=int, default=1024)
    a = ap.parse_args()
    n = cv2.imread(a.normal, cv2.IMREAD_UNCHANGED)[..., ::-1].astype(np.float64)
    n = n / (65535.0 if n.max() > 255 else 255.0) * 2 - 1
    if a.size and a.size != n.shape[0]:
        n = cv2.resize(n, (a.size, a.size), interpolation=cv2.INTER_AREA)
    nz = np.clip(n[..., 2], 0.2, 1)
    p, q = -n[..., 0] / nz, n[..., 1] / nz          # dz/dx, dz/dy (image y down, OpenGL green up)
    h, w = p.shape
    wx = np.fft.fftfreq(w) * 2 * np.pi
    wy = np.fft.fftfreq(h) * 2 * np.pi
    WX, WY = np.meshgrid(wx, wy)
    d = WX ** 2 + WY ** 2
    d[0, 0] = 1
    Z = (-1j * WX * np.fft.fft2(p) - 1j * WY * np.fft.fft2(q)) / d
    r = np.sqrt(WX ** 2 + WY ** 2) / np.pi
    Z *= np.clip(r / max(a.lowcut, 1e-6), 0, 1) ** 2 if a.lowcut > 0 else 1
    Z[0, 0] = 0
    z = np.real(np.fft.ifft2(Z))
    z = z / (z.std() + 1e-12) * 0.125 + 0.5
    cv2.imwrite(a.out, np.round(np.clip(z, 0, 1) * 65535).astype(np.uint16))
    print(json.dumps({"out": a.out, "size": h, "lowcut": a.lowcut, "clipped": float(((z < 0) | (z > 1)).mean())}))


if __name__ == "__main__":
    main()
