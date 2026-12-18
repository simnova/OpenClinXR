#!/usr/bin/env python3
"""A36 measurement: rendered secondary-field ladder on the frozen nurse clinic.

Sections (all denominators recorded):
  - RT linear reconstruction: indirect(captured dbg20) * sumAp(dbg21) vs
    secondary-only beauty (mode 2) per variant, over fragment/dense/crown masks.
  - Additive: direct(mode1)+secondary(mode2) vs combined(mode3) at C0/C1.
  - Crown PNG spectra (A35 estimators) per variant + linear crown profiles
    from RT secondary/indirect with trough location.
  - Repeat noise (fresh reload) on matched masks + crown box (PNG + RT).
  - A35 equivalence of the C0 PNG (sha + diff stats).
  - Source accounting (if source-accounting-a36.json present): per-light
    fields sampled at the captured frame positions, summed vs the captured
    secondary; per-light crown-gradient ranking; eight-phase averaged field
    at fragment level.

Usage: a36-measure.py EVIDENCE_DIR(r36) CLINIC_DIR REPEAT_DIR(or -) REPO_ROOT STORE_ROOT
Fail-closed on missing artifacts; repeat/source sections record "missing" explicitly.
"""
import glob, hashlib, importlib.util, json, pathlib, sys
import cv2
import numpy as np

E = pathlib.Path(sys.argv[1]); CLINIC = pathlib.Path(sys.argv[2])
REPEAT = pathlib.Path(sys.argv[3]) if sys.argv[3] != "-" else None
ROOT = pathlib.Path(sys.argv[4]); STORE = pathlib.Path(sys.argv[5])
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)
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
    return np.flipud(img).copy()  # bottom-origin -> top-origin rows

def lum_of(rgb):
    return rgb @ LUMW

def rel_stats(pred, sec, mask, label):
    """pred/sec: HxWx3 float32. Returns L1-relative per channel + median pixel rel."""
    out = {}
    for ci, ch in enumerate("RGB"):
        a = pred[..., ci][mask].astype(np.float64); b = sec[..., ci][mask].astype(np.float64)
        denom = np.abs(b).sum()
        out[ch] = {"l1Rel": float(np.abs(a - b).sum() / denom) if denom > 0 else None,
                   "maxAbsDiff": float(np.abs(a - b).max()) if a.size else None}
    ay = lum_of(pred)[mask].astype(np.float64); by = lum_of(sec)[mask].astype(np.float64)
    sel = by > 1e-5
    out["Y"] = {"l1Rel": float(np.abs(ay - by).sum() / np.abs(by).sum()) if by.size else None,
                "medianRel": float(np.median(np.abs(ay[sel] - by[sel]) / by[sel])) if sel.any() else None,
                "p95Rel": float(np.percentile(np.abs(ay[sel] - by[sel]) / by[sel], 95)) if sel.any() else None,
                "n": int(mask.sum()), "nY": int(sel.sum())}
    out["label"] = label
    return out

def crown_metrics_png(path, label):
    p = need(path, f"crown-{label}")
    L, _ = A32.load_png_lum(p)
    reg = L[327:423, 540:700]
    rowmean = reg.mean(axis=1)
    d = np.diff(rowmean)
    p95 = float(np.percentile(np.abs(d), 95))
    F = np.fft.rfft(d)
    bin8 = float(2 * np.abs(F[8]) / 95)
    rowspec = {int(k): float(2 * np.abs(F[k]) / 95) for k in range(5, 17)}
    colmean = reg.mean(axis=0)
    dc = np.diff(colmean)
    Fc = np.fft.rfft(dc)
    colspec = {int(k): float(2 * np.abs(Fc[k]) / 159) for k in range(8, 27)}
    worst_row = max(rowspec.items(), key=lambda kv: kv[1])
    worst_col = max(colspec.items(), key=lambda kv: kv[1])
    # strongest signed row transition + smoothed trough location (rows 327..422)
    sm = np.convolve(rowmean, np.ones(5) / 5, mode="same")
    trough_local = int(np.argmin(sm[360 - 327:396 - 327])) + (360 - 327)
    return {"label": label, "sha256": sha256(p), "p95AbsRowDiff": p95, "bin8Amplitude": bin8,
            "signedRowDiffs95": [float(x) for x in d], "rowMeans96": [float(x) for x in rowmean],
            "rowPeriod6to20Max": {"bin": worst_row[0], "periodPx": 95 / worst_row[0], "amplitude": worst_row[1]},
            "colPeriod6to20Max": {"bin": worst_col[0], "periodPx": 159 / worst_col[0], "amplitude": worst_col[1]},
            "rowSpectrum": rowspec, "colSpectrum": colspec,
            "strongestSignedRowDiff": {"row": int(np.argmax(np.abs(d))) + 327, "diff": float(d[int(np.argmax(np.abs(d)))]),
                                       "rows370to383": [float(x) for x in d[370 - 327:384 - 327]]},
            "troughRowSmoothed360to395": int(trough_local + 327)}

