#!/usr/bin/env python3
"""A24 S2: measure pigment-bundle agreement (direct COLOR vs ABSORPTION).

Domains: bundle coverage > 0.5 (and > 0.9 dense), card coverage > 0.5 on
card-only renders. Reports mean linear RGB per config, per-channel %
difference direct-vs-absorption, seed-to-seed Monte Carlo noise floor
(seed 0 vs 1), and dark-control ordering. Monte Carlo noise floor is the
seed-pair relative difference; agreement is judged against max(1%, floor)
per the A24 G2 gate wording (measured floor explicitly allowed).
"""
import argparse, json
from pathlib import Path
import cv2
import numpy as np


def load_exr(p):
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    assert img is not None, p
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    return img.astype(np.float64)


def load_cov(p):
    a = np.load(p).astype(np.float64)
    return a[:, :, 0] if a.ndim == 3 else a


def lum(rgb):
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence-dir", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    E = Path(args.evidence_dir)
    cov = load_cov(E / "masks" / "bundle-cov.npy")
    ccov = load_cov(E / "masks" / "card-cov.npy")
    manifest = json.load(open(E / "manifest.json"))
    results = {"manifest": {k: manifest[k] for k in ("samples", "seeds", "size", "fibres", "pointsPerFibre", "lighting", "timingsSeconds")},
               "nodeReadbacks": manifest["nodeReadbacks"],
               "materials": manifest["materials"], "configs": {}}
    domains = {"cov>0.5": cov > 0.5, "cov>0.9": cov > 0.9}
    for name in ("nurse", "robert", "dark"):
        entry = {}
        means = {}
        for mode in ("abs", "col"):
            for seed in manifest["seeds"]:
                img = load_exr(E / "beauty" / f"{name}-{mode}-s{seed}.exr")[:, :, :3]
                key = f"{name}-{mode}-s{seed}"
                entry[key] = {}
                for dname, dom in domains.items():
                    m = img[dom].mean(axis=0)
                    entry[key][dname] = {"meanRgb": [float(v) for v in m], "meanLum": float(lum(img)[dom].mean()),
                                         "n": int(dom.sum())}
                    if seed == manifest["seeds"][0]:
                        means[(mode, dname)] = m
        card = load_exr(E / "beauty" / f"{name}-card-s{manifest['seeds'][0]}.exr")[:, :, :3]
        cdom = ccov > 0.5
        entry["card"] = {"meanRgb": [float(v) for v in card[cdom].mean(axis=0)], "n": int(cdom.sum()),
                         "linearReflectance": manifest["materials"][name]["linearReflectance"]}
        # Direct vs absorption agreement (seed 0).
        entry["directVsAbsorption"] = {}
        for dname in domains:
            a = means[("abs", dname)]
            c = means[("col", dname)]
            pct = [float(abs(c[i] - a[i]) / max(a[i], 1e-12) * 100) for i in range(3)]
            entry["directVsAbsorption"][dname] = {"pctPerChannel": pct, "maxPct": max(pct)}
        # Monte Carlo noise floor: seed0 vs seed1 (absorption, cov>0.5).
        if len(manifest["seeds"]) > 1:
            a = np.array(entry[f"{name}-abs-s{manifest['seeds'][0]}"]["cov>0.5"]["meanRgb"])
            b = np.array(entry[f"{name}-abs-s{manifest['seeds'][1]}"]["cov>0.5"]["meanRgb"])
            entry["seedNoiseFloorAbsCov0.5Pct"] = [float(abs(b[i] - a[i]) / max(a[i], 1e-12) * 100) for i in range(3)]
            a2 = np.array(entry[f"{name}-col-s{manifest['seeds'][0]}"]["cov>0.5"]["meanRgb"])
            b2 = np.array(entry[f"{name}-col-s{manifest['seeds'][1]}"]["cov>0.5"]["meanRgb"])
            entry["seedNoiseFloorColCov0.5Pct"] = [float(abs(b2[i] - a2[i]) / max(a2[i], 1e-12) * 100) for i in range(3)]
        results["configs"][name] = entry
        dv = entry["directVsAbsorption"]["cov>0.5"]
        print(f"{name}: absMean={np.round(means[('abs','cov>0.5')],4)} colMean={np.round(means[('col','cov>0.5')],4)} "
              f"direct-vs-abs maxPct={dv['maxPct']:.3f} seedFloorAbs={np.round(entry.get('seedNoiseFloorAbsCov0.5Pct',[]),3)}")
    # Dark control ordering (absorption, cov>0.5 luminance).
    lum_dark = results["configs"]["dark"][f"dark-abs-s{manifest['seeds'][0]}"]["cov>0.5"]["meanLum"]
    lum_nurse = results["configs"]["nurse"][f"nurse-abs-s{manifest['seeds'][0]}"]["cov>0.5"]["meanLum"]
    results["darkControl"] = {"darkMeanLum": lum_dark, "nurseMeanLum": lum_nurse,
                             "darkLowerThanNurse": bool(lum_dark < lum_nurse),
                             "darkSigmaSum": float(sum(manifest["materials"]["dark"]["absorptionSigmaA"])),
                             "nurseSigmaSum": float(sum(manifest["materials"]["nurse"]["absorptionSigmaA"]))}
    json.dump(results, open(args.out, "w"), indent=1)
    print(f"WROTE {args.out}")


if __name__ == "__main__":
    main()
