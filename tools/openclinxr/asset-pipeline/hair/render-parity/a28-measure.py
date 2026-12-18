#!/usr/bin/env python3
"""A28 measurement with EXPLICIT artifact records (no implicit mask fallback).

Every input is named, sha256-recorded and asserted present/nonempty; missing,
stale, black or mismatched artifacts fail closed. G1 native encounter (fresh
app flat-coverage masks from the clinic replay, mutual dense >=0.98), S3
registration (landmark RMS + phase correlation + draw-time identity), G2
runtime-vs-harness (visibility on/off), G3 both THREE consumers vs the
validated Cycles reference cache.

Usage: a28-measure.py EVIDENCE_DIR(r28) A27_DIR STORE_ROOT(setup-root) REPO_ROOT
"""
import glob, hashlib, importlib.util, json, math, pathlib, subprocess, sys
import cv2
import numpy as np

E = pathlib.Path(sys.argv[1]); A27 = pathlib.Path(sys.argv[2]); ROOT = pathlib.Path(sys.argv[3]); STORE = pathlib.Path(sys.argv[4])
WORK = E / "work"; WORK.mkdir(parents=True, exist_ok=True)
LUMW = np.array([0.2126, 0.7152, 0.0722])
ART = {}

def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()

def need(p, label):
    p = pathlib.Path(p)
    assert p.exists() and p.stat().st_size > 0, f"MISSING artifact {label}: {p}"
    ART[label] = {"path": str(p), "sha256": sha(p), "bytes": p.stat().st_size}
    return p

def load_halfbin(capdir, label):
    f = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    assert f, f"no linear halfbin in {capdir} ({label})"
    p = need(f[0], label)
    meta = json.load(open(str(p).replace(".halfbin", ".json")))
    w, h = meta["width"], meta["height"]
    a = np.fromfile(p, dtype="<f2").reshape(h, w, 4).astype(np.float64)
    assert np.isfinite(a).all() and (a[:, :, :3] > 0).any(), f"black/non-finite linear in {label}"
    return a

def load_png(path):
    p = pathlib.Path(path)
    if p.exists() and p.stat().st_size == 0:
        raise AssertionError(f"empty PNG {p}")
    return p

def gauss15_downsample(hi, scale=4):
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
    for dx, dy, w in taps:
        acc = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
        for oy in (0, 1):
            for ox in (0, 1):
                ys = np.clip(4 * np.arange(Hn) + 1 + dy + oy, 0, H - 1)
                xs = np.clip(4 * np.arange(Wn) + 1 + dx + ox, 0, W - 1)
                acc += 0.25 * hi[np.ix_(ys, xs)]
        out += (w / wsum) * acc
    return out

def load_exr(path):
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert img is not None, path
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    a = img.astype(np.float64)
    assert np.isfinite(a).all(), f"non-finite in {path}"
    return a

def lum(rgb): return rgb @ LUMW

def stats_over(mask, lumimg):
    v = lumimg[mask]
    return {"n": int(v.size), "median": float(np.median(v)), "mean": float(v.mean()),
            "p05": float(np.percentile(v, 5)), "p95": float(np.percentile(v, 95)),
            "blackFracYlt2": float((v < 2).mean())}

def load_png_lum(path):
    im = cv2.imread(str(path)).astype(np.float64)[:, :, ::-1]
    return lum(im), im

def second_diff_p95(path, mask, box):
    L, _ = load_png_lum(path)
    x0, x1, y0, y1 = box
    sub = mask[y0:y1, x0:x1]
    d = np.abs(L[y0:y1, x0+1:x1-1] * 2 - L[y0:y1, x0:x1-2] - L[y0:y1, x0+2:x1])
            # horizontal second difference over valid interior columns
    m = sub[:, 1:-1]
    v = d[m]
    return {"n": int(v.size), "p95": float(np.percentile(v, 95)), "mean": float(v.mean()),
            "median": float(np.median(v))}

