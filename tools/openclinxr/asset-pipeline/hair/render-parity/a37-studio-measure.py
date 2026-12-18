#!/usr/bin/env python3
"""A37 phase8 studio measure: registration identity (incl. bound transport
reconstruction mode/phases in both consumers), G2 (harness/runtime),
G3 vs Cycles (aggregate + regions + leakage/black), fibre-direction
gradient coherence vs Cycles, encounter medians/black fractions on the
phase8 clinic captures. Adapted from a36-studio-measure.py; A35 controls
are compared by the acceptance script, not recaptured here.

Usage: a37-studio-measure.py EVIDENCE_DIR(r37) REPO_ROOT STORE_ROOT
Writes EVIDENCE_DIR/measure-a37-studio.json.
"""
import glob, importlib.util, json, math, pathlib, subprocess, sys
import cv2
import numpy as np

E = pathlib.Path(sys.argv[1]); ROOT = pathlib.Path(sys.argv[2]); STORE = pathlib.Path(sys.argv[3])
WORK = E / "work" / "a37studio"; WORK.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)
ART = {}
result = {"artifacts": ART}

def need(p, label):
    return A32.need(p, label, ART)

def halfbin_in(capdir, label):
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    assert fs, f"no linear halfbin in {capdir} ({label})"
    return A32.load_halfbin(fs[0], ART, label)

def evidence_in(capdir):
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "/*evidence.json"))) + sorted(glob.glob(str(pathlib.Path(capdir) / "*evidence.json")))
    assert fs, f"no evidence json in {capdir}"
    return json.load(open(fs[0])), fs[0]

def guides_in(capdir):
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "guides-*.json")))
    assert fs, f"no guides json in {capdir}"
    return json.load(open(fs[0]))

