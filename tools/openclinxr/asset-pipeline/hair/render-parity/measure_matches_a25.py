#!/usr/bin/env python3
"""A25 matched measurement.

Linear photometry/coverage on mutual-coverage domains (>=0.5, >=0.98) with
Cycles beauty averaged over seeds 0+1 in linear space; corrected common
display (common_display.py scene-linear AgX) black-clip/highlight/median
statistics; directional convergence (env-only ladder, MIS env/lobe
doublings, independent scramble, repeatability) including 8x8-block
normalized absolute differences; self-shadow/transmission ablations at the
final policy; and the matched bundle control measured on actual mutual
coverage masks (fixing the A24 full-frame-vs-mask comparison).

Usage:
  measure_matches_a25.py --evidence-dir E25 --a24-dir E24 \
    --common-a24corr DIR --common-final DIR --out measure-a25.json
"""
import argparse, glob, hashlib, json, math
from pathlib import Path
import cv2
import numpy as np

REGIONS = {
    ("nurse", "head_rear34"): {
        "ear": (405, 485, 470, 590), "neck": (520, 740, 740, 900),
        "shoulder": (480, 820, 890, 985), "crown": (430, 860, 280, 520)},
    ("nurse", "profile_p"): {
        "ear": (560, 660, 480, 620), "neck": (540, 700, 720, 900),
        "shoulder": (500, 850, 880, 990), "frontal_scalp": (380, 560, 380, 520)},
    ("robert", "crown"): {
        "frontal_scalp": (500, 780, 560, 680), "crown": (520, 760, 300, 560),
        "rear_perimeter": (450, 830, 600, 700)},
    ("robert", "head_rear34"): {
        "temple_perimeter": (380, 470, 440, 610), "crown": (480, 800, 280, 520),
        "rear_perimeter": (420, 860, 540, 680)},
}
VIEWS = [("nurse", "head_rear34"), ("nurse", "profile_p"),
         ("robert", "crown"), ("robert", "head_rear34")]
PRIMARY = {("nurse", "head_rear34"), ("robert", "crown")}


def load_halfbin(p):
    files = glob.glob(str(p))
    assert files, p
    meta_path = files[0].replace(".halfbin", ".json")
    w, h = 1280, 1000
    try:
        meta = json.load(open(meta_path)); w, h = meta["width"], meta["height"]
    except Exception:
        pass
    return np.fromfile(files[0], dtype="<f2").reshape(h, w, 4).astype(np.float64)


def load_exr_rgb(path):
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert img is not None, path
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    return img.astype(np.float64)


def cycles_avg(E24, slug, cam):
    a0 = load_exr_rgb(E24 / f"cycles-{slug}" / "beauty" / f"{cam}-s0.exr")[:, :, :3]
    a1 = load_exr_rgb(E24 / f"cycles-{slug}" / "beauty" / f"{cam}-s1.exr")[:, :, :3]
    return (a0 + a1) / 2.0, a0, a1


def load_display16(p):
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    assert img is not None, p
    if img.dtype == np.uint16:
        img = img.astype(np.float64) / 257.0
    else:
        img = img.astype(np.float64)
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0]]
    return img[:, :, :3]


def lum(rgb):
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def domain_stats(three_lin, cyc_lin, dom):
    tl, cl = lum(three_lin), lum(cyc_lin)
    tm, cm = tl[dom].mean(), cl[dom].mean()
    return {
        "n": int(dom.sum()),
        "threeMeanRgb": [float(v) for v in three_lin[dom][:, :3].mean(axis=0)],
        "cyclesMeanRgb": [float(v) for v in cyc_lin[dom][:, :3].mean(axis=0)],
        "threeMeanLum": float(tm), "cyclesMeanLum": float(cm),
        "lumRatio": float(tm / cm) if cm else None,
        "exposureDiffStopsThreeMinusCycles": float(math.log2(tm / cm)) if tm > 0 and cm > 0 else None,
        "rgbRelErrPerChannelPct": [float(abs(three_lin[dom][:, c].mean() - cyc_lin[dom][:, c].mean()) / max(cyc_lin[dom][:, c].mean(), 1e-12) * 100) for c in range(3)],
        "rgbRMSE": [float(v) for v in np.sqrt((((three_lin[:, :, :3] - cyc_lin[:, :, :3])[dom]) ** 2).mean(axis=0))],
        "threeLumPercentiles": {f"P{p}": float(np.percentile(tl[dom], p)) for p in (10, 50, 95, 99)},
        "cyclesLumPercentiles": {f"P{p}": float(np.percentile(cl[dom], p)) for p in (10, 50, 95, 99)},
    }