def linear_profile(img_y, fragmask, label):
    """Row means over the crown box among fragment pixels; NaN rows kept explicit."""
    reg_y = img_y[327:423, 540:700]; reg_m = fragmask[327:423, 540:700]
    rows = np.full(96, np.nan); counts = np.zeros(96, int)
    for r in range(96):
        m = reg_m[r]
        counts[r] = int(m.sum())
        if m.any(): rows[r] = float(reg_y[r][m].mean())
    # fill NaN rows by neighbour mean for diff stats but record nFilled
    filled = rows.copy()
    n_nan = int(np.isnan(filled).sum())
    idx = np.arange(96)
    ok = ~np.isnan(filled)
    if ok.sum() >= 2:
        filled[~ok] = np.interp(idx[~ok], idx[ok], filled[ok])
    d = np.diff(filled)
    sm = np.convolve(filled, np.ones(5) / 5, mode="same")
    trough = int(np.argmin(sm[360 - 327:396 - 327])) + 360
    return {"label": label, "rowMeans96": [None if np.isnan(x) else float(x) for x in rows],
            "rowFragCounts96": [int(x) for x in counts], "nNanRowsFilled": n_nan,
            "p95AbsRowDiff": float(np.percentile(np.abs(d), 95)),
            "bin8Amplitude": float(2 * np.abs(np.fft.rfft(d)[8]) / 95),
            "signedRowDiffs95": [float(x) for x in d],
            "strongestSignedRowDiff": {"row": int(np.argmax(np.abs(d))) + 327, "diff": float(d[int(np.argmax(np.abs(d)))])},
            "troughRowSmoothed360to395": trough,
            "meanY": float(np.nanmean(rows)) if ok.any() else None}

bench = json.load(open(need(CLINIC / "bench-a36.json", "bench")))
result["benchVariants"] = bench.get("variants", {})
result["lightsSummary"] = bench.get("lights", {})

variants = sorted(bench.get("draws", {}).keys())
if not variants:
    raise AssertionError("no RT draws recorded in bench — refusing")
def rt(variant, channel, required=True):
    p = CLINIC / "rt" / f"{variant}-{channel}.halfbin"
    if required and not p.exists():
        raise AssertionError(f"missing RT {variant}-{channel}")
    return load_rt(p, f"{variant}-{channel}") if p.exists() else None

c0_combined = rt("c0", "combined"); c0_direct = rt("c0", "direct"); c0_sec = rt("c0", "secondary")
c0_ind = rt("c0", "indirect"); c0_sumap = rt("c0", "sumAp"); c0_framepos = rt("c0", "framePos")
c0_mask = rt("c0", "mask"); c0_cov = rt("c0", "coverage"); c0_depth = rt("c0", "viewDepth"); c0_uv = rt("c0", "uvw")
frag0 = (c0_combined[..., 3] > 0.5) & (c0_sec[..., 3] > 0.5) & (c0_ind[..., 3] > 0.5)
mask_y = lum_of(c0_mask[..., :3])
dens_count = cv2.blur(frag0.astype(np.float32), (3, 3)) * 9
dense0 = frag0 & (mask_y > 0.5) & (dens_count >= 7)
crown_box = np.zeros(frag0.shape, bool); crown_box[327:423, 540:700] = True
result["masks"] = {"fragC0": int(frag0.sum()), "denseC0": int(dense0.sum()),
                   "fragCrown": int((frag0 & crown_box).sum()), "denseCrown": int((dense0 & crown_box).sum())}
