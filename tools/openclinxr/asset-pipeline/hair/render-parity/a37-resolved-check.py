#!/usr/bin/env python3
"""A37 resolved-path verification: independently Gaussian-reconstruct the
fourfold linear crown tile (gauss15: sigma 0.37 native px, cutoff 0.75
native px, scale 4 — same taps as resolved-hair-pass.ts), apply a single
ACES filmic + sRGB conversion (three.js ACESFilmicToneMapping with the
Hill input/output matrices, exposure 1), and compare against the native
resolved PNG from the same loaded scene. Stats on the dense crown mask
(where the hair-only linear tile's black background cannot leak in) and
on the full crown box. The 1280x1000 hair-only RT diagnostic is reported
separately by a37-measure.py; this script explains ladder-vs-wrapper
quantitatively where wrapper PNGs are supplied.

Usage: a37-resolved-check.py EVIDENCE_DIR CLINIC_DIR_WITH_HIRES MAIN_CLINIC_DIR REPO_ROOT [WRAPPER_PNG]
Writes EVIDENCE_DIR/resolved-check-a37.json.
"""
import hashlib
import importlib.util
import json
import pathlib
import sys

import cv2
import numpy as np

E = pathlib.Path(sys.argv[1])
CLINIC = pathlib.Path(sys.argv[2])
MAIN = pathlib.Path(sys.argv[3])
ROOT = pathlib.Path(sys.argv[4])
WRAPPER_PNG = pathlib.Path(sys.argv[5]) if len(sys.argv) > 5 else None
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A32)


