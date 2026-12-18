#!/usr/bin/env python3
"""A35 measurement: Stage A re-registration (final), G2 per transport mode
(direct-only C1 / secondary-only / combined C2) with additive reconstruction,
G3 aggregate+regional vs Cycles, C0(A33)/final variant photometry, nurse
crown spectra (orig+dark), clinic black/white fractions on corrected depth,
Robert groove before/after, corrected depth-mask comparison, resolved raw
GPU OD probes (retained diagnostic), transport energy + boundary accounting.

Usage: a35-measure.py EVIDENCE_DIR(r35) R32_DIR R34_DIR REPO_ROOT R27_DIR STORE_ROOT
Fail-closed: missing/empty/nonfinite/mismatched identity artifacts assert.
Identity gate: requires strandDiagnostics.drawnChildCount,
densityChildrenDeposited, childCount, exported LOD0 instanceCount (all
40000), matching beauty/mask guide identities, and matching A35 transport
frame signatures between harness readback and runtime diagnostics.
"""
import glob, hashlib, importlib.util, json, math, pathlib, subprocess, sys
import cv2
import numpy as np

ROOT = pathlib.Path(sys.argv[4])
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)

LUMW = A32.LUMW
E = pathlib.Path(sys.argv[1]); R32 = pathlib.Path(sys.argv[2]); R34 = pathlib.Path(sys.argv[3]); R27 = pathlib.Path(sys.argv[5]); STORE = pathlib.Path(sys.argv[6])
WORK = E / "work" / "a35measure"; WORK.mkdir(parents=True, exist_ok=True)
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

def lum_png(path):
    return A32.load_png_lum(path)

SLUGS = {
    "nurse": {"view": "profile_p",
              "hComb": E / "cap-advanced-a31combined-env1024-nurse-a27-a35final-profile_p",
              "hMask": E / "cap-advanced-mask-nurse-a27-a35final-profile_p",
              "rComb": E / "cap-appadvanced-cluster-a31combined-env1024-nurse-a28-clinicreplay-a35final-profile_p",
              "rMask": E / "cap-appmask-env1024-nurse-a28-clinicreplay-a35final-profile_p",
              "canonBin": R27 / "canonical-clinic-nurse-a27.bin",
              "frozenCam": R27 / "clinic-camera-nurse-a27.json",
              "landmarksApp": E / "clinic-nurse-a35final/landmarks-app-profile_p.json",
              "clinicGuidesJson": R27 / "clinic-nurse-advanced/guides-clinic.json"},
    "robert": {"view": "rear34",
               "hComb": E / "cap-advanced-a31combined-env1024-robert-a27-a35final-rear34",
               "hMask": E / "cap-advanced-mask-robert-a27-a35final-rear34",
               "rComb": E / "cap-appadvanced-cluster-a31combined-env1024-robert-a28-clinicreplay-a35final-rear34",
               "rMask": E / "cap-appmask-env1024-robert-a28-clinicreplay-a35final-rear34",
               "canonBin": R27 / "canonical-clinic-robert-a27.bin",
               "frozenCam": STORE / "r21/clinic-camera-robert-adj3.json",
               "landmarksApp": E / "clinic-robert-a35final/landmarks-app-rear34.json",
               "clinicGuidesJson": R27 / "clinic-robert-advanced/guides-clinic.json"},
}
REGIONS = {
    "nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
    "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)},
}