print("masks", result["masks"])

# ---------- reconstruction per variant ----------
recon = {}
for v in variants:
    ind = rt(v, "indirect"); sec = rt(v, "secondary")
    frag = frag0 & (ind[..., 3] > 0.5) & (sec[..., 3] > 0.5)
    dense = dense0 & frag
    pred = ind[..., :3] * c0_sumap[..., :3]
    recon[v] = {
        "dense": rel_stats(pred, sec[..., :3], dense, f"{v}-dense"),
        "crownFrag": rel_stats(pred, sec[..., :3], frag & crown_box, f"{v}-crown"),
        "allFrag": rel_stats(pred, sec[..., :3], frag, f"{v}-allfrag"),
        "nFrag": int(frag.sum()), "nDense": int(dense.sum()),
    }
    if v == "c0":
        sec22 = rt("c0", "secDbg22")
        recon[v]["secDbg22vsSecondaryMode2"] = rel_stats(sec22[..., :3], sec[..., :3], frag, "c0-secdbg22")
        recon[v]["additiveDirectPlusSecVsCombined"] = rel_stats(c0_direct[..., :3] + sec[..., :3], c0_combined[..., :3], frag, "c0-additive")
    if v == "c1":
        comb1 = rt("c1", "combined"); dir1 = rt("c1", "direct")
        recon[v]["additiveDirectPlusSecVsCombined"] = rel_stats(dir1[..., :3] + sec[..., :3], comb1[..., :3], frag, "c1-additive")
        recon[v]["directVsC0Direct"] = rel_stats(dir1[..., :3], c0_direct[..., :3], frag, "c1direct-vsc0")
    print("recon", v, "denseY l1rel", recon[v]["dense"]["Y"]["l1Rel"], "medianRel", recon[v]["dense"]["Y"]["medianRel"],
          "crownY l1rel", recon[v]["crownFrag"]["Y"]["l1Rel"])
result["reconstruction"] = recon

# ---------- crown PNG + linear profiles ----------
crown_png = {}
for v in variants:
    p = CLINIC / "png" / f"{v}-combined.png"
    if p.exists():
        crown_png[v] = crown_metrics_png(p, v)
        print("crownPNG", v, "P95", round(crown_png[v]["p95AbsRowDiff"], 3), "bin8", round(crown_png[v]["bin8Amplitude"], 3),
              "trough", crown_png[v]["troughRowSmoothed360to395"])
for nm in ("direct", "secondary"):
    p = CLINIC / "png" / f"c0-{nm}.png"
    if p.exists():
        crown_png[f"c0-{nm}"] = crown_metrics_png(p, f"c0-{nm}")
result["crownPng"] = crown_png

lin_prof = {}
for v in variants:
    sec = rt(v, "secondary"); ind = rt(v, "indirect")
    frag = frag0 & (sec[..., 3] > 0.5)
    lin_prof[v] = {
        "secondary": linear_profile(lum_of(sec[..., :3]), frag, f"{v}-secondary"),
        "indirect": linear_profile(lum_of(ind[..., :3]), frag & (ind[..., 3] > 0.5), f"{v}-indirect"),
    }
    if v == "c0":
        lin_prof[v]["sumAp"] = linear_profile(lum_of(c0_sumap[..., :3]), frag, "c0-sumAp")
        lin_prof[v]["combined"] = linear_profile(lum_of(c0_combined[..., :3]), frag, "c0-combined")
        lin_prof[v]["direct"] = linear_profile(lum_of(c0_direct[..., :3]), frag, "c0-direct")
    print("linProf", v, "secP95", round(lin_prof[v]["secondary"]["p95AbsRowDiff"], 6),
          "indP95", round(lin_prof[v]["indirect"]["p95AbsRowDiff"], 6),
          "secTrough", lin_prof[v]["secondary"]["troughRowSmoothed360to395"])
