#!/usr/bin/env python3
"""A31 measurement: per-consumer transport decomposition (geometric /
secondary / combined vs Cycles first/full), G2 runtime-vs-harness on the
combined mode, G3 each consumer vs Cycles, G1 native encounter, Robert
five-row groove profiles, narrow-band skin preservation.

Usage: a31-measure.py EVIDENCE_DIR(r31) A27_DIR REPO_ROOT STORE_ROOT A28_DIR
A30 baselines and coverage masks are reused from r30 (geometry locked);
Cycles first/full region means come from r30/scattering.json (same dense
domain: Cycles coverage >= 0.98 in box).
"""
import glob, hashlib, importlib.util, json, math, pathlib, subprocess, sys
import cv2
import numpy as np

E = pathlib.Path(sys.argv[1]); A27 = pathlib.Path(sys.argv[2]); ROOT = pathlib.Path(sys.argv[3]); STORE = pathlib.Path(sys.argv[4]); A28 = pathlib.Path(sys.argv[5])
R30 = STORE / "r30"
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

def y_of(rgb_mean): return float(np.asarray(rgb_mean) @ LUMW)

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
    m = sub[:, 1:-1]
    v = d[m]
    return {"n": int(v.size), "p95": float(np.percentile(v, 95)), "mean": float(v.mean()),
            "median": float(np.median(v))}

def phase_correlation(a, b):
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