def sha256(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()


def load_rt(path, h=1000, w=1280):
    raw = np.fromfile(path, dtype=np.uint16)
    img = raw.view(np.float16).reshape(h, w, 4).astype(np.float32)
    return np.flipud(img).copy()


def gauss15_kernel(scale=4):
    sigma, cutoff = 0.37, 0.75
    R = int(np.ceil(cutoff * scale))
    k = np.zeros((2 * R + 1, 2 * R + 1))
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = np.hypot(dx, dy) / scale
            if dn <= cutoff:
                k[dy + R, dx + R] = np.exp(-0.5 * (dn / sigma) ** 2)
    return k / k.sum()


ACES_IN = np.array([[0.59719, 0.35458, 0.04823], [0.07600, 0.90834, 0.01566], [0.02840, 0.13383, 0.83777]])
ACES_OUT = np.array([[1.60475, -0.10208, -0.00327], [-0.53108, 1.10813, -0.07276], [-0.07367, -0.00605, 1.07602]])


def aces_srgb(lin):
    x = np.clip(lin @ ACES_IN.T, 0, None)
    y = np.clip((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1)
    z = np.clip(y @ ACES_OUT.T, 0, None)
    return np.where(z <= 0.0031308, 12.92 * z, 1.055 * np.power(z, 1.0 / 2.4) - 0.055)


def diff_stats(a255, b255, mask):
    d = np.abs(a255.astype(np.float64) - b255.astype(np.float64)).mean(axis=2) if a255.ndim == 3 else np.abs(a255 - b255)
    if not mask.any():
        return {"n": 0}
    v = d[mask]
    return {"n": int(mask.sum()), "median": float(np.median(v)), "p95": float(np.percentile(v, 95)),
            "p99": float(np.percentile(v, 99)), "max": float(v.max()), "mean": float(v.mean())}


bench = json.load(open(CLINIC / "bench-a37.json"))
hires = bench.get("hires") or {}
if not hires:
    print("no hires tiles in bench — refusing to claim resolved verification")
    sys.exit(2)

# Dense crown mask from the main clinic single10 RT (same frozen scene).
core = "single10"
comb = load_rt(MAIN / f"rt/{core}-combined.halfbin")
sec = load_rt(MAIN / f"rt/{core}-secondary.halfbin")
ind = load_rt(MAIN / f"rt/{core}-indirect.halfbin")
msk = load_rt(MAIN / f"rt/{core}-mask.halfbin")
frag = (comb[..., 3] > 0.5) & (sec[..., 3] > 0.5) & (ind[..., 3] > 0.5)
mask_y = msk[..., :3] @ A32.LUMW
dens_count = cv2.blur(frag.astype(np.float32), (3, 3)) * 9
dense = frag & (mask_y > 0.5) & (dens_count >= 7)
crown_box = np.zeros(frag.shape, bool)
crown_box[327:423, 540:700] = True

out = {"benchHires": {k: {"file": v.get("file"), "sha256": v.get("sha256"), "tile": v.get("tile")} for k, v in hires.items()},
       "kernel": "gauss15 sigma0.37 cutoff0.75 scale4 (resolved-hair-pass taps), centre alignment 4i+1.5 hi px",
       "variants": {}}
kernel = gauss15_kernel(4)
for vid, info in hires.items():
    tile = info["tile"]
    raw = np.fromfile(CLINIC / "rt" / info["file"], dtype=np.uint16)
    img = raw.view(np.float16).reshape(tile["h"], tile["w"], 4).astype(np.float32)
    img = np.flipud(img).copy()  # tile rows bottom-origin -> top-origin
    # Gaussian filter hi-res linear RGB (alpha carried separately), then
    # sample at native block centres (4i+2 with the 1.5-centre convention
    # approximated by filtering + stride sampling at offset 2).
    filt = cv2.filter2D(img[:, :, :3], -1, kernel, borderType=cv2.BORDER_REPLICATE)
    native_h, native_w = tile["h"] // 4, tile["w"] // 4
    lin_native = filt[2::4, 2::4][:native_h, :native_w]
    recon255 = np.clip(aces_srgb(lin_native) * 255.0, 0, 255)
    png_path = CLINIC / "png" / f"{vid}-combined.png"
    if not png_path.exists():
        out["variants"][vid] = {"missingPng": str(png_path)}
        continue
    png = cv2.imread(str(png_path), cv2.IMREAD_UNCHANGED)
    if png.dtype == np.uint16:
        pngf = png.astype(np.float64) / 257.0
    else:
        pngf = png.astype(np.float64)
    png_rgb = pngf[:, :, [2, 1, 0]][:, :, :3]
    x0, y0 = tile["x0"] // 4, tile["yTop0"]
    tile_png = png_rgb[y0:y0 + native_h, x0:x0 + native_w]
    tile_dense = dense[y0:y0 + native_h, x0:x0 + native_w]
    tile_crown = crown_box[y0:y0 + native_h, x0:x0 + native_w]
    out["variants"][vid] = {
        "sha256Tile": info.get("sha256"), "sha256Png": sha256(png_path),
        "denseCrownDiffLevels": diff_stats(recon255, tile_png, tile_dense & tile_crown),
        "denseTileDiffLevels": diff_stats(recon255, tile_png, tile_dense),
        "crownBoxDiffLevels": diff_stats(recon255, tile_png, tile_crown),
        "note": "hair-only linear tile (black bg, alpha-to-coverage off) vs full-scene native resolved PNG; dense-crown restriction isolates reconstruction+ACES from background leakage",
    }
    print(vid, out["variants"][vid]["denseCrownDiffLevels"])

if WRAPPER_PNG is not None and WRAPPER_PNG.exists():
    # Ladder-vs-wrapper: same variant (phase8) through the run-clinic wrapper.
    def png_rgb(p):
        im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
        imf = im.astype(np.float64) / 257.0 if im.dtype == np.uint16 else im.astype(np.float64)
        return imf[:, :, [2, 1, 0]][:, :, :3]
    ladder = png_rgb(CLINIC / "png/phase8-combined.png") if (CLINIC / "png/phase8-combined.png").exists() else png_rgb(MAIN / "png/phase8-combined.png")
    wrap = png_rgb(WRAPPER_PNG)
    out["ladderVsWrapperPhase8"] = {
        "wrapperSha256": sha256(WRAPPER_PNG),
        "denseDiffLevels": diff_stats(ladder, wrap, dense),
        "denseCrownDiffLevels": diff_stats(ladder, wrap, dense & crown_box),
        "note": "wrapper PNG via live-clinic-a28 (QS hairTransportGrid=phase8) vs ladder PNG via a37-live (setTransportVariant phase8) on identical dense masks",
    }
    print("ladderVsWrapper", out["ladderVsWrapperPhase8"]["denseDiffLevels"])

out_path = E / "resolved-check-a37.json"
with open(out_path, "w") as fh:
    json.dump(out, fh, indent=1)
print("WROTE", out_path)