def convergence_pair(A, B, dom):
    """A = low-N, B = high-N (B is the reference in block NAD denominator)."""
    la, lb = lum(A), lum(B)
    num = den = 0.0
    H, W = dom.shape
    for by in range(0, H, 8):
        for bx in range(0, W, 8):
            blk = dom[by:by + 8, bx:bx + 8]
            if blk.sum() >= 32:
                sa = la[by:by + 8, bx:bx + 8][blk].sum()
                sb = lb[by:by + 8, bx:bx + 8][blk].sum()
                num += abs(sb - sa); den += sb
    rgbchg = [float(abs(B[dom][:, c].mean() - A[dom][:, c].mean()) / max(A[dom][:, c].mean(), 1e-12) * 100) for c in range(3)]
    return {
        "meanLumLow": float(la[dom].mean()), "meanLumHigh": float(lb[dom].mean()),
        "meanLumChangePct": float(abs(lb[dom].mean() - la[dom].mean()) / max(la[dom].mean(), 1e-12) * 100),
        "meanRgbChangePct": rgbchg,
        "medianLumChangePct": float(abs(np.median(lb[dom]) - np.median(la[dom])) / max(np.median(la[dom]), 1e-12) * 100),
        "blockNad8x8Pct": float(num / den * 100) if den else None,
        "n": int(dom.sum()),
        "gates": {
            "meanLum_le2pct": bool(abs(lb[dom].mean() - la[dom].mean()) / max(la[dom].mean(), 1e-12) <= 0.02),
            "meanRgb_le3pct": bool(max(rgbchg) <= 3.0),
            "median_le3pct": bool(abs(np.median(lb[dom]) - np.median(la[dom])) / max(np.median(la[dom]), 1e-12) <= 0.03),
            "blockNad_le5pct": bool(den and num / den <= 0.05),
        },
    }