# ---------- artifacts ----------
SLUGS = {
    "nurse": {"view": "profile_p",
              "harnessGeo": E / "cap-advanced-a31geometric-env1024-nurse-a27-a31-profile_p",
              "harnessSec": E / "cap-advanced-a31secondary-env1024-nurse-a27-a31-profile_p",
              "harnessComb": E / "cap-advanced-a31combined-env1024-nurse-a27-a31-profile_p",
              "harnessFwd30": R30 / "cap-advanced-env1024-nurse-a27-a30-profile_p",
              "appGeo": E / "cap-appadvanced-cluster-a31geometric-env1024-nurse-a28-clinicreplay-a31-profile_p",
              "appSec": E / "cap-appadvanced-cluster-a31secondary-env1024-nurse-a28-clinicreplay-a31-profile_p",
              "appComb": E / "cap-appadvanced-cluster-a31combined-env1024-nurse-a28-clinicreplay-a31-profile_p",
              "appCluster30": R30 / "cap-appadvanced-cluster-env1024-nurse-a28-clinicreplay-a30-profile_p",
              "appMask30": R30 / "cap-appmask-env1024-nurse-a28-clinicreplay-a30-profile_p",
              "harnessMask30": R30 / "cap-advanced-mask-nurse-a27-a30-profile_p",
              "cyclesDir": A27 / "cycles-clinic-nurse-a27",
              "canonBin": A27 / "canonical-clinic-nurse-a27.bin",
              "frozenCam": A27 / "clinic-camera-nurse-a27.json",
              "landmarksApp": E / "clinic-nurse-resolved/landmarks-app-profile_p.json"},
    "robert": {"view": "rear34",
              "harnessGeo": E / "cap-advanced-a31geometric-env1024-robert-a27-a31-rear34",
              "harnessSec": E / "cap-advanced-a31secondary-env1024-robert-a27-a31-rear34",
              "harnessComb": E / "cap-advanced-a31combined-env1024-robert-a27-a31-rear34",
              "harnessFwd30": R30 / "cap-advanced-env1024-robert-a27-a30-rear34",
              "appGeo": E / "cap-appadvanced-cluster-a31geometric-env1024-robert-a28-clinicreplay-a31-rear34",
              "appSec": E / "cap-appadvanced-cluster-a31secondary-env1024-robert-a28-clinicreplay-a31-rear34",
              "appComb": E / "cap-appadvanced-cluster-a31combined-env1024-robert-a28-clinicreplay-a31-rear34",
              "appCluster30": R30 / "cap-appadvanced-cluster-env1024-robert-a28-clinicreplay-a30-rear34",
              "appMask30": R30 / "cap-appmask-env1024-robert-a28-clinicreplay-a30-rear34",
              "harnessMask30": R30 / "cap-advanced-mask-robert-a27-a30-rear34",
              "cyclesDir": A27 / "cycles-clinic-robert-a27",
              "canonBin": A27 / "canonical-clinic-robert-a27.bin",
              "frozenCam": STORE / "r21/clinic-camera-robert-adj3.json",
              "landmarksApp": E / "clinic-robert-resolved/landmarks-app-rear34.json"},
}
arrays = {}
for slug, s in SLUGS.items():
    arrays[slug] = {
        "harnessGeo": load_halfbin(s["harnessGeo"], f"{slug}-harnessGeo-linear"),
        "harnessSec": load_halfbin(s["harnessSec"], f"{slug}-harnessSec-linear"),
        "harnessComb": load_halfbin(s["harnessComb"], f"{slug}-harnessComb-linear"),
        "harnessFwd30": load_halfbin(s["harnessFwd30"], f"{slug}-harnessFwd30-linear"),
        "appGeo": load_halfbin(s["appGeo"], f"{slug}-appGeo-linear"),
        "appSec": load_halfbin(s["appSec"], f"{slug}-appSec-linear"),
        "appComb": load_halfbin(s["appComb"], f"{slug}-appComb-linear"),
        "appCluster30": load_halfbin(s["appCluster30"], f"{slug}-appCluster30-linear"),
        "appMask": load_halfbin(s["appMask30"], f"{slug}-appMask30-linear"),
        "harnessMask": load_halfbin(s["harnessMask30"], f"{slug}-harnessMask30-linear"),
    }
    spec = importlib.util.spec_from_file_location("reference_cache", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
    rc = importlib.util.module_from_spec(spec); spec.loader.exec_module(rc)
    record = rc.build_record(str(STORE), slug, s["view"])
    entry = rc.lookup(str(STORE / "reference-cache"), record)
    ART[f"{slug}-cycles-cache-key"] = {"key": entry["key"], "seeds": [x["path"] for x in entry["seeds"]]}
    seeds = [load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
    arrays[slug]["cycles"] = gauss15_downsample(sum(seeds) / len(seeds), 4)
    covp = need(pathlib.Path(entry["coveragePath"]), f"{slug}-cycles-coverage")
    arrays[slug]["cyclesCov"] = np.load(covp).astype(np.float64)

result = {"artifacts": ART}
SCATTERING = json.loads((R30 / "scattering.json").read_text())

# ---------- registration (runtime combined evidence + r30 masks) ----------
reg = {}
for slug, s in SLUGS.items():
    ev = json.load(open(glob.glob(str(s["appComb"] / "*evidence.json"))[0]))
    draw = ev.get("appAdvancedHairDraw") or {}
    guides = json.load(open(A27 / f"clinic-{slug}-advanced/guides-clinic.json"))
    capinfo = guides["capsulesInfo"]
    live = json.load(open(glob.glob(str(s["appComb"] / "guides-*.json"))[0]))
    groom_t = np.array(draw.get("groomMatrixWorld") or [], dtype=float)
    groom_c = np.array(capinfo["groomMatrixWorld"], dtype=float)
    packed_draw = []
    for a, b in zip(draw.get("capsulesA") or [], draw.get("capsulesB") or []):
        packed_draw += [a[0], a[1], a[2], b[0], b[1], b[2], a[3]]
    packed_clinic = capinfo["packed"]
    sdiag = draw.get("strandDiagnostics") or {}
    ident = {
        "liveGuidesSha1": live.get("sha1"), "clinicGuidesSha1": guides["sha1"],
        "guidesShaMatch": live.get("sha1") == guides["sha1"],
        "drawnGuideSha1": sdiag.get("guideSha1"), "densityGuideSha1": sdiag.get("densityGuideSha1"),
        "densityProvenanceMatch": bool(sdiag.get("guideSha1")) and sdiag.get("guideSha1") == sdiag.get("densityGuideSha1") == guides["sha1"],
        "densityRevision": sdiag.get("densityRevision"), "densityGuideRevision": sdiag.get("densityGuideRevision"),
        "guideRevision": sdiag.get("guideRevision"), "frozenGuides": sdiag.get("frozenGuides"),
        "densityIntegratedWeight": sdiag.get("densityIntegratedWeight"), "densityGrid": sdiag.get("densityGrid"),
        "densityRawWeight": sdiag.get("densityRawWeight"), "densityEscapedWeight": sdiag.get("densityEscapedWeight"),
        "groomMaxAbsDiff": float(np.max(np.abs(groom_t - groom_c))) if groom_t.size == 16 else None,
        "capsuleCount": draw.get("uBodyCapsuleCount"), "bodyProjection": draw.get("uBodyProjection"),
        "capsulesMaxAbsDiff": float(np.max(np.abs(np.array(packed_draw) - np.array(packed_clinic)))) if len(packed_draw) == len(packed_clinic) else None,
        "expectedProjection": 1 if slug == "nurse" else 0,
        "transportMode": sdiag.get("transportMode"), "transportCacheKey": sdiag.get("transportCacheKey"),
        "transportEnergy": sdiag.get("transportEnergy"), "indirectGrid": sdiag.get("indirectGrid"),
        "transportElapsedMs": sdiag.get("indirectElapsedMs"),
    }
    ident["pass"] = bool(ident["guidesShaMatch"] and ident["densityProvenanceMatch"] and ident["groomMaxAbsDiff"] is not None and ident["groomMaxAbsDiff"] < 1e-6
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
    print(slug, "identity pass", ident["pass"], "landmarkRMS", lm.get("rmsPx1280"), "phase", reg[slug]["phaseCorrelationAppVsHarness"], "transport", ident["transportMode"])
result["registration"] = reg

# ---------- transport readbacks from evidence ----------
def transport_readback(capdir):
    evp = sorted(glob.glob(str(pathlib.Path(capdir) / "*evidence.json")))
    if not evp: return None
    ev = json.load(open(evp[0]))
    ah = (ev.get("parity") or {}).get("advancedHair") or {}
    if ah.get("transport"): return ah["transport"]
    sdiag = (((ev.get("appAdvancedHairDraw") or {}).get("strandDiagnostics")) or {})
    if sdiag.get("transportMode"): return {"transportMode": sdiag.get("transportMode"), "transportEnergyDiag": sdiag.get("transportEnergy"), "cacheKey": sdiag.get("transportCacheKey"), "indirectGrid": sdiag.get("indirectGrid")}
    return None
result["transportReadbacks"] = {}
for slug, s in SLUGS.items():
    result["transportReadbacks"][slug] = {
        "harnessComb": transport_readback(s["harnessComb"]),
        "appComb": transport_readback(s["appComb"]),
    }

# ---------- display transform ----------
jobs = []
def register(tag, arr):
    p = WORK / f"{tag}.npy"; np.save(p, arr.astype(np.float32))
    jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})
for slug in SLUGS:
    a = arrays[slug]
    for key in ("harnessGeo", "harnessSec", "harnessComb", "harnessFwd30", "appGeo", "appSec", "appComb", "appCluster30"):
        register(f"{slug}-{key}", a[key][:, :, :3])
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

def display_sum_check(slug, mask):
    # combined linear vs geo+sec linear, median abs display diff is not linear;
    # report linear residual stats instead (display transform is monotonic).
    a = arrays[slug]
    recon = a["harnessGeo"][:, :, :3] + a["harnessSec"][:, :, :3]
    resid = np.abs(recon - a["harnessComb"][:, :, :3])
    rl = np.abs(lum(recon) - lum(a["harnessComb"][:, :, :3]))
    return {"medianAbsLinearResidY": float(np.median(rl[mask])) if mask.any() else None,
            "meanCombY": float(lum(a["harnessComb"][:, :, :3])[mask].mean()) if mask.any() else None,
            "meanGeoPlusSecY": float(lum(recon)[mask].mean()) if mask.any() else None}

# ---------- G2 combined runtime vs harness ----------
result["G2"] = {}
for slug in SLUGS:
    a = arrays[slug]
    appcov = np.clip(a["appMask"][:, :, 0], 0, 1); harcov = np.clip(a["harnessMask"][:, :, 0], 0, 1)
    dense = (appcov >= 0.98) & (harcov >= 0.98)
    result["G2"][slug] = {
        "coverage": coverage_metrics(appcov, harcov, "app", "harness"),
        "densePx": int(dense.sum()),
        "combinedDenseVsHarness": dense_photometry(a["harnessComb"][:, :, :3], a["appComb"][:, :, :3], harcov, appcov),
        "displayMedianAbsDiffDense": display_median_diff(f"{slug}-harnessComb", f"{slug}-appComb", dense),
        "geoDenseVsHarness": dense_photometry(a["harnessGeo"][:, :, :3], a["appGeo"][:, :, :3], harcov, appcov),
        "secDenseVsHarness": dense_photometry(a["harnessSec"][:, :, :3], a["appSec"][:, :, :3], harcov, appcov),
        "harnessGeoPlusSecVsComb": display_sum_check(slug, dense),
    }

# ---------- G3 each consumer (combined) vs Cycles + A30 progress ----------
result["G3"] = {}
A30 = json.loads((R30 / "measure-a30.json").read_text())
for slug in SLUGS:
    a = arrays[slug]
    cyccov = np.clip(a["cyclesCov"], 0, 1)
    for who, covkey, arrkey in (("harness", "harnessMask", "harnessComb"), ("app", "appMask", "appComb")):
        cov = np.clip(a[covkey][:, :, 0], 0, 1)
        arr = a[arrkey][:, :, :3]
        dense3 = (cyccov >= 0.98) & (cov >= 0.98)
        leak = float(((cyccov >= 0.98) & (cov < 0.5)).sum() / max(1, int((cyccov >= 0.98).sum())))
        a30key = f"{slug}-harnessVsCycles" if who == "harness" else f"{slug}-appVsCycles"
        a30y = A30["G3"][a30key]["denseVsCycles"]["refMeanY"]; a30o = A30["G3"][a30key]["denseVsCycles"]["otherMeanY"]
        # A30 app row is the axis path; the cluster path meanY is in G2 visibilityOnClusterOD.
        if who == "app":
            a30o = A30["G2"][slug]["visibilityOnClusterOD"]["denseVsHarness"]["otherMeanY"]
        prof = dense_photometry(a["cycles"][:, :, :3], arr, cyccov, cov)
        err_now = abs(prof.get("refMeanY", 0) - prof.get("otherMeanY", 0))
        err_a30 = abs(a30y - a30o)
        result["G3"][f"{slug}-{who}VsCycles"] = {
            "coverage": coverage_metrics(cov, cyccov, who, "cycles"),
            "denseVsCycles": prof,
            "displayMedianAbsDiffDense": display_median_diff(f"{slug}-cycles", f"{slug}-{arrkey}", dense3),
            "cyclesBlackFracDenseDisplay": stats_over(dense3, lum(display_png(f"{slug}-cycles")))["blackFracYlt2"] if dense3.any() else None,
            "blackFracDenseDisplay": stats_over(dense3, lum(display_png(f"{slug}-{arrkey}")))["blackFracYlt2"] if dense3.any() else None,
            "denseReferenceLeakage": leak, "densePx": int(dense3.sum()),
            "a30Baseline": {"refMeanY": a30y, "otherMeanY": a30o, "absErrY": err_a30},
            "progress": {"absErrYnow": err_now, "reductionFrac": float(1 - err_now / err_a30) if err_a30 > 0 else None},
        }

# ---------- regional decomposition ----------
REGIONS = {
    "nurse-upper": ("nurse", (550, 710, 350, 470)),
    "nurse-hanging": ("nurse", (600, 760, 700, 820)),
    "robert-whorl": ("robert", (620, 760, 380, 500)),
    "robert-lower": ("robert", (580, 720, 560, 680)),
}
result["regions"] = {}
for rname, (slug, box) in REGIONS.items():
    x0, x1, y0, y1 = box
    a = arrays[slug]
    cyccov = np.clip(a["cyclesCov"], 0, 1)
    dense = (cyccov[y0:y1, x0:x1] >= 0.98)
    sc = SCATTERING["regions"][rname]
    cfull = np.array(sc["CfullMean"]); cfirst = np.array(sc["CfirstMean"]); csec = np.array(sc["secondaryCfullMinusCfirst"])
    entry = {"boxNative": list(box), "densePx": int(dense.sum()),
             "Cfull": cfull.tolist(), "Cfirst": cfirst.tolist(), "CsecNeeded": csec.tolist(),
             "CfullY": y_of(cfull), "CfirstY": y_of(cfirst), "CsecY": y_of(csec), "consumers": {}}
    # A30 baselines from scattering.json (nurse/robert physical = forward consumer means)
    ak = "nurse" if slug == "nurse" else "robert"
    a30mean = np.array(sc[f"{ak}-physical"]["mean"])
    entry["a30ForwardMean"] = a30mean.tolist(); entry["a30ForwardY"] = y_of(a30mean)
    entry["a30AbsErrYvsFull"] = abs(entry["CfullY"] - entry["a30ForwardY"])
    for who, gk, sk, ck in (("harness", "harnessGeo", "harnessSec", "harnessComb"), ("app", "appGeo", "appSec", "appComb")):
        gm = a[gk][y0:y1, x0:x1, :3][dense].mean(axis=0)
        sm = a[sk][y0:y1, x0:x1, :3][dense].mean(axis=0)
        cm = a[ck][y0:y1, x0:x1, :3][dense].mean(axis=0)
        entry["consumers"][who] = {
            "geoMean": gm.tolist(), "secMean": sm.tolist(), "combMean": cm.tolist(),
            "geoY": y_of(gm), "secY": y_of(sm), "combY": y_of(cm),
            "geoPlusSecY": y_of(gm + sm),
            "firstEventResidualGeoMinusCfirst": (gm - cfirst).tolist(),
            "firstEventResidualY": y_of(gm) - entry["CfirstY"],
            "secResidualVsNeeded": (sm - csec).tolist(),
            "secResidualY": y_of(sm) - entry["CsecY"],
            "combResidualVsFull": (cm - cfull).tolist(),
            "combResidualY": y_of(cm) - entry["CfullY"],
            "absErrYvsFull": abs(y_of(cm) - entry["CfullY"]),
            "reductionVsA30Frac": float(1 - abs(y_of(cm) - entry["CfullY"]) / entry["a30AbsErrYvsFull"]) if entry["a30AbsErrYvsFull"] > 0 else None,
        }
    result["regions"][rname] = entry
    print(rname, "CfullY", round(entry["CfullY"], 4), "harness combY", round(entry["consumers"]["harness"]["combY"], 4),
          "app combY", round(entry["consumers"]["app"]["combY"], 4), "a30Y", round(entry["a30ForwardY"], 4))

# ---------- G1 native encounter ----------
NATIVE = {
    "nurse": {"view": "profile_p",
        "legacy": A27 / "clinic-nurse-legacy/d0.75-profile_p-strand.png",
        "boosted": A28 / "clinic-nurse-boosted/d0.75-profile_p-strand.png",
        "resolvedA28": A28 / "clinic-nurse-resolved/d0.75-profile_p-strand.png",
        "resolved": E / "clinic-nurse-resolved/d0.75-profile_p-strand.png",
        "resolvedPigment": E / "clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png",
        "resolvedAmbient": E / "clinic-nurse-resolved/d0.75-profile_p-strand-ambientonly.png",
        "resolvedDirect": E / "clinic-nurse-resolved/d0.75-profile_p-strand-directonly.png",
        "resolvedTransmission": E / "clinic-nurse-resolved/d0.75-profile_p-strand-transmissiononly.png",
        "resolvedNoskull": E / "clinic-nurse-resolved/d0.75-profile_p-strand-noskull.png",
        "scalpHidden": E / "clinic-nurse-scalphidden/d0.75-profile_p-strand.png",
        "scalpOnly": E / "clinic-nurse-scalponly/d0.75-profile_p-strand.png",
        "boxPx": (590, 800, 700, 855)},
    "robert": {"view": "rear34",
        "legacy": A27 / "clinic-robert-legacy/d0.75-rear34-strand.png",
        "boosted": A28 / "clinic-robert-boosted/d0.75-rear34-strand.png",
        "resolvedA28": A28 / "clinic-robert-resolved/d0.75-rear34-strand.png",
        "resolved": E / "clinic-robert-resolved/d0.75-rear34-strand.png",
        "resolvedPigment": E / "clinic-robert-resolved-pigment/d0.75-rear34-strand.png",
        "resolvedAmbient": E / "clinic-robert-resolved/d0.75-rear34-strand-ambientonly.png",
        "resolvedDirect": E / "clinic-robert-resolved/d0.75-rear34-strand-directonly.png",
        "resolvedTransmission": E / "clinic-robert-resolved/d0.75-rear34-strand-transmissiononly.png",
        "scalpHidden": E / "clinic-robert-scalphidden/d0.75-rear34-strand.png",
        "scalpOnly": E / "clinic-robert-scalponly/d0.75-rear34-strand.png",
        "boxPx": (560, 740, 550, 700)},
}
g1 = {}
for slug, cols in NATIVE.items():
    a = arrays[slug]
    appcov = np.clip(a["appMask"][:, :, 0], 0, 1); harcov = np.clip(a["harnessMask"][:, :, 0], 0, 1)
    dense = (appcov >= 0.98) & (harcov >= 0.98)
    entry = {"densePx": int(dense.sum()), "columns": {}, "secondDiff": {}}
    for label in ("legacy", "boosted", "resolvedA28", "resolved", "resolvedPigment"):
        p = need(load_png(cols[label]), f"{slug}-native-{label}")
        L, _ = load_png_lum(p)
        entry["columns"][label] = stats_over(dense, L)
        entry["secondDiff"][label] = second_diff_p95(p, dense, cols["boxPx"])
    for label in ("resolvedAmbient", "resolvedDirect"):
        p = need(load_png(cols[label]), f"{slug}-native-{label}")
        entry["secondDiff"][label] = second_diff_p95(p, dense, cols["boxPx"])
    g1[slug] = entry
rb = NATIVE["robert"]
a = arrays["robert"]; dense_r = (np.clip(a["appMask"][:, :, 0], 0, 1) >= 0.98) & (np.clip(a["harnessMask"][:, :, 0], 0, 1) >= 0.98)
def band(path, y0, y1):
    L, _ = load_png_lum(path)
    m = np.zeros_like(dense_r); m[y0:y1, 560:740] = dense_r[y0:y1, 560:740]
    v = L[m]; return float(np.median(v)) if v.size else None
crown = band(rb["resolved"], 450, 500); nape = band(rb["resolved"], 650, 700)
g1["robertNapeCrown"] = {"crownMedian": crown, "napeMedian": nape, "ratio": (nape / crown if crown else None)}
result["G1"] = g1

# Robert five-row groove profiles x650:735, y610:700 (beauty / scalp-hidden / coverage)
def five_row_profiles():
    Lbeauty, _ = load_png_lum(rb["resolved"])
    Lhidden, _ = load_png_lum(rb["scalpHidden"])
    cov = np.clip(arrays["robert"]["appMask"][:, :, 0], 0, 1)
    rows_out = []
    for y0 in range(610, 701, 10):
        y1 = y0 + 5
        sub_b = Lbeauty[y0:y1, 650:735]; sub_h = Lhidden[y0:y1, 650:735]; sub_c = cov[y0:y1, 650:735]
        rows_out.append({
            "rows": [y0, y1 - 1],
            "beautyMedianY": float(np.median(sub_b)), "scalpHiddenMedianY": float(np.median(sub_h)),
            "hairOnlyCoverageMean": float(sub_c.mean()),
            "coverageBelow05Frac": float((sub_c < 0.5).mean()),
            "scalpRecoveryLevels": float(np.median(sub_h) - np.median(sub_b)),
        })
    return rows_out
result["robertGrooveFiveRow"] = five_row_profiles()
print("robert groove rows", [(r["rows"], round(r["beautyMedianY"], 1), round(r["scalpHiddenMedianY"], 1), round(r["hairOnlyCoverageMean"], 3)) for r in result["robertGrooveFiveRow"]])

# ---------- G1a skin preservation ----------
def largest_dark_component(diff_lum, domain):
    bad = ((diff_lum < -60) & domain).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(bad, connectivity=8)
    if n <= 1: return {"largestPx": 0}
    k = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    x, y, w, h, area = stats[k]
    return {"largestPx": int(area), "bbox": [int(x), int(y), int(x + w), int(y + h)]}

def skin_metrics(corrected_p, control_p, strand_cov, scalp_domain, rect):
    Lc, imc = load_png_lum(corrected_p); Lk, imk = load_png_lum(control_p)
    assert Lc.shape == Lk.shape == strand_cov.shape, (Lc.shape, strand_cov.shape)
    covered = ((strand_cov >= 0.01) | scalp_domain).astype(np.uint8)
    covered_d = cv2.dilate(covered, np.ones((5, 5), np.uint8)) > 0
    x0, x1, y0, y1 = rect
    domain = np.zeros_like(covered_d); domain[y0:y1, x0:x1] = True
    domain &= ~covered_d
    d = Lc - Lk
    ad = np.abs(d[domain]) if domain.any() else np.array([])
    out = {"rect": list(rect), "skinPx": int(domain.sum()),
           "medianAbsDiff": float(np.median(ad)) if ad.size else None,
           "p99AbsDiff": float(np.percentile(ad, 99)) if ad.size else None,
           "meanDiff": float(d[domain].mean()) if ad.size else None}
    out.update(largest_dark_component(d, domain))
    return out

G1A_RECTS = {
    "nurse": {"astraRect": (392, 563, 458, 649), "templeRect": (400, 540, 430, 590)},
    "robert": {"astraRect": (480, 527, 590, 683), "earRect": (440, 580, 540, 700)},
}
g1a = {}
for slug, cols in NATIVE.items():
    a = arrays[slug]
    strand_cov = np.clip(a["appMask"][:, :, 0], 0, 1)
    p_corr = need(load_png(cols["resolved"]), f"{slug}-native-resolved")
    p_ctrl = need(load_png(cols["scalpHidden"]), f"{slug}-native-scalpHidden")
    p_scalp = need(load_png(cols["scalpOnly"]), f"{slug}-native-scalpOnly")
    Lc, _ = load_png_lum(p_corr); Lh, _ = load_png_lum(p_ctrl); Ls, _ = load_png_lum(p_scalp)
    scalp_domain = np.abs(Ls - Lh) > 8
    entry = {"strandCoveredPx": int((strand_cov >= 0.5).sum()), "scalpCoveredPx": int(scalp_domain.sum()), "rects": {}}
    entry["fullFrame"] = skin_metrics(p_corr, p_ctrl, strand_cov, scalp_domain, (0, Lc.shape[1], 0, Lc.shape[0]))
    for rname, rect in G1A_RECTS[slug].items():
        entry["rects"][rname] = skin_metrics(p_corr, p_ctrl, strand_cov, scalp_domain, rect)
    absdiff = np.clip(np.abs(Lc - Lh) * 8, 0, 255).astype(np.uint8)
    cv2.imwrite(str(WORK / f"{slug}-skinabsdiff-x8.png"), cv2.cvtColor(absdiff, cv2.COLOR_GRAY2BGR))
    need(WORK / f"{slug}-skinabsdiff-x8.png", f"{slug}-skinabsdiff")
    p_a28 = need(load_png(cols["resolvedA28"]), f"{slug}-native-resolvedA28")
    entry["a28Regression"] = {rname: skin_metrics(p_a28, p_ctrl, strand_cov, scalp_domain, rect)
                              for rname, rect in G1A_RECTS[slug].items()}
    g1a[slug] = entry
    print(slug, "G1a fullFrame", entry["fullFrame"])
result["G1a"] = g1a

# nurse bands
def band_medians(png_path, dense, x0=590, x1=800):
    L, _ = load_png_lum(png_path)
    rows = []
    for y0 in range(600, 840, 30):
        m = np.zeros_like(dense); m[y0:y0+30, x0:x1] = dense[y0:y0+30, x0:x1]
        v = L[m]; rows.append(float(np.median(v)) if v.size else None)
    return rows

nurse_dense = (np.clip(arrays["nurse"]["appMask"][:, :, 0], 0, 1) >= 0.98) & (np.clip(arrays["nurse"]["harnessMask"][:, :, 0], 0, 1) >= 0.98)
bands = {}
for label, key in (("a28full", "resolvedA28"), ("a31full", "resolved"), ("a31direct", "resolvedDirect"),
                   ("a31transmission", "resolvedTransmission"), ("a31noskull", "resolvedNoskull")):
    p = need(load_png(NATIVE["nurse"][key]), f"nurse-bands-{label}")
    bands[label] = band_medians(p, nurse_dense)
result["nurseBands600_839"] = {"rows": [[600 + 30 * k, 630 + 30 * k] for k in range(8)], "medians": bands}
print("nurse bands a31full", bands["a31full"])

# ---------- motion ----------
def bench_rows(p):
    b = json.load(open(p)); return [r for r in b if r.get("kind") == "strand"]

def _nearest_rotation(m):
    R = np.array(m, dtype=float).reshape(4, 4, order="F")[:3, :3]
    U, _, Vt = np.linalg.svd(R)
    Q = U @ Vt
    if np.linalg.det(Q) < 0: U[:, -1] *= -1; Q = U @ Vt
    return Q

def rel_angle_deg(ma, mb):
    R = _nearest_rotation(ma).T @ _nearest_rotation(mb)
    return float(math.degrees(math.acos(min(1.0, max(-1.0, (float(np.trace(R)) - 1.0) / 2.0)))))

result["motion"] = {}
NEUTRAL_DIR = {"nurse": "clinic-nurse-resolved", "robert": "clinic-robert-resolved"}
for slug, d in (("nurse", "clinic-nurse-resolved-flex"), ("robert", "clinic-robert-resolved-flex")):
    if not (E / d / "bench.json").exists():
        result["motion"][f"{slug}Flex"] = {"error": f"{d} missing"}
        continue
    rows = bench_rows(E / d / "bench.json")
    nrows = bench_rows(E / NEUTRAL_DIR[slug] / "bench.json")
    flex_row = rows[0] if rows else {}
    neu_row = next((r for r in nrows if r.get("view") == flex_row.get("view")), nrows[0] if nrows else {})
    entry = {"diagnostics": flex_row.get("diagnostics"),
             "frozen": json.load(open(E / d / "frozen-guides.json")),
             "flexAngleDegDrawTime": flex_row.get("flexAngleDeg"),
             "neutralFlexAngleDeg": neu_row.get("flexAngleDeg")}
    if flex_row.get("bone_matrix") and neu_row.get("bone_matrix"):
        entry["headRelAngleNeutralVsFlexDeg"] = rel_angle_deg(neu_row["bone_matrix"], flex_row["bone_matrix"])
    if flex_row.get("strand_matrix") and neu_row.get("strand_matrix"):
        entry["groomRelAngleNeutralVsFlexDeg"] = rel_angle_deg(neu_row["strand_matrix"], flex_row["strand_matrix"])
    result["motion"][f"{slug}Flex"] = entry
motion_json = E / "clinic-robert-resolved/motion.json"
if motion_json.exists():
    mj = json.load(open(motion_json))
    frames = mj.get("frames", [])
    result["motion"]["robertCameraMotion"] = {
        "distinctPositions": mj.get("distinctPositions"),
        "offsetsM": [f.get("offsetM") for f in frames],
        "positions": [f.get("position") for f in frames],
        "files": sorted(pathlib.Path(x).name for x in glob.glob(str(E / "clinic-robert-resolved/motion-*.png"))),
    }
else:
    result["motion"]["robertCameraMotion"] = {"error": "motion.json missing"}
result["artifacts"] = ART
(E / "measure-a31.json").write_text(json.dumps(result, indent=1) + "\n")
print("WROTE", E / "measure-a31.json")
for slug in SLUGS:
    g2 = result["G2"][slug]["combinedDenseVsHarness"]
    print(slug, "G2 comb relY", g2.get("relDiffY"), "disp", result["G2"][slug]["displayMedianAbsDiffDense"])
    for who in ("harness", "app"):
        g3 = result["G3"][f"{slug}-{who}VsCycles"]
        print(slug, who, "G3 relY", g3["denseVsCycles"].get("relDiffY"), "disp", g3["displayMedianAbsDiffDense"], "progress", g3["progress"])
