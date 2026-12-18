#!/usr/bin/env python3
"""A37 clinic measure: rendered phase8 ladder on the frozen nurse clinic.

Crown metrics use the FULL prescribed box x540:700,y327:423 (95 signed row
diffs) with trough search over valid smoothing endpoints (rows 329..420,
five-row smoothing) plus full-domain minimum, the expanded x540:700,
y327:480 profile, four 40px strips with their own P95/bin8 and largest
6-20px row/column spectral peaks, reconstruction (indirect*sumAp vs
secondary), anchor permutation diffs, fresh-reload repeat noise, and
diffs vs A35 original / rejected C1 references. Usage:
  a37-measure.py E CLINIC_DIR REPEAT_DIR(or -) REPO_ROOT STORE_ROOT
Writes E/measure-a37.json. Fail-closed on missing mandatory artifacts.
"""
import hashlib
import importlib.util
import json
import pathlib
import sys

import cv2
import numpy as np

E = pathlib.Path(sys.argv[1])
CLINIC = pathlib.Path(sys.argv[2])
REPEAT = pathlib.Path(sys.argv[3]) if sys.argv[3] != "-" else None
ROOT = pathlib.Path(sys.argv[4])
STORE = pathlib.Path(sys.argv[5])
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A32)
LUMW = A32.LUMW
ART = {}
result = {"artifacts": ART, "clinicDir": str(CLINIC), "repeatDir": str(REPEAT) if REPEAT else None}


def need(p, label):
    return A32.need(p, label, ART)


