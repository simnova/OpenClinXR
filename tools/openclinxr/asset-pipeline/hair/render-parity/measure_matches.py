#!/usr/bin/env python3
"""A23 S4 matched-measurement: linear coverage + scene-linear photometry.

three.js coverage/beauty = native linear halfbin (pre-AgX SSAA target).
Cycles coverage = cov.npy (Render Result linear R, top-origin) cross-checked
against cov.exr; beauty = EXR linear (cv2 BGR reversed to RGB).
All thresholds are on linear fractional coverage. Fixed anatomical
rectangles (x0,x1,y0,y1) below were set from the A22 reference framing /
landmark bboxes before this measurement was run on the A23 renders.
"""
import argparse, json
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


def load_halfbin(p):
    import glob
    files = glob.glob(str(p))
    assert files, p
    return np.fromfile(files[0], dtype="<f2").reshape(1000, 1280, 4).astype(np.float64)


def load_exr_rgb(path):
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert img is not None, path
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    return img.astype(np.float64)


def lum(rgb):
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def main():
    global E
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence-dir", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    E = Path(args.evidence_dir)
    results = {}
    for slug, cam in VIEWS:
        three_mask = load_halfbin(E / f"cap-advanced-mask-{slug}-{cam}" / "linear-*.halfbin")[:, :, 0]
        three_beauty = load_halfbin(E / f"cap-advanced-{slug}-{cam}" / "linear-*.halfbin")
        cyc_cov = np.load(E / f"cycles-{slug}" / "masks" / f"{cam}-cov.npy").astype(np.float64)
        # cross-check cov.npy orientation/values vs cov.exr (linear)
        cyc_cov_exr = load_exr_rgb(E / f"cycles-{slug}" / "masks" / f"{cam}-cov.exr")[:, :, 0]
        cov_exr_corr = float(np.corrcoef(cyc_cov.ravel(), cyc_cov_exr.ravel())[0, 1])
        cov_exr_mae = float(np.abs(cyc_cov - cyc_cov_exr).mean())
        cyc_beauty = load_exr_rgb(E / f"cycles-{slug}" / "beauty" / f"{cam}-s0.exr")
        t = np.clip(three_mask, 0, 1); c = np.clip(cyc_cov, 0, 1)
        entry = {"threeCovMax": float(three_mask.max()), "cyclesCovMax": float(cyc_cov.max()),
                 "covNpyVsExrCorr": cov_exr_corr, "covNpyVsExrMAE": cov_exr_mae}
        for thr in (0.1, 0.5, 0.9):
            A = t >= thr; B = c >= thr
            inter = float((A & B).sum()); union = float((A | B).sum())
            entry[f"IoU@{thr}"] = inter / union if union else 0.0
        union5 = (t >= 0.5) | (c >= 0.5)
        entry["integratedRatioOverall"] = float(t.sum() / c.sum())
        entry["integratedRatioUnion0.5"] = float(t[union5].sum() / c[union5].sum())
        entry["integratedThree"] = float(t.sum()); entry["integratedCycles"] = float(c.sum())
        entry["maeCoverageUnion0.5"] = float(np.abs(t - c)[union5].mean())
        dense = c >= 0.98
        entry["denseRefPixels"] = int(dense.sum())
        entry["leakageDenseRefThreeLt0.5Frac"] = float((t[dense] < 0.5).mean()) if dense.any() else 0.0
        # scene-linear photometry on common hair interior @0.5
        interior = (t >= 0.5) & (c >= 0.5)
        tl = lum(three_beauty); cl = lum(cyc_beauty[:, :, :3])
        entry["linearInterior"] = {
            "n": int(interior.sum()),
            "threeMeanRgb": [float(v) for v in three_beauty[interior][:, :3].mean(axis=0)],
            "cyclesMeanRgb": [float(v) for v in cyc_beauty[interior][:, :3].mean(axis=0)],
            "threeMeanLum": float(tl[interior].mean()), "cyclesMeanLum": float(cl[interior].mean()),
            "lumRatioThreeOverCycles": float(tl[interior].mean() / cl[interior].mean()),
            "rgbRMSE": [float(v) for v in np.sqrt((((three_beauty[:, :, :3] - cyc_beauty[:, :, :3])[interior]) ** 2).mean(axis=0))],
            "threeP50Lum": float(np.percentile(tl[interior], 50)),
            "cyclesP50Lum": float(np.percentile(cl[interior], 50)),
        }
        # display-space P50 for A22 comparability (AgX PNGs)
        tp = np.asarray(Image.open(E / f"cap-advanced-{slug}-{cam}" / f"advanced-{slug}-{cam}.png").convert("RGB")).astype(np.float64)
        cp = np.asarray(Image.open(E / f"cycles-{slug}" / "beauty" / f"{cam}-s0.png").convert("RGB")).astype(np.float64)
        tpl = lum(tp); cpl = lum(cp)
        entry["displayInterior"] = {"threeP50": float(np.percentile(tpl[interior], 50)),
                                    "cyclesP50": float(np.percentile(cpl[interior], 50)),
                                    "threeP10": float(np.percentile(tpl[interior], 10)),
                                    "cyclesP10": float(np.percentile(cpl[interior], 10)),
                                    "threeBlackClipFrac": float((tpl[interior] < 2).mean()),
                                    "cyclesBlackClipFrac": float((cpl[interior] < 2).mean())}
        # fixed anatomical rectangles
        regs = {}
        for rname, (x0, x1, y0, y1) in REGIONS[(slug, cam)].items():
            tt = t[y0:y1 + 1, x0:x1 + 1]; cc = c[y0:y1 + 1, x0:x1 + 1]
            dn = cc >= 0.98
            regs[rname] = {"rect": [x0, x1, y0, y1],
                           "meanThreeCov": float(tt.mean()), "meanCyclesCov": float(cc.mean()),
                           "integratedRatio": float(tt.sum() / cc.sum()) if cc.sum() > 0 else None,
                           "denseCyclesPx": int(dn.sum()),
                           "leakageDenseFracThreeLt0.5": float((tt[dn] < 0.5).mean()) if dn.any() else None,
                           "maeUnion0.5": float(np.abs(tt - cc)[(tt >= 0.5) | (cc >= 0.5)].mean()) if ((tt >= 0.5) | (cc >= 0.5)).any() else None}
        entry["regions"] = regs
        results[f"{slug}-{cam}"] = entry
        print(f"{slug}-{cam}: IoU@0.5={entry['IoU@0.5']:.4f} intRatio={entry['integratedRatioOverall']:.4f} "
              f"MAEunion={entry['maeCoverageUnion0.5']:.4f} leak={entry['leakageDenseRefThreeLt0.5Frac']:.4f} "
              f"linLumRatio={entry['linearInterior']['lumRatioThreeOverCycles']:.3f} covCorr={cov_exr_corr:.4f}")
    json.dump(results, open(args.out, "w"), indent=1)
    print(f"WROTE {args.out}")


if __name__ == "__main__":
    main()
