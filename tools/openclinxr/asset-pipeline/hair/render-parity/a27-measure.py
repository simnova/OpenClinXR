#!/usr/bin/env python3
"""A27 measurement: G1 native regional stats, G2 lab-frame app/harness fidelity,
G3 clinic-frame harness/Cycles realism (+ app-lab vs Cycles-clinic cross-frame
secondary), physical-width table, flex/motion records. Writes measure-a27.json
and common-display PNGs (Blender OCIO AgX) for matched linear arrays.

Usage: a27-measure.py EVIDENCE_DIR [REPO_ROOT] [STORE_ROOT]
"""
import glob, json, math, pathlib, struct, subprocess, sys
import cv2
import numpy as np

E = pathlib.Path(sys.argv[1])
ROOT = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else ".")
P = pathlib.Path(sys.argv[3] if len(sys.argv) > 3 else "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17")
WORK = E / "work"; WORK.mkdir(parents=True, exist_ok=True)
LUMW = np.array([0.2126, 0.7152, 0.0722])

def load_halfbin(p):
    p = str(p)
    meta = json.load(open(p.replace(".halfbin", ".json")))
    w, h = meta["width"], meta["height"]
    a = np.fromfile(p, dtype="<f2").reshape(h, w, 4).astype(np.float64)
    assert np.isfinite(a).all(), f"non-finite in {p}"
    return a

def load_exr(path):
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert img is not None, path
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    a = img.astype(np.float64)
    assert np.isfinite(a).all(), f"non-finite in {path}"
    return a

def gauss15_downsample(hi, scale=4):
    """Replicate parity-pipeline gauss15 shader: taps at integer hi-texel offsets
    from the native-pixel centre (bilinear frac 0.5 in both axes)."""
    H, W = hi.shape[:2]
    Hn, Wn = H // scale, W // scale
    R = int(math.ceil(0.75 * scale))
    taps = []
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = math.hypot(dx, dy) / scale
            if dn > 0.75: continue
            taps.append((dx, dy, math.exp(-0.5 * (dn / 0.37) ** 2)))
    wsum = sum(w for _, _, w in taps)
    out = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
    ys0 = scale * np.arange(Hn) + scale // 2 - 0  # floor(4j+1.5+dy) base = 4j+1+dy handled per tap
    for dx, dy, w in taps:
        acc = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
        for oy in (0, 1):
            for ox in (0, 1):
                ys = np.clip(4 * np.arange(Hn) + 1 + dy + oy, 0, H - 1)
                xs = np.clip(4 * np.arange(Wn) + 1 + dx + ox, 0, W - 1)
                acc += 0.25 * hi[np.ix_(ys, xs)]
        out += (w / wsum) * acc
    return out

def lum(rgb): return rgb @ LUMW

def stats_over(mask, lumimg):
    v = lumimg[mask]
    return {"n": int(v.size), "median": float(np.median(v)), "mean": float(v.mean()),
            "p05": float(np.percentile(v, 5)), "p95": float(np.percentile(v, 95)),
            "blackFracYlt2": float((v < 2).mean())}

def load_png_lum(path):
    im = cv2.imread(str(path)).astype(np.float64)[:, :, ::-1]
    return lum(im), im

result = {}

# ---------- G1 native (harness clinic mask >=0.98 domains) ----------
def clinic_mask(capdir):
    f = glob.glob(str(E / capdir / "linear-*.halfbin")) if (E / capdir).exists() else glob.glob(str(P / "r26" / capdir / "linear-*.halfbin"))
    return load_halfbin(f[0])[:, :, 0] >= 0.98