arrays = {}
for slug, s in SLUGS.items():
    a = {}
    for key, cap in (("hComb", s["hComb"]), ("rComb", s["rComb"])):
        arr, _ = halfbin_in(cap, f"{slug}-{key}")
        a[key] = A32.to_native1280(arr)
    # A34 per-mode captures (C1 direct-only / secondary-only) for G2 isolation.
    view = s["view"]
    for key, cap in (
        ("hGeo", E / f"cap-advanced-a31geometric-env1024-{slug}-a27-a35final-{view}"),
        ("rGeo", E / f"cap-appadvanced-cluster-a31geometric-env1024-{slug}-a28-clinicreplay-a35final-{view}"),
        ("hSec", E / f"cap-advanced-a31secondary-env1024-{slug}-a27-a35final-{view}"),
        ("rSec", E / f"cap-appadvanced-cluster-a31secondary-env1024-{slug}-a28-clinicreplay-a35final-{view}"),
    ):
        arr, _ = halfbin_in(cap, f"{slug}-{key}")
        a[key] = A32.to_native1280(arr)
    for key, cap in (("hMask", s["hMask"]), ("rMask", s["rMask"])):
        arr, _ = halfbin_in(cap, f"{slug}-{key}")
        a[key] = np.clip(A32.to_native1280(arr)[:, :, 0], 0, 1)
    # Cycles studio (A27 verified cache, same lookup as A32)
    spec_rc = importlib.util.spec_from_file_location("reference_cache", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
    rc = importlib.util.module_from_spec(spec_rc); spec_rc.loader.exec_module(rc)
    record = rc.build_record(str(STORE), slug, s["view"])
    entry = rc.lookup(str(STORE / "reference-cache"), record)
    ART[f"{slug}-cyclesStudio-cacheKey"] = {"key": entry["key"], "seeds": [x["path"] for x in entry["seeds"]]}
    seeds = [A32.load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
    a["cycles"] = A32.gauss15_downsample(sum(seeds) / len(seeds), 4)
    a["cyclesCov"] = np.clip(np.load(need(entry["coveragePath"], f"{slug}-cyclesCov")).astype(np.float64), 0, 1)
    # corrected native depth mask (5120 matched RT, bottom-origin)
    ddir = E / f"clinic-{slug}-a35final-depthmask"
    dh, dmeta = A32.load_halfbin(ddir / f"matched-{s['view']}-5120.halfbin", ART, f"{slug}-depthCorrected", flipud=True)
    need(ddir / f"matched-{s['view']}-5120.halfbin.json", f"{slug}-depthCorrectedMeta")
    assert dmeta.get("depthMask") is True and dmeta.get("depthSetup", {}).get("depthMaskMethod"), f"{slug} depth meta missing a33 method"
    a["depthFinal"] = np.clip(A32.to_native1280(dh)[:, :, 0], 0, 1)
    a["depthMeta"] = dmeta
    # A32 old depth mask (control)
    odir = R32 / f"clinic-{slug}-a32-depthmask"
    oh, _ = A32.load_halfbin(odir / f"matched-{s['view']}-5120.halfbin", ART, f"{slug}-depthA32old", flipud=True)
    a["depthA32"] = np.clip(A32.to_native1280(oh)[:, :, 0], 0, 1)
    arrays[slug] = a
    print(slug, "loaded", {k: v.shape for k, v in a.items() if hasattr(v, "shape")})

# ---------- identity (corrected) + registration ----------
result["registration"] = {}
reg_all_ok = True
for slug, s in SLUGS.items():
    a = arrays[slug]
    evH, _ = evidence_in(s["hComb"]); evHM, _ = evidence_in(s["hMask"])
    evR, _ = evidence_in(s["rComb"]); evRM, _ = evidence_in(s["rMask"])
    gH = guides_in(s["hComb"]); gHM = guides_in(s["hMask"]); gR = guides_in(s["rComb"]); gRM = guides_in(s["rMask"])
    clinic = json.load(open(s["clinicGuidesJson"]))
    ahH = evH.get("parity", {}).get("advancedHair") or {}
    ahHM = evHM.get("parity", {}).get("advancedHair") or {}
    sdR = (evR.get("appAdvancedHairDraw") or {}).get("strandDiagnostics") or {}
    sdRM = (evRM.get("appAdvancedHairDraw") or {}).get("strandDiagnostics") or {}
    ident = {
        "harnessChildCount": ahH.get("childCount"), "harnessMaskChildCount": ahHM.get("childCount"),
        "harnessGuidesSha1": gH.get("sha1"), "harnessMaskGuidesSha1": gHM.get("sha1"),
        "harnessGuidesMatch": gH.get("sha1") == gHM.get("sha1") and gH.get("sha1") is not None,
        "harnessLod0Instances": (gH.get("lods") or [{}])[0].get("instanceCount"),
        "runtimeDrawnChildCount": sdR.get("drawnChildCount"), "runtimeMaskDrawnChildCount": sdRM.get("drawnChildCount"),
        "runtimeDensityDeposited": sdR.get("densityChildrenDeposited"),
        "runtimeChildCount": sdR.get("childCount"),
        "runtimeLod0Instances": (gR.get("lods") or [{}])[0].get("instanceCount"),
        "runtimeGuideSha1": sdR.get("guideSha1"), "runtimeMaskGuideSha1": sdRM.get("guideSha1"),
        "runtimeDensityGuideSha1": sdR.get("densityGuideSha1"),
        "clinicGuidesSha1": clinic.get("sha1"),
        "runtimeGuidesMatch": sdR.get("guideSha1") == sdRM.get("guideSha1") == clinic.get("sha1") == sdR.get("densityGuideSha1"),
        "runtimeDrawGuideRecordShaMatch": sdR.get("guideSha1") == (gR.get("sha1")),
        "harnessFrameSignature": (ahH.get("transportFrame") or {}).get("signature"),
        "runtimeFrameSignature": (sdR.get("transportFrame") or {}).get("signature"),
        "frameSignaturesMatch": (ahH.get("transportFrame") or {}).get("signature") is not None
            and (ahH.get("transportFrame") or {}).get("signature") == (sdR.get("transportFrame") or {}).get("signature"),
        "harnessDensityGrid": (ahH.get("sharedOd") or {}).get("grid"),
        "runtimeDensityGrid": sdR.get("densityGrid"),
    }
    counts_ok = all(v == 40000 for v in [ident["harnessChildCount"], ident["harnessMaskChildCount"],
                                         ident["harnessLod0Instances"], ident["runtimeDrawnChildCount"],
                                         ident["runtimeMaskDrawnChildCount"], ident["runtimeDensityDeposited"],
                                         ident["runtimeChildCount"], ident["runtimeLod0Instances"]])
    ident["countsOk"] = bool(counts_ok)
    ident["pass"] = bool(counts_ok and ident["harnessGuidesMatch"] and ident["runtimeGuidesMatch"]
                         and ident["runtimeDrawGuideRecordShaMatch"] and ident["frameSignaturesMatch"]
                         and sdR.get("guideSha1") and sdR.get("guideSha1") == sdR.get("densityGuideSha1"))
    assert ident["pass"], f"{slug} identity FAIL (fail-closed): {ident}"
    # landmarks independent
    lm_path = need(s["landmarksApp"], f"{slug}-landmarksApp")
    out = subprocess.run([sys.executable, str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a27-check-landmarks.py"),
                          str(s["canonBin"]), str(s["frozenCam"]), str(lm_path), s["view"]],
                         capture_output=True, text=True)
    try:
        lm_check = json.loads(out.stdout)
    except Exception:
        lm_check = {"error": (out.stdout + out.stderr)[-800:], "returncode": out.returncode}
    can = A32.parse_canonical(s["canonBin"])
    cam_rec = json.load(open(s["frozenCam"]))[s["view"]]
    lm_app = json.load(open(lm_path))
    app_px, can_px, ids = [], [], []
    for ch in lm_app["children"]:
        for key, t in (("root", 0.0), ("mid", 0.5), ("tip", 1.0)):
            app_px.append(ch[key]["px1280"])
            pt, _ = A32.project_points(A32.canon_point(can["xyz"], ch["child"], t)[None, :], cam_rec)
            can_px.append(pt[0]); ids.append(f"{ch['child']}:{key}")
    lm_ind = A32.landmark_rms(np.array(app_px), np.array(can_px), ids)
    phase = A32.phase_correlation(a["hMask"], a["rMask"])
    covm = A32.coverage_metrics(a["rMask"], a["hMask"], "runtime", "harness")
    reg = {"identity": ident, "landmarksChecker": lm_check, "landmarksIndependent": lm_ind,
           "phaseHarnessVsRuntime": phase, "coverageHarnessVsRuntime": covm,
           "phaseDisplacementPx": float(math.hypot(phase["dx"], phase["dy"])),
           "transportEnergyRuntime": sdR.get("transportEnergy"), "transportModeRuntime": sdR.get("transportMode"),
           "transportEnergyHarness": (ahH.get("transport") or {}).get("energy"),
           "transportFrameHarness": ahH.get("transportFrame"), "transportFrameRuntime": sdR.get("transportFrame"),
           "boundaryAxesHarness": (ahH.get("transport") or {}).get("boundaryRadianceAxes"),
           "boundaryAxesRuntime": sdR.get("transportBoundaryAxes"),
           "sharedOdHarness": ahH.get("sharedOd")}
    ok, reasons = A32.gate_evaluate(reg)
    reg["gatePass"] = ok; reg["gateReasons"] = reasons
    reg_all_ok = reg_all_ok and ok
    result["registration"][slug] = reg
    print(slug, "REG gate", ok, reasons, "RMS", round(lm_ind["rmsPx"], 4), "IoU", round(covm["iou05"], 5), "MAE", covm["mae"])
result["stageARegistrationPass"] = bool(reg_all_ok)

# ---------- display conversion (common AgX) ----------
jobs = []
def register(tag, arr):
    p = WORK / f"{tag}.npy"; np.save(p, np.asarray(arr, dtype=np.float32)[:, :, :3])
    jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})