result["crownLinearProfiles"] = lin_prof

# fragment physical positions in the transition band (for sheet/coordinate plot)
band = np.zeros(frag0.shape, bool); band[370:384, 540:700] = True
bandmask = frag0 & band
fp = c0_framepos[..., :3][bandmask]
rows_band = np.nonzero(bandmask)[0]
result["transitionBandFramePos"] = {
    "n": int(bandmask.sum()),
    "framePosMean": [float(x) for x in fp.mean(axis=0)] if len(fp) else None,
    "framePosMin": [float(x) for x in fp.min(axis=0)] if len(fp) else None,
    "framePosMax": [float(x) for x in fp.max(axis=0)] if len(fp) else None,
    "corrRowVsFrameAxis": [float(np.corrcoef(rows_band, fp[:, a])[0, 1]) if len(fp) > 2 else None for a in range(3)],
    "sampleRows": [{"row": int(r), "framePos": [float(x) for x in c0_framepos[r, int(np.nonzero(bandmask[r])[0][0])][:3]] if bandmask[r].any() else None} for r in range(370, 384)],
}
# uvw consistency: captured uvw (C0) vs analytic from framePos + bench grid
g0 = bench["variants"]["c0"]["grid"]
gv = np.array([g0["min"][a] for a in range(3)])
size0 = np.array([g0["nx"] * g0["cellM"], g0["ny"] * g0["cellM"], g0["nz"] * g0["cellM"]], dtype=np.float64)
uvw_pred = (c0_framepos[..., :3].astype(np.float64) - gv) / size0
dv = np.abs(uvw_pred[frag0] - c0_uv[..., :3][frag0].astype(np.float64))
result["uvwCheck"] = {"maxAbsDiff": float(dv.max()) if dv.size else None, "medianAbsDiff": float(np.median(dv)) if dv.size else None, "n": int(frag0.sum())}

# ---------- A35 equivalence ----------
a35png = STORE / "r35/clinic-nurse-a35final/d0.75-profile_p-strand.png"
if a35png.exists() and (CLINIC / "png/c0-combined.png").exists():
    La, _ = A32.load_png_lum(a35png); Lb, _ = A32.load_png_lum(CLINIC / "png/c0-combined.png")
    d = np.abs(La - Lb)
    result["a35Equivalence"] = {"shaA35": sha256(a35png), "shaA36C0": sha256(CLINIC / "png/c0-combined.png"),
                                "identical": bool(La.shape == Lb.shape and float(d.max()) == 0.0),
                                "medianAbsDiff": float(np.median(d)), "p95AbsDiff": float(np.percentile(d, 95)), "maxAbsDiff": float(d.max())}
else:
    result["a35Equivalence"] = {"missing": True}

# ---------- repeat noise ----------
if REPEAT is not None and (REPEAT / "png/c0-combined.png").exists():
    La, _ = A32.load_png_lum(CLINIC / "png/c0-combined.png"); Lb, _ = A32.load_png_lum(REPEAT / "png/c0-combined.png")
    d = np.abs(La - Lb)
    rep = {"png": {"denseMedian": float(np.median(d[dense0])), "denseP95": float(np.percentile(d[dense0], 95)),
                   "denseP99": float(np.percentile(d[dense0], 99)), "denseMax": float(d[dense0].max()),
                   "crownMedian": float(np.median(d[crown_box & frag0])), "crownP95": float(np.percentile(d[crown_box & frag0], 95)),
                   "crownP99": float(np.percentile(d[crown_box & dense0], 99)) if (crown_box & dense0).any() else None,
                   "crownMax": float(d[crown_box & frag0].max()),
                   "blackFracA": float((Lb[dense0] < 2).mean()), "blackFracB": float((La[dense0] < 2).mean())}}
    p2 = REPEAT / "rt/c0-secondary.halfbin"
    if p2.exists():
        s2 = load_rt(p2, "repeat-c0-secondary")
        yy = np.abs(lum_of(s2[..., :3]) - lum_of(c0_sec[..., :3]))
        rep["rtSecondaryY"] = {"denseMedian": float(np.median(yy[dense0])), "denseP95": float(np.percentile(yy[dense0], 95)),
                               "denseP99": float(np.percentile(yy[dense0], 99)), "denseMax": float(yy[dense0].max())}
    result["repeatNoise"] = rep
    print("repeat PNG dense median/P95/max", rep["png"]["denseMedian"], rep["png"]["denseP95"], rep["png"]["denseMax"])