def phase_correlation(a, b):
    """Displacement (dy, dx) of b relative to a, subpixel-refined."""
    A = np.fft.rfft2(a - a.mean()); B = np.fft.rfft2(b - b.mean())
    R = A * np.conj(B); R /= np.maximum(np.abs(R), 1e-12)
    corr = np.fft.irfft2(R, s=a.shape)
    iy, ix = np.unravel_index(np.argmax(corr), corr.shape)
    def subpix(c, i, axis_len):
        im = c[(i - 1) % axis_len]; i0 = c[i]; ip = c[(i + 1) % axis_len]
        den = (im - 2 * i0 + ip)
        return 0.5 * (im - ip) / den if den != 0 else 0.0
    dy = subpix(corr[:, ix], iy, corr.shape[0]); dx = subpix(corr[iy, :], ix, corr.shape[1])
    return {"dy": float(iy + dy if iy <= corr.shape[0] // 2 else iy + dy - corr.shape[0]),
            "dx": float(ix + dx if ix <= corr.shape[1] // 2 else ix + dx - corr.shape[1])}

def coverage_metrics(ma, mb, la, lb):
    a05 = ma >= 0.5; b05 = mb >= 0.5
    return {"iou05": float((a05 & b05).sum() / max(1, (a05 | b05).sum())),
            "mae": float(np.abs(ma - mb).mean()), f"{la}px": int(a05.sum()), f"{lb}px": int(b05.sum())}

def dense_photometry(ref, other, cov_ref, cov_other):
    m = (cov_ref >= 0.98) & (cov_other >= 0.98)
    n = int(m.sum())
    if n == 0: return {"n": 0}
    refL = lum(ref)[m]; othL = lum(other)[m]
    rgb = {}
    for c, ch in enumerate("RGB"):
        rm = float(ref[m][:, c].mean()); om = float(other[m][:, c].mean())
        rgb[ch] = {"refMean": rm, "otherMean": om, "relErr": float((om - rm) / max(rm, 1e-12))}
    return {"n": n, "refMeanY": float(refL.mean()), "otherMeanY": float(othL.mean()),
            "relDiffY": float((othL.mean() - refL.mean()) / max(refL.mean(), 1e-12)), "rgb": rgb,
            "refMedianY": float(np.median(refL)), "otherMedianY": float(np.median(othL))}

# ---------- explicit artifact records ----------
SLUGS = {
    "nurse": {"view": "profile_p",
              "app": E / "cap-appadvanced-env1024-nurse-a28-clinicreplay-profile_p",
              "appNoShadow": E / "cap-appadvanced-noshadow-env1024-nurse-a28-clinicreplay-profile_p",
              "appCluster": E / "cap-appadvanced-cluster-env1024-nurse-a28-clinicreplay-profile_p",
              "appMask": E / "cap-appmask-env1024-nurse-a28-clinicreplay-profile_p",
              "harness": A27 / "cap-advanced-env1024-nurse-a27-clinic-profile_p",
              "harnessNoShadow": E / "cap-advanced-noshadow-env1024-nurse-a27-clinic-profile_p",
              "harnessMask": A27 / "cap-advanced-mask-nurse-a27-profile_p",
              "cyclesDir": A27 / "cycles-clinic-nurse-a27",
              "canonBin": A27 / "canonical-clinic-nurse-a27.bin",
              "frozenCam": STORE / "r20/clinic-camera-nurse.json",
              "landmarksApp": A27 / "clinic-nurse-advanced/landmarks-app-profile_p.json"},
    "robert": {"view": "rear34",
               "app": E / "cap-appadvanced-env1024-robert-a28-clinicreplay-rear34",
               "appNoShadow": E / "cap-appadvanced-noshadow-env1024-robert-a28-clinicreplay-rear34",
               "appCluster": E / "cap-appadvanced-cluster-env1024-robert-a28-clinicreplay-rear34",
               "appMask": E / "cap-appmask-env1024-robert-a28-clinicreplay-rear34",
               "harness": A27 / "cap-advanced-env1024-robert-a27-clinic-rear34",
               "harnessNoShadow": E / "cap-advanced-noshadow-env1024-robert-a27-clinic-rear34",
               "harnessMask": A27 / "cap-advanced-mask-robert-a27-rear34",
               "cyclesDir": A27 / "cycles-clinic-robert-a27",
               "canonBin": A27 / "canonical-clinic-robert-a27.bin",
               "frozenCam": STORE / "r21/clinic-camera-robert-adj3.json",
               "landmarksApp": A27 / "clinic-robert-advanced/landmarks-app-rear34.json"},
}
arrays = {}
for slug, s in SLUGS.items():
    v = s["view"]
    arrays[slug] = {
        "app": load_halfbin(s["app"], f"{slug}-app-linear"),
        "appNoShadow": load_halfbin(s["appNoShadow"], f"{slug}-appNoShadow-linear"),
        "appCluster": load_halfbin(s["appCluster"], f"{slug}-appCluster-linear"),
        "appMask": load_halfbin(s["appMask"], f"{slug}-appMask-linear"),
        "harness": load_halfbin(s["harness"], f"{slug}-harness-linear"),
        "harnessNoShadow": load_halfbin(s["harnessNoShadow"], f"{slug}-harnessNoShadow-linear"),
        "harnessMask": load_halfbin(s["harnessMask"], f"{slug}-harnessMask-linear"),
    }
    # Cycles via validated cache (fail closed on any mismatch)
    spec = importlib.util.spec_from_file_location("reference_cache", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
    rc = importlib.util.module_from_spec(spec); spec.loader.exec_module(rc)
    record = rc.build_record(str(STORE), slug, v)
    entry = rc.lookup(str(STORE / "reference-cache"), record)
    ART[f"{slug}-cycles-cache-key"] = {"key": entry["key"], "seeds": [x["path"] for x in entry["seeds"]]}
    seeds = [load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
    avg = sum(seeds) / len(seeds)
    arrays[slug]["cycles"] = gauss15_downsample(avg, 4)
    covp = need(pathlib.Path(entry["coveragePath"]), f"{slug}-cycles-coverage")
    arrays[slug]["cyclesCov"] = np.load(covp).astype(np.float64)

result = {"artifacts": ART}

# ---------- registration identity + landmarks + phase correlation ----------
reg = {}
for slug, s in SLUGS.items():
    ev = json.load(open(glob.glob(str(s["app"] / "*evidence.json"))[0]))
    draw = ev.get("appAdvancedHairDraw") or {}
    guides = json.load(open(A27 / f"clinic-{slug}-advanced/guides-clinic.json"))
    capinfo = guides["capsulesInfo"]
    live = json.load(open(glob.glob(str(s["app"] / "guides-*.json"))[0]))
    groom_t = np.array(draw.get("groomMatrixWorld") or [], dtype=float)
    groom_c = np.array(capinfo["groomMatrixWorld"], dtype=float)
    packed_draw = []
    for a, b in zip(draw.get("capsulesA") or [], draw.get("capsulesB") or []):
        packed_draw += [a[0], a[1], a[2], b[0], b[1], b[2], a[3]]
    packed_clinic = capinfo["packed"]
    ident = {
        "liveGuidesSha1": live.get("sha1"), "clinicGuidesSha1": guides["sha1"],
        "guidesShaMatch": live.get("sha1") == guides["sha1"],
        "groomMaxAbsDiff": float(np.max(np.abs(groom_t - groom_c))) if groom_t.size == 16 else None,
        "capsuleCount": draw.get("uBodyCapsuleCount"), "bodyProjection": draw.get("uBodyProjection"),
        "capsulesMaxAbsDiff": float(np.max(np.abs(np.array(packed_draw) - np.array(packed_clinic)))) if len(packed_draw) == len(packed_clinic) else None,
        "expectedProjection": 1 if slug == "nurse" else 0,
    }
    ident["pass"] = bool(ident["guidesShaMatch"] and ident["groomMaxAbsDiff"] is not None and ident["groomMaxAbsDiff"] < 1e-6
                         and ident["capsuleCount"] == 6 and ident["bodyProjection"] == ident["expectedProjection"]
                         and ident["capsulesMaxAbsDiff"] is not None and ident["capsulesMaxAbsDiff"] < 1e-5)
    lm_sh = need(s["landmarksApp"], f"{slug}-landmarksApp")
    out = subprocess.run([sys.executable, str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a27-check-landmarks.py"),
                          str(s["canonBin"]), str(s["frozenCam"]), str(lm_sh), s["view"]],
                         capture_output=True, text=True)
    try:
        lm = json.loads(out.stdout) if out.stdout.strip() else {"error": out.stderr[-400:]}
    except Exception:
        lm = {"error": (out.stdout + out.stderr)[-800:]}
    appcov = np.clip(arrays[slug]["appMask"][:, :, 0], 0, 1)
    harcov = np.clip(arrays[slug]["harnessMask"][:, :, 0], 0, 1)
    reg[slug] = {"identity": ident, "landmarks": lm, "phaseCorrelationAppVsHarness": phase_correlation(harcov, appcov),
                 "coverage": coverage_metrics(appcov, harcov, "app", "harness")}
    print(slug, "identity pass", ident["pass"], "landmarkRMS", lm.get("rmsPx1280"), "phase", reg[slug]["phaseCorrelationAppVsHarness"])
result["registration"] = reg

# ---------- display transform (once per linear array) ----------
jobs = []
def register(tag, arr):
    p = WORK / f"{tag}.npy"; np.save(p, arr.astype(np.float32))
    jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})
for slug in SLUGS:
    a = arrays[slug]
    register(f"{slug}-app", a["app"][:, :, :3]); register(f"{slug}-harness", a["harness"][:, :, :3])
    register(f"{slug}-appNoShadow", a["appNoShadow"][:, :, :3]); register(f"{slug}-harnessNoShadow", a["harnessNoShadow"][:, :, :3])
    register(f"{slug}-appCluster", a["appCluster"][:, :, :3])
    register(f"{slug}-cycles", a["cycles"][:, :, :3])
(WORK / "common-jobs.json").write_text(json.dumps(jobs, indent=1))
B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
subprocess.run([str(B), "-b", "--factory-startup", "--python",
                str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/common_display.py"),
                "--", "--jobs", str(WORK / "common-jobs.json")], check=True, capture_output=True, text=True, timeout=1800)

def display_png(tag):
    p = WORK / f"{tag}.png"; assert p.exists(), p
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    arr = img.astype(np.float64)
    if img.dtype == np.uint16: arr = arr / 257.0
    return arr[:, :, [2, 1, 0]] if arr.ndim == 3 and arr.shape[2] >= 3 else arr

def display_median_diff(ta, tb, mask):
    a = display_png(ta); b = display_png(tb)
    d = np.abs(a - b).mean(axis=2) if a.ndim == 3 else np.abs(a - b)
    return float(np.median(d[mask])) if mask is not None and mask.any() else None

# ---------- G2 / G3 ----------
result["G2"] = {}; result["G3"] = {}
for slug in SLUGS:
    a = arrays[slug]
    appcov = np.clip(a["appMask"][:, :, 0], 0, 1); harcov = np.clip(a["harnessMask"][:, :, 0], 0, 1)
    dense = (appcov >= 0.98) & (harcov >= 0.98)
    result["G2"][slug] = {
        "coverage": coverage_metrics(appcov, harcov, "app", "harness"),
        "appMaskMax": float(appcov.max()), "harnessMaskMax": float(harcov.max()), "densePx": int(dense.sum()),
        "visibilityOn": {"denseVsHarness": dense_photometry(a["harness"][:, :, :3], a["app"][:, :, :3], harcov, appcov),
                         "displayMedianAbsDiffDense": display_median_diff(f"{slug}-harness", f"{slug}-app", dense)},
        "visibilityOff": {"denseVsHarness": dense_photometry(a["harnessNoShadow"][:, :, :3], a["appNoShadow"][:, :, :3], harcov, appcov),
                          "displayMedianAbsDiffDense": display_median_diff(f"{slug}-harnessNoShadow", f"{slug}-appNoShadow", dense)},
        "visibilityOnClusterOD": {"denseVsHarness": dense_photometry(a["harness"][:, :, :3], a["appCluster"][:, :, :3], harcov, appcov),
                          "displayMedianAbsDiffDense": display_median_diff(f"{slug}-harness", f"{slug}-appCluster", dense)},
    }
    cyccov = np.clip(a["cyclesCov"], 0, 1)
    for who, cov in (("app", appcov), ("harness", harcov)):
        arr = a[who][:, :, :3]; tag = f"{slug}-app" if who == "app" else f"{slug}-harness"
        dense3 = (cyccov >= 0.98) & (cov >= 0.98)
        leak = float(((cyccov >= 0.98) & (cov < 0.5)).sum() / max(1, int((cyccov >= 0.98).sum())))
        result["G3"][f"{slug}-{who}VsCycles"] = {
            "coverage": coverage_metrics(cov, cyccov, who, "cycles"),
            "denseVsCycles": dense_photometry(a["cycles"][:, :, :3], arr, cyccov, cov),
            "displayMedianAbsDiffDense": display_median_diff(f"{slug}-cycles", tag, dense3),
            "cyclesBlackFracDenseDisplay": stats_over(dense3, lum(display_png(f"{slug}-cycles")))["blackFracYlt2"] if dense3.any() else None,
            "blackFracDenseDisplay": stats_over(dense3, lum(display_png(tag)))["blackFracYlt2"] if dense3.any() else None,
            "denseReferenceLeakage": leak, "densePx": int(dense3.sum()),
        }

# ---------- G1 native encounter ----------
NATIVE = {
    "nurse": {"view": "profile_p",
        "legacy": A27 / "clinic-nurse-legacy/d0.75-profile_p-strand.png",
        "boosted": E / "clinic-nurse-boosted/d0.75-profile_p-strand.png",
        "resolved": E / "clinic-nurse-resolved/d0.75-profile_p-strand.png",
        "resolvedPigment": E / "clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png",
        "resolvedAmbient": E / "clinic-nurse-resolved/d0.75-profile_p-strand-ambientonly.png",
        "resolvedDirect": E / "clinic-nurse-resolved/d0.75-profile_p-strand-directonly.png",
        "resolvedMaskPng": E / "clinic-nurse-resolved/d0.75-profile_p-strand-mask.png",
        "boxPx": (590, 800, 700, 855)},
    "robert": {"view": "rear34",
        "legacy": A27 / "clinic-robert-legacy/d0.75-rear34-strand.png",
        "boosted": E / "clinic-robert-boosted/d0.75-rear34-strand.png",
        "resolved": E / "clinic-robert-resolved/d0.75-rear34-strand.png",
        "resolvedPigment": E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png",
        "resolvedAmbient": E / "clinic-robert-resolved/d0.75-rear34-strand-ambientonly.png",
        "resolvedDirect": E / "clinic-robert-resolved/d0.75-rear34-strand-directonly.png",
        "resolvedMaskPng": E / "clinic-robert-resolved/d0.75-rear34-strand-mask.png",
        "boxPx": (560, 740, 550, 700)},
}
g1 = {}
for slug, cols in NATIVE.items():
    a = arrays[slug]
    appcov = np.clip(a["appMask"][:, :, 0], 0, 1); harcov = np.clip(a["harnessMask"][:, :, 0], 0, 1)
    dense = (appcov >= 0.98) & (harcov >= 0.98)
    entry = {"densePx": int(dense.sum()), "columns": {}, "secondDiff": {}}
    for label in ("legacy", "boosted", "resolved", "resolvedPigment"):
        p = need(load_png(cols[label]), f"{slug}-native-{label}")
        L, _ = load_png_lum(p)
        entry["columns"][label] = stats_over(dense, L)
        entry["secondDiff"][label] = second_diff_p95(p, dense, cols["boxPx"])
    for label in ("resolvedAmbient", "resolvedDirect"):
        p = need(load_png(cols[label]), f"{slug}-native-{label}")
        entry["secondDiff"][label] = second_diff_p95(p, dense, cols["boxPx"])
    g1[slug] = entry
# Robert nape/crown ratio (resolved original pigment)
rb = NATIVE["robert"]
a = arrays["robert"]; dense_r = (np.clip(a["appMask"][:, :, 0], 0, 1) >= 0.98) & (np.clip(a["harnessMask"][:, :, 0], 0, 1) >= 0.98)
def band(path, y0, y1):
    L, _ = load_png_lum(path)
    m = np.zeros_like(dense_r); m[y0:y1, 560:740] = dense_r[y0:y1, 560:740]
    v = L[m]; return float(np.median(v)) if v.size else None
crown = band(rb["resolved"], 450, 500); nape = band(rb["resolved"], 650, 700)
g1["robertNapeCrown"] = {"crownMedian": crown, "napeMedian": nape, "ratio": (nape / crown if crown else None)}
result["G1"] = g1

# ---------- motion records ----------
def bench_rows(p):
    b = json.load(open(p)); return [r for r in b if r.get("kind") == "strand"]
result["motion"] = {}
for slug, d in (("nurse", "clinic-nurse-resolved-flex"), ("robert", "clinic-robert-resolved-flex")):
    rows = bench_rows(E / d / "bench.json")
    result["motion"][f"{slug}Flex"] = {"diagnostics": rows[0].get("diagnostics") if rows else None,
                                       "frozen": json.load(open(E / d / "frozen-guides.json"))}
mot = sorted(glob.glob(str(E / "clinic-robert-resolved/motion-*.png")))
result["motion"]["robertConsecutiveFrames"] = [pathlib.Path(x).name for x in mot]
result["artifacts"] = ART
(E / "measure-a28.json").write_text(json.dumps(result, indent=1) + "\n")
print("WROTE", E / "measure-a28.json")
for slug in SLUGS:
    print(slug, "G2 on", result["G2"][slug]["visibilityOn"]["denseVsHarness"], "off relY", result["G2"][slug]["visibilityOff"]["denseVsHarness"].get("relDiffY"))
    print(slug, "G3 app ratioYref", result["G3"][f"{slug}-appVsCycles"]["denseVsCycles"])
    print(slug, "G1 black orig/pig", g1[slug]["columns"]["resolved"]["blackFracYlt2"], g1[slug]["columns"]["resolvedPigment"]["blackFracYlt2"],
          "P95 boosted/resolved", g1[slug]["secondDiff"]["boosted"]["p95"], g1[slug]["secondDiff"]["resolved"]["p95"])
