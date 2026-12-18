#!/usr/bin/env python3
"""A30 S2 scattering decomposition.

Cfull  = cached A27 Cycles full transport (seeds 0,1 averaged at 5120, gauss15
         downsampled to native 1280) cropped to each registered region;
Cfirst = A30 Cycles first-event crops (secondary fibre scattering suppressed,
         seeds 0,1 averaged/downsampled identically);
T      = corrected THREE harness physical transport (exp(-K*OD)) when captured;
Tgeo   = THREE geometric-survival diagnostic (exp(-OD)) when captured.

Regions (native 1280 coords, from the brief, chosen before results):
  nurse-upper [550:710,350:470], nurse-hanging [600:760,700:820],
  robert-whorl [620:760,380:500], robert-lower [580:720,560:680].
Dense domain: Cycles coverage >=0.98 (native) within the region.
Seed uncertainty: per-mode regional-mean seed spread, combined in quadrature.

Usage: a30-scattering.py STORE_ROOT REPO_ROOT OUT_JSON [EVIDENCE_DIR]
"""
import json, math, pathlib, sys
import cv2
import numpy as np

STORE = pathlib.Path(sys.argv[1])
ROOT = pathlib.Path(sys.argv[2])
OUT = pathlib.Path(sys.argv[3])
E = pathlib.Path(sys.argv[4]) if len(sys.argv) > 4 else STORE / "r30"
A27 = STORE / "r27"
LUMW = np.array([0.2126, 0.7152, 0.0722])


def gauss15_downsample(hi, scale=4):
    H, W = hi.shape[:2]
    Hn, Wn = H // scale, W // scale
    R = int(math.ceil(0.75 * scale))
    taps = []
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = math.hypot(dx, dy) / scale
            if dn > 0.75:
                continue
            taps.append((dx, dy, math.exp(-0.5 * (dn / 0.37) ** 2)))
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


def load_exr_rgb(path):
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert img is not None, f"missing EXR {path}"
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    a = img.astype(np.float64)[:, :, :3]
    assert np.isfinite(a).all(), f"non-finite EXR {path}"
    return a


def load_halfbin(capdir):
    import glob
    f = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    if not f:
        return None
    meta = json.load(open(f[0].replace(".halfbin", ".json")))
    w, h = meta["width"], meta["height"]
    return np.fromfile(f[0], dtype="<f2").reshape(h, w, 4).astype(np.float64)[:, :, :3]


def region_mean(arr_native, box, mask_native):
    x0, x1, y0, y1 = box
    sub = arr_native[y0:y1, x0:x1]
    m = mask_native[y0:y1, x0:x1]
    if m.sum() == 0:
        return None
    return sub[m].mean(axis=0), int(m.sum())


result = {}

# ---- fixture validation ----
fix = {}
for case in ("sparse", "dense", "vol-sparse", "vol-dense"):
    per_mode = {}
    for mode in ("full", "first-event"):
        seeds = []
        for s in (0, 1):
            p = E / "cycles-fixture" / f"{case}-{mode}" / "beauty" / f"fixture-s{s}.exr"
            seeds.append(load_exr_rgb(p))
        per_mode[mode] = seeds
    full_avg = np.mean(per_mode["full"], axis=0)
    lum = full_avg @ LUMW
    mask = lum > np.percentile(lum, 95)
    entry = {"fibrePxTop5": int(mask.sum())}
    for mode in ("full", "first-event"):
        avg = np.mean(per_mode[mode], axis=0)
        entry[mode] = {
            "meanRgbFibreMask": avg[mask].mean(axis=0).tolist(),
            "seedMeanRgbFibreMask": [s[mask].mean(axis=0).tolist() for s in per_mode[mode]],
        }
    f = np.array(entry["full"]["meanRgbFibreMask"])
    e = np.array(entry["first-event"]["meanRgbFibreMask"])
    entry["secondaryRelToFull"] = ((f - e) / np.maximum(f, 1e-12)).tolist()
    entry["seedSpreadRelFull"] = (np.abs(np.array(entry["full"]["seedMeanRgbFibreMask"][0]) - np.array(entry["full"]["seedMeanRgbFibreMask"][1])) / np.maximum(f, 1e-12)).tolist()
    fix[case] = entry
result["fixture"] = fix
print("fixture sparse secondary rel", fix["sparse"]["secondaryRelToFull"])
print("fixture dense secondary rel", fix["dense"]["secondaryRelToFull"])

# ---- THREE linear captures (corrected, when present) ----
THREE_CAPS = {
    "nurse-physical": E / "cap-advanced-env1024-nurse-a27-a30-profile_p",
    "nurse-geometric": E / "cap-advanced-geometric-env1024-nurse-a27-a30-profile_p",
    "robert-physical": E / "cap-advanced-env1024-robert-a27-a30-rear34",
    "robert-geometric": E / "cap-advanced-geometric-env1024-robert-a27-a30-rear34",
}
three = {}
for k, p in THREE_CAPS.items():
    three[k] = load_halfbin(p)
    print(k, "present" if three[k] is not None else "missing")

REGIONS = {
    "nurse-upper": ("nurse", "profile_p", (550, 710, 350, 470), (2184, 2856, 1384, 1896)),
    "nurse-hanging": ("nurse", "profile_p", (600, 760, 700, 820), (2384, 3056, 2784, 3296)),
    "robert-whorl": ("robert", "rear34", (620, 760, 380, 500), (2464, 3056, 1504, 2016)),
    "robert-lower": ("robert", "rear34", (580, 720, 560, 680), (2304, 2896, 2224, 2736)),
}
# padded hi-res crop origins (x0,y0) for aligning first-event crops
PAD = 16

