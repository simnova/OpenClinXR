#!/usr/bin/env python3
"""A22 S4: compare legacy three / advanced three / Cycles on identical
camera rectangles. Masks are each engine's own hair-only coverage
(Cycles cov>0.5 primary; flat-ID hair secondary; legacy shipped flat-ID;
advanced flat yellow through AgX). Interior photometry uses the
intersection of the compared engine's mask with the Cycles coverage mask,
so missing fibres cannot improve the colour score (coverage reported
separately). Display-space PNG bytes (AgX for advanced+Cycles; legacy is
the r21 ACESFilmic control — noted in output).

Usage: measure_matches.py --evidence-dir E --out OUT.json
"""
import argparse, json
from pathlib import Path
import numpy as np
from PIL import Image

E_DEFAULT = "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r22"


def load(p):
    return np.asarray(Image.open(p).convert("RGB")).astype(np.float64)


def lum(rgb):
    return 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]


def adv_mask(rgb):
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    return (g > 50) & (((r + g) / 2 - b) > 25)


def legacy_mask(rgb):
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    return (r > 180) & (g > 180) & (b < 90)


def cyc_cov(rgb):
    return rgb[:, :, 0] > 128


def cyc_id_hair(rgb):
    return (rgb[:, :, 0] > 200) & (rgb[:, :, 1] > 200) & (rgb[:, :, 2] < 100)


def iou_ratio(a, m):
    inter = int((a & m).sum()); union = int((a | m).sum())
    return {"px": int(a.sum()), "refPx": int(m.sum()),
            "coverageRatio": float(a.sum() / max(m.sum(), 1)),
            "iou": float(inter / max(union, 1))}


def stats(rgb, mask):
    if mask.sum() < 10:
        return {"n": int(mask.sum())}
    L = lum(rgb)[mask]
    C = rgb[mask].mean(axis=0)
    return {"n": int(mask.sum()),
            "lumP10": float(np.percentile(L, 10)), "lumP50": float(np.percentile(L, 50)),
            "lumP90": float(np.percentile(L, 90)),
            "meanRGB": [float(v) for v in C],
            "blackClipFrac": float((L < 8).mean()),
            "highlightClipFrac": float((L > 248).mean())}


def colour_error(rgb, ref, mask):
    if mask.sum() < 10:
        return {}
    d = rgb[mask] - ref[mask]
    return {"rmsePerChannel": [float(np.sqrt((d[:, k] ** 2).mean())) for k in range(3)],
            "meanAbsPerChannel": [float(np.abs(d[:, k]).mean()) for k in range(3)],
            "meanLumDiff": float(lum(rgb)[mask].mean() - lum(ref)[mask].mean())}


def erode(m, iters=2):
    out = m.copy()
    for _ in range(iters):
        p = np.pad(out, 1)
        out = p[1:-1, 1:-1] & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
    return out


def dilate(m, iters=2):
    out = m.copy()
    for _ in range(iters):
        p = np.pad(out, 1)
        out = p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
    return out


def pair(E, slug, cam, cyc_dir):
    out = {"subject": slug, "camera": cam}
    cyc = load(f"{E}/{cyc_dir}/beauty/{cam}-s0.png")
    cov = cyc_cov(load(f"{E}/{cyc_dir}/masks/{cam}-cov.png"))
    idh = cyc_id_hair(load(f"{E}/{cyc_dir}/masks/{cam}-id.png"))
    adv = load(f"{E}/cap-advanced-{slug}-{cam}/advanced-{slug}-{cam}.png")
    advm = adv_mask(load(f"{E}/cap-advanced-mask-{slug}-{cam}/advanced-mask-{slug}-{cam}.png"))
    leg = load(f"{E}/cap-legacy-{slug}-{cam}/legacy-{slug}-{cam}.png")
    legm_path = Path(f"{E}/cap-legacy-mask-{slug}-{cam}/legacy-mask-{slug}-{cam}.png")
    out["cyclesCovPx"] = int(cov.sum()); out["cyclesIdHairPx"] = int(idh.sum())
    out["advancedVsCov"] = iou_ratio(advm, cov)
    out["advancedVsId"] = iou_ratio(advm, idh)
    inter_a = advm & cov
    out["advancedInterior"] = stats(adv, inter_a)
    out["advancedColourVsCycles"] = colour_error(adv, cyc, inter_a)
    out["cyclesInteriorOnAdvInter"] = stats(cyc, inter_a)
    if legm_path.exists():
        legm = legacy_mask(load(legm_path))
        out["legacyVsCov"] = iou_ratio(legm, cov)
        out["legacyVsId"] = iou_ratio(legm, idh)
        inter_l = legm & cov
        out["legacyInterior"] = stats(leg, inter_l)
        out["legacyColourVsCycles"] = colour_error(leg, cyc, inter_l)
        out["cyclesInteriorOnLegInter"] = stats(cyc, inter_l)
    # regions from cov bbox: crown top quartile rows, lower quartile, silhouette ring
    ys, xs = np.where(cov)
    y0, y1 = ys.min(), ys.max()
    crown = cov.copy(); crown[int(y0 + 0.25 * (y1 - y0)):, :] = False
    lower = cov.copy(); lower[:int(y1 - 0.25 * (y1 - y0)), :] = False
    ring = dilate(cov, 3) & ~erode(cov, 3)
    for rname, rmask in (("crown", crown), ("lower", lower), ("silhouetteRing", ring)):
        m = rmask & advm
        out[f"region_{rname}"] = {
            "advancedMeanLum": float(lum(adv)[m].mean()) if m.sum() > 10 else None,
            "cyclesMeanLum": float(lum(cyc)[m].mean()) if m.sum() > 10 else None,
            "legacyMeanLum": float(lum(leg)[m].mean()) if m.sum() > 10 else None,
            "n": int(m.sum())}
    # non-hair calibration on flat-ID skin/clothing eroded (advanced vs cycles; legacy ACES noted)
    idrgb = load(f"{E}/{cyc_dir}/masks/{cam}-id.png")
    skin = erode((idrgb[:, :, 0] > 200) & (idrgb[:, :, 1] < 100) & (idrgb[:, :, 2] < 100))
    cloth = erode((idrgb[:, :, 2] > 200) & (idrgb[:, :, 0] < 100))
    out["calibration"] = {}
    for nm, mm in (("skin", skin), ("clothing", cloth)):
        if mm.sum() > 100:
            out["calibration"][nm] = {
                "cyclesMeanLum": float(lum(cyc)[mm].mean()),
                "advancedMeanLum": float(lum(adv)[mm].mean()),
                "advancedRatio": float(lum(adv)[mm].mean() / lum(cyc)[mm].mean()),
                "legacyMeanLum": float(lum(leg)[mm].mean()),
                "legacyRatio": float(lum(leg)[mm].mean() / lum(cyc)[mm].mean()),
                "n": int(mm.sum())}
    return out