g1 = {}
nurse_mask = clinic_mask("cap-advanced-mask-nurse-clinicworld-profile_p")
robert_mask = clinic_mask("cap-advanced-mask-robert-clinicworld-rear34")
nurse_cols = {
    "legacy": E / "clinic-nurse-legacy/d0.75-profile_p-strand.png",
    "a26advanced": P / "r26/clinic-nurse-advanced/d0.75-profile_p-strand.png",
    "a27advanced": E / "clinic-nurse-advanced-final/d0.75-profile_p-strand.png",
    "a27pigment": E / "clinic-nurse-advanced-pigment5/d0.75-profile_p-strand.png",
}
robert_cols = {
    "legacy": E / "clinic-robert-legacy/d0.75-rear34-strand.png",
    "a26advanced": P / "r26/clinic-robert-advanced/d0.75-rear34-strand.png",
    "a27advanced": E / "clinic-robert-advanced-final/d0.75-rear34-strand.png",
    "a27pigment": E / "clinic-robert-advanced-pigment5/d0.75-rear34-strand.png",
}
for slug, mask, cols_def in (("nurse-profile_p", nurse_mask, nurse_cols), ("robert-rear34", robert_mask, robert_cols)):
    entry = {"maskPx": int(mask.sum()), "columns": {}}
    for label, path in cols_def.items():
        L, _ = load_png_lum(path)
        entry["columns"][label] = stats_over(mask, L)
    g1[slug] = entry

# Robert A27 nape recovery bands (Astra columns 560-739)
def band_stats(path, mask):
    L, _ = load_png_lum(path)
    sub = np.zeros_like(mask); sub[:, 560:740] = mask[:, 560:740]
    out = {}
    for y0, y1 in ((450, 500), (550, 600), (600, 650), (650, 700)):
        m = sub[y0:y1]
        v = L[y0:y1][m]
        out[f"rows{y0}-{y1}"] = {"n": int(v.size), "median": float(np.median(v)) if v.size else None}
    return out

g1["robert-bands"] = {
    "legacy": band_stats(robert_cols["legacy"], robert_mask),
    "a26advanced": band_stats(robert_cols["a26advanced"], robert_mask),
    "a27advanced": band_stats(robert_cols["a27advanced"], robert_mask),
}
crown_med = g1["robert-bands"]["a27advanced"]["rows450-500"]["median"]
nape_med = g1["robert-bands"]["a27advanced"]["rows650-700"]["median"]
g1["robert-nape-recovery"] = {"a27NapeMedian": nape_med, "a27CrownBandMedian": crown_med,
                              "ratio": nape_med / crown_med if crown_med else None,
                              "gate25pct": bool(nape_med is not None and crown_med and nape_med >= 0.25 * crown_med)}

# Nurse regional bands (rows within mask): crown / ear-neck / hanging
def nurse_bands(path):
    L, _ = load_png_lum(path)
    out = {}
    for name, (y0, y1) in {"crown": (250, 450), "earneck": (450, 650), "hanging": (650, 980)}.items():
        m = np.zeros_like(nurse_mask); m[y0:y1] = nurse_mask[y0:y1]
        out[name] = stats_over(m, L) if m.sum() else {"n": 0}
    return out

g1["nurse-regions"] = {k: nurse_bands(v) for k, v in nurse_cols.items()}
result["G1"] = g1

# ---------- physical width table (canonicalclinic radii x cameras) ----------
def width_table(canon_json, cam_json, view):
    m = json.load(open(canon_json)); cam = json.load(open(cam_json))["cameras"][view]
    b = open(str(canon_json).replace(".json", ".bin"), "rb").read()
    cc, npts = struct.unpack_from("<II", b, 8)
    rec = np.frombuffer(b, dtype="<f4", offset=128).reshape(cc, npts, 5)
    pos = np.array(cam["position"]); tgt = np.array(cam["target"]); up = np.array(cam["up"])
    fwd = tgt - pos; fwd /= np.linalg.norm(fwd)
    pts = rec[:, :, :3].reshape(-1, 3)
    cz = (pts - pos) @ fwd
    diam = 2 * rec[:, :, 3].reshape(-1)
    vfov = math.radians(cam["vfovDeg"])
    out = {}
    for label, hh in (("5120x4000", 4000), ("1280x1000", 1000)):
        focal = (hh / 2) / math.tan(vfov / 2)
        px = diam * focal / np.maximum(cz, 1e-6)
        out[label] = {"medianDiamPx": float(np.median(px)), "fracBelow1px": float((px < 1).mean())}
    return out