else:
    result["repeatNoise"] = {"missing": True}

# ---------- dark repeat noise (A35 production dark vs explicit-10mm repeat) ----------
dark_rep_a = STORE / "r35/clinic-nurse-a35final-dark/d0.75-profile_p-strand.png"
dark_rep_b = E / "clinic-nurse-a36-dark-c0/d0.75-profile_p-strand.png"
if dark_rep_a.exists() and dark_rep_b.exists():
    La, _ = A32.load_png_lum(dark_rep_a); Lb, _ = A32.load_png_lum(dark_rep_b)
    dd = np.abs(La - Lb)
    result["darkRepeatNoise"] = {
        "a35DarkSha256": sha256(dark_rep_a), "repeatDarkSha256": sha256(dark_rep_b),
        "denseMedian": float(np.median(dd[dense0])), "denseP95": float(np.percentile(dd[dense0], 95)),
        "denseP99": float(np.percentile(dd[dense0], 99)), "denseMax": float(dd[dense0].max()),
        "crownMedian": float(np.median(dd[crown_box & dense0])), "crownP95": float(np.percentile(dd[crown_box & dense0], 95)),
        "crownP99": float(np.percentile(dd[crown_box & dense0], 99)), "crownMax": float(dd[crown_box & dense0].max()),
        "fracBelow2A35": float((La[dense0] < 2).mean()), "fracBelow2Repeat": float((Lb[dense0] < 2).mean()),
        "medianYa35": float(np.median(La[dense0])), "medianYRepeat": float(np.median(Lb[dense0])),
    }
    print("darkRepeat dense median/P95/max", result["darkRepeatNoise"]["denseMedian"], result["darkRepeatNoise"]["denseP95"], result["darkRepeatNoise"]["denseMax"])
else:
    result["darkRepeatNoise"] = {"missing": True, "a35": str(dark_rep_a), "repeat": str(dark_rep_b)}

# candidate dark crown (5mm default runs) when present
cand_dark = E / "clinic-nurse-a36cand-dark/d0.75-profile_p-strand.png"
if cand_dark.exists():
    cm = crown_metrics_png(cand_dark, "candidateDark")
    result["crownCandidateDark"] = cm
    print("candidateDark P95", cm["p95AbsRowDiff"], "bin8", cm["bin8Amplitude"])

# ---------- source accounting (fragment sampling) ----------
src_path = E / "source-accounting-a36.json"
def sample_field(field_f32, grid, pos):
    """Trilinear sample matching GL Linear/clamp + CPU sampleTransportMeanAt semantics."""
    dims = np.array([grid["nx"], grid["ny"], grid["nz"]], dtype=np.float64)
    mn = np.array(grid["min"], dtype=np.float64); cell = float(grid["cell"])
    uvw = (pos - mn) / (cell * dims)
    out = np.zeros((pos.shape[0], 3), dtype=np.float64)
    inside = np.all((uvw >= 0) & (uvw <= 1), axis=1)
    coords = np.clip(uvw * dims - 0.5, 0, dims - 1)
    lo = np.floor(coords).astype(int)
    frac = np.where(dims > 1, coords - lo, 0)
    lo = np.minimum(lo, dims.astype(int) - 1)
    vals = field_f32.reshape(grid["nz"], grid["ny"], grid["nx"], 3).astype(np.float64)
    for dz in (0, 1):
        for dy in (0, 1):
            for dx in (0, 1):
                ix = np.minimum(lo[:, 0] + dx, grid["nx"] - 1); iy = np.minimum(lo[:, 1] + dy, grid["ny"] - 1); iz = np.minimum(lo[:, 2] + dz, grid["nz"] - 1)
                w = ((frac[:, 0] if dx else 1 - frac[:, 0]) * (frac[:, 1] if dy else 1 - frac[:, 1]) * (frac[:, 2] if dz else 1 - frac[:, 2]))
                out += w[:, None] * vals[iz, iy, ix]
    out[~inside] = 0.0
    return out