def ablation(E, slug, cam, cyc_dir):
    cov = cyc_cov(load(f"{E}/{cyc_dir}/masks/{cam}-cov.png"))
    advm = adv_mask(load(f"{E}/cap-advanced-mask-{slug}-{cam}/advanced-mask-{slug}-{cam}.png"))
    inter = advm & cov
    base = load(f"{E}/cap-advanced-{slug}-{cam}/advanced-{slug}-{cam}.png")
    res = {"subject": slug, "camera": cam, "nInterior": int(inter.sum()),
           "baseMeanLum": float(lum(base)[inter].mean())}
    for mode in ("advanced-noshadow", "advanced-notrans"):
        p = Path(f"{E}/cap-{mode}-{slug}-{cam}/{mode}-{slug}-{cam}.png")
        if not p.exists():
            continue
        img = load(p)
        d = lum(img)[inter] - lum(base)[inter]
        res[mode] = {"meanLum": float(lum(img)[inter].mean()),
                     "meanDeltaVsBase": float(d.mean()),
                     "fracChangedGt10": float((np.abs(d) > 10).mean())}
    return res


def seed_check(E, slug, cam, cyc_dir, cyc1_dir):
    cov = cyc_cov(load(f"{E}/{cyc_dir}/masks/{cam}-cov.png"))
    ys, xs = np.where(cov)
    # representative crop: central hair bbox quadrant
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    cy, cx = (y0 + y1) // 2, (x0 + x1) // 2
    crop = np.s_[max(cy - 100, 0):cy + 100, max(cx - 100, 0):cx + 100]
    a = load(f"{E}/{cyc_dir}/beauty/{cam}-s0.png")[crop]
    b = load(f"{E}/{cyc1_dir}/beauty/{cam}-s1.png")[crop]
    return {"subject": slug, "camera": cam, "crop": [int(cy - 100), int(cx - 100)],
            "meanLumS0": float(lum(a).mean()), "meanLumS1": float(lum(b).mean()),
            "relDiffPct": float(100 * abs(lum(a).mean() - lum(b).mean()) / lum(a).mean()),
            "rmse": float(np.sqrt(((a - b) ** 2).mean()))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence-dir", default=E_DEFAULT)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    E = args.evidence_dir
    pairs = [
        ("nurse", "head_rear34", "cycles-nurse"),
        ("nurse", "profile_p", "cycles-nurse"),
        ("robert", "crown", "cycles-robert"),
        ("robert", "head_rear34", "cycles-robert"),
    ]
    result = {"pairs": [pair(E, s, c, d) for s, c, d in pairs],
              "ablations": [ablation(E, "nurse", "head_rear34", "cycles-nurse"),
                            ablation(E, "robert", "crown", "cycles-robert")],
              "seedConvergence": [seed_check(E, "nurse", "head_rear34", "cycles-nurse", "cycles-nurse-s1"),
                                  seed_check(E, "robert", "crown", "cycles-robert", "cycles-robert-s1")]}
    json.dump(result, open(args.out, "w"), indent=1)
    for p in result["pairs"]:
        a = p["advancedVsCov"]; l = p.get("legacyVsCov", {})
        ai = p["advancedInterior"]; ci = p.get("cyclesInteriorOnAdvInter", {})
        print(f"{p['subject']}/{p['camera']}: advIoU={a['iou']:.4f} advRatio={a['coverageRatio']:.4f} "
              f"legIoU={l.get('iou', float('nan')):.4f} legRatio={l.get('coverageRatio', float('nan')):.4f} "
              f"advLumP50={ai.get('lumP50')} cycLumP50={ci.get('lumP50')}")
    print("ablations", json.dumps(result["ablations"], indent=1))
    print("seeds", json.dumps(result["seedConvergence"], indent=1))
    print(f"WROTE {args.out}")


if __name__ == "__main__":
    main()