for slug in SLUGS:
    a = arrays[slug]
    for key, tag in (("hComb", "harness"), ("rComb", "runtime"), ("cycles", "cycles"),
                     ("hGeo", "harnessGeo"), ("rGeo", "runtimeGeo"),
                     ("hSec", "harnessSec"), ("rSec", "runtimeSec")):
        register(f"{slug}-{tag}", a[key])
(WORK / "common-jobs-a34.json").write_text(json.dumps(jobs, indent=1))
B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
subprocess.run([str(B), "-b", "--factory-startup", "--python",
                str(ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/common_display.py"),
                "--", "--jobs", str(WORK / "common-jobs-a34.json")], check=True, capture_output=True, text=True, timeout=1800)

def display_png(tag):
    p = WORK / f"{tag}.png"; assert p.exists(), p
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    arr = img.astype(np.float64)
    if img.dtype == np.uint16:
        arr = arr / 257.0
    return arr[:, :, [2, 1, 0]] if arr.ndim == 3 and arr.shape[2] >= 3 else arr

def display_median_diff(ta, tb, mask):
    x = display_png(ta); y = display_png(tb)
    d = np.abs(x - y).mean(axis=2) if x.ndim == 3 else np.abs(x - y)
    return float(np.median(d[mask])) if mask is not None and np.any(mask) else None

def region_phot(ref, other, cov_ref, cov_other, box):
    x0, x1, y0, y1 = box
    sub = lambda m: m[y0:y1, x0:x1]
    d = (sub(cov_ref) >= 0.98) & (sub(cov_other) >= 0.98)
    if d.sum() == 0:
        return {"n": 0}
    rY = A32.lum(sub(ref))[d]; oY = A32.lum(sub(other))[d]
    rgb = {}
    for c, ch in enumerate("RGB"):
        rm = float(sub(ref)[d][:, c].mean()); om = float(sub(other)[d][:, c].mean())
        rgb[ch] = {"refMean": rm, "otherMean": om, "relErr": float((om - rm) / max(rm, 1e-12))}
    return {"n": int(d.sum()), "refY": float(rY.mean()), "otherY": float(oY.mean()),
            "ratioY": float(oY.mean() / max(rY.mean(), 1e-12)), "relDiffY": float((oY.mean() - rY.mean()) / max(rY.mean(), 1e-12)), "rgb": rgb}

def disp_or_inf(v):
    """A zero display error counts as zero (A34); only None (no dense px) fails."""
    return 99.0 if v is None else float(v)

# ---------- G2 / G3 final ----------
result["G2"] = {}; result["G3"] = {}
result["G2GatePass"] = {}; result["G3GatePass"] = {}
for slug in SLUGS:
    a = arrays[slug]
    dense = (a["hMask"] >= 0.98) & (a["rMask"] >= 0.98)
    g2 = A32.dense_photometry(a["hComb"][:, :, :3], a["rComb"][:, :, :3], a["hMask"], a["rMask"])
    g2["displayMedianAbsDiffDense"] = display_median_diff(f"{slug}-harness", f"{slug}-runtime", dense)
    result["G2"][slug] = {"combined": g2}
    g2pass = bool(abs(g2.get("relDiffY", 9)) <= 0.05 and disp_or_inf(g2["displayMedianAbsDiffDense"]) <= 5
                  and all(abs(g2["rgb"][c]["relErr"]) <= 0.05 for c in "RGB"))
    result["G2GatePass"][slug] = g2pass
    for who, covkey, arrkey, tag in (("harness", "hMask", "hComb", "harness"), ("runtime", "rMask", "rComb", "runtime")):
        cov = a[covkey]
        dense3 = (a["cyclesCov"] >= 0.98) & (cov >= 0.98)
        ph = A32.dense_photometry(a["cycles"][:, :, :3], a[arrkey][:, :, :3], a["cyclesCov"], cov)
        covm = A32.coverage_metrics(cov, a["cyclesCov"], who, "cycles")
        key = f"{slug}-{who}VsCyclesStudio"
        regs = {rn: region_phot(a["cycles"][:, :, :3], a[arrkey][:, :, :3], a["cyclesCov"], cov, box) for rn, box in REGIONS[slug].items()}
        # A34 S4: regional harness-vs-runtime display error + dense black/leakage.
        # A35 S3 corrections: regional display error vs Cycles per consumer;
        # leakage restored to the historical A27-A31 definition (Cycles-dense
        # pixels with consumer coverage <.50); the <.98 statistic is recorded
        # separately as dense-domain disagreement. Regional Y/RGB/display
        # gates are evaluated independently from unrounded values.
        reg_disp = {}
        reg_disp_cyc = {}
        reg_gate = {}
        for rn, (x0, x1, y0, y1) in REGIONS[slug].items():
            sub = np.zeros_like(dense); sub[y0:y1, x0:x1] = dense[y0:y1, x0:x1]
            reg_disp[rn] = display_median_diff(f"{slug}-harness", f"{slug}-runtime", sub)
            sub3 = np.zeros_like(dense3); sub3[y0:y1, x0:x1] = dense3[y0:y1, x0:x1]
            reg_disp_cyc[rn] = display_median_diff(f"{slug}-cycles", f"{slug}-{tag}", sub3)
            rr = regs.get(rn, {})
            reg_gate[rn] = {
                "passY": bool("ratioY" in rr and 0.80 <= rr["ratioY"] <= 1.25),
                "passRGB": bool("rgb" in rr and all(abs(rr["rgb"][c]["relErr"]) <= 0.25 for c in "RGB")),
                "passDisplay": bool(reg_disp_cyc[rn] is not None and disp_or_inf(reg_disp_cyc[rn]) <= 15),
                "ratioY": rr.get("ratioY"), "displayMedianVsCycles": reg_disp_cyc[rn],
            }
            reg_gate[rn]["pass"] = bool(reg_gate[rn]["passY"] and reg_gate[rn]["passRGB"] and reg_gate[rn]["passDisplay"])
        disp_arr = display_png(f"{slug}-{tag}")
        dispY = disp_arr[:, :, 0] * 0.2126 + disp_arr[:, :, 1] * 0.7152 + disp_arr[:, :, 2] * 0.0722
        cyc_dense = a["cyclesCov"] >= 0.98
        leakage_hist = float(((cov < 0.50) & cyc_dense).sum() / max(int(cyc_dense.sum()), 1))
        disagreement98 = float(((cov < 0.98) & cyc_dense).sum() / max(int(cyc_dense.sum()), 1))
        black_frac = float((dispY[dense3] < 2).mean()) if dense3.any() else None
        result["G3"][key] = {"coverageVsCycles": covm, "denseVsCycles": ph,
                             "displayMedianAbsDiffDense": display_median_diff(f"{slug}-cycles", f"{slug}-{tag}", dense3),
                             "regions": regs, "regionalHarnessVsRuntimeDisplayMedian": reg_disp,
                             "regionalVsCyclesDisplayMedian": reg_disp_cyc, "regionalGates": reg_gate,
                             "denseBlackFracBelow2": black_frac,
                             "denseReferenceLeakage": leakage_hist,
                             "denseDomainDisagreement98": disagreement98}
        ratio = ph["otherMeanY"] / max(ph["refMeanY"], 1e-12)
        agg = bool(0.80 <= ratio <= 1.25 and all(abs(ph["rgb"][c]["relErr"]) <= 0.25 for c in "RGB")
                  and disp_or_inf(result["G3"][key]["displayMedianAbsDiffDense"]) <= 15
                  and covm["iou05"] >= 0.95 and covm["mae"] <= 0.05)
        # Complete G3 verdict (A35): aggregate + every region + black + leakage.
        ok = bool(agg and all(g["pass"] for g in reg_gate.values())
                  and black_frac is not None and black_frac <= 0.01 and leakage_hist <= 0.01)
        result["G3"][key]["aggregatePass"] = agg
        result["G3GatePass"][key] = ok
        print(slug, who, "G3 ratio", round(ratio, 4), "disp", result["G3"][key]["displayMedianAbsDiffDense"], "pass", ok,
              "regions", {rn: g["pass"] for rn, g in reg_gate.items()}, "leakHist", leakage_hist, "dis98", round(disagreement98, 4))

# ---------- A34 per-mode G2 + additive reconstruction (linear space) ----------
result["modePhotometry"] = {}
for slug in SLUGS:
    a = arrays[slug]
    dense = (a["hMask"] >= 0.98) & (a["rMask"] >= 0.98)
    entry = {}
    for mode, hk, rk, htag, rtag in (
        ("directOnlyC1", "hGeo", "rGeo", "harnessGeo", "runtimeGeo"),
        ("secondaryOnly", "hSec", "rSec", "harnessSec", "runtimeSec"),
    ):
        ph = A32.dense_photometry(a[hk][:, :, :3], a[rk][:, :, :3], a["hMask"], a["rMask"])
        ph["displayMedianAbsDiffDense"] = display_median_diff(f"{slug}-{htag}", f"{slug}-{rtag}", dense)
        entry[mode] = ph
    # Additive: direct + secondary vs combined, per consumer, mutual dense.
    add = {}
    for who, gk, sk, ck in (("harness", "hGeo", "hSec", "hComb"), ("runtime", "rGeo", "rSec", "rComb")):
        recon = a[gk][:, :, :3] + a[sk][:, :, :3]
        comb = a[ck][:, :, :3]
        rec = {}
        for c, ch in enumerate("RGB"):
            denom = float(comb[:, :, c][dense].mean()) if dense.any() else 0.0
            rec[ch] = {"reconMean": float(recon[:, :, c][dense].mean()) if dense.any() else None,
                       "combinedMean": denom,
                       "meanAbsErrRel": float(np.abs(recon[:, :, c][dense] - comb[:, :, c][dense]).mean() / denom) if dense.any() and denom else None}
        ry_c = A32.lum(comb); ry_r = A32.lum(recon)
        rec["Y"] = {"reconMean": float(ry_r[dense].mean()) if dense.any() else None,
                    "combinedMean": float(ry_c[dense].mean()) if dense.any() else None,
                    "relDiff": float((ry_r[dense].mean() - ry_c[dense].mean()) / ry_c[dense].mean()) if dense.any() and ry_c[dense].mean() else None}
        add[who] = rec
    entry["additiveReconstruction"] = add
    result["modePhotometry"][slug] = entry
    print(slug, "modes geo relY", round(entry["directOnlyC1"].get("relDiffY", 9), 4),
          "sec relY", round(entry["secondaryOnly"].get("relDiffY", 9), 4),
          "addY harness/runtime", round(add["harness"]["Y"]["relDiff"] or 9, 6), round(add["runtime"]["Y"]["relDiff"] or 9, 6))

# ---------- C0 (A33 final) / final photometry on a common dense domain ----------
def load_variant(slug, variant):
    """variant c0(A33 final)|final -> {harness, runtime} linear RGB."""
    if variant == "c0":
        caps = {"harness": R34 / f"cap-advanced-a31combined-env1024-{slug}-a27-a34final-{'profile_p' if slug=='nurse' else 'rear34'}",
                "runtime": R34 / f"cap-appadvanced-cluster-a31combined-env1024-{slug}-a28-clinicreplay-a34final-{'profile_p' if slug=='nurse' else 'rear34'}"}
    else:
        return {"harness": arrays[slug]["hComb"][:, :, :3], "runtime": arrays[slug]["rComb"][:, :, :3]}
    out = {}
    for who, cap in caps.items():
        arr, _ = halfbin_in(cap, f"{slug}-{variant}-{who}")
        out[who] = A32.to_native1280(arr)[:, :, :3]
    return out

result["variantPhotometry"] = {}
for slug in SLUGS:
    a = arrays[slug]
    # common dense domain: A32 masks + final masks (geometry identical across variants)
    hm0, _ = halfbin_in(R32 / f"cap-advanced-mask-{slug}-a27-a32-{'profile_p' if slug=='nurse' else 'rear34'}", f"{slug}-b0-hmask")
    rm0, _ = halfbin_in(R32 / f"cap-appmask-env1024-{slug}-a28-clinicreplay-a32-{'profile_p' if slug=='nurse' else 'rear34'}", f"{slug}-b0-rmask")
    dom = (np.clip(A32.to_native1280(hm0)[:, :, 0], 0, 1) >= 0.98) & (np.clip(A32.to_native1280(rm0)[:, :, 0], 0, 1) >= 0.98) & (a["hMask"] >= 0.98) & (a["rMask"] >= 0.98)
    entry = {"denseDomainPx": int(dom.sum())}
    for variant in ("c0", "final"):
        v = load_variant(slug, variant)
        entry[variant] = {}
        for who in ("harness", "runtime"):
            Y = A32.lum(v[who])
            rec = {"wholeMeanY": float(Y[dom].mean()), "wholeMedianY": float(np.median(Y[dom]))}
            for rn, (x0, x1, y0, y1) in REGIONS[slug].items():
                sub = np.zeros_like(dom); sub[y0:y1, x0:x1] = dom[y0:y1, x0:x1]
                rec[rn] = {"meanY": float(Y[sub].mean()) if sub.any() else None, "n": int(sub.sum())}
            entry[variant][who] = rec
    result["variantPhotometry"][slug] = entry
    print(slug, "variants wholeY harness", {v: round(entry[v]["harness"]["wholeMeanY"], 4) for v in entry if v != "denseDomainPx"},
          "runtime", {v: round(entry[v]["runtime"]["wholeMeanY"], 4) for v in entry if v != "denseDomainPx"})

# ---------- clinic PNG variant photometry (common corrected-depth domain) ----------
CLINIC_PATHS = {
    "nurse": {"c0": R34 / "clinic-nurse-a34final/d0.75-profile_p-strand.png",
              "final": E / "clinic-nurse-a35final/d0.75-profile_p-strand.png",
              "finalDark": E / "clinic-nurse-a35final-dark/d0.75-profile_p-strand.png",
              "c0Dark": R34 / "clinic-nurse-a34final-dark/d0.75-profile_p-strand.png",
              "a32Orig": R32 / "clinic-nurse-a32/d0.75-profile_p-strand.png",
              "a31Dark": STORE / "r31/clinic-nurse-resolved-pigment/d0.75-profile_p-strand.png",
              "finalGeo": E / "clinic-nurse-a35final-transportiso/d0.75-profile_p-strand-transportgeo.png",
              "finalSec": E / "clinic-nurse-a35final-transportiso/d0.75-profile_p-strand-transportsec.png"},
    "robert": {"c0": R34 / "clinic-robert-a34final/d0.75-rear34-strand.png",
               "final": E / "clinic-robert-a35final/d0.75-rear34-strand.png",
               "finalDark": E / "clinic-robert-a35final-dark/d0.75-rear34-strand.png"},
}
result["clinicVariants"] = {}
for slug in SLUGS:
    a = arrays[slug]
    dom = a["depthFinal"] >= 0.98
    entry = {}
    for label, path in CLINIC_PATHS[slug].items():
        L, _ = lum_png(need(path, f"{slug}-clinic-{label}"))
        rec = {"medianY": float(np.median(L[dom])), "meanY": float(L[dom].mean()), "fracAbove205": float((L[dom] > 205).mean()),
               "fracBelow2": float((L[dom] < 2).mean()), "nDense": int(dom.sum())}
        for rn, (x0, x1, y0, y1) in REGIONS[slug].items():
            sub = np.zeros_like(dom); sub[y0:y1, x0:x1] = dom[y0:y1, x0:x1]
            rec[rn] = {"medianY": float(np.median(L[sub])) if sub.any() else None, "meanY": float(L[sub].mean()) if sub.any() else None}
        entry[label] = rec
    result["clinicVariants"][slug] = entry
    print(slug, "clinic medians", {k: round(v["medianY"], 1) for k, v in entry.items()})

# ---------- S3 crown spectra (nurse) ----------
def crown_metrics(path, label):
    L, _ = lum_png(path)
    reg = L[327:423, 540:700]
    rowmean = reg.mean(axis=1)
    d = np.diff(rowmean)
    assert len(d) == 95
    p95 = float(np.percentile(np.abs(d), 95))
    F = np.fft.rfft(d)
    bin8 = float(2 * np.abs(F[8]) / 95)
    # replacement-period scan: row bins with period 6..20px (k: 95/20..95/6 = 4.75..15.8)
    rowspec = {int(k): float(2 * np.abs(F[k]) / 95) for k in range(5, 17)}
    colmean = reg.mean(axis=0)
    dc = np.diff(colmean)  # 159 diffs, period = 159/k in [6,20] => k in [8,26]
    Fc = np.fft.rfft(dc)
    colspec = {int(k): float(2 * np.abs(Fc[k]) / 159) for k in range(8, 27)}
    worst_row = max(rowspec.items(), key=lambda kv: kv[1])
    worst_col = max(colspec.items(), key=lambda kv: kv[1])
    return {"label": label, "p95AbsRowDiff": p95, "bin8Amplitude": bin8, "signedRowDiffs95": [float(x) for x in d],
            "rowMeans96": [float(x) for x in rowmean],
            "rowPeriod6to20Max": {"bin": worst_row[0], "periodPx": 95 / worst_row[0], "amplitude": worst_row[1]},
            "colPeriod6to20Max": {"bin": worst_col[0], "periodPx": 159 / worst_col[0], "amplitude": worst_col[1]},
            "rowSpectrum": rowspec, "colSpectrum": colspec}

crown = {}
for label, path in CLINIC_PATHS["nurse"].items():
    crown[label] = crown_metrics(need(path, f"crown-{label}"), label)
    print("crown", label, "P95", round(crown[label]["p95AbsRowDiff"], 3), "bin8", round(crown[label]["bin8Amplitude"], 3),
          "worstRowPeriod", round(crown[label]["rowPeriod6to20Max"]["periodPx"], 1), round(crown[label]["rowPeriod6to20Max"]["amplitude"], 3))
result["crown"] = crown
orig_red = 1 - crown["final"]["bin8Amplitude"] / crown["a32Orig"]["bin8Amplitude"] if crown["a32Orig"]["bin8Amplitude"] > 0 else None
dark_red = 1 - crown["finalDark"]["bin8Amplitude"] / crown["a31Dark"]["bin8Amplitude"] if crown["a31Dark"]["bin8Amplitude"] > 0 else None
result["crownGate"] = {
    "original": {"p95": crown["final"]["p95AbsRowDiff"], "p95Limit": 1.50, "bin8": crown["final"]["bin8Amplitude"], "bin8Limit": 0.40,
                 "reductionVsA32Orig": orig_red, "pass": bool(crown["final"]["p95AbsRowDiff"] <= 1.50 and crown["final"]["bin8Amplitude"] <= 0.40 and (orig_red or 0) >= 0.70)},
    "dark": {"p95": crown["finalDark"]["p95AbsRowDiff"], "p95Limit": 3.75, "bin8": crown["finalDark"]["bin8Amplitude"], "bin8Limit": 0.700,
             "reductionVsA31Dark": dark_red, "pass": bool(crown["finalDark"]["p95AbsRowDiff"] <= 3.75 and crown["finalDark"]["bin8Amplitude"] <= 0.700 and (dark_red or 0) >= 0.70)},
}

# ---------- S0 corrected depth mask vs A32 old + demo ----------
result["depthMaskCorrection"] = {}
for slug in SLUGS:
    a = arrays[slug]
    covm = A32.coverage_metrics(a["depthFinal"], a["depthA32"], "final", "a32old")
    gained = int(((a["depthFinal"] >= 0.5) & (a["depthA32"] < 0.5)).sum())
    lost = int(((a["depthFinal"] < 0.5) & (a["depthA32"] >= 0.5)).sum())
    ds = a["depthMeta"].get("depthSetup", {})
    result["depthMaskCorrection"][slug] = {"vsA32old": covm, "gainedPx": gained, "lostPx": lost,
                                           "setup": {k: ds.get(k) for k in ("blackSwappedSlots", "hiddenSlotsPreserved", "nonDepthSlotsHidden", "scalpHidden", "browHidden", "depthMaskMethod")}}
result["depthDemo"] = {"note": "A35 did not recapture the synthetic depth demo; the A33 demonstration in r33 (transparent 1.000 / opaque 0.000 / hidden 0.999 / visible 0.013) stands — the faithful-swap code path in live-clinic-a28.mts is unchanged by A35."}

# ---------- A35 S3: native clinic invariance vs A34 (S1 fix is studio-cluster only) ----------
result["clinicInvarianceVsA34"] = {}
for slug in SLUGS:
    view = SLUGS[slug]["view"]
    for label, suffix in (("final", ""), ("finalDark", "-dark")):
        p35 = E / f"clinic-{slug}-a35final{suffix}/d0.75-{view}-strand.png"
        p34 = R34 / f"clinic-{slug}-a34final{suffix}/d0.75-{view}-strand.png"
        L35, _ = lum_png(need(p35, f"{slug}-clinic35-{label}"))
        L34, _ = lum_png(need(p34, f"{slug}-clinic34-{label}"))
        assert L35.shape == L34.shape, f"{slug} {label} clinic shape mismatch {L35.shape} vs {L34.shape}"
        diff = np.abs(L35 - L34)
        result["clinicInvarianceVsA34"][f"{slug}.{label}"] = {
            "identical": bool((diff == 0).all()),
            "medianAbsDiff": float(np.median(diff)), "p95AbsDiff": float(np.percentile(diff, 95)),
            "maxAbsDiff": float(diff.max()), "fracPixelsChanged": float((diff > 0).mean()),
            "crownRegionMedianAbsDiff": float(np.median(diff[327:423, 540:700])) if slug == "nurse" else None,
        }
        print("clinicInvariance", slug, label, result["clinicInvarianceVsA34"][f"{slug}.{label}"])

# ---------- Robert groove before/after (18 bands) ----------
a32meas = json.load(open(R32 / "measure-a32.json"))
before_bands = a32meas.get("robertGrooveFiveRow")
assert before_bands and len(before_bands) == 18
Lb, _ = lum_png(need(E / "clinic-robert-a35final/d0.75-rear34-strand.png", "robert-beauty-final"))
Lh, _ = lum_png(need(E / "clinic-robert-a35final-scalphidden/d0.75-rear34-strand.png", "robert-scalphidden-final"))
after_bands = []
for y0 in range(610, 700, 5):
    y1 = y0 + 5
    ch = arrays["robert"]["rMask"][y0:y1, 650:735]; cd = arrays["robert"]["depthFinal"][y0:y1, 650:735]
    after_bands.append({"rows": [y0, y1 - 1],
                        "beautyMedianY": float(np.median(Lb[y0:y1, 650:735])), "scalpHiddenMedianY": float(np.median(Lh[y0:y1, 650:735])),
                        "scalpRecoveryLevels": float(np.median(Lh[y0:y1, 650:735]) - np.median(Lb[y0:y1, 650:735])),
                        "hairOnlyCoverageMean": float(ch.mean()), "correctedDepthCoverageMean": float(cd.mean()),
                        "hairOnlyFracBelow05": float((ch < 0.5).mean()), "correctedDepthFracBelow05": float((cd < 0.5).mean())})
result["robertGroove"] = {"beforeA32": before_bands, "afterFinal": after_bands}

# ---------- raw GPU OD probes ----------
result["rawOdProbes"] = {}
for slug in SLUGS:
    view = SLUGS[slug]["view"]
    hcap = E / f"cap-advanced-odrawprobe-env1024-{slug}-a27-a35final-{view}"
    rcap = E / f"cap-appadvanced-cluster-odrawprobe-env1024-{slug}-a28-clinicreplay-a35final-{view}"
    ha, _ = halfbin_in(hcap, f"{slug}-odraw-harness"); ra, _ = halfbin_in(rcap, f"{slug}-odraw-runtime")
    ha = A32.to_native1280(ha); ra = A32.to_native1280(ra)
    dom = (arrays[slug]["hMask"] >= 0.98) & (arrays[slug]["rMask"] >= 0.98)
    per = {}
    for ci in range(4):
        hv = ha[:, :, ci][dom]; rv = ra[:, :, ci][dom]
        err = np.abs(rv - hv); signed = rv - hv
        per[f"cluster{ci}"] = {"n": int(dom.sum()),
                               "medianAbsErrGpuC2C": float(np.median(err)), "p95AbsErrGpuC2C": float(np.percentile(err, 95)),
                               "maxAbsErrGpuC2C": float(err.max()), "medianSigned": float(np.median(signed)),
                               "harnessP50": float(np.median(hv)), "harnessP95": float(np.percentile(hv, 95)),
                               "runtimeP50": float(np.median(rv)), "runtimeP95": float(np.percentile(rv, 95)),
                               "finite": bool(np.isfinite(hv).all() and np.isfinite(rv).all()),
                               "maxHarness": float(hv.max()), "maxRuntime": float(rv.max())}
    # cluster3 lives in alpha in the RGBA probe (overwritten to 1 by the SSAA
    # resolve in both consumers); dir3 is measured from the dedicated
    # odraw3probe captures (R channel) instead.
    h3, _ = halfbin_in(E / f"cap-advanced-odraw3probe-env1024-{slug}-a27-a35final-{view}", f"{slug}-odraw3-harness")
    r3, _ = halfbin_in(E / f"cap-appadvanced-cluster-odraw3probe-env1024-{slug}-a28-clinicreplay-a35final-{view}", f"{slug}-odraw3-runtime")
    hv3 = A32.to_native1280(h3)[:, :, 0][dom]; rv3 = A32.to_native1280(r3)[:, :, 0][dom]
    err3 = np.abs(rv3 - hv3)
    per["cluster3"] = {"n": int(dom.sum()), "source": "odraw3probe R channel (alpha overwritten by SSAA resolve)",
                       "medianAbsErrGpuC2C": float(np.median(err3)), "p95AbsErrGpuC2C": float(np.percentile(err3, 95)),
                       "maxAbsErrGpuC2C": float(err3.max()), "medianSigned": float(np.median(rv3 - hv3)),
                       "harnessP50": float(np.median(hv3)), "harnessP95": float(np.percentile(hv3, 95)),
                       "runtimeP50": float(np.median(rv3)), "runtimeP95": float(np.percentile(rv3, 95)),
                       "finite": bool(np.isfinite(hv3).all() and np.isfinite(rv3).all()),
                       "maxHarness": float(hv3.max()), "maxRuntime": float(rv3.max())}
    result["rawOdProbes"][slug] = {"perDir": per, "note": "GPU raw OD harness vs runtime per-pixel on mutual dense (clusters0-2 from RGBA odrawprobe, cluster3 from odraw3probe R); per-consumer integration vs fine reference is in od-diagnostic.json (CPU shared evaluator + runtime mirror, all 4 dirs)."}
    print(slug, "odraw c2c medians", {k: round(v["medianAbsErrGpuC2C"], 3) for k, v in per.items()})

# ---------- transport energy accounting ----------
result["transportEnergy"] = {}
for slug in SLUGS:
    entry = {}
    for who in ("harness", "runtime"):
        reg = result["registration"][slug]
        en = reg.get("transportEnergyHarness" if who == "harness" else "transportEnergyRuntime")
        if en:
            rec = {}
            for c, ch in enumerate("RGB"):
                inj = en["injected"][c]
                rec[ch] = {"injected": inj, "absorbed": en["absorbed"][c], "escaped": en["escaped"][c], "remaining": en["remaining"][c],
                           "residualRel": float(en["residual"][c] / inj) if inj else None}
            entry[who] = rec
    # A34 S3: injected-power agreement + frame boundary-axis agreement.
    reg = result["registration"][slug]
    injH = reg["transportEnergyHarness"]["injected"]; injR = reg["transportEnergyRuntime"]["injected"]
    bndH = reg.get("boundaryAxesHarness"); bndR = reg.get("boundaryAxesRuntime")
    cmp_rec = {
        "injectedRelDiffPerChannel": [float(abs(injR[c] - injH[c]) / max(abs(injH[c]), 1e-30)) for c in range(3)],
        "boundaryAxes": None,
    }
    if bndH is not None and bndR is not None:
        cmp_rec["boundaryAxes"] = {
            f"axis{ax}": {"harness": bndH[ax], "runtime": bndR[ax],
                          "absDiff": [float(abs(bndR[ax][c] - bndH[ax][c])) for c in range(3)]}
            for ax in range(6)}
        cmp_rec["boundaryMaxAbsDiff"] = float(max(abs(bndR[ax][c] - bndH[ax][c]) for ax in range(6) for c in range(3)))
    entry["consumerComparison"] = cmp_rec
    result["transportEnergy"][slug] = entry

# ---------- light audit preserved (A32) + final lights.json ----------
result["lightAudit"] = {"a32": a32meas.get("lightAudit")}
for slug in SLUGS:
    lp = E / f"clinic-{slug}-a35final/lights.json"
    if lp.exists():
        lj = json.load(open(lp))
        lights = lj.get("lights", [])
        result["lightAudit"][slug + "FinalLights"] = {"count": len(lights), "types": [l.get("type") for l in lights],
                                                      "renderer": lj.get("renderer")}
        need(lp, f"{slug}-lightsFinal")

result["artifacts"] = ART
(E / "measure-a35.json").write_text(json.dumps(result, indent=1) + "\n")
print("WROTE", E / "measure-a35.json")
print("REG pass", result["stageARegistrationPass"], "G2", result["G2GatePass"], "G3", result["G3GatePass"], "crown", result["crownGate"])