SLUGS = {
    "nurse": {"view": "profile_p", "canonBin": STORE / "r27/canonical-clinic-nurse-a27.bin",
              "frozenCam": STORE / "r27/clinic-camera-nurse-a27.json",
              "clinicGuidesJson": STORE / "r27/clinic-nurse-advanced/guides-clinic.json"},
    "robert": {"view": "rear34", "canonBin": STORE / "r27/canonical-clinic-robert-a27.bin",
               "frozenCam": STORE / "r21/clinic-camera-robert-adj3.json",
               "clinicGuidesJson": STORE / "r27/clinic-robert-advanced/guides-clinic.json"},
}
REGIONS = {"nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
           "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}}

arrays = {}
for slug, s in SLUGS.items():
    view = s["view"]; a = {}
    caps = {
        "hComb": E / f"cap-advanced-a31combined-env1024-{slug}-a27-a37phase8-{view}",
        "rComb": E / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a37phase8-{view}",
        "hGeo": E / f"cap-advanced-a31geometric-env1024-{slug}-a27-a37phase8-{view}",
        "rGeo": E / f"cap-appadvanced-cluster-a31geometric-env1024-{slug}-a28-clinicreplay-a37phase8-{view}",
        "hSec": E / f"cap-advanced-a31secondary-env1024-{slug}-a27-a37phase8-{view}",
        "rSec": E / f"cap-appadvanced-cluster-a31secondary-env1024-{slug}-a28-clinicreplay-a37phase8-{view}",
        "hMask": E / f"cap-advanced-mask-{slug}-a27-a37phase8-{view}",
        "rMask": E / f"cap-appmask-env1024-{slug}-a28-clinicreplay-a37phase8-{view}",
    }
    s["caps"] = caps
    for key, cap in caps.items():
        arr, _ = halfbin_in(cap, f"{slug}-{key}")
        a[key] = np.clip(A32.to_native1280(arr)[:, :, 0], 0, 1) if "Mask" in key else A32.to_native1280(arr)
    spec_rc = importlib.util.spec_from_file_location("reference_cache", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
    rc = importlib.util.module_from_spec(spec_rc); spec_rc.loader.exec_module(rc)
    record = rc.build_record(str(STORE), slug, view)
    entry = rc.lookup(str(STORE / "reference-cache"), record)
    ART[f"{slug}-cyclesStudio-cacheKey"] = {"key": entry["key"], "seeds": [x["path"] for x in entry["seeds"]]}
    seeds = [A32.load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
    a["cycles"] = A32.gauss15_downsample(sum(seeds) / len(seeds), 4)
    a["cyclesCov"] = np.clip(np.load(need(entry["coveragePath"], f"{slug}-cyclesCov")).astype(np.float64), 0, 1)
    arrays[slug] = a
    print(slug, "loaded")

# registration identity + coverage (landmarks via candidate clinic landmarks-app)
result["registration"] = {}
reg_all = True
for slug, s in SLUGS.items():
    a = arrays[slug]; caps = s["caps"]
    evH, _ = evidence_in(caps["hComb"]); evHM, _ = evidence_in(caps["hMask"])
    evR, _ = evidence_in(caps["rComb"]); evRM, _ = evidence_in(caps["rMask"])
    gH = guides_in(caps["hComb"]); gHM = guides_in(caps["hMask"]); gR = guides_in(caps["rComb"]); gRM = guides_in(caps["rMask"])
    clinic = json.load(open(s["clinicGuidesJson"]))
    ahH = evH.get("parity", {}).get("advancedHair") or {}
    sdR = (evR.get("appAdvancedHairDraw") or {}).get("strandDiagnostics") or {}
    ident = {
        "harnessChildCount": ahH.get("childCount"), "runtimeDrawnChildCount": sdR.get("drawnChildCount"),
        "runtimeDensityDeposited": sdR.get("densityChildrenDeposited"), "runtimeChildCount": sdR.get("childCount"),
        "runtimeGuideSha1": sdR.get("guideSha1"), "runtimeDensityGuideSha1": sdR.get("densityGuideSha1"),
        "clinicGuidesSha1": clinic.get("sha1"),
        "transportGridHarness": (ahH.get("transport") or {}).get("grid"),
        "transportGridRuntime": sdR.get("indirectGrid"),
        "transportModeHarness": (ahH.get("transport") or {}).get("reconstructionMode"),
        "transportModeRuntime": sdR.get("transportReconstructionMode"),
        "transportPhasesHarness": len((ahH.get("transport") or {}).get("phases") or []),
        "transportPhasesRuntime": len(sdR.get("transportPhases") or []),
        "transportCacheKeyHarness": (ahH.get("transport") or {}).get("reconstructionMode"),
        "transportCacheKeyRuntime": sdR.get("transportCacheKey"),
        "transportEnergyHarness": (ahH.get("transport") or {}).get("energy"),
        "transportEnergyRuntime": sdR.get("transportEnergy"),
    }
    counts_ok = all(v == 40000 for v in [ident["harnessChildCount"], ident["runtimeDrawnChildCount"],
                                         ident["runtimeDensityDeposited"], ident["runtimeChildCount"]])
    counts_ok = bool(counts_ok and ident["transportModeHarness"] == "phase8" and ident["transportModeRuntime"] == "phase8"
                     and ident["transportPhasesHarness"] == 8 and ident["transportPhasesRuntime"] == 8)
    ident["countsOk"] = bool(counts_ok)
    covm = A32.coverage_metrics(a["rMask"], a["hMask"], "runtime", "harness")
    phase = A32.phase_correlation(a["hMask"], a["rMask"])
    lm_path = E / f"clinic-{slug}-a37phase8" / f"landmarks-app-{s['view']}.json"
    lm = None
    if lm_path.exists():
        can = A32.parse_canonical(s["canonBin"])
        cam_rec = json.load(open(s["frozenCam"]))[s["view"]]
        lm_app = json.load(open(lm_path))
        app_px, can_px, ids = [], [], []
        for ch in lm_app["children"]:
            for key, t in (("root", 0.0), ("mid", 0.5), ("tip", 1.0)):
                app_px.append(ch[key]["px1280"])
                pt, _ = A32.project_points(A32.canon_point(can["xyz"], ch["child"], t)[None, :], cam_rec)
                can_px.append(pt[0]); ids.append(f"{ch['child']}:{key}")
        lm = A32.landmark_rms(np.array(app_px), np.array(can_px), ids)
    else:
        lm = {"missing": str(lm_path)}
    ok = bool(counts_ok and covm["iou05"] >= 0.98 and covm["mae"] <= 0.025
              and (lm.get("rmsPx") is not None and lm["rmsPx"] <= 1.0))
    reg_all = reg_all and ok
    result["registration"][slug] = {"identity": ident, "coverageHarnessVsRuntime": covm,
                                    "phaseHarnessVsRuntime": phase, "landmarksIndependent": lm, "pass": ok}
    print(slug, "REG", ok, "IoU", covm["iou05"], "MAE", covm["mae"], "RMS", (lm or {}).get("rmsPx"))
result["registrationPass"] = bool(reg_all)

# common AgX display
jobs = []
def register(tag, arr):
    p = WORK / f"{tag}.npy"; np.save(p, np.asarray(arr, dtype=np.float32)[:, :, :3])
    jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})
for slug in SLUGS:
    a = arrays[slug]
    for key, tag in (("hComb", "harness"), ("rComb", "runtime"), ("cycles", "cycles")):
        register(f"{slug}-{tag}", a[key])
(WORK / "common-jobs.json").write_text(json.dumps(jobs, indent=1))
B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
if B.exists():
    subprocess.run([str(B), "-b", "--factory-startup", "--python",
                    str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/common_display.py"),
                    "--", "--jobs", str(WORK / "common-jobs.json")], check=True, capture_output=True, text=True, timeout=1800)
else:
    print("WARNING Blender missing — display errors recorded as None")

def display_png(tag):
    p = WORK / f"{tag}.png"
    if not p.exists(): return None
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    arr = img.astype(np.float64)
    if img.dtype == np.uint16: arr = arr / 257.0
    return arr[:, :, [2, 1, 0]] if arr.ndim == 3 and arr.shape[2] >= 3 else arr

def display_median_diff(ta, tb, mask):
    x = display_png(ta); y = display_png(tb)
    if x is None or y is None or mask is None or not np.any(mask): return None
    d = np.abs(x - y).mean(axis=2) if x.ndim == 3 else np.abs(x - y)
    return float(np.median(d[mask]))

def region_phot(ref, other, cov_ref, cov_other, box):
    x0, x1, y0, y1 = box
    sub = lambda m: m[y0:y1, x0:x1]
    d = (sub(cov_ref) >= 0.98) & (sub(cov_other) >= 0.98)
    if d.sum() == 0: return {"n": 0}
    rY = A32.lum(sub(ref))[d]; oY = A32.lum(sub(other))[d]
    rgb = {}
    for c, ch in enumerate("RGB"):
        rm = float(sub(ref)[d][:, c].mean()); om = float(sub(other)[d][:, c].mean())
        rgb[ch] = {"refMean": rm, "otherMean": om, "relErr": float((om - rm) / max(rm, 1e-12))}
    return {"n": int(d.sum()), "ratioY": float(oY.mean() / max(rY.mean(), 1e-12)), "rgb": rgb}

def disp_or_inf(v):
    return 99.0 if v is None else float(v)

result["G2"] = {}; result["G3"] = {}
g2_all = True; g3_all = True
for slug in SLUGS:
    a = arrays[slug]
    dense = (a["hMask"] >= 0.98) & (a["rMask"] >= 0.98)
    g2 = A32.dense_photometry(a["hComb"][:, :, :3], a["rComb"][:, :, :3], a["hMask"], a["rMask"])
    g2["displayMedianAbsDiffDense"] = display_median_diff(f"{slug}-harness", f"{slug}-runtime", dense)
    # per-mode relative Y (direct/secondary isolation, linear)
    modes = {}
    for mode, hk, rk in (("directOnly", "hGeo", "rGeo"), ("secondaryOnly", "hSec", "rSec")):
        modes[mode] = A32.dense_photometry(a[hk][:, :, :3], a[rk][:, :, :3], a["hMask"], a["rMask"])
    g2pass = bool(abs(g2.get("relDiffY", 9)) <= 0.05 and disp_or_inf(g2["displayMedianAbsDiffDense"]) <= 5
                  and all(abs(g2["rgb"][c]["relErr"]) <= 0.05 for c in "RGB"))
    g2_all = g2_all and g2pass
    result["G2"][slug] = {"combined": g2, "modes": modes, "pass": g2pass}
    for who, covkey, arrkey, tag in (("harness", "hMask", "hComb", "harness"), ("runtime", "rMask", "rComb", "runtime")):
        cov = a[covkey]
        dense3 = (a["cyclesCov"] >= 0.98) & (cov >= 0.98)
        ph = A32.dense_photometry(a["cycles"][:, :, :3], a[arrkey][:, :, :3], a["cyclesCov"], cov)
        covm = A32.coverage_metrics(cov, a["cyclesCov"], who, "cycles")
        regs = {rn: region_phot(a["cycles"][:, :, :3], a[arrkey][:, :, :3], a["cyclesCov"], cov, box) for rn, box in REGIONS[slug].items()}
        reg_gate = {}
        for rn in REGIONS[slug]:
            sub3 = np.zeros_like(dense3); x0, x1, y0, y1 = REGIONS[slug][rn]; sub3[y0:y1, x0:x1] = dense3[y0:y1, x0:x1]
            disp_c = display_median_diff(f"{slug}-cycles", f"{slug}-{tag}", sub3)
            rr = regs.get(rn, {})
            reg_gate[rn] = {"passY": bool("ratioY" in rr and 0.80 <= rr["ratioY"] <= 1.25),
                            "passRGB": bool("rgb" in rr and all(abs(rr["rgb"][c]["relErr"]) <= 0.25 for c in "RGB")),
                            "passDisplay": bool(disp_c is not None and disp_or_inf(disp_c) <= 15),
                            "ratioY": rr.get("ratioY"), "displayMedianVsCycles": disp_c}
            reg_gate[rn]["pass"] = bool(reg_gate[rn]["passY"] and reg_gate[rn]["passRGB"] and reg_gate[rn]["passDisplay"])
        disp_arr = display_png(f"{slug}-{tag}")
        black_frac = None
        if disp_arr is not None and dense3.any():
            dispY = disp_arr @ np.array([0.2126, 0.7152, 0.0722])
            black_frac = float((dispY[dense3] < 2).mean())
        cyc_dense = a["cyclesCov"] >= 0.98
        leakage_hist = float(((cov < 0.50) & cyc_dense).sum() / max(int(cyc_dense.sum()), 1))
        disagreement98 = float(((cov < 0.98) & cyc_dense).sum() / max(int(cyc_dense.sum()), 1))
        disp_dense = display_median_diff(f"{slug}-cycles", f"{slug}-{tag}", dense3)
        ratio = ph["otherMeanY"] / max(ph["refMeanY"], 1e-12)
        agg = bool(0.80 <= ratio <= 1.25 and all(abs(ph["rgb"][c]["relErr"]) <= 0.25 for c in "RGB")
                   and disp_or_inf(disp_dense) <= 15 and covm["iou05"] >= 0.95 and covm["mae"] <= 0.05)
        ok = bool(agg and all(g["pass"] for g in reg_gate.values()) and black_frac is not None and black_frac <= 0.01 and leakage_hist <= 0.01)
        g3_all = g3_all and ok
        result["G3"][f"{slug}-{who}VsCyclesStudio"] = {"coverageVsCycles": covm, "denseVsCycles": ph,
            "displayMedianAbsDiffDense": disp_dense, "regions": regs, "regionalGates": reg_gate,
            "denseBlackFracBelow2": black_frac, "denseReferenceLeakage": leakage_hist,
            "denseDomainDisagreement98": disagreement98, "aggregatePass": agg, "pass": ok}
        print(slug, who, "G3 ratio", round(ratio, 4), "pass", ok, {rn: g["pass"] for rn, g in reg_gate.items()})
result["g2Pass"] = bool(g2_all); result["g3Pass"] = bool(g3_all)

# Fibre-direction gradient coherence (studio, vs Cycles): per-region mean
# |grad along fibre| and |grad across fibre| using a structure-tensor fibre
# direction estimated from the Cycles luminance (shared reference frame for
# every candidate, so ratios are comparable). Mottling/quilting raises the
# isotropic gradient energy without along-fibre coherence.
def fibre_gradients(ref_y, cand_y, mask):
    gx = cv2.Sobel(ref_y.astype(np.float32), cv2.CV_32F, 1, 0, ksize=3) / 8.0
    gy = cv2.Sobel(ref_y.astype(np.float32), cv2.CV_32F, 0, 1, ksize=3) / 8.0
    # structure tensor smoothed
    blur = lambda m: cv2.GaussianBlur(m, (0, 0), 2.0)
    jxx, jyy, jxy = blur(gx * gx), blur(gy * gy), blur(gx * gy)
    theta = 0.5 * np.arctan2(2 * jxy, jxx - jyy)  # dominant gradient direction
    # fibre direction is perpendicular to dominant gradient (strands are
    # elongated along the low-gradient direction)
    fx, fy = -np.sin(theta), np.cos(theta)
    cgx = cv2.Sobel(cand_y.astype(np.float32), cv2.CV_32F, 1, 0, ksize=3) / 8.0
    cgy = cv2.Sobel(cand_y.astype(np.float32), cv2.CV_32F, 0, 1, ksize=3) / 8.0
    along = np.abs(cgx * fx + cgy * fy); across = np.abs(cgx * (-fy) + cgy * fx)
    rgx, rgy = gx, gy
    ralong = np.abs(rgx * fx + rgy * fy); racross = np.abs(rgx * (-fy) + rgy * fx)
    if not mask.any(): return {"n": 0}
    return {"n": int(mask.sum()),
            "candAlongMean": float(along[mask].mean()), "candAcrossMean": float(across[mask].mean()),
            "refAlongMean": float(ralong[mask].mean()), "refAcrossMean": float(racross[mask].mean()),
            "alongRatioVsRef": float(along[mask].mean() / max(float(ralong[mask].mean()), 1e-12)),
            "acrossRatioVsRef": float(across[mask].mean() / max(float(racross[mask].mean()), 1e-12))}
result["fibreGradientsVsCycles"] = {}
for slug in SLUGS:
    a = arrays[slug]
    ref_y = A32.lum(a["cycles"][:, :, :3])
    result["fibreGradientsVsCycles"][slug] = {}
    for who, covkey, arrkey in (("harness", "hMask", "hComb"), ("runtime", "rMask", "rComb")):
        dense3 = (a["cyclesCov"] >= 0.98) & (a[covkey] >= 0.98)
        out_r = {}
        for rn, box in REGIONS[slug].items():
            x0, x1, y0, y1 = box
            m = np.zeros_like(dense3); m[y0:y1, x0:x1] = dense3[y0:y1, x0:x1]
            out_r[rn] = fibre_gradients(ref_y, A32.lum(a[arrkey][:, :, :3]), m)
        result["fibreGradientsVsCycles"][slug][who] = out_r
    print(slug, "fibreGradients", json.dumps(result["fibreGradientsVsCycles"][slug])[:300])


# encounter medians on candidate clinic PNGs (hair region from candidate depthmask)
enc = {}
for slug in SLUGS:
    a = arrays[slug]
    ddir = E / f"clinic-{slug}-a37phase8-depthmask"
    hf = ddir / f"matched-{s['view'] if False else SLUGS[slug]['view']}-5120.halfbin"
    mask = None
    if hf.exists():
        dh, _ = A32.load_halfbin(hf, ART, f"{slug}-depthCand", flipud=True)
        mask = np.clip(A32.to_native1280(dh)[:, :, 0], 0, 1) >= 0.98
    enc[slug] = {}
    for label, rel in (("original", f"clinic-{slug}-a37phase8/d0.75-{SLUGS[slug]['view']}-strand.png"),
                       ("dark", f"clinic-{slug}-a37phase8-dark/d0.75-{SLUGS[slug]['view']}-strand.png")):
        p = E / rel
        if not p.exists() or mask is None or not mask.any():
            enc[slug][label] = {"missing": str(p)}; continue
        L, _ = A32.load_png_lum(p)
        v = L[mask]
        enc[slug][label] = {"medianY": float(np.median(v)), "fracBelow2": float((v < 2).mean()),
                            "fracAbove205": float((v > 205).mean()), "nDense": int(mask.sum())}
result["encounter"] = enc
enc_ok = bool(
    enc.get("nurse", {}).get("original", {}).get("fracBelow2", 9) < 0.02
    and enc.get("robert", {}).get("original", {}).get("fracBelow2", 9) < 0.02
    and enc.get("nurse", {}).get("dark", {}).get("fracBelow2", 9) < 0.05
    and enc.get("robert", {}).get("dark", {}).get("fracBelow2", 9) < 0.05)
result["encounterPass"] = enc_ok
print("encounter", json.dumps(enc)[:400], "pass", enc_ok)

out = E / "measure-a37-studio.json"
with open(out, "w") as fh: json.dump(result, fh, indent=1)
print("WROTE", out, "G2", result["g2Pass"], "G3", result["g3Pass"], "REG", result["registrationPass"])