if src_path.exists():
    src = json.load(open(src_path))
    result["sourceCollector"] = {"maxAbsDiffVsProduction": src["collector"]["maxAbsDiffVsProductionBenchBoundary"],
                                 "effective": src["collector"]["effectiveLightCount"], "naive": src["collector"]["naiveLightCount"]}
    pos_dense = c0_framepos[..., :3][dense0].astype(np.float64)
    pos_crown = c0_framepos[..., :3][dense0 & crown_box].astype(np.float64)
    sumap_dense = c0_sumap[..., :3][dense0].astype(np.float64)
    sumap_crown = c0_sumap[..., :3][dense0 & crown_box].astype(np.float64)
    sec_dense = c0_sec[..., :3][dense0].astype(np.float64)
    sec_crown = c0_sec[..., :3][dense0 & crown_box].astype(np.float64)
    # Per-grid secondary captures (same fragment set): C1 sums compare to C1.
    sec_by_grid = {"c0": (sec_dense, sec_crown)}
    c1_sec = rt("c1", "secondary")
    if c1_sec is not None:
        sec_by_grid["c1"] = (c1_sec[..., :3][dense0].astype(np.float64),
                             c1_sec[..., :3][dense0 & crown_box].astype(np.float64))
    src_out = {}
    for glabel in ("c0", "c1"):
        g = src["grids"][glabel]; grid = g["grid"]
        per = []
        sum_resp_dense = np.zeros_like(pos_dense); sum_resp_crown = np.zeros_like(pos_crown)
        for pl in g["perLight"]:
            fpath = E / pl["fieldFile"]
            raw = np.fromfile(fpath, dtype=np.float32)
            half = raw.astype(np.float16).astype(np.float32)  # match GPU half texture encoding
            rd = sample_field(half, grid, pos_dense) * sumap_dense
            rc = sample_field(half, grid, pos_crown) * sumap_crown
            sum_resp_dense += rd; sum_resp_crown += rc
            per.append({"id": pl["id"], "kind": pl["kind"],
                        "denseRespYmean": float((rd @ LUMW).mean()) if len(rd) else None,
                        "crownRespYmean": float((rc @ LUMW).mean()) if len(rc) else None,
                        "energy": pl["energy"]})
        def l1rel(a, b):
            return [float(np.abs(a[:, c] - b[:, c]).sum() / np.abs(b[:, c]).sum()) if np.abs(b[:, c]).sum() > 0 else None for c in range(3)]
        # combined CPU field vs captured indirect (validates the sampler path)
        craw = np.fromfile(E / g["combined"]["fieldFile"], dtype=np.float32).astype(np.float16).astype(np.float32)
        ind_pred_dense = sample_field(craw, grid, pos_dense)
        ind_cap_g = rt(glabel, "indirect")
        ind_cap_dense = ind_cap_g[..., :3][dense0].astype(np.float64) if ind_cap_g is not None else None
        sec_d_g, sec_c_g = sec_by_grid.get(glabel, (sec_dense, sec_crown))
        src_out[glabel] = {
            "grid": grid, "perLight": per,
            "sumVsSecondaryDenseRelPerChannel": l1rel(sum_resp_dense, sec_d_g),
            "sumVsSecondaryCrownRelPerChannel": l1rel(sum_resp_crown, sec_c_g),
            "sumVsC0SecondaryDenseRelPerChannel": l1rel(sum_resp_dense, sec_dense),
            "combinedEnergy": g["combined"]["energy"],
            "perLightInjectedSumRelDiffVsCombined": g.get("perLightInjectedSumRelDiffVsCombined"),
            "cpuCombinedVsCapturedIndirectDenseRel": l1rel(ind_pred_dense, ind_cap_dense) if ind_cap_dense is not None else None,
        }
        print("sources", glabel, "sumVsSec dense rel", src_out[glabel]["sumVsSecondaryDenseRelPerChannel"])
    # per-light crown gradient ranking over the crown fragment set (full frag, C0 grid)
    pos_cf = c0_framepos[..., :3][frag0 & crown_box].astype(np.float64)
    sumap_cf = c0_sumap[..., :3][frag0 & crown_box].astype(np.float64)
    rows_cf = np.nonzero(frag0 & crown_box)[0] - 327
    grid0 = src["grids"]["c0"]["grid"]
    ranking = []
    for pl in src["grids"]["c0"]["perLight"]:
        raw = np.fromfile(E / pl["fieldFile"], dtype=np.float32).astype(np.float16).astype(np.float32)
        resp = sample_field(raw, grid0, pos_cf) * sumap_cf
        ry = resp @ LUMW
        rowmean = np.full(96, np.nan)
        for r in range(96):
            m = rows_cf == r
            if m.any(): rowmean[r] = ry[m].mean()
        ok = ~np.isnan(rowmean)
        filled = np.interp(np.arange(96), np.nonzero(ok)[0], rowmean[ok]) if ok.sum() >= 2 else rowmean
        d = np.diff(filled)
        ranking.append({"id": pl["id"], "kind": pl["kind"], "crownRespYmean": float(np.nanmean(ry)) if len(ry) else None,
                        "crownRowDiffP95": float(np.percentile(np.abs(d), 95)), "rowMeans96": [float(x) for x in filled]})
    ranking.sort(key=lambda r: -r["crownRowDiffP95"])
    src_out["crownGradientRankingC0"] = ranking
    # eight-phase average at fragment level (C0 grid family)
    pos_all = c0_framepos[..., :3][frag0].astype(np.float64)
    sumap_all = c0_sumap[..., :3][frag0].astype(np.float64)
    rows_all = np.nonzero(frag0 & crown_box)[0]
    crown_sel = np.nonzero(crown_box[frag0])[0]
    avg_resp = np.zeros((len(pos_all), 3))
    phase_profiles = {}
    for slabel, sg in src["grids"].items():
        if not (slabel == "c0" or slabel.startswith("s")):
            continue
        raw = np.fromfile(E / sg["combined"]["fieldFile"], dtype=np.float32).astype(np.float16).astype(np.float32)
        resp = sample_field(raw, sg["grid"], pos_all) * sumap_all
        avg_resp += resp / 8.0
        ry = (resp @ LUMW)[crown_sel]
        rr = rows_all - 327
        rowmean = np.full(96, np.nan)
        for r in range(96):
            m = rr == r
            if m.any(): rowmean[r] = ry[m].mean()
        ok = ~np.isnan(rowmean)
        filled = np.interp(np.arange(96), np.nonzero(ok)[0], rowmean[ok]) if ok.sum() >= 2 else rowmean
        phase_profiles[slabel] = {"p95AbsRowDiff": float(np.percentile(np.abs(np.diff(filled)), 95)),
                                  "rowMeans96": [float(x) for x in filled]}
    ry = (avg_resp @ LUMW)[crown_sel]
    rr = rows_all - 327
    rowmean = np.full(96, np.nan)
    for r in range(96):
        m = rr == r
        if m.any(): rowmean[r] = ry[m].mean()
    ok = ~np.isnan(rowmean)
    filled = np.interp(np.arange(96), np.nonzero(ok)[0], rowmean[ok]) if ok.sum() >= 2 else rowmean
    src_out["phaseAverageFragmentLevel"] = {
        "p95AbsRowDiff": float(np.percentile(np.abs(np.diff(filled)), 95)),
        "rowMeans96": [float(x) for x in filled],
        "perPhase": phase_profiles,
        "note": "equal-weight mean of the eight independently solved 10mm radiance fields sampled at the same captured fragments, then x sumAp",
    }
    result["sourceAccounting"] = src_out
else:
    result["sourceAccounting"] = {"missing": True}

out_path = E / "measure-a36.json"
with open(out_path, "w") as fh:
    json.dump(result, fh, indent=1)
print("WROTE", out_path)