result["physicalWidth"] = {
    "nurse": width_table(E / "canonical-clinic-nurse-a27.json", E / "cameras-clinic-nurse-5120.json", "profile_p"),
    "robert": width_table(E / "canonical-clinic-robert-a27.json", E / "cameras-clinic-robert-5120.json", "rear34"),
}

# ---------- matched arrays ----------
def halfbin_in(cap):
    f = glob.glob(str(E / cap / "linear-*.halfbin"))
    assert f, cap
    return load_halfbin(f[0])

def cycles_avg_down(slug_dir, view):
    a0 = load_exr(E / slug_dir / "beauty" / f"{view}-s0.exr")[:, :, :3]
    a1 = load_exr(E / slug_dir / "beauty" / f"{view}-s1.exr")[:, :, :3]
    avg = (a0 + a1) / 2.0
    return gauss15_downsample(avg.astype(np.float64), 4) if avg.shape[1] == 5120 else avg

arrays = {}
jobs = []
def register(tag, arr, kind="npy"):
    p = WORK / f"{tag}.npy"
    np.save(p, arr.astype(np.float32))
    arrays[tag] = arr
    jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})

nurse = {
    "appLab": halfbin_in("cap-appadvanced-env1024-nurse-a27-profile_p"),
    "harnessLab": halfbin_in("cap-advanced-env1024-nurse-a27-profile_p-lab"),
    "harnessClinic": halfbin_in("cap-advanced-env1024-nurse-a27-clinic-profile_p"),
    "appMaskLab": halfbin_in("cap-appmask-nurse-a27-profile_p"),
    "harnessMaskLab": halfbin_in("cap-advanced-mask-nurse-a27-lab-profile_p"),
    "harnessMaskClinic": halfbin_in("cap-advanced-mask-nurse-clinicworld-profile_p") if (E / "cap-advanced-mask-nurse-clinicworld-profile_p").exists() else load_halfbin(glob.glob(str(P / "r26/cap-advanced-mask-nurse-clinicworld-profile_p/linear-*.halfbin"))[0]),
    "cyclesClinic": cycles_avg_down("cycles-clinic-nurse-a27", "profile_p"),
    "cyclesCovClinic": np.load(E / "cycles-clinic-nurse-a27/masks/profile_p-cov.npy").astype(np.float64),
}
robert = {
    "appLab": halfbin_in("cap-appadvanced-env1024-robert-a27-rear34"),
    "harnessLab": halfbin_in("cap-advanced-env1024-robert-a27-rear34-lab"),
    "harnessClinic": halfbin_in("cap-advanced-env1024-robert-a27-clinic-rear34"),
    "appMaskLab": halfbin_in("cap-appmask-robert-a27-rear34"),
    "harnessMaskLab": halfbin_in("cap-advanced-mask-robert-a27-lab-rear34"),
    "harnessMaskClinic": halfbin_in("cap-advanced-mask-robert-clinicworld-rear34") if (E / "cap-advanced-mask-robert-clinicworld-rear34").exists() else load_halfbin(glob.glob(str(P / "r26/cap-advanced-mask-robert-clinicworld-rear34/linear-*.halfbin"))[0]),
    "cyclesClinic": cycles_avg_down("cycles-clinic-robert-a27", "rear34"),
    "cyclesCovClinic": np.load(E / "cycles-clinic-robert-a27/masks/rear34-cov.npy").astype(np.float64),
}
for slug, d in (("nurse", nurse), ("robert", robert)):
    register(f"{slug}-appLab", d["appLab"][:, :, :3])
    register(f"{slug}-harnessLab", d["harnessLab"][:, :, :3])
    register(f"{slug}-harnessClinic", d["harnessClinic"][:, :, :3])
    register(f"{slug}-cyclesClinic", d["cyclesClinic"][:, :, :3])
    for key, cap in (("appLabNoShadow", f"cap-appadvanced-noshadow-env1024-{slug}-a27-{'profile_p' if slug=='nurse' else 'rear34'}"),
                     ("harnessLabNoShadow", f"cap-advanced-noshadow-env1024-{slug}-a27-lab-{'profile_p' if slug=='nurse' else 'rear34'}")):
        f = glob.glob(str(E / cap / "linear-*.halfbin"))
        if f:
            d[key] = load_halfbin(f[0])
            register(f"{slug}-{key}", d[key][:, :, :3])