def sha256_file(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence-dir", required=True)
    ap.add_argument("--a24-dir", required=True)
    ap.add_argument("--common-a24corr", required=True)
    ap.add_argument("--common-final", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    E = Path(args.evidence_dir); E24 = Path(args.a24_dir)
    CA = Path(args.common_a24corr); CF = Path(args.common_final)
    results = {"views": {}, "ablations": {}, "convergence": {}, "cyclesSeedNoise": {},
               "bundle": {}, "a24CorrectedBaseline": {}, "opticalDepth": {}}

    def three_mask(slug, cam):
        # Prefer a fresh A25 flat mask; fall back to the A24 mask (flat path
        # is shader-independent: white early-return, identical geometry).
        cand = E / f"cap-advanced-mask-{slug}-mis128-{cam}" / "linear-*.halfbin"
        if glob.glob(str(cand)):
            return np.clip(load_halfbin(cand)[:, :, 0], 0, 1)
        return np.clip(load_halfbin(E24 / f"cap-advanced-mask-{slug}-{cam}" / "linear-*.halfbin")[:, :, 0], 0, 1)

    for slug, cam in VIEWS:
        key = f"{slug}-{cam}"
        tm = three_mask(slug, cam)
        cyc_cov = np.clip(np.load(E24 / f"cycles-{slug}" / "masks" / f"{cam}-cov.npy").astype(np.float64), 0, 1)
        cyc_lin, s0, s1 = cycles_avg(E24, slug, cam)
        three_fin = load_halfbin(E / f"cap-advanced-env1024-{slug}-mis128-{cam}" / "linear-*.halfbin")
        three_a24 = load_halfbin(E24 / f"cap-advanced-env64-{slug}-{cam}" / "linear-*.halfbin")
        entry = {}
        for thr in (0.1, 0.5, 0.9):
            A_, B_ = tm >= thr, cyc_cov >= thr
            entry[f"IoU@{thr}"] = float((A_ & B_).sum() / (A_ | B_).sum()) if (A_ | B_).any() else 0.0
        union5 = (tm >= 0.5) | (cyc_cov >= 0.5)
        entry["integratedRatioOverall"] = float(tm.sum() / cyc_cov.sum())
        entry["maeCoverageUnion0.5"] = float(np.abs(tm - cyc_cov)[union5].mean())
        dense_ref = cyc_cov >= 0.98
        entry["denseRefPixels"] = int(dense_ref.sum())
        entry["leakageDenseRefThreeLt0.5Frac"] = float((tm[dense_ref] < 0.5).mean()) if dense_ref.any() else 0.0
        dom05 = (tm >= 0.5) & (cyc_cov >= 0.5)
        dom098 = (tm >= 0.98) & (cyc_cov >= 0.98)
        entry["finalCommon05"] = domain_stats(three_fin, cyc_lin, dom05)
        entry["finalDense098"] = domain_stats(three_fin, cyc_lin, dom098)
        entry["a24CorrectedCommon05"] = domain_stats(three_a24, cyc_lin, dom05)
        entry["a24CorrectedDense098"] = domain_stats(three_a24, cyc_lin, dom098)
        # Corrected common display stats (PNG16 -> 255 scale)
        disp = {}
        try:
            td_f = load_display16(CF / f"final-three-{slug}-{cam}.png")
            td_a = load_display16(CA / f"a24corr-three-{slug}-{cam}.png")
            cd_ = load_display16(CA / f"a24corr-cycles-{slug}-{cam}.png")
            for label, td in (("final", td_f), ("a24Corrected", td_a)):
                tdl, cdl = lum(td), lum(cd_)
                dd = {}
                for dname, dom in (("common05", dom05), ("dense098", dom098)):
                    dd[dname] = {
                        "threeBlackClipFracLt2": float((tdl[dom] < 2).mean()),
                        "cyclesBlackClipFracLt2": float((cdl[dom] < 2).mean()),
                        "threeHighlightFracGt250": float((tdl[dom] > 250).mean()),
                        "cyclesHighlightFracGt250": float((cdl[dom] > 250).mean()),
                        "medianLumDiffThreeMinusCycles": float(np.median(tdl[dom]) - np.median(cdl[dom])),
                        "threeMedianLum": float(np.median(tdl[dom])),
                        "cyclesMedianLum": float(np.median(cdl[dom])),
                    }
                disp[label] = dd
        except Exception as ex:
            disp = {"error": repr(ex)}
        entry["commonDisplay"] = disp
        regs = {}
        for rname, (x0, x1, y0, y1) in REGIONS[(slug, cam)].items():
            tt = tm[y0:y1 + 1, x0:x1 + 1]; cc = cyc_cov[y0:y1 + 1, x0:x1 + 1]
            dn = cc >= 0.98
            regs[rname] = {"rect": [x0, x1, y0, y1],
                           "meanThreeCov": float(tt.mean()), "meanCyclesCov": float(cc.mean()),
                           "integratedRatio": float(tt.sum() / cc.sum()) if cc.sum() > 0 else None,
                           "denseCyclesPx": int(dn.sum()),
                           "leakageDenseFracThreeLt0.5": float((tt[dn] < 0.5).mean()) if dn.any() else None,
                           "maeUnion0.5": float(np.abs(tt - cc)[(tt >= 0.5) | (cc >= 0.5)].mean()) if ((tt >= 0.5) | (cc >= 0.5)).any() else None}
        entry["regions"] = regs
        results["views"][key] = entry
        if (slug, cam) in PRIMARY:
            dom = dom098
            s0m, s1m = lum(s0)[dom].mean(), lum(s1)[dom].mean()
            results["cyclesSeedNoise"][key] = {
                "dense098MeanLumSeed0": float(s0m), "dense098MeanLumSeed1": float(s1m),
                "meanLumRelDiffPct": float(abs(s1m - s0m) / max(s0m, 1e-12) * 100),
                "perPixelLumRMSE": float(np.sqrt((((lum(s0) - lum(s1))[dom]) ** 2).mean())),
                "n": int(dom.sum()),
            }
        # Optical depth readbacks from the final capture evidence.
        try:
            ev = json.load(open(E / f"cap-advanced-env1024-{slug}-mis128-{cam}" /
                                glob.glob(str(E / f"cap-advanced-env1024-{slug}-mis128-{cam}" / "*-evidence.json"))[0].name))
            ah = ev["parity"]["advancedHair"]
            results["opticalDepth"][key] = {
                "visibilityClusters": ah["visibilityClusters"],
                "opticalDepth": ah["opticalDepth"],
                "envSamples": ah["envSamples"],
                "directionalSamples": ah.get("directionalSamples"),
                "materialHash": ah["materialHash"],
            }
        except Exception as ex:
            results["opticalDepth"][key] = {"error": repr(ex)}
        print(f"{key}: IoU@0.5={entry['IoU@0.5']:.4f} MAE={entry['maeCoverageUnion0.5']:.4f} "
              f"finalDenseLumRatio={entry['finalDense098']['lumRatio']:.3f} "
              f"a24corrDenseLumRatio={entry['a24CorrectedDense098']['lumRatio']:.3f}")

    # Convergence ladders.
    def dom_for(slug, cam):
        tm = three_mask(slug, cam)
        cc = np.clip(np.load(E24 / f"cycles-{slug}" / "masks" / f"{cam}-cov.npy").astype(np.float64), 0, 1)
        return (tm >= 0.98) & (cc >= 0.98)

    def try_conv(label, slug, cam, lo_glob, hi_glob):
        try:
            A = load_halfbin(E / lo_glob); B = load_halfbin(E / hi_glob)
            results["convergence"][label] = convergence_pair(A, B, dom_for(slug, cam))
            g = results["convergence"][label]["gates"]
            print(f"conv {label}: meanChg={results['convergence'][label]['meanLumChangePct']:.2f}% "
                  f"NAD={results['convergence'][label]['blockNad8x8Pct']:.2f}% gates={g}")
        except Exception as ex:
            results["convergence"][label] = {"error": repr(ex)}

    for slug, cam in VIEWS:
        try_conv(f"{slug}-{cam}-MISenv512e128l_to_1024e128l", slug, cam,
                 f"cap-advanced-env512-{slug}-mis128-{cam}/linear-*.halfbin",
                 f"cap-advanced-env1024-{slug}-mis128-{cam}/linear-*.halfbin")
    for slug, cam in PRIMARY:
        for lo, hi in ((256, 512), (512, 1024), (1024, 2048)):
            try_conv(f"{slug}-{cam}-ENVONLY{lo}_to_{hi}", slug, cam,
                     f"cap-advanced-env{lo}-{slug}-{cam}/linear-*.halfbin",
                     f"cap-advanced-env{hi}-{slug}-{cam}/linear-*.halfbin")
        try_conv(f"{slug}-{cam}-MISlobe64_to_128_at1024e", slug, cam,
                 f"cap-advanced-env1024-{slug}-mis64-{cam}/linear-*.halfbin",
                 f"cap-advanced-env1024-{slug}-mis128-{cam}/linear-*.halfbin")
        try_conv(f"{slug}-{cam}-SCRAMBLEseed1_vs_seed0_final", slug, cam,
                 f"cap-advanced-env1024-{slug}-mis128seed1-{cam}/linear-*.halfbin",
                 f"cap-advanced-env1024-{slug}-mis128-{cam}/linear-*.halfbin")
        # repeatability: exact file equality + array max diff when available
        try:
            p1 = glob.glob(str(E / f"cap-advanced-env1024-{slug}-mis128-{cam}" / "linear-*.halfbin"))[0]
            p2 = glob.glob(str(E / f"cap-advanced-env1024-{slug}-mis128repeat-{cam}" / "linear-*.halfbin"))[0]
            a1 = np.fromfile(p1, dtype="<f2"); a2 = np.fromfile(p2, dtype="<f2")
            results["convergence"][f"{slug}-{cam}-REPEAT"] = {
                "sha256First": sha256_file(p1), "sha256Repeat": sha256_file(p2),
                "identical": bool((a1 == a2).all()), "maxAbsDiffHalf": float(np.abs(a1.astype(np.float64) - a2.astype(np.float64)).max())}
        except Exception as ex:
            results["convergence"][f"{slug}-{cam}-REPEAT"] = {"error": repr(ex)}

    # Ablations at final policy (primaries), dense domain.
    for slug, cam in PRIMARY:
        key = f"{slug}-{cam}"
        dom = dom_for(slug, cam)
        full = load_halfbin(E / f"cap-advanced-env1024-{slug}-mis128-{cam}" / "linear-*.halfbin")
        fl = lum(full)[dom].mean()
        abl = {"fullMeanLum": float(fl), "fullMeanRgb": [float(v) for v in full[dom][:, :3].mean(axis=0)]}
        for mode, dirname in (("noshadow", f"cap-advanced-noshadow-env1024-{slug}-mis128-{cam}"),
                              ("notrans", f"cap-advanced-notrans-env1024-{slug}-mis128-{cam}")):
            try:
                alt = load_halfbin(E / dirname / "linear-*.halfbin")
                al = lum(alt)[dom].mean()
                abl[mode] = {"meanLum": float(al), "meanLumRatioVsFull": float(al / fl) if fl else None,
                             "meanRgb": [float(v) for v in alt[dom][:, :3].mean(axis=0)]}
            except Exception as ex:
                abl[mode] = {"error": repr(ex)}
        results["ablations"][key] = abl
        print(f"ablation {key}: full={fl:.5f} {abl}")

    # Matched bundle control (mutual coverage only).
    def bundle_measure(tag_dir, three_glob, three_mask_glob, cyc_mask_npy, cyc_glob_fn):
        try:
            tmask = np.clip(load_halfbin(E / three_mask_glob)[:, :, 0], 0, 1)
            cmask_raw = np.load(E / cyc_mask_npy).astype(np.float64)
            cmask = np.clip(cmask_raw[:, :, 0] if cmask_raw.ndim == 3 else cmask_raw, 0, 1)
            out = {"registration": {}}
            for thr in (0.5, 0.98):
                A_, B_ = tmask >= thr, cmask >= thr
                out["registration"][f"IoU@{thr}"] = float((A_ & B_).sum() / (A_ | B_).sum()) if (A_ | B_).any() else 0.0
            union5 = (tmask >= 0.5) | (cmask >= 0.5)
            out["registration"]["maeUnion0.5"] = float(np.abs(tmask - cmask)[union5].mean())
            out["registration"]["integratedRatio"] = float(tmask.sum() / cmask.sum())
            def centroid(m):
                ys, xs = np.nonzero(m > 0.5)
                return [float(xs.mean()), float(ys.mean())] if len(xs) else None
            ct, ccx = centroid(tmask), centroid(cmask)
            out["registration"]["centroidThree"] = ct; out["registration"]["centroidCycles"] = ccx
            out["registration"]["centroidDeltaPx"] = [float(ct[i] - ccx[i]) for i in range(2)]
            out["materials"] = {}
            for name in ("nurse", "robert", "dark"):
                timg = load_halfbin(E / three_glob.format(name=name))
                c0 = load_exr_rgb(E / cyc_glob_fn.format(name=name, seed=0))[:, :, :3]
                c1 = load_exr_rgb(E / cyc_glob_fn.format(name=name, seed=1))[:, :, :3]
                cyc = (c0 + c1) / 2.0
                rec = {}
                for dname, dom in (("common05", (tmask >= 0.5) & (cmask >= 0.5)),
                                   ("dense098", (tmask >= 0.98) & (cmask >= 0.98))):
                    if dom.sum() == 0:
                        rec[dname] = {"n": 0}; continue
                    rec[dname] = {
                        "n": int(dom.sum()),
                        "threeMeanRgb": [float(v) for v in timg[dom][:, :3].mean(axis=0)],
                        "cyclesMeanRgb": [float(v) for v in cyc[dom].mean(axis=0)],
                        "lumRatio": float(lum(timg)[dom].mean() / lum(cyc)[dom].mean()),
                        "rgbRelErrPct": [float(abs(timg[dom][:, c].mean() - cyc[dom][:, c].mean()) / max(cyc[dom][:, c].mean(), 1e-12) * 100) for c in range(3)],
                        "rgbRMSE": [float(v) for v in np.sqrt((((timg[:, :, :3] - cyc)[dom]) ** 2).mean(axis=0))],
                    }
                out["materials"][name] = rec
            return out
        except Exception as ex:
            return {"error": repr(ex)}

    results["bundle"]["full2400"] = bundle_measure(
        "full",
        "cap-advanced-env1024-nurse-bundlefull-{name}-bundle/linear-*.halfbin",
        "cap-advanced-mask-nurse-bundlefull-bundle/linear-*.halfbin",
        "bundle-full/masks/bundle-cov.npy",
        "bundle-full/beauty/{name}-abs-s{seed}.exr")
    results["bundle"]["layer0_200"] = bundle_measure(
        "layer0",
        "cap-advanced-env1024-nurse-bundlelayer-{name}-bundle/linear-*.halfbin",
        "cap-advanced-mask-nurse-bundlelayer-bundle/linear-*.halfbin",
        "bundle-layer0/masks/bundle-cov.npy",
        "bundle-layer0/beauty/{name}-abs-s{seed}.exr")
    # Three bundle self-shadow sensitivity (nurse, full): error with shadow on vs off.
    try:
        b = results["bundle"]["full2400"]
        if "materials" in b:
            tmask = np.clip(load_halfbin(E / "cap-advanced-mask-nurse-bundlefull-bundle/linear-*.halfbin")[:, :, 0], 0, 1)
            cm_raw = np.load(E / "bundle-full/masks/bundle-cov.npy").astype(np.float64)
            cm = np.clip(cm_raw[:, :, 0] if cm_raw.ndim == 3 else cm_raw, 0, 1)
            dom = (tmask >= 0.5) & (cm >= 0.5)
            cyc = (load_exr_rgb(E / "bundle-full/beauty/nurse-abs-s0.exr")[:, :, :3] +
                   load_exr_rgb(E / "bundle-full/beauty/nurse-abs-s1.exr")[:, :, :3]) / 2.0
            nos = load_halfbin(E / "cap-advanced-noshadow-env1024-nurse-bundlefull-nurse-bundle/linear-*.halfbin")
            results["bundle"]["full2400"]["nurseNoShadowCommon05"] = {
                "threeMeanRgb": [float(v) for v in nos[dom][:, :3].mean(axis=0)],
                "lumRatioVsCycles": float(lum(nos)[dom].mean() / lum(cyc)[dom].mean()),
                "rgbRelErrPct": [float(abs(nos[dom][:, c].mean() - cyc[dom][:, c].mean()) / max(cyc[dom][:, c].mean(), 1e-12) * 100) for c in range(3)],
            }
    except Exception as ex:
        results["bundle"]["full2400"]["nurseNoShadowError"] = repr(ex)

    json.dump(results, open(args.out, "w"), indent=1)
    print(f"WROTE {args.out}")


if __name__ == "__main__":
    main()