regions_out = {}
for label, (slug, view, box, padded) in REGIONS.items():
    cov = np.load(A27 / f"cycles-clinic-{slug}-a27" / "masks" / f"{view}-cov.npy").astype(np.float64)
    dense = cov >= 0.98
    # Full: cached seeds cropped at hi-res, averaged, downsampled.
    full_seeds = []
    for s in (0, 1):
        hi = load_exr_rgb(A27 / f"cycles-clinic-{slug}-a27" / "beauty" / f"{view}-s{s}.exr")
        full_seeds.append(gauss15_downsample(hi[box[2] * 4 - 16:box[3] * 4 + 16, box[0] * 4 - 16:box[1] * 4 + 16]))
    # NOTE gauss15_downsample on a cropped hi-res array with 16px padding then
    # trimming 4px native each side reproduces the full-frame downsample
    # tap geometry (taps reach 3 hi px) exactly for the interior.
    full_native = np.mean(full_seeds, axis=0)[4:-4, 4:-4]
    # First-event crops: saved crop is the padded rect; downsample + trim.
    first_seeds = []
    for s in (0, 1):
        p = E / "cycles-ablation" / f"{slug}-first-event" / "beauty" / f"{label}-{view}-s{s}.exr"
        hi = load_exr_rgb(p)
        # Blender save_render writes a full-size frame with content only in
        # the border rect (outside exactly 0, verified A30): crop first.
        if hi.shape[0] != padded[3] - padded[2]:
            px0, px1, py0, py1 = padded
            hi = hi[py0:py1, px0:px1]
        first_seeds.append(gauss15_downsample(hi))
    first_native = np.mean(first_seeds, axis=0)[4:-4, 4:-4]
    assert full_native.shape == first_native.shape == (box[3] - box[2], box[1] - box[0], 3), (label, full_native.shape, first_native.shape)
    x0, x1, y0, y1 = box
    cov_sub = cov[y0:y1, x0:x1]
    dense_sub = dense[y0:y1, x0:x1]

    def means(arr):
        return arr[dense_sub].mean(axis=0) if dense_sub.any() else None

    entry = {"boxNative": list(box), "paddedHi": list(padded), "densePx": int(dense_sub.sum())}
    full_mean = means(full_native)
    first_mean = means(first_native)
    # per-seed regional means (trimmed arrays per seed)
    def seed_means(seeds_trimmed):
        return [means(s) for s in seeds_trimmed]
    full_seed_trim = [s[4:-4, 4:-4] for s in full_seeds]
    first_seed_trim = [s[4:-4, 4:-4] for s in first_seeds]
    full_seed_means = seed_means(full_seed_trim)
    first_seed_means = seed_means(first_seed_trim)
    secondary = full_mean - first_mean
    seed_unc = np.sqrt(((full_seed_means[0] - full_seed_means[1]) / 2) ** 2 + ((first_seed_means[0] - first_seed_means[1]) / 2) ** 2)
    entry["CfullMean"] = full_mean.tolist()
    entry["CfirstMean"] = first_mean.tolist()
    entry["secondaryCfullMinusCfirst"] = secondary.tolist()
    entry["secondaryRelToCfull"] = (secondary / np.maximum(full_mean, 1e-12)).tolist()
    entry["seedUncertaintyCombined"] = seed_unc.tolist()
    entry["seedUncertaintyRelToSecondary"] = (seed_unc / np.maximum(np.abs(secondary), 1e-12)).tolist()
    entry["fullSeedMeans"] = [m.tolist() for m in full_seed_means]
    entry["firstSeedMeans"] = [m.tolist() for m in first_seed_means]
    # THREE consumers over same dense domain (their own coverage not applied:
    # domain is the Cycles dense mask per brief's mutual->Cycles dense rule;
    # note in RESULT).
    for tname, arr in ((f"{slug}-physical", three.get(f"{slug}-physical")), (f"{slug}-geometric", three.get(f"{slug}-geometric"))):
        if arr is None:
            entry[tname] = None
            continue
        tarr = arr[y0:y1, x0:x1]
        tmean = tarr[dense_sub].mean(axis=0)
        entry[tname] = {
            "mean": tmean.tolist(),
            "firstEventResidualCfirstMinusT": (first_mean - tmean).tolist(),
            "totalResidualCfullMinusT": (full_mean - tmean).tolist(),
            "secondaryShareOfTotalDeficit": ((full_mean - first_mean) / np.maximum(full_mean - tmean, 1e-12)).tolist()
            if np.all(np.abs(full_mean - tmean) > 1e-9) else None,
        }
    regions_out[label] = entry
    print(label, "densePx", entry["densePx"], "Cfull", np.round(full_mean, 4).tolist(), "Cfirst", np.round(first_mean, 4).tolist(),
          "secondaryRel%", np.round(100 * np.asarray(entry["secondaryRelToCfull"]), 2).tolist(),
          "seedUncRelSec%", np.round(100 * np.asarray(entry["seedUncertaintyRelToSecondary"]), 3).tolist())

result["regions"] = regions_out
OUT.write_text(json.dumps(result, indent=1) + "\n")
print("WROTE", OUT)
