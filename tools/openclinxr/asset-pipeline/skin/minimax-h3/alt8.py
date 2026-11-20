"""Alternative 8 check (design Round 3): place swatch detail on a unit by synthesis. Exploratory.

  alt8.py --run <run6> --swatch <png> --mm <swatch width in mm> --unit <id> --seed <int> --tag <name>

The swatch is rescaled so one pixel is one atlas texel of the unit (texel size from the mesh),
its L*a*b* detail band (sigma < 12 texels) is splatted in seeded random Hann-windowed patches over
the unit's crop at atlas resolution, rescaled to the swatch's band std, and added to the base crop's
low band. The result is written as a candidate in crop frame and scored by the gates.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

import composite as C
import gates as G
import skinlib as L

PATCH = 96   # atlas texels


def unit_texel_mm(run: Path, row: dict) -> float:
    tex = C.texel_size(L.load_mesh(run / "base" / "mesh.npz"))
    x0, y0, x1, y1 = row["bbox"]
    m = L.read_gray(run / "regions" / f"{row['id']}-mask.png")[y0:y1, x0:x1] > 0.5
    return float(np.median(tex[y0:y1, x0:x1][m]) * 1000.0)


def splat(detail: np.ndarray, hw: tuple[int, int], rng: np.random.Generator) -> np.ndarray:
    H, W = hw
    sh, sw = detail.shape[:2]
    p = min(PATCH, sh, sw)
    win = np.outer(np.hanning(p), np.hanning(p))[..., None]
    acc = np.zeros((H + p, W + p, detail.shape[2]))
    wsum = np.zeros((H + p, W + p, 1))
    for y in range(0, H, p // 2):
        for x in range(0, W, p // 2):
            sy, sx = rng.integers(0, sh - p + 1), rng.integers(0, sw - p + 1)
            acc[y:y + p, x:x + p] += win * detail[sy:sy + p, sx:sx + p]
            wsum[y:y + p, x:x + p] += win
    out = (acc / np.maximum(wsum, 1e-6))[:H, :W]
    s_in, s_out = detail[..., 0].std(), out[..., 0].std()
    return out * (s_in / max(1e-9, s_out))


def run(run_dir: Path, swatch: Path, mm: float, unit: str, seed: int, tag: str) -> dict:
    row = next(r for r in json.loads((run_dir / "regions" / "regions.json").read_text())["regions"] if r["id"] == unit)
    x0, y0, x1, y1 = row["bbox"]
    tmm = unit_texel_mm(run_dir, row)
    sw = L.read_rgb(swatch)
    k = (mm / sw.shape[1]) / tmm                      # atlas texels per swatch pixel
    sw = np.clip(L.resize(sw, (max(8, round(sw.shape[1] * k)), max(8, round(sw.shape[0] * k))), cv2.INTER_AREA), 0, 1)
    lab = L.to_lab(sw)
    detail = lab - L.gauss(lab, C.DETAIL_SIGMA)
    syn = splat(detail, (y1 - y0, x1 - x0), np.random.default_rng(seed))
    base = L.to_lab(L.read_rgb(run_dir / "base" / "base-atlas.png")[y0:y1, x0:x1])
    out = np.clip(L.to_rgb(base - (base - L.gauss(base, C.DETAIL_SIGMA)) + syn), 0, 1)
    crop = np.clip(L.resize(out, tuple(row["cropSize"])), 0, 1)
    d = run_dir / "alt8"
    d.mkdir(exist_ok=True)
    sha = L.write_png(d / f"{tag}-{unit}.png", crop)
    u = next(u for u in G.load_units(run_dir) if u.id == unit)
    b = json.loads((run_dir / "gates.json").read_text())["bounds"][unit]
    v = G.score(u, crop)
    v.update({"sha": sha, "texelMm": round(tmm, 3), "swatchScale": round(k, 4), "seed": seed,
              "gainOk": v["detailGain"] > b["detailGain"]["floor"], "gates": G.passes(v, b)})
    v["pass"] = bool(v["gates"] and v["gainOk"])
    rec = d / "alt8.json"
    allr = json.loads(rec.read_text()) if rec.exists() else {}
    allr[f"{tag}-{unit}"] = v
    L.write_json(rec, allr)
    return {f"{tag}-{unit}": {k2: v[k2] for k2 in ("registration", "leak", "invention", "detailGain", "pass", "texelMm")}}


def main() -> None:
    ap = argparse.ArgumentParser()
    for k in ("--run", "--swatch", "--unit", "--tag"):
        ap.add_argument(k, required=True)
    ap.add_argument("--mm", type=float, required=True)
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args()
    L.emit(run(Path(a.run), Path(a.swatch), a.mm, a.unit, a.seed, a.tag))


if __name__ == "__main__":
    main()
