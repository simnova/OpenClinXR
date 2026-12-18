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


def gauss15_taps(scale=4):
    sigma, cutoff = 0.37, 0.75
    R = int(np.ceil(cutoff * scale))
    taps = []
    total = 0.0
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = np.hypot(dx, dy) / scale
            if dn <= cutoff:
                w = float(np.exp(-0.5 * (dn / sigma) ** 2))
                taps.append((dx, dy, w))
                total += w
    return [(dx, dy, w / total) for dx, dy, w in taps]


def gauss15_resolve(hi, scale=4):
    """Exact resolved-hair-pass kernel: native pixel centre at hi index
    4i+1.5 (GL LinearFilter), taps at integer hi-texel offsets, each tap
    bilinearly sampled (centre fraction .5 in both axes). hi: (H,W,4)."""
    taps = gauss15_taps(scale)
    nh, nw = hi.shape[0] // scale, hi.shape[1] // scale
    # padded hi image (replicate) so tap neighbourhoods at tile borders read halo correctly enough
    R = max(abs(dx) for dx, _, _ in taps) + 2
    pad = np.pad(hi, ((R, R), (R, R), (0, 0)), mode="edge")
    acc = np.zeros((nh, nw, hi.shape[2]), dtype=np.float64)
    rows = (np.arange(nh) * scale + 1)[:, None]  # floor(centre) hi row in padded coords (+R offset below)
    cols = (np.arange(nw) * scale + 1)[None, :]
    for dx, dy, w in taps:
        r = rows + R + dy
        c = cols + R + dx
        # bilinear at exact .5 frac: mean of pixels (r,c),(r+1,c),(r,c+1),(r+1,c+1)
        acc += w * 0.25 * (pad[r, c] + pad[r + 1, c] + pad[r, c + 1] + pad[r + 1, c + 1])
    return acc


# Exact three.js r184 ACESFilmicToneMapping chunk (tonemapping_pars_fragment):
# exposure/0.6, ACESInputMat (column-major constructor), RRTAndODTFit,
# ACESOutputMat, saturate; then sRGB OETF (linearToOutputTexel for sRGB).
ACES_IN = np.array([[0.59719, 0.35458, 0.04823], [0.07600, 0.90834, 0.01566], [0.02840, 0.13383, 0.83777]])
ACES_OUT = np.array([[1.60475, -0.53108, -0.07367], [-0.10208, 1.10813, -0.00605], [-0.00327, -0.07276, 1.07602]])


def aces_srgb(lin, exposure=1.0):
    x = (lin * (exposure / 0.6)) @ ACES_IN.T
    a = x * (x + 0.0245786) - 0.000090537
    b = x * (0.983729 * x + 0.4329510) + 0.238081
    y = np.clip(a / b, 0, 1)
    z = np.clip(y @ ACES_OUT.T, 0, 1)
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
for vid, info in hires.items():
    tile = info["tile"]
    raw = np.fromfile(CLINIC / "rt" / info["file"], dtype=np.uint16)
    img = raw.view(np.float16).reshape(tile["h"], tile["w"], 4).astype(np.float32)
    img = np.flipud(img).copy()  # tile rows bottom-origin -> top-origin
    native_h, native_w = tile["h"] // 4, tile["w"] // 4
    resolved = gauss15_resolve(img.astype(np.float64))
    lin_native = resolved[:, :, :3]
    alpha_native = resolved[:, :, 3]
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
    alpha98 = alpha_native >= 0.98
    out["variants"][vid] = {
        "sha256Tile": info.get("sha256"), "sha256Png": sha256(png_path),
        "denseCrownDiffLevels": diff_stats(recon255, tile_png, tile_dense & tile_crown),
        "denseCrownAlpha98DiffLevels": diff_stats(recon255, tile_png, tile_dense & tile_crown & alpha98),
        "denseTileDiffLevels": diff_stats(recon255, tile_png, tile_dense),
        "crownBoxDiffLevels": diff_stats(recon255, tile_png, tile_crown),
        "alpha98FracInDenseCrown": float((tile_dense & tile_crown & alpha98).sum() / max(int((tile_dense & tile_crown).sum()), 1)),
        "note": "hair-only linear tile (black bg, alpha-to-coverage off) vs full-scene native resolved PNG; exact GL tap sampling (fractional centres). Alpha>=0.98 subset isolates reconstruction+ACES; full dense-crown diff includes skin-background leakage through subpixel gaps (measured explanation, not identical rendering)",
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
