"""Match the albedo lowband of a UV-island edge strip to the island interior beside it ($0).

  python3 -m ops.edge_lowband --run <run> --src <skin dir> --dst <skin dir> [--zone spine] [--width 30] [--rim 4] [--sigma 4]

The CC0 middle-aged male base paints the back-midline seam of the torso island a* +1.7 pinker over ~30 texels and
L* -6 darker in the last 3 texels (robert-body diagnosis); it renders as a rippled reddish stripe down the spine.
Strip: body-skin texels of --zone within --width texels of their island edge. Target: the gauss(--sigma) Lab of
texels --width..3x--width in from the edge, carried into the strip by normalised convolution (gauss --width).
Lab += ramp * (target - lowband), ramp 1 at the edge -> 0 at --width; inside --rim texels the detail band is
replaced too, and so are the --rim texels of padding outside the island next to the strip (bilinear and mip
taps reach them). Normal and roughness are kept.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np

from lib import skinlib as L
from ops.tzone import vertex_field

_SPINE = lambda v, n, w: (np.abs(v[:, 0]) < 0.04) & (v[:, 1] > 0.02) & (w[:, n.index("head")] < 0.5)
# spine_trunk: spine without the neck (neck01-03 weight > 0.5). The torso island's midline edge runs up the neck into the
# hairline (z 1.48-1.56 m on Robert); the strip there takes its target from the scalp-to-skin gradient and its top is cut
# by the zone's face boundary, a chevron at the skull base (pore-regression r6, fix d).
ZONES = {"spine": _SPINE,
         "spine_trunk": lambda v, n, w: _SPINE(v, n, w) & (w[:, [i for i, x in enumerate(n) if x.startswith("neck")]].sum(1) < 0.5)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--zone", choices=sorted(ZONES), default="spine")
    ap.add_argument("--width", type=float, default=30.0)
    ap.add_argument("--rim", type=float, default=4.0)
    ap.add_argument("--sigma", type=float, default=4.0)
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    v, w = mesh["vertices"], mesh["weights"]
    names = [str(n) for n in mesh["weight_names"]]
    skin = w[:, names.index("body")] > 0.5
    zone = vertex_field(mesh, (skin & ZONES[a.zone](v, names, w)).astype(np.float64), iters=0) > 0.5
    polys = L.face_uv_polys(mesh)
    cov = L.raster_faces(polys, range(len(polys))) > 0.5
    dist = cv2.distanceTransform(cov.astype(np.uint8), cv2.DIST_L2, 5)
    lab = L.to_lab(L.read_rgb(src / "albedo.png"))
    lo = L.gauss(lab, a.sigma)
    ref = (zone & (dist > a.width) & (dist <= 3 * a.width)).astype(np.float64)
    target = L.gauss(lo * ref[..., None], a.width) / np.maximum(L.gauss(ref, a.width), 1e-6)[..., None]
    strip = zone & (dist <= a.width) & (L.gauss(ref, a.width) > 1e-3)
    ramp = np.where(strip, np.clip(1 - dist / a.width, 0, 1), 0.0)[..., None]
    pad = (L.dilate(strip.astype(np.float64), int(a.rim)) > 0.5) & ~cov
    rim = ((strip & (dist <= a.rim)) | pad)[..., None]
    out = np.where(rim, target, lab + ramp * (target - lo))
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        if p.name != "albedo.png":
            shutil.copy2(p, dst / p.name)
    L.write_png(dst / "albedo.png", np.clip(L.to_rgb(out), 0, 1))
    d = (out - lab)[strip]
    L.emit({"stripTexels": int(strip.sum()), "meanDLab": [round(float(x), 2) for x in d.mean(0)],
            "rimTexels": int(rim.sum())})


if __name__ == "__main__":
    main()