result["_arrays"] = {"nurse": nurse, "robert": robert}  # stripped before dump

def coverage_metrics(mask_a, mask_b, label_a="a", label_b="b"):
    a05 = mask_a >= 0.5; b05 = mask_b >= 0.5
    iou = float((a05 & b05).sum() / max(1, (a05 | b05).sum()))
    mae = float(np.abs(mask_a - mask_b).mean())
    return {"iou05": iou, "mae": mae, f"{label_a}px": int(a05.sum()), f"{label_b}px": int(b05.sum())}

def dense_photometry(ref, other, cov_ref, cov_other):
    m = (cov_ref >= 0.98) & (cov_other >= 0.98)
    n = int(m.sum())
    if n == 0: return {"n": 0}
    refL = lum(ref)[m]; othL = lum(other)[m]
    relY = float((othL.mean() - refL.mean()) / max(refL.mean(), 1e-12))
    rgb = {}
    for c, ch in enumerate("RGB"):
        rm = float(ref[m][:, c].mean()); om = float(other[m][:, c].mean())
        rgb[ch] = {"refMean": rm, "otherMean": om, "relErr": float((om - rm) / max(rm, 1e-12))}
    return {"n": n, "refMeanY": float(refL.mean()), "otherMeanY": float(othL.mean()), "relDiffY": relY, "rgb": rgb,
            "refMedianY": float(np.median(refL)), "otherMedianY": float(np.median(othL))}

def display_png(tag):
    p = WORK / f"{tag}.png"
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    assert img is not None, p
    a = img.astype(np.float64)
    if img.dtype == np.uint16: a = a / 257.0
    return a[:, :, [2, 1, 0]] if a.ndim == 3 and a.shape[2] >= 3 else a

# common display via Blender OCIO AgX (exactly once per array)
jobs_path = WORK / "common-jobs.json"
jobs_path.write_text(json.dumps(jobs, indent=1))
B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
subprocess.run([str(B), "-b", "--factory-startup", "--python",
                str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/common_display.py"),
                "--", "--jobs", str(jobs_path)], check=True, capture_output=True, text=True, timeout=1200)

def display_median_diff(tag_a, tag_b, mask=None):
    a = display_png(tag_a); b = display_png(tag_b)
    d = np.abs(a - b).mean(axis=2) if a.ndim == 3 else np.abs(a - b)
    if mask is not None and mask.any():
        d = d[mask]
    return float(np.median(d))

