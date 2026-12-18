#!/usr/bin/env python3
"""A24 S4 matched measurement: linear coverage/photometry on two fixed
domains (common coverage >=0.5 and >=0.98), common-display (single Blender
OCIO AgX via common_display.py) black-clip/highlight/median statistics,
anatomical rectangles retained from A23, ablation differences
(self-shadow-off / transmission-off), env32-vs-env64 convergence, and
Cycles seed-0-vs-seed-1 noise for the primary views. A23 linears are
reprocessed with the same common display transform as historical evidence
(three23 vs cycles24 diagnostic block).

Usage:
  measure_matches_a24.py --evidence-dir E24 --a23-dir E23 --common-dir E24/common --out measure-a24.json
"""
import argparse, glob, json, math
from pathlib import Path
import cv2
import numpy as np
from PIL import Image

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
    return np.fromfile(files[0], dtype="<f2").reshape(1000, 1280, 4).astype(np.float64)


def load_exr_rgb(path):
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert img is not None, path
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    return img.astype(np.float64)


def load_display(p):
    return np.asarray(Image.open(p).convert("RGB")).astype(np.float64)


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence-dir", required=True)
    ap.add_argument("--a23-dir", required=True)
    ap.add_argument("--common-dir", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    E = Path(args.evidence_dir); A23 = Path(args.a23_dir); C = Path(args.common_dir)
    results = {"views": {}, "ablations": {}, "convergence": {}, "cyclesSeedNoise": {}, "a23Historical": {}}
    for slug, cam in VIEWS:
        key = f"{slug}-{cam}"
        three_mask = np.clip(load_halfbin(E / f"cap-advanced-mask-{slug}-{cam}" / "linear-*.halfbin")[:, :, 0], 0, 1)
        three23_mask = np.clip(load_halfbin(A23 / f"cap-advanced-mask-{slug}-{cam}" / "linear-*.halfbin")[:, :, 0], 0, 1)
        three_lin = load_halfbin(E / f"cap-advanced-env64-{slug}-{cam}" / "linear-*.halfbin")  # final A24 captures at converged env64
        cyc_cov = np.clip(np.load(E / f"cycles-{slug}" / "masks" / f"{cam}-cov.npy").astype(np.float64), 0, 1)
        cyc_lin = load_exr_rgb(E / f"cycles-{slug}" / "beauty" / f"{cam}-s0.exr")[:, :, :3]
        entry = {}
        for thr in (0.1, 0.5, 0.9):
            A = three_mask >= thr; B = cyc_cov >= thr
            entry[f"IoU@{thr}"] = float((A & B).sum() / (A | B).sum()) if (A | B).any() else 0.0
        union5 = (three_mask >= 0.5) | (cyc_cov >= 0.5)
        entry["integratedRatioOverall"] = float(three_mask.sum() / cyc_cov.sum())
        entry["integratedRatioUnion0.5"] = float(three_mask[union5].sum() / cyc_cov[union5].sum())
        entry["maeCoverageUnion0.5"] = float(np.abs(three_mask - cyc_cov)[union5].mean())
        dense_ref = cyc_cov >= 0.98
        entry["denseRefPixels"] = int(dense_ref.sum())
        entry["leakageDenseRefThreeLt0.5Frac"] = float((three_mask[dense_ref] < 0.5).mean()) if dense_ref.any() else 0.0
        # A23 mask equality (same geometry/visibility settings expected).
        entry["a23MaskVsA24"] = {
            "mae": float(np.abs(three23_mask - three_mask).mean()),
            "maxAbsDiff": float(np.abs(three23_mask - three_mask).max()),
            "fracPixelsDiffGt0.05": float((np.abs(three23_mask - three_mask) > 0.05).mean()),
        }
        dom05 = (three_mask >= 0.5) & (cyc_cov >= 0.5)
        dom098 = (three_mask >= 0.98) & (cyc_cov >= 0.98)
        entry["common05"] = domain_stats(three_lin, cyc_lin, dom05)
        entry["dense098"] = domain_stats(three_lin, cyc_lin, dom098)
        # Common-display stats (single OCIO AgX transform, both engines).
        td = load_display(C / f"three24-{slug}-{cam}.png")
        cd_ = load_display(C / f"cycles24-{slug}-{cam}.png")
        tdl, cdl = lum(td), lum(cd_)
        disp = {}
        for dname, dom in (("common05", dom05), ("dense098", dom098)):
            disp[dname] = {
                "threeBlackClipFracLt2": float((tdl[dom] < 2).mean()),
                "cyclesBlackClipFracLt2": float((cdl[dom] < 2).mean()),
                "threeHighlightFracGt250": float((tdl[dom] > 250).mean()),
                "cyclesHighlightFracGt250": float((cdl[dom] > 250).mean()),
                "medianLumDiffThreeMinusCycles": float(np.median(tdl[dom]) - np.median(cdl[dom])),
                "threeMedianLum": float(np.median(tdl[dom])),
                "cyclesMedianLum": float(np.median(cdl[dom])),
            }
        entry["commonDisplay"] = disp
        # Anatomical rectangles (coverage, unchanged from A23).
        regs = {}
        for rname, (x0, x1, y0, y1) in REGIONS[(slug, cam)].items():
            tt = three_mask[y0:y1 + 1, x0:x1 + 1]; cc = cyc_cov[y0:y1 + 1, x0:x1 + 1]
            dn = cc >= 0.98
            regs[rname] = {"rect": [x0, x1, y0, y1],
                           "meanThreeCov": float(tt.mean()), "meanCyclesCov": float(cc.mean()),
                           "integratedRatio": float(tt.sum() / cc.sum()) if cc.sum() > 0 else None,
                           "denseCyclesPx": int(dn.sum()),
                           "leakageDenseFracThreeLt0.5": float((tt[dn] < 0.5).mean()) if dn.any() else None,
                           "maeUnion0.5": float(np.abs(tt - cc)[(tt >= 0.5) | (cc >= 0.5)].mean()) if ((tt >= 0.5) | (cc >= 0.5)).any() else None}
        entry["regions"] = regs
        results["views"][key] = entry
        # A23 historical: A23 three linear vs A24 cycles linear (diagnostic only).
        t23 = load_halfbin(A23 / f"cap-advanced-{slug}-{cam}" / "linear-*.halfbin")
        results["a23Historical"][key] = {
            "dense098": domain_stats(t23, cyc_lin, (three23_mask >= 0.98) & (cyc_cov >= 0.98))}
        print(f"{key}: IoU@0.5={entry['IoU@0.5']:.4f} MAE={entry['maeCoverageUnion0.5']:.4f} "
              f"denseLumRatio={entry['dense098']['lumRatio']:.3f} denseBlackClip3={disp['dense098']['threeBlackClipFracLt2']:.4f} "
              f"a23maskMAE={entry['a23MaskVsA24']['mae']:.5f}")
        # Cycles seed noise (primary views required; computed where available).
        if (slug, cam) in PRIMARY:
            c1 = load_exr_rgb(E / f"cycles-{slug}" / "beauty" / f"{cam}-s1.exr")[:, :, :3]
            dom = dom098
            s0m, s1m = lum(cyc_lin)[dom].mean(), lum(c1)[dom].mean()
            results["cyclesSeedNoise"][key] = {
                "dense098MeanLumSeed0": float(s0m), "dense098MeanLumSeed1": float(s1m),
                "meanLumRelDiffPct": float(abs(s1m - s0m) / max(s0m, 1e-12) * 100),
                "perPixelLumRMSE": float(np.sqrt((((lum(cyc_lin) - lum(c1))[dom]) ** 2).mean())),
                "n": int(dom.sum()),
            }
    # Ablations: full vs noshadow/notrans on dense098 domain (nurse rear34, robert crown).
    for slug, cam in (("nurse", "head_rear34"), ("robert", "crown")):
        key = f"{slug}-{cam}"
        full = load_halfbin(E / f"cap-advanced-env64-{slug}-{cam}" / "linear-*.halfbin")
        tm = np.clip(load_halfbin(E / f"cap-advanced-mask-{slug}-{cam}" / "linear-*.halfbin")[:, :, 0], 0, 1)
        cc = np.clip(np.load(E / f"cycles-{slug}" / "masks" / f"{cam}-cov.npy").astype(np.float64), 0, 1)
        dom = (tm >= 0.98) & (cc >= 0.98)
        fl = lum(full)[dom].mean()
        abl = {}
        for mode, dirname in (("noshadow", "advanced-noshadow-env64"), ("notrans", "advanced-notrans-env64")):
            alt = load_halfbin(E / f"cap-{dirname}-{slug}-{cam}" / "linear-*.halfbin")
            al = lum(alt)[dom].mean()
            abl[mode] = {"meanLum": float(al), "meanLumRatioVsFull": float(al / fl) if fl else None,
                         "meanRgb": [float(v) for v in alt[dom][:, :3].mean(axis=0)]}
        abl["fullMeanLum"] = float(fl)
        abl["fullMeanRgb"] = [float(v) for v in full[dom][:, :3].mean(axis=0)]
        results["ablations"][key] = abl
        print(f"ablation {key}: full={fl:.4f} noshadowRatio={abl['noshadow']['meanLumRatioVsFull']:.3f} notransRatio={abl['notrans']['meanLumRatioVsFull']:.3f}")
    # Env32 vs env64 convergence (nurse rear34 dense domain).
    tm = np.clip(load_halfbin(E / "cap-advanced-mask-nurse-head_rear34" / "linear-*.halfbin")[:, :, 0], 0, 1)
    cc = np.clip(np.load(E / "cycles-nurse" / "masks" / "head_rear34-cov.npy").astype(np.float64), 0, 1)
    dom = (tm >= 0.98) & (cc >= 0.98)
    l32 = lum(load_halfbin(E / "cap-advanced-env64-nurse-head_rear34" / "linear-*.halfbin"))[dom].mean()  # N=64
    l64 = lum(load_halfbin(E / "cap-advanced-env128-nurse-head_rear34" / "linear-*.halfbin"))[dom].mean()  # 2N=128
    results["convergence"]["nurse-head_rear34-env64vs128"] = {
        "env64MeanLum": float(l32), "env128MeanLum": float(l64),
        "relChangePct": float(abs(l64 - l32) / max(l32, 1e-12) * 100), "n": int(dom.sum())}
    print(f"env convergence nurse rear34 dense: 64={l32:.4f} 128={l64:.4f} relChange={results['convergence']['nurse-head_rear34-env64vs128']['relChangePct']:.2f}%")
    # Three bundle comparison (cycles bundle abs vs three bundle, cov>0.5 both).
    try:
        bcov = np.load(E / "bundle" / "masks" / "bundle-cov.npy").astype(np.float64)
        bcov = bcov[:, :, 0] if bcov.ndim == 3 else bcov
        bdom = bcov > 0.5
        bres = {}
        for name in ("nurse", "robert", "dark"):
            cimg = load_exr_rgb(E / "bundle" / "beauty" / f"{name}-abs-s0.exr")[:, :, :3]
            timg = load_halfbin(E / f"cap-advanced-bundle-env64-nurse-{name}-head_rear34" / "linear-*.halfbin")
            # three bundle frame is the nurse head camera; compare means over
            # the bundle's own three-coverage domain is not the cycles domain,
            # so report each engine mean on its own domain plus a crop check
            # is visual (sheet 5). Here: three mean over its mask >0.5 domain.
            tmask = np.clip(load_halfbin(E / f"cap-advanced-mask-nurse-head_rear34" / "linear-*.halfbin")[:, :, 0], 0, 1) if False else None
            bres[name] = {
                "cyclesBundleAbsMeanRgbCov05": [float(v) for v in cimg[bdom].mean(axis=0)],
                "threeBundleFullFrameMeanRgb": [float(v) for v in timg[:, :, :3].reshape(-1, 4).mean(axis=0)[:3]],
                "note": "three bundle framed by nurse head_rear34 camera over the body; cycles bundle framed by bundle camera — means are per-engine context, sheet 5 is the visual comparison",
            }
        results["threeBundleContext"] = bres
    except Exception as e:
        results["threeBundleContext"] = {"error": repr(e)}
    json.dump(results, open(args.out, "w"), indent=1)
    print(f"WROTE {args.out}")


if __name__ == "__main__":
    main()