def sha256(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()


def load_rt(path, label):
    p = need(path, label)
    raw = np.fromfile(p, dtype=np.uint16)
    img = raw.view(np.float16).reshape(1000, 1280, 4).astype(np.float32)
    return np.flipud(img).copy()


def lum_of(rgb):
    return rgb @ LUMW


def profile_metrics(reg, y0, label):
    """reg: (H,W) luminance sub-image. Row-diff P95/bin8/spectra + troughs."""
    rowmean = reg.mean(axis=1)
    n = len(rowmean)
    d = np.diff(rowmean)
    nd = len(d)
    F = np.fft.rfft(d)
    bin8 = float(2 * np.abs(F[8]) / nd) if nd > 8 else None
    # largest 6-20px row peaks: bin k has period nd/k in [6,20]
    row_bins = {int(k): float(2 * np.abs(F[k]) / nd) for k in range(1, len(F)) if 6 <= nd / k <= 20}
    worst_row = max(row_bins.items(), key=lambda kv: kv[1]) if row_bins else (None, None)
    colmean = reg.mean(axis=0)
    dc = np.diff(colmean)
    nc = len(dc)
    Fc = np.fft.rfft(dc)
    col_bins = {int(k): float(2 * np.abs(Fc[k]) / nc) for k in range(1, len(Fc)) if 6 <= nc / k <= 20}
    worst_col = max(col_bins.items(), key=lambda kv: kv[1]) if col_bins else (None, None)
    # five-row smoothing; valid endpoints exclude the two truncated rows
    k = np.ones(5) / 5.0
    sm_full = np.convolve(rowmean, k, mode="same")
    valid = sm_full[2:-2] if n > 4 else sm_full
    trough_valid = int(np.argmin(valid)) + 2 + y0
    trough_full = int(np.argmin(sm_full)) + y0
    strongest = int(np.argmax(np.abs(d)))
    return {
        "label": label, "nRows": int(n), "p95AbsRowDiff": float(np.percentile(np.abs(d), 95)),
        "bin8Amplitude": bin8, "rowMeans": [float(x) for x in rowmean],
        "signedRowDiffs": [float(x) for x in d],
        "rowPeriod6to20Max": {"bin": worst_row[0], "periodPx": (nd / worst_row[0] if worst_row[0] else None), "amplitude": worst_row[1]},
        "colPeriod6to20Max": {"bin": worst_col[0], "periodPx": (nc / worst_col[0] if worst_col[0] else None), "amplitude": worst_col[1]},
        "rowSpectrum6to20": {str(kk): vv for kk, vv in row_bins.items()},
        "colSpectrum6to20": {str(kk): vv for kk, vv in col_bins.items()},
        "troughRowSmoothedValidEndpoints": trough_valid,
        "troughRowSmoothedFull": trough_full,
        "strongestSignedRowDiff": {"row": int(strongest + y0), "diff": float(d[strongest])},
        "minRowMean": float(rowmean.min()), "minRow": int(int(np.argmin(rowmean)) + y0),
    }


def crown_png(path, label):
    p = need(path, f"crown-{label}")
    L, _ = A32.load_png_lum(p)
    box = L[327:423, 540:700]
    full = profile_metrics(box, 327, label)
    expanded = profile_metrics(L[327:480, 540:700], 327, label + "-expanded327to480")
    strips = {}
    for si, x0 in enumerate((540, 580, 620, 660)):
        strips[f"strip{si}_x{x0}_{x0+40}"] = profile_metrics(L[327:423, x0:x0 + 40], 327, f"{label}-strip{si}")
    return {"label": label, "sha256": sha256(p), "box": full, "expanded": expanded, "strips": strips,
            "p95AbsRowDiff": full["p95AbsRowDiff"], "bin8Amplitude": full["bin8Amplitude"]}


def linear_profile(img_y, fragmask, label):
    reg_y = img_y[327:423, 540:700]
    reg_m = fragmask[327:423, 540:700]
    rows = np.full(96, np.nan)
    counts = np.zeros(96, int)
    for r in range(96):
        m = reg_m[r]
        counts[r] = int(m.sum())
        if m.any():
            rows[r] = float(reg_y[r][m].mean())
    filled = rows.copy()
    ok = ~np.isnan(filled)
    if ok.sum() >= 2 and (~ok).any():
        idx = np.arange(96)
        filled[~ok] = np.interp(idx[~ok], idx[ok], filled[ok])
    d = np.diff(filled)
    sm = np.convolve(filled, np.ones(5) / 5.0, mode="same")
    return {"label": label, "p95AbsRowDiff": float(np.percentile(np.abs(d), 95)),
            "bin8Amplitude": float(2 * np.abs(np.fft.rfft(d)[8]) / 95),
            "troughRowSmoothedValid": int(np.argmin(sm[2:-2]) + 2 + 327),
            "troughRowSmoothedFull": int(np.argmin(sm) + 327),
            "rowMeans96": [None if np.isnan(x) else float(x) for x in rows],
            "meanY": float(np.nanmean(rows)) if ok.any() else None}


def rel_stats(pred, sec, mask, label):
    out = {}
    for ci, ch in enumerate("RGB"):
        a = pred[..., ci][mask].astype(np.float64)
        b = sec[..., ci][mask].astype(np.float64)
        out[ch] = {"l1Rel": float(np.abs(a - b).sum() / np.abs(b).sum()) if np.abs(b).sum() > 0 else None,
                   "maxAbsDiff": float(np.abs(a - b).max()) if a.size else None}
    ay = lum_of(pred)[mask].astype(np.float64)
    by = lum_of(sec)[mask].astype(np.float64)
    sel = by > 1e-5
    out["Y"] = {"l1Rel": float(np.abs(ay - by).sum() / np.abs(by).sum()) if by.size else None,
                "p95Rel": float(np.percentile(np.abs(ay[sel] - by[sel]) / by[sel], 95)) if sel.any() else None,
                "n": int(mask.sum())}
    out["label"] = label
    return out


bench = json.load(open(need(CLINIC / "bench-a37.json", "bench")))
result["benchVariants"] = bench.get("variants", {})
result["lightsSummary"] = bench.get("lights", {})
variants = sorted(bench.get("draws", {}).keys())
if not variants:
    raise AssertionError("no RT draws recorded in bench - refusing")


def rt(variant, channel, required=True):
    p = CLINIC / "rt" / f"{variant}-{channel}.halfbin"
    if required and not p.exists():
        raise AssertionError(f"missing RT {variant}-{channel}")
    return load_rt(p, f"{variant}-{channel}") if p.exists() else None


# Mandatory core draws at single10 (named mode; a36 alias c0 also accepted).
CORE = "single10" if "single10" in bench.get("variants", {}) else "c0"
sec0 = rt(CORE, "secondary")
sec_all0 = rt(CORE, "combined")
ind0 = rt(CORE, "indirect")
sumap = rt(CORE, "sumAp")
mask_img = rt(CORE, "mask")
frag0 = (sec_all0[..., 3] > 0.5) & (sec0[..., 3] > 0.5) & (ind0[..., 3] > 0.5)
mask_y = lum_of(mask_img[..., :3])
dens_count = cv2.blur(frag0.astype(np.float32), (3, 3)) * 9
dense0 = frag0 & (mask_y > 0.5) & (dens_count >= 7)
crown_box = np.zeros(frag0.shape, bool)
crown_box[327:423, 540:700] = True
result["masks"] = {"frag": int(frag0.sum()), "dense": int(dense0.sum()),
                   "fragCrown": int((frag0 & crown_box).sum()), "denseCrown": int((dense0 & crown_box).sum())}
print("masks", result["masks"])

# Reconstruction per variant with indirect+secondary captures.
recon = {}
for v in variants:
    ind = rt(v, "indirect", required=False)
    sec = rt(v, "secondary", required=False)
    if ind is None or sec is None:
        continue
    frag = frag0 & (ind[..., 3] > 0.5) & (sec[..., 3] > 0.5)
    pred = ind[..., :3] * sumap[..., :3]
    recon[v] = {
        "dense": rel_stats(pred, sec[..., :3], dense0 & frag, f"{v}-dense"),
        "crownFrag": rel_stats(pred, sec[..., :3], frag & crown_box, f"{v}-crown"),
        "allFrag": rel_stats(pred, sec[..., :3], frag, f"{v}-allfrag"),
        "nFrag": int(frag.sum()),
    }
result["reconstruction"] = recon

# Crown PNG metrics for every captured variant PNG present.
crown_pngs = {}
png_dir = CLINIC / "png"
for pf in sorted(png_dir.glob("*-combined.png")):
    label = pf.name[: -len("-combined.png")]
    if label in ("direct", "secondary"):
        continue
    crown_pngs[label] = crown_png(pf, label)
result["crownPng"] = crown_pngs
for lab, m in crown_pngs.items():
    print("crownPNG", lab, "P95", round(m["p95AbsRowDiff"], 4), "bin8", round(m["bin8Amplitude"] or 0, 4),
          "troughValid", m["box"]["troughRowSmoothedValidEndpoints"], "troughFull", m["box"]["troughRowSmoothedFull"])

# Linear crown profiles (RT secondary/indirect) per available variant.
lin = {}
for v in variants:
    lin[v] = {}
    for ch in ("secondary", "indirect", "combined"):
        img = rt(v, ch, required=False)
        if img is not None:
            lin[v][ch] = linear_profile(lum_of(img[..., :3]), frag0, f"{v}-{ch}")
result["crownLinear"] = lin

# Anchor permutation: phase8 vs phase8anchor PNG + RT secondary at fragments.
if "phase8" in crown_pngs and "phase8anchor" in crown_pngs:
    La, _ = A32.load_png_lum(need(CLINIC / "png/phase8-combined.png", "anchor-a"))
    Lb, _ = A32.load_png_lum(need(CLINIC / "png/phase8anchor-combined.png", "anchor-b"))
    d = np.abs(La - Lb)
    sec_a = rt("phase8", "secondary", required=False)
    sec_b = rt("phase8anchor", "secondary", required=False)
    frame_pos = rt(CORE, "framePos", required=False)
    fine = None
    bdiag = bench["variants"][CORE]["diagnostics"]
    dg = bdiag.get("densityGrid") if isinstance(bdiag, dict) else None
    if dg and frame_pos is not None and sec_a is not None and sec_b is not None:
        lo = np.array(dg["min"], dtype=np.float64)
        hi = lo + np.array([dg["nx"], dg["ny"], dg["nz"]], dtype=np.float64) * dg["cellM"]
        # interior = inside fine domain shrunk by one fine cell (5mm shell excluded)
        pos = frame_pos[..., :3][frag0].astype(np.float64)
        inside = np.all((pos >= lo + 0.005) & (pos <= hi - 0.005), axis=1)
        ya = lum_of(sec_a[..., :3])[frag0].astype(np.float64)
        yb = lum_of(sec_b[..., :3])[frag0].astype(np.float64)
        fine = {"nFrag": int(len(pos)), "nInterior": int(inside.sum()),
                "rtSecondaryYmaxAbsDiffInterior": float(np.abs(ya[inside] - yb[inside]).max()) if inside.any() else None,
                "rtSecondaryYl1RelInterior": float(np.abs(ya[inside] - yb[inside]).sum() / max(np.abs(ya[inside]).sum(), 1e-30)) if inside.any() else None}
    result["anchorComparison"] = {
        "pngDenseMedian": float(np.median(d[dense0])), "pngDenseP95": float(np.percentile(d[dense0], 95)),
        "pngDenseMax": float(d[dense0].max()), "pngCrownMedian": float(np.median(d[crown_box & dense0])),
        "pngCrownP95": float(np.percentile(d[crown_box & dense0], 95)), "rt": fine,
    }
    print("anchor", result["anchorComparison"])

# Repeat noise (fresh reload dir, same variant set subset recorded by its bench).
if REPEAT is not None and (REPEAT / "bench-a37.json").exists():
    rbench = json.load(open(REPEAT / "bench-a37.json"))
    rep = {"variants": sorted(rbench.get("variants", {}).keys())}
    for v in rep["variants"]:
        a_png = CLINIC / "png" / f"{v}-combined.png"
        b_png = REPEAT / "png" / f"{v}-combined.png"
        if a_png.exists() and b_png.exists():
            La, _ = A32.load_png_lum(a_png)
            Lb, _ = A32.load_png_lum(b_png)
            dd = np.abs(La - Lb)
            rep[v] = {"pngDenseMedian": float(np.median(dd[dense0])), "pngDenseP95": float(np.percentile(dd[dense0], 95)),
                      "pngDenseMax": float(dd[dense0].max())}
    result["repeatNoise"] = rep
    print("repeat", rep)
else:
    result["repeatNoise"] = {"missing": True}

# Diffs vs A35 original + rejected C1 (ladder) on the dense mask.
def png_diff_stats(ref_path, label):
    if not pathlib.Path(ref_path).exists():
        return {"missing": str(ref_path)}
    Lr, _ = A32.load_png_lum(ref_path)
    Lc, _ = A32.load_png_lum(CLINIC / "png/phase8-combined.png")
    dd = np.abs(Lc - Lr)
    return {"label": label, "refSha256": sha256(ref_path),
            "denseMedian": float(np.median(dd[dense0])), "denseP95": float(np.percentile(dd[dense0], 95)),
            "denseP99": float(np.percentile(dd[dense0], 99)), "denseMax": float(dd[dense0].max()),
            "crownMedian": float(np.median(dd[crown_box & dense0])), "crownP95": float(np.percentile(dd[crown_box & dense0], 95))}


result["vsA35Original"] = png_diff_stats(STORE / "r35/clinic-nurse-a35final/d0.75-profile_p-strand.png", "a35-original")
result["vsC1Ladder"] = png_diff_stats(STORE / "r36/clinic-nurse-a36/png/c1-combined.png", "c1-ladder")
result["vsC1Wrapper"] = png_diff_stats(STORE / "r36/clinic-nurse-a36cand/d0.75-profile_p-strand.png", "c1-wrapper")

# Dark repeat (fresh reload, wrapper path): phase8 dark vs its repeat.
_dark_a = E / "clinic-nurse-a37phase8-dark/d0.75-profile_p-strand.png"
_dark_b = E / "clinic-nurse-a37phase8-dark-repeat/d0.75-profile_p-strand.png"
if _dark_a.exists() and _dark_b.exists():
    La, _ = A32.load_png_lum(_dark_a)
    Lb, _ = A32.load_png_lum(_dark_b)
    dd = np.abs(La - Lb)
    result["darkRepeatNoise"] = {
        "denseMedian": float(np.median(dd[dense0])), "denseP95": float(np.percentile(dd[dense0], 95)),
        "denseP99": float(np.percentile(dd[dense0], 99)), "denseMax": float(dd[dense0].max()),
        "crownMedian": float(np.median(dd[crown_box & dense0])), "crownP95": float(np.percentile(dd[crown_box & dense0], 95)),
    }
    print("darkRepeat", result["darkRepeatNoise"])

# Dark crown (encounter wrapper PNGs) when present in r37 evidence root.
for label, rel in (("darkPhase8Wrapper", "clinic-nurse-a37phase8-dark/d0.75-profile_p-strand.png"),
                   ("origPhase8Wrapper", "clinic-nurse-a37phase8/d0.75-profile_p-strand.png"),
                   ("darkSingle10Wrapper", "clinic-nurse-a37-dark-s10/d0.75-profile_p-strand.png")):
    p = E / rel
    if p.exists():
        ART[label] = {"path": str(p), "sha256": sha256(p)}
        m = crown_png(p, label)
        result[label] = m
        print(label, "P95", m["p95AbsRowDiff"], "bin8", m["bin8Amplitude"])

out_path = E / "measure-a37.json"
with open(out_path, "w") as fh:
    json.dump(result, fh, indent=1)
print("WROTE", out_path)
