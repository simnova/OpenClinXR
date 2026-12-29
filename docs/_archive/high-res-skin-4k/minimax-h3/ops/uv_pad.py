"""Edge-pad the skin maps: every texel outside the UV islands (and the --inset rim texels inside) takes the
value of the nearest island texel.

  python3 -m ops.uv_pad --run <run> --src <skin dir> --dst <skin dir> [--inset 1] [--maps albedo normal ...]

The renderer's texture filter and the subdivided UVs sample a texel or two past an island edge, so padding
that differs from the island shows as a thin line along every UV seam (item 18z20: the bright streak along
Robert's thumb palm seam; the weight maps the pore shader reads, e.g. furrow-weight, need it too).
--maps default: every square L or RGB PNG in the skin dir. Island interiors are unchanged.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

from lib import skinlib as L


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--dst", required=True)
    ap.add_argument("--inset", type=int, default=1, help="rim texels inside each island that are also replaced")
    ap.add_argument("--maps", nargs="+", help="map names without .png (default: every square L/RGB PNG)")
    a = ap.parse_args()
    run, src, dst = Path(a.run), Path(a.src), Path(a.dst)
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    if src.resolve() != dst.resolve():
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            if p.is_file():
                shutil.copy2(p, dst / p.name)
    info, covs = {}, {}
    names = a.maps or sorted(p.stem for p in src.glob("*.png"))
    for name in names:
        with Image.open(src / f"{name}.png") as im:
            if im.mode not in {"L", "RGB"} or im.size[0] != im.size[1]:
                continue
            img = np.asarray(im)
        n = img.shape[0]
        if n not in covs:
            cov = L.raster_faces(L.face_uv_polys(mesh, n), range(len(mesh["poly_start"])), n) > 0.5
            core = L.erode(cov, a.inset) > 0.5 if a.inset > 0 else cov
            _, idx = ndimage.distance_transform_edt(~core, return_indices=True)
            covs[n] = (core, idx)
        core, (iy, ix) = covs[n]
        out = img.copy()
        out[~core] = img[iy[~core], ix[~core]]
        L.write_png(dst / f"{name}.png", out)
        info[name] = int((out != img).reshape(n, n, -1).any(2).sum())
    L.emit({"inset": a.inset, "changedTexels": info})


if __name__ == "__main__":
    main()
