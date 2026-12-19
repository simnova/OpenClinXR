#!/usr/bin/env python3
"""A39 measurement: V0 reconstruction from captured per-fragment arrays,
geometric near-field reference (a39-geometry.py), Vnear/Vclear/Vnone cases,
recovery ratios with native-pixel block-bootstrap uncertainty.

Usage: a39-measure.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r39)
  [--full-regions nurse-upper,robert-whorl] [--sample-n 12000]
Writes EVIDENCE_DIR/measure-a39.json and work/a39cases/<region>-<case>.npy
(native reconstructed images for full regions).
Functions importable for test_a39_measure.py.
"""
import hashlib
import importlib.util
import json
import pathlib
import sys

import numpy as np

LUMW = np.array([0.2126, 0.7152, 0.0722])
REGIONS = {"nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
           "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}}
REGION_LABEL = {}
for _s, _rs in REGIONS.items():
    for _r in _rs:
        REGION_LABEL[f"{_s}-{_r}"] = (_s, _r)
VIEWS = {"nurse": "profile_p", "robert": "rear34"}
HALO_NATIVE = 16
SPLIT_M = 0.005
CASES = ("V0", "Vnear", "Vclear", "Vnone")


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def validate_runtime_mask(arr):
    """A39 runtime-mask acceptance on native linear RGB (float, pre-AgX).

    dbg11 mask output is achromatic vec3(1) hair over black: accept only
    finite pixels with a sane occupied fraction and (near-)zero coloured
    occupied pixels. Mirrors the Node-side validation in
    parity-capture-a25.mts. Returns a report dict; ok=False rejects.
    """
    a = np.asarray(arr, dtype=np.float64)[:, :, :3]
    reasons = []
    if not np.isfinite(a).all():
        reasons.append("non-finite pixels")
        return {"ok": False, "reasons": reasons, "occupiedFrac": 0.0, "colouredFrac": 1.0}
    mean = a.mean(axis=2)
    spread = a.max(axis=2) - a.min(axis=2)
    occ_frac = float((mean > 0.5).mean())
    col_frac = float(((mean > 0.05) & (spread > 0.02)).mean())
    if not (0.001 <= occ_frac <= 0.65):
        reasons.append(f"occupiedFrac {occ_frac} outside [0.001,0.65]")
    if col_frac > 0.005:
        reasons.append(f"colouredFrac {col_frac} > 0.005")
    return {"ok": not reasons, "reasons": reasons, "occupiedFrac": occ_frac,
            "colouredFrac": col_frac, "medianSpreadOccupied": float(np.median(spread[mean > 0.05])) if (mean > 0.05).any() else 0.0}


def read_crop(capdir, passname, region, manifest):
    info = manifest["files"][f"{passname}-{region}.f32bin"]
    p = pathlib.Path(capdir) / f"{passname}-{region}.f32bin"
    assert p.exists(), f"missing {p}"
    assert sha256_file(p) == info["sha256"], f"sha mismatch {p} — refusing"
    a = np.fromfile(p, dtype="<f4").reshape(info["height"], info["width"], 4).astype(np.float64)
    assert np.isfinite(a).all(), f"non-finite crop {p}"
    return a, info


def gauss15_downsample(hi, scale=4):
    hi = np.asarray(hi, dtype=np.float64)
    H, W = hi.shape[:2]
    assert H % scale == 0 and W % scale == 0, f"downsample dims {hi.shape}"
    Hn, Wn = H // scale, W // scale
    R = int(np.ceil(0.75 * scale))
    taps = []
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = np.hypot(dx, dy) / scale
            if dn > 0.75:
                continue
            taps.append((dx, dy, np.exp(-0.5 * (dn / 0.37) ** 2)))
    wsum = sum(w for _, _, w in taps)
    out = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
    for dx, dy, w in taps:
        acc = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
        for oy in (0, 1):
            for ox in (0, 1):
                ys = np.clip(4 * np.arange(Hn) + 1 + dy + oy, 0, H - 1)
                xs = np.clip(4 * np.arange(Wn) + 1 + dx + ox, 0, W - 1)
                acc += 0.25 * hi[np.ix_(ys, xs)]
        out += (w / wsum) * acc
    return out


def y_of(rgb):
    return float(np.asarray(rgb, dtype=np.float64) @ LUMW)


def recovery(vnear_y, v0_y, cfirst_y):
    den = cfirst_y - v0_y
    return (vnear_y - v0_y) / den if den else None


def alpha_weights(hx, hy, dense_global, region_box_native):
    """Gauss15 (a32 kernel) contribution weights alpha_h for hires fragments.

    hx,hy: global hires coords (5120 frame). dense_global: bool native
    (1000,1280) mutual-dense mask. Returns alpha per fragment: sum over
    dense native pixels p of K(p,h) where K follows gauss15_downsample:
    native (i,j) gathers hires (4j+1+dx+ox, 4i+1+dy+oy) with tap weight
    w(dx,dy)/wsum * 0.25.
    """
    x0, x1, y0, y1 = region_box_native
    # tap weights by (dx,dy)
    scale = 4
    R = int(np.ceil(0.75 * scale))
    taps = {}
    wsum = 0.0
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = np.hypot(dx, dy) / scale
            if dn > 0.75:
                continue
            w = float(np.exp(-0.5 * (dn / 0.37) ** 2))
            taps[(dx, dy)] = w
            wsum += w
    alpha = np.zeros(len(hx))
    # candidate native j: hx = 4j+1+dx+ox, dx in [-3,3], ox in {0,1}
    for dx in range(-R, R + 1):
        for ox in (0, 1):
            numx = hx - 1 - dx - ox
            jx = np.where(numx % 4 == 0, numx // 4, -9999)
            for dy in range(-R, R + 1):
                if (dx, dy) not in taps:
                    continue
                for oy in (0, 1):
                    numy = hy - 1 - dy - oy
                    iy = np.where(numy % 4 == 0, numy // 4, -9999)
                    ok = (jx >= x0) & (jx < x1) & (iy >= y0) & (iy < y1)
                    if not ok.any():
                        continue
                    wgt = taps[(dx, dy)] / wsum * 0.25
                    jj = np.clip(jx[ok], 0, 1279)
                    ii = np.clip(iy[ok], 0, 999)
                    sel = dense_global[ii, jj]
                    idx = np.nonzero(ok)[0][sel]
                    alpha[idx] += wgt
    return alpha


def block_bootstrap_recovery(images, dense, cfirst_img, n_boot=2000, block=8, seed=39):
    """images: dict case->native RGB array (region crop). Resample native
    blocks (block x block px) with replacement; recompute dense means and R.
    Returns recovery percentiles + per-case Y percentiles. Deterministic."""
    H, W = dense.shape
    rng = np.random.default_rng(seed)
    blocks = []
    for by in range(0, H, block):
        for bx in range(0, W, block):
            blocks.append((by, bx))
    nb = len(blocks)
    # precompute per-block sums over dense pixels for each case + cfirst
    def block_sums(img):
        lum = img @ LUMW if img.ndim == 3 else img
        out = np.zeros(nb)
        cnt = np.zeros(nb)
        for bi, (by, bx) in enumerate(blocks):
            m = dense[by:by + block, bx:bx + block]
            if m.any():
                out[bi] = lum[by:by + block, bx:bx + block][m].sum()
                cnt[bi] = m.sum()
        return out, cnt
    sums = {k: block_sums(v) for k, v in images.items()}
    cf_sum, cnt = block_sums(cfirst_img)
    Rs = []
    Ys = {k: [] for k in images}
    Ys["Cfirst"] = []
    for _ in range(n_boot):
        pick = rng.integers(0, nb, size=nb)
        n = cnt[pick].sum()
        if n <= 0:
            continue
        cf = cf_sum[pick].sum() / n
        vals = {}
        for k in images:
            vals[k] = sums[k][0][pick].sum() / n
            Ys[k].append(float(vals[k]))
        Ys["Cfirst"].append(float(cf))
        Rs.append(recovery(vals["VnearY"], vals["V0Y"], cf) if "VnearY" in vals else recovery(vals.get("Vnear", 0), vals.get("V0", 0), cf))
    def pct(a):
        a = np.asarray(a, float)
        return {"p025": float(np.percentile(a, 2.5)), "p50": float(np.percentile(a, 50)),
                "p975": float(np.percentile(a, 97.5)), "mean": float(a.mean()), "std": float(a.std()), "n": int(len(a))}
    return {"recovery": pct(Rs), "Y": {k: pct(v) for k, v in Ys.items()}}


def main():
    raise SystemExit("use a39-run.py driver (a39-measure.main_impl)")


if __name__ == "__main__":
    main()