result["G2"] = {}
result["G3"] = {}
for slug, d in (("nurse", nurse), ("robert", robert)):
    app_cov = np.clip(d["appMaskLab"][:, :, 0], 0, 1)
    har_cov = np.clip(d["harnessMaskLab"][:, :, 0], 0, 1)
    dense_lab = (app_cov >= 0.98) & (har_cov >= 0.98)
    g2entry = {
        "coverage": coverage_metrics(app_cov, har_cov, "app", "harness"),
        "densePhotometryVsHarness": dense_photometry(d["harnessLab"][:, :, :3], d["appLab"][:, :, :3], har_cov, app_cov),
        "displayMedianAbsDiffDense": display_median_diff(f"{slug}-harnessLab", f"{slug}-appLab", dense_lab),
        "appMaskMax": float(app_cov.max()), "harnessMaskMax": float(har_cov.max()),
    }
    if "appLabNoShadow" in d and "harnessLabNoShadow" in d:
        g2entry["visibilityDisabled"] = {
            "densePhotometryVsHarness": dense_photometry(d["harnessLabNoShadow"][:, :, :3], d["appLabNoShadow"][:, :, :3], har_cov, app_cov),
            "displayMedianAbsDiffDense": display_median_diff(f"{slug}-harnessLabNoShadow", f"{slug}-appLabNoShadow", dense_lab),
        }
    result["G2"][slug + "-labframe"] = g2entry
    har03_cov = np.clip(d["harnessMaskClinic"][:, :, 0], 0, 1)
    cyc_cov = np.clip(d["cyclesCovClinic"], 0, 1)
    leak = float(((cyc_cov >= 0.98) & (har03_cov < 0.5)).sum() / max(1, int((cyc_cov >= 0.98).sum())))
    cycL = lum(d["cyclesClinic"])
    dense_clinic = (cyc_cov >= 0.98) & (har03_cov >= 0.98)
    result["G3"][slug + "-clinicframe-harness-vs-cycles"] = {
        "coverage": coverage_metrics(har03_cov, cyc_cov, "harness", "cycles"),
        "densePhotometryVsCycles": dense_photometry(d["cyclesClinic"], d["harnessClinic"][:, :, :3], cyc_cov, har03_cov),
        "displayMedianAbsDiffDense": display_median_diff(f"{slug}-cyclesClinic", f"{slug}-harnessClinic", dense_clinic),
        "cyclesBlackFracDenseDisplay": stats_over(dense_clinic, lum(display_png(f"{slug}-cyclesClinic")))["blackFracYlt2"] if dense_clinic.any() else None,
        "harnessBlackFracDenseDisplay": stats_over(dense_clinic, lum(display_png(f"{slug}-harnessClinic")))["blackFracYlt2"] if dense_clinic.any() else None,
        "denseReferenceLeakage": leak,
    }
    # cross-frame secondary: app-lab vs cycles-clinic (guides differ by gravity settle; dense interior only)
    dense_cross = (cyc_cov >= 0.98) & (app_cov >= 0.98)
    result["G3"][slug + "-crossframe-appLab-vs-cyclesClinic"] = {
        "densePhotometryVsCycles": dense_photometry(d["cyclesClinic"], d["appLab"][:, :, :3], cyc_cov, app_cov),
        "displayMedianAbsDiffDense": display_median_diff(f"{slug}-cyclesClinic", f"{slug}-appLab", dense_cross),
        "note": "guides differ lab-settle vs clinic-settle (see guidediff); dense-domain photometry only",
    }

# flex / motion records
def bench_of(path):
    b = json.load(open(path))
    rows = [r for r in b if r.get("kind") == "strand"]
    return rows[0] if rows else {}
result["motion"] = {
    "nurseFlex": {"bench": bench_of(E / "clinic-nurse-advanced-flexm12/bench.json"),
                  "frozen": json.load(open(E / "clinic-nurse-advanced-flexm12/frozen-guides.json"))},
    "robertFlex": {"bench": bench_of(E / "clinic-robert-advanced-flexm12/bench.json"),
                   "frozen": json.load(open(E / "clinic-robert-advanced-flexm12/frozen-guides.json"))},
}
for k in ("nurseFlex", "robertFlex"):
    ben = result["motion"][k]["bench"]
    result["motion"][k] = {"diagnostics": ben.get("diagnostics"), "advancedFailed": ben.get("advancedFailed"),
                            "boneMatrix": ben.get("bone_matrix"), "frozen": result["motion"][k]["frozen"]}

del result["_arrays"]
(E / "measure-a27.json").write_text(json.dumps(result, indent=1) + "\n")
print("WROTE", E / "measure-a27.json")
print(json.dumps({k: result[k] for k in ("G1", "physicalWidth")}, indent=1)[:2000])
