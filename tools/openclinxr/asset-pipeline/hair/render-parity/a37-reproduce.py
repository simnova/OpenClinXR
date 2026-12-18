#!/usr/bin/env python3
"""A37 S1 reproduction: packed phase8 reconstruction from the saved A36
phase fields (c0 + s1..s7, nurse clinic), independent eight-field direct
sampling vs the packed 5 mm reconstruction lattice, at captured crown/all
fragments plus deterministic interior random points. Float64 (pre-upload)
and half-float (post-encoding) per-channel relative L1, linear crown
profile prediction, and negative controls (missing phase, duplicate
phase, wrong output origin, averaging after nonlinear display encoding).

Usage: a37-reproduce.py <storeRoot> <r36Dir> <outJson>
Exit nonzero if the float (<=.001) or half (<=.002) gates fail on the
common support (fine domain).
"""
import json
import pathlib
import sys

import numpy as np

LUMW = np.array([0.2126, 0.7152, 0.0722])


def sample_field(field, grid, pos, clamp_uvw=False):
    """Trilinear sample matching sampleTransportMeanAt (0 outside rect),
    or the clamped packing-centre variant when clamp_uvw=True."""
    dims = np.array([grid["nx"], grid["ny"], grid["nz"]], dtype=np.float64)
    mn = np.array(grid["min"], dtype=np.float64)
    cell = float(grid["cell"])
    uvw = (pos - mn) / (cell * dims)
    if clamp_uvw:
        uvw = np.clip(uvw, 0.0, 1.0)
        inside = np.ones(pos.shape[0], dtype=bool)
    else:
        inside = np.all((uvw >= 0) & (uvw <= 1), axis=1)
    coords = np.clip(uvw * dims - 0.5, 0, dims - 1)
    lo = np.floor(coords).astype(int)
    frac = np.where(dims > 1, coords - lo, 0)
    lo = np.minimum(lo, dims.astype(int) - 1)
    vals = np.asarray(field, dtype=np.float64).reshape(grid["nz"], grid["ny"], grid["nx"], 3)
    out = np.zeros((pos.shape[0], 3), dtype=np.float64)
    for dz in (0, 1):
        for dy in (0, 1):
            for dx in (0, 1):
                ix = np.minimum(lo[:, 0] + dx, grid["nx"] - 1)
                iy = np.minimum(lo[:, 1] + dy, grid["ny"] - 1)
                iz = np.minimum(lo[:, 2] + dz, grid["nz"] - 1)
                w = ((frac[:, 0] if dx else 1 - frac[:, 0])
                     * (frac[:, 1] if dy else 1 - frac[:, 1])
                     * (frac[:, 2] if dz else 1 - frac[:, 2]))
                out += w[:, None] * vals[iz, iy, ix]
    out[~inside] = 0.0
    return out


def reconstruction_grid(fine_grid):
    fine_dims = np.array([fine_grid["nx"], fine_grid["ny"], fine_grid["nz"]])
    rec_min = np.array(fine_grid["min"], dtype=np.float64) - 0.0025
    rec_dims = fine_dims + 1
    return {"min": rec_min.tolist(), "cell": 0.005,
            "nx": int(rec_dims[0]), "ny": int(rec_dims[1]), "nz": int(rec_dims[2])}


def build_packed(phases, fine_grid):
    """phases: list of (grid, field_f64_flat). Returns (packed_f64_flat, rec_grid)."""
    rec_grid = reconstruction_grid(fine_grid)
    fine_min = np.array(fine_grid["min"], dtype=np.float64)
    fine_dims = np.array([fine_grid["nx"], fine_grid["ny"], fine_grid["nz"]])
    rec_dims = fine_dims + 1
    xs = fine_min[0] + np.arange(rec_dims[0]) * 0.005
    ys = fine_min[1] + np.arange(rec_dims[1]) * 0.005
    zs = fine_min[2] + np.arange(rec_dims[2]) * 0.005
    pts = np.array([[x, y, z] for z in zs for y in ys for x in xs], dtype=np.float64)
    acc = np.zeros((len(pts), 3), dtype=np.float64)
    for grid, field in phases:
        acc += sample_field(field, grid, pts, clamp_uvw=True) / len(phases)
    return acc.reshape(-1), rec_grid


def direct_average(phases, pos, half_round=False):
    acc = np.zeros((pos.shape[0], 3), dtype=np.float64)
    for grid, field in phases:
        f = np.asarray(field, dtype=np.float64)
        if half_round:
            f = f.astype(np.float16).astype(np.float64)
        acc += sample_field(f, grid, pos) / len(phases)
    return acc


def l1_rel(pred, ref):
    return [float(np.abs(pred[:, c] - ref[:, c]).sum() / max(np.abs(ref[:, c]).sum(), 1e-30))
            for c in range(3)]


def load_rt(path):
    raw = np.fromfile(path, dtype=np.uint16)
    img = raw.view(np.float16).reshape(1000, 1280, 4).astype(np.float32)
    return np.flipud(img).copy()


def srgb_encode(x):
    x = np.clip(x, 0.0, None)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1.0 / 2.4) - 0.055)


def main(argv):
    store = pathlib.Path(argv[1]) if len(argv) > 1 else pathlib.Path("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17")
    r36 = pathlib.Path(argv[2]) if len(argv) > 2 else store / "r36"
    out_path = pathlib.Path(argv[3]) if len(argv) > 3 else store / "r37/phase8-reproduction-a37.json"
    src = json.load(open(r36 / "source-accounting-a36.json"))
    fine_grid = src["grids"]["c1"]["grid"]
    labels = ["c0", "s1", "s2", "s3", "s4", "s5", "s6", "s7"]
    phases = []
    for lab in labels:
        g = src["grids"][lab]
        raw = np.fromfile(r36 / g["combined"]["fieldFile"], dtype=np.float32).astype(np.float64)
        phases.append((g["grid"], raw))
    packed, rec_grid = build_packed(phases, fine_grid)
    packed_half = packed.astype(np.float16).astype(np.float64)

    # Captured nurse fragments (r36 c0 RT draws).
    rt_dir = r36 / "clinic-nurse-a36" / "rt"
    comb = load_rt(rt_dir / "c0-combined.halfbin")
    sec = load_rt(rt_dir / "c0-secondary.halfbin")
    ind = load_rt(rt_dir / "c0-indirect.halfbin")
    fp = load_rt(rt_dir / "c0-framePos.halfbin")
    sumap = load_rt(rt_dir / "c0-sumAp.halfbin")
    frag = (comb[..., 3] > 0.5) & (sec[..., 3] > 0.5) & (ind[..., 3] > 0.5)
    box = np.zeros(frag.shape, bool)
    box[327:423, 540:700] = True
    pos_all = fp[..., :3][frag].astype(np.float64)
    pos_crown = fp[..., :3][frag & box].astype(np.float64)
    rows_crown = np.nonzero(frag & box)[0] - 327
    sumap_all = sumap[..., :3][frag].astype(np.float64)

    fine_min = np.array(fine_grid["min"], dtype=np.float64)
    fine_dims = np.array([fine_grid["nx"], fine_grid["ny"], fine_grid["nz"]], dtype=np.float64)
    fine_max = fine_min + fine_dims * 0.005
    rng = np.random.default_rng(37)
    pos_rand = fine_min + rng.random((20000, 3)) * (fine_max - fine_min)
    # Boundary-adjacent deterministic points just inside the fine domain.
    eps = 1e-4
    bnd = []
    for a in range(3):
        for frac in (0.02, 0.5, 0.98):
            base = fine_min + rng.random((2000, 3)) * (fine_max - fine_min)
            base[:, a] = fine_min[a] + eps if frac < 0.5 else fine_max[a] - eps
            if frac == 0.5:
                base[:, a] = 0.5 * (fine_min[a] + fine_max[a])
            bnd.append(base)
    pos_bnd = np.vstack(bnd)

    def evaluate(pos, label):
        direct_f = direct_average(phases, pos, half_round=False)
        pred_f = sample_field(packed, rec_grid, pos)
        direct_h = direct_average(phases, pos, half_round=True)
        pred_h = sample_field(packed_half, rec_grid, pos)
        return {
            "label": label, "n": int(len(pos)),
            "floatL1Rel": l1_rel(pred_f, direct_f),
            "halfL1RelVsHalfDirect": l1_rel(pred_h, direct_h),
            "halfL1RelVsFloatDirect": l1_rel(pred_h, direct_f),
            "floatMaxAbs": float(np.abs(pred_f - direct_f).max()),
            "halfMaxAbs": float(np.abs(pred_h - direct_h).max()),
        }

    stride = max(1, len(pos_all) // 20000)
    pos_frag_sub = pos_all[::stride]
    results = {
        "method": "packed-from-A36-dumps (float64 centres, clamped packing sampler) vs independent eight-field direct sampling (production zero-outside sampler); half = float16 round-trip",
        "fineGrid": fine_grid, "reconstructionGrid": rec_grid,
        "packedShape": [rec_grid["nz"], rec_grid["ny"], rec_grid["nx"], 3],
        "crownFragments": int(len(pos_crown)),
        "allFragments": int(len(pos_all)),
        "evaluations": [
            evaluate(pos_crown, "crown-fragments-all"),
            evaluate(pos_frag_sub, f"all-fragments-stride{stride}"),
            evaluate(pos_rand, "random-interior-20000"),
            evaluate(pos_bnd, "boundary-adjacent-inside"),
        ],
    }

    # Linear crown profile: packed secondary (x sumAp) row diffs vs per-phase + direct mean.
    def crown_p95(indirect_at_crown):
        resp_y = (indirect_at_crown * sumap[..., :3][frag & box].astype(np.float64)) @ LUMW
        rowmean = np.full(96, np.nan)
        for r in range(96):
            m = rows_crown == r
            if m.any():
                rowmean[r] = resp_y[m].mean()
        ok = ~np.isnan(rowmean)
        filled = np.interp(np.arange(96), np.nonzero(ok)[0], rowmean[ok])
        return float(np.percentile(np.abs(np.diff(filled)), 95)), filled

    p95_packed, prof_packed = crown_p95(sample_field(packed, rec_grid, pos_crown))
    p95_direct, _ = crown_p95(direct_average(phases, pos_crown))
    per_phase = {}
    for (grid, field), lab in zip(phases, labels):
        p95_i, _ = crown_p95(sample_field(field, grid, pos_crown))
        per_phase[lab] = p95_i
    results["linearCrown"] = {
        "packedP95AbsRowDiff": p95_packed,
        "directEightMeanP95AbsRowDiff": p95_direct,
        "perPhaseP95AbsRowDiff": per_phase,
        "packedRowMeans96": [float(x) for x in prof_packed],
        "note": "secondary = sampled indirect x captured sumAp at crown fragments; Astra A36 diagnostic prediction 0.003822 (half-rounded phases)",
    }

    # ---- Negative controls (each must be DETECTED: error >> gate) ----
    pos_eval = np.vstack([pos_crown, pos_rand[:5000]])
    ref = direct_average(phases, pos_eval)
    full_pred = sample_field(packed, rec_grid, pos_eval)
    controls = {}
    # missing phase: pack 7, compare against the true direct 8-mean
    packed7, _ = build_packed(phases[:7], fine_grid)
    controls["missingPhase_s7"] = {"l1Rel": l1_rel(sample_field(packed7, rec_grid, pos_eval), ref)}
    # duplicate phase: c0 twice, s7 missing
    dup_phases = phases[:7] + [phases[0]]
    packed_dup, _ = build_packed(dup_phases, fine_grid)
    controls["duplicatePhase_c0x2_s7missing"] = {"l1Rel": l1_rel(sample_field(packed_dup, rec_grid, pos_eval), ref)}
    # wrong output origin: shift reconstruction min by +5mm in x (metadata lie)
    rec_wrong = dict(rec_grid)
    rec_wrong["min"] = [rec_grid["min"][0] + 0.005, rec_grid["min"][1], rec_grid["min"][2]]
    controls["wrongOutputOrigin_plus5mmX"] = {"l1Rel": l1_rel(sample_field(packed, rec_wrong, pos_eval), ref)}
    # averaging after nonlinear display encoding: encode each phase, average, compare vs linear mean
    enc_avg = np.zeros_like(ref)
    for grid, field in phases:
        enc_avg += srgb_encode(sample_field(field, grid, pos_eval)) / 8.0
    controls["displayAveraged"] = {
        "l1RelInDisplaySpace": l1_rel(enc_avg, srgb_encode(ref)),
        "note": "nonlinear-then-average must differ from average-then-nonlinear (Jensen gap); production averages linear radiance",
    }
    # stale-cache analogue: single10 packed-from-one-phase vs phase8 direct (the A36 C0 error itself)
    controls["singlePhaseOnly_vsEightMean"] = {"l1Rel": l1_rel(sample_field(phases[0][1], phases[0][0], pos_eval), ref)}
    results["negativeControls"] = controls
    results["fullVsDirectSelfCheckL1"] = l1_rel(full_pred, ref)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w") as fh:
        json.dump(results, fh, indent=1)
    print("WROTE", out_path)
    ok = True
    for ev in results["evaluations"]:
        fmax = max(ev["floatL1Rel"]); hmax = max(ev["halfL1RelVsFloatDirect"])
        print(ev["label"], "n", ev["n"], "floatL1max", f"{fmax:.3e}", "halfL1max", f"{hmax:.3e}", "floatMaxAbs", f"{ev['floatMaxAbs']:.3e}")
        ok = ok and fmax <= 0.001 and hmax <= 0.002
    print("linear crown packed P95", p95_packed, "direct", p95_direct)
    for k, v in controls.items():
        key = "l1RelInDisplaySpace" if "l1RelInDisplaySpace" in v else "l1Rel"
        print("control", k, "maxL1", f"{max(v[key]):.4f}")
    print("REPRODUCTION_PASS" if ok else "REPRODUCTION_FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
