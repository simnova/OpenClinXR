#!/usr/bin/env python3
"""A39 S1-S3 measurement driver (see a39-measure.py for helpers/schema).

Usage: a39-run.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r39) [--full-regions nurse-upper,robert-whorl] [--sample-n 12000]
Writes EVIDENCE_DIR/measure-a39.json.
"""
import argparse
import importlib.util
import json
import pathlib

import numpy as np

LUMW = np.array([0.2126, 0.7152, 0.0722])
REGIONS = {"nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
           "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}}
VIEWS = {"nurse": "profile_p", "robert": "rear34"}
HALO = 16
PASSES = ["id", "pos", "tan", "od", "near", "far", "u0", "u1", "u2", "u3", "direct", "secondary"]


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def pct_stats(a, qs=(50, 95, 99)):
    a = np.asarray(a, float)
    if a.size == 0:
        return {"n": 0}
    out = {"n": int(a.size), "mean": float(a.mean()), "median": float(np.median(a))}
    for q in qs:
        out[f"p{q}"] = float(np.percentile(a, q))
    out["max"] = float(a.max())
    return out


def build_density(segs):
    """Python replica of buildConservativeDensity (scalar, no projection):
    midpoint deposition at cell*0.5, pad 1, cell growth x1.25 over 4M cells."""
    A, B, rA, rB = segs["A"], segs["B"], segs["rA"], segs["rB"]
    pts = np.vstack([A, B])
    mn_pt = pts.min(axis=0); mx_pt = pts.max(axis=0)
    cell = 0.005
    while True:
        dims = np.maximum(1, np.ceil((mx_pt - mn_pt) / cell).astype(int) + 1 + 2)
        if int(np.prod(dims)) <= 4_000_000:
            break
        cell *= 1.25
    grid_min = mn_pt - cell
    nx, ny, nz = [int(v) for v in dims]
    values = np.zeros(nx * ny * nz, dtype=np.float64)
    u = B - A
    length = np.linalg.norm(u, axis=1)
    dA = 2 * rA; dB = 2 * rB
    steps = np.maximum(1, np.ceil(length / (cell * 0.5))).astype(int)
    # expand subintervals
    seg_idx = np.repeat(np.arange(len(A)), steps)
    starts = np.zeros(len(A), int)
    np.cumsum(steps[:-1], out=starts[1:])
    within = np.arange(seg_idx.size) - starts[seg_idx]
    f = (within + 0.5) / steps[seg_idx]
    P = A[seg_idx] + u[seg_idx] * f[:, None]
    diam = dA[seg_idx] + (dB[seg_idx] - dA[seg_idx]) * f
    w = (length[seg_idx] / steps[seg_idx]) * diam
    ijk = np.floor((P - grid_min) / cell).astype(int)
    inside = np.all((ijk >= 0) & (ijk < np.array([nx, ny, nz])[None, :]), axis=1)
    flat = (ijk[inside, 2] * ny + ijk[inside, 1]) * nx + ijk[inside, 0]
    np.add.at(values, flat, w[inside])
    kappa = values / (cell ** 3)
    return kappa, {"min": grid_min.tolist(), "cell": float(cell), "nx": nx, "ny": ny, "nz": nz}, float(w.sum() - w[inside].sum())


def sample_trilinear(kappa, grid, P):
    nx, ny, nz = grid["nx"], grid["ny"], grid["nz"]
    cell = grid["cell"]; mn = np.asarray(grid["min"])
    dims = np.array([nx, ny, nz], float)
    c = np.clip((P - mn) / cell - 0.5, 0, dims - 1)
    lo = np.floor(c).astype(int)
    frac = np.where(dims > 1, c - lo, 0.0)
    out = np.zeros(len(P))
    for dz in (0, 1):
        for dy in (0, 1):
            for dx in (0, 1):
                ix = np.minimum(lo[:, 0] + dx, nx - 1)
                iy = np.minimum(lo[:, 1] + dy, ny - 1)
                iz = np.minimum(lo[:, 2] + dz, nz - 1)
                wgt = ((frac[:, 0] if dx else 1 - frac[:, 0]) * (frac[:, 1] if dy else 1 - frac[:, 1])
                       * (frac[:, 2] if dz else 1 - frac[:, 2]))
                out += wgt * kappa[(iz * ny + iy) * nx + ix]
    return out


def integrate_od_python(kappa, grid, O, d, t_start=0.0, t_end=np.inf):
    """Shared evaluator replica: quarter-cell midpoint steps on [t_start, min(t_end,tExit)]."""
    d = np.asarray(d, float); d = d / np.linalg.norm(d)
    mn = np.asarray(grid["min"]); size = np.array([grid["nx"], grid["ny"], grid["nz"]], float) * grid["cell"]
    hi = mn + size
    # slab exit per origin
    t_exit = np.full(len(O), np.inf)
    for a in range(3):
        da = d[a]
        if abs(da) < 1e-12:
            continue
        face = hi[a] if da > 0 else mn[a]
        t_exit = np.minimum(t_exit, (face - O[:, a]) / da)
    t_exit = np.where((O < mn).any(axis=1) | (O > hi).any(axis=1), 0.0, np.maximum(t_exit, 0.0))
    t1 = np.minimum(t_exit, t_end)
    step = grid["cell"] * 0.25
    od = np.zeros(len(O))
    k = 0
    while True:
        s0 = k * step
        if (s0 >= t1).all() and k * step >= np.max(t1):
            break
        length = np.minimum(step, t1 - s0)
        active = (t1 > t_start) & (length > 0) & (s0 + length > t_start)
        if not active.any():
            k += 1
            if k > 10000:
                break
            continue
        s_mid = s0 + length / 2
        s_mid = np.where(s_mid < t_start, t_start + np.maximum(s0 + length - t_start, 0) / 2, s_mid)
        P = O + d[None, :] * s_mid[:, None]
        vals = sample_trilinear(kappa, grid, P)
        od = od + np.where(active, vals * np.maximum(length, 0.0), 0.0)
        k += 1
        if k > 10000:
            break
    return od, t_exit


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("store"); ap.add_argument("root"); ap.add_argument("evidence")
    ap.add_argument("--full-regions", default="nurse-upper,robert-whorl")
    ap.add_argument("--sample-n", type=int, default=12000)
    ap.add_argument("--density-check-n", type=int, default=1500)
    args = ap.parse_args()
    store = pathlib.Path(args.store); root = pathlib.Path(args.root); E = pathlib.Path(args.evidence)
    full_regions = set(args.full_regions.split(",")) if args.full_regions else set()
    geo = load_module("a39geo", root / "tools/openclinxr/asset-pipeline/hair/render-parity/a39-geometry.py")
    meas = load_module("a39meas", root / "tools/openclinxr/asset-pipeline/hair/render-parity/a39-measure.py")
    a32 = load_module("a32m", root / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
    refs_dir = store / "r38/work/a38refs"
    first_json = json.load(open(E / "first-event-a38.json")) if (E / "first-event-a38.json").exists() else json.load(open(store / "r38/first-event-a38.json"))
    work_cases = E / "work/a39cases"; work_cases.mkdir(parents=True, exist_ok=True)
    ART = {}
    result = {"fullRegions": sorted(full_regions), "sampleN": args.sample_n, "regions": {}, "artifacts": ART}

    # V0 native direct (r35 harness geometric) per slug, loaded once
    v0_direct_native = {}
    harness_mask_native = {}
    cycles_cov = {}
    for slug, view in VIEWS.items():
        capd = store / f"r35/cap-advanced-a31geometric-env1024-{slug}-a27-a35final-{view}"
        fs = sorted(capd.glob("linear-*.halfbin"))
        assert fs, f"V0 direct missing {capd}"
        arr, _ = a32.load_halfbin(fs[0])
        v0_direct_native[slug] = a32.to_native1280(arr)[:, :, :3].astype(np.float64)
        ART[f"V0direct-{slug}"] = {"path": str(fs[0]), "sha256": meas.sha256_file(fs[0])}
        capm = store / f"r35/cap-advanced-mask-{slug}-a27-a35final-{view}"
        fm = sorted(capm.glob("linear-*.halfbin"))
        assert fm, f"harness mask missing {capm}"
        marr, _ = a32.load_halfbin(fm[0])
        harness_mask_native[slug] = np.clip(a32.to_native1280(marr)[:, :, 0], 0, 1)
        ART[f"harnessMask-{slug}"] = {"path": str(fm[0]), "sha256": meas.sha256_file(fm[0])}
        cov = np.load(store / f"r27/cycles-clinic-{slug}-a27/masks/{view}-cov.npy").astype(np.float64)
        cycles_cov[slug] = cov

    for slug, view in VIEWS.items():
        canon = geo.load_canonical(store / f"r27/canonical-clinic-{slug}-a27.bin")
        cman = json.load(open(store / f"r27/canonical-clinic-{slug}-a27.json"))
        frame = geo.transport_frame(cman["groomMatrixWorldColumnMajor"])
        xyz_frame = geo.world_to_frame(frame, canon["xyz"])
        segs = geo.segment_arrays(xyz_frame, canon["radius"])
        capdir = E / f"cap-a39-a39-{slug}-{view}"
        manifest = json.load(open(capdir / f"a39-a39-{slug}-manifest.json"))
        evidence = json.load(open(capdir / f"a39-a39-{slug}-evidence.json"))
        adv = evidence["parity"]["advancedHair"]
        assert adv["childCount"] == 40000 and adv["transportMode"] == "geometric", f"{slug}: unexpected evidence identity"
        assert adv["envSamples"]["count"] == 1024 and adv["directionalSamples"]["lobeSamples"] == 128, f"{slug}: sample counts"
        cluster_frame = np.asarray(adv["directExtinction"]["dirsFrame"], float)
        assert cluster_frame.shape == (4, 3), cluster_frame.shape
        split_m = float(adv["a39"]["splitM"])
        cam_rec = json.load(open(store / f"r27/cameras-clinic-{slug}.json"))["cameras"][view]
        cam_pos = np.asarray(cam_rec["position"], float)
        # density replica (also used for the OD spot check on first region)
        kappa, grid_spec, escaped_w = build_density(segs)
        ART[f"density-{slug}"] = {"grid": grid_spec, "escapedWeightM2": escaped_w}
        result.setdefault("density", {})[slug] = {"grid": grid_spec, "escapedWeightM2": escaped_w,
                                                  "effectiveCellM": grid_spec["cell"], "splitM": split_m,
                                                  "cellMatchesSplit": bool(abs(grid_spec["cell"] - split_m) < 1e-12)}
        for rname, box in REGIONS[slug].items():
            label = f"{slug}-{rname}"
            x0, x1, y0, y1 = box
            print(f"=== {label} ===", flush=True)
            crops = {}
            for p in PASSES:
                a, info = meas.read_crop(capdir, p, rname, manifest)
                crops[p] = a
                ART[f"{label}-{p}"] = {"path": str(capdir / f"{p}-{rname}.f32bin"), "sha256": info["sha256"]}
            Hh, Wh = crops["id"].shape[:2]
            assert (Hh, Wh) == ((y1 - y0 + 2 * HALO) * 4, (x1 - x0 + 2 * HALO) * 4), (label, crops["id"].shape)
            idc = crops["id"]
            occ_full = idc[:, :, 0] > 0.5
            child_full = np.rint(idc[:, :, 0] - 1).astype(int)
            seg_full = np.rint(idc[:, :, 1]).astype(int)
            # inner (halo-trimmed) views
            sl = np.s_[HALO * 4: -HALO * 4, HALO * 4: -HALO * 4]
            occ = occ_full[sl]
            child = child_full[sl][occ]; seg = seg_full[sl][occ]
            hvals = idc[sl][:, :, 2][occ]; radvals = idc[sl][:, :, 3][occ]
            tlong = crops["tan"][sl][:, :, 3][occ]
            tang = crops["tan"][sl][:, :, :3][occ]
            posw = crops["pos"][sl][:, :, :3][occ]
            depthz = crops["pos"][sl][:, :, 3][occ]
            od = np.stack([crops["od"][sl][:, :, c][occ] for c in range(4)], axis=1)
            near = np.stack([crops["near"][sl][:, :, c][occ] for c in range(4)], axis=1)
            far = np.stack([crops["far"][sl][:, :, c][occ] for c in range(4)], axis=1)
            U = np.stack([crops[f"u{c}"][sl][:, :, :3][occ] for c in range(4)], axis=1)  # (N,4,3)
            direct_pass = crops["direct"][sl][:, :, :3][occ]
            sec_pass = crops["secondary"][sl][:, :, :3][occ]
            Nocc = int(occ.sum())
            assert Nocc > 0, label
            assert child.min() >= 0 and child.max() < 40000, (label, child.min(), child.max())
            assert seg.min() >= 0 and seg.max() <= 30, (label, seg.min(), seg.max())
            # --- S1: reconstruction D0 vs direct pass (per fragment)
            D0 = np.einsum("nk,nkc->nc", np.exp(-od), U)
            relL1 = {}
            for ci, chn in enumerate("RGB"):
                den = np.abs(direct_pass[:, ci]).sum()
                relL1[chn] = float(np.abs(D0[:, ci] - direct_pass[:, ci]).sum() / den) if den else None
            denY = np.abs(direct_pass @ LUMW).sum()
            relL1Y = float(np.abs((D0 - direct_pass) @ LUMW).sum() / denY) if denY else None
            split_diff = np.abs(near + far - od)
            # --- S1: identity/position agreement sample (deterministic stride)
            isamp = np.arange(0, Nocc, max(1, Nocc // 4000))[:4000]
            Ppc = canon["pointsPerChild"]
            frac_raw = tlong[isamp] * (Ppc - 1) - seg[isamp]
            frac = np.clip(frac_raw, 0, 1)
            n_clamped = int(((frac_raw < -1e-6) | (frac_raw > 1 + 1e-6)).sum())
            A_w = canon["xyz"][child[isamp], seg[isamp]]
            B_w = canon["xyz"][child[isamp], seg[isamp] + 1]
            canon_pt = A_w * (1 - frac[:, None]) + B_w * frac[:, None]
            pos_err_mm = np.linalg.norm(canon_pt - posw[isamp], axis=1) * 1000.0
            r_canon = canon["radius"][child[isamp], seg[isamp]] * (1 - frac) + canon["radius"][child[isamp], seg[isamp] + 1] * frac
            rad_err_mm = np.abs(r_canon - radvals[isamp]) * 1000.0
            # tangent vs segment direction (diagnostic)
            seg_dir = B_w - A_w
            seg_dir = seg_dir / np.linalg.norm(seg_dir, axis=1, keepdims=True)
            cosang = np.clip(np.einsum("ni,ni->n", tang[isamp], seg_dir), -1, 1)
            tang_err_deg = np.degrees(np.arccos(cosang))
            # --- S1: gauss15 reconstruction vs V0 native direct (dense mean)
            D0_hi = np.zeros_like(crops["direct"])[:, :, :3]
            D0_hi[sl][occ] = D0
            rec_native = meas.gauss15_downsample(D0_hi, 4)[HALO:-HALO, HALO:-HALO]
            refs_first = np.load(refs_dir / f"{label}-first.npy").astype(np.float64)
            refs_full = np.load(refs_dir / f"{label}-full.npy").astype(np.float64)
            refs_sec = np.load(refs_dir / f"{label}-secondary.npy").astype(np.float64)
            dense = (cycles_cov[slug][y0:y1, x0:x1] >= 0.98) & (harness_mask_native[slug][y0:y1, x0:x1] >= 0.98)
            n_dense = int(dense.sum())
            assert n_dense > 0, label
            def dmean(img):
                return img[dense].mean(axis=0)
            v0_mean = dmean(v0_direct_native[slug][y0:y1, x0:x1])
            rec_mean = dmean(rec_native)
            v0_recon_relL1 = {chn: float(abs(rec_mean[ci] - v0_mean[ci]) / abs(v0_mean[ci])) if v0_mean[ci] else None
                              for ci, chn in enumerate("RGB")}
            cfirst_mean = dmean(refs_first); cfull_mean = dmean(refs_full); csec_mean = dmean(refs_sec)
            region = {
                "boxNative": list(box), "nOccupiedHi": Nocc, "nDenseNative": n_dense,
                "reconstructionVsDirectPass": {"relL1RGB": relL1, "relL1Y": relL1Y,
                                               "passGate1pct": bool(relL1Y is not None and relL1Y <= 0.01 and all(v <= 0.01 for v in relL1.values() if v is not None))},
                "tauSplitVsFull": {"absDiff": pct_stats(split_diff.reshape(-1), (50, 95, 99))},
                "identityPositionAgreement": {"posErrMm": pct_stats(pos_err_mm), "radiusErrMm": pct_stats(rad_err_mm),
                                              "tangentVsSegmentDeg": pct_stats(tang_err_deg), "nSample": int(len(isamp)),
                                              "nFracClampedBeyond1e-6": n_clamped,
                                              "gate0p05mmMax": bool(pos_err_mm.max() <= 0.05)},
                "gaussReconVsV0NativeDirect": {"relErrDenseMeanRGB": v0_recon_relL1,
                                               "V0mean": v0_mean.tolist(), "ReconMean": rec_mean.tolist()},
                "cyclesDenseMean": {"Cfirst": cfirst_mean.tolist(), "CfirstY": float(cfirst_mean @ LUMW),
                                    "Cfull": cfull_mean.tolist(), "CfullY": float(cfull_mean @ LUMW),
                                    "Csecondary": csec_mean.tolist(), "CsecondaryY": float(csec_mean @ LUMW)},
                "splitM": split_m,
            }
            # --- density spot-check (first region per actor only, subset)
            if rname == list(REGIONS[slug].keys())[0]:
                dsamp = np.arange(0, Nocc, max(1, Nocc // args.density_check_n))[:args.density_check_n]
                origins_f = geo.world_to_frame(frame, posw[dsamp])
                dc = {}
                for ci in range(4):
                    dvec = cluster_frame[ci] / np.linalg.norm(cluster_frame[ci])
                    py_full, _ = integrate_od_python(kappa, grid_spec, origins_f, dvec, 0.0, np.inf)
                    py_near, _ = integrate_od_python(kappa, grid_spec, origins_f, dvec, 0.0, split_m)
                    py_far, _ = integrate_od_python(kappa, grid_spec, origins_f, dvec, split_m, np.inf)
                    dc[f"cluster{ci}"] = {
                        "fullAbsDiff": pct_stats(np.abs(py_full - od[dsamp, ci])),
                        "nearAbsDiff": pct_stats(np.abs(py_near - near[dsamp, ci])),
                        "farAbsDiff": pct_stats(np.abs(py_far - far[dsamp, ci]))}
                region["densitySpotCheckPythonVsGPU"] = dc
            # --- eval set: full or sampled
            full = label in full_regions
            if full:
                eval_idx = np.arange(Nocc)
            else:
                stride = max(1, int(np.ceil(Nocc / args.sample_n)))
                eval_idx = np.arange(0, Nocc, stride)[:args.sample_n]
            origins_f_all = geo.world_to_frame(frame, posw)
            origins_f = origins_f_all[eval_idx]
            cand, _cand_idx = geo.candidate_segments(segs, origins_f, margin=0.008)
            print(f"  {label}: Nocc={Nocc} eval={len(eval_idx)} full={full} candSegs={len(cand['A'])}", flush=True)
            index = geo.NearFieldIndex(cand, cell=split_m)
            dirs = cluster_frame / np.linalg.norm(cluster_frame, axis=1, keepdims=True)
            clear = np.zeros((len(eval_idx), 4), dtype=bool)
            hits_all = np.full((len(eval_idx), 4), np.inf)
            per_dir = []
            UY = U[eval_idx] @ LUMW  # (Neval,4) wait: U shape (N,4,3); (U@LUMW) -> (N,4)
            UY = np.einsum("nkc,c->nk", U[eval_idx], LUMW)
            total_UY = UY.sum(axis=1)
            for ci in range(4):
                hits = geo.first_hits(index, origins_f, dirs[ci], child[eval_idx], seg[eval_idx],
                                      tmax=split_m, exclude="gen")
                hits_all[:, ci] = hits
                cl = np.isinf(hits)
                clear[:, ci] = cl
                w = UY[:, ci]
                wsum = w.sum()
                finite = hits[~cl] * 1000.0
                per_dir.append({
                    "cluster": ci, "dirFrame": dirs[ci].tolist(),
                    "clearFracUnweighted": float(cl.mean()),
                    "gridMeanTransNearUnweighted": float(np.exp(-near[eval_idx, ci]).mean()),
                    "clearFracRadianceWeighted": float((w[cl].sum() / wsum)) if wsum > 0 else None,
                    "gridMeanTransNearRadianceWeighted": float((w * np.exp(-near[eval_idx, ci])).sum() / wsum) if wsum > 0 else None,
                    "medianTauNear": float(np.median(near[eval_idx, ci])),
                    "medianTauFar": float(np.median(far[eval_idx, ci])),
                    "energyFracOfUnattenuatedDirectY": float(wsum / total_UY.sum()) if total_UY.sum() > 0 else None,
                    "firstHitMmFinite": pct_stats(finite) if finite.size else {"n": 0},
                    "meanTauNear": float(near[eval_idx, ci].mean()),
                })
                print(f"  {label} dir{ci}: clear={cl.mean():.4f} gridTnear={np.exp(-near[eval_idx,ci]).mean():.4f}", flush=True)
            region["perDirection"] = per_dir
            # --- sensitivity: surface origin + adjacent exclusion (sampled subset)
            sidx = np.arange(0, len(eval_idx), max(1, len(eval_idx) // 12000))[:12000]
            pos_e = posw[eval_idx[sidx]]
            Vv = cam_pos[None, :] - pos_e
            Vv = Vv / np.linalg.norm(Vv, axis=1, keepdims=True)
            Tv = tang[eval_idx[sidx]]
            Nf = Vv - Tv * np.einsum("ni,ni->n", Vv, Tv)[:, None]
            nfl = np.linalg.norm(Nf, axis=1, keepdims=True)
            Nf = np.where(nfl > 1e-9, Nf / np.maximum(nfl, 1e-12), 0.0)
            surf_w = pos_e + Nf * (hvals[eval_idx[sidx]] * radvals[eval_idx[sidx]])[:, None]
            surf_f = geo.world_to_frame(frame, surf_w)
            sens = {}
            for ci in range(4):
                hs = geo.first_hits(index, surf_f, dirs[ci], child[eval_idx[sidx]], seg[eval_idx[sidx]],
                                    tmax=split_m, exclude="gen")
                ha = geo.first_hits(index, origins_f[sidx], dirs[ci], child[eval_idx[sidx]], seg[eval_idx[sidx]],
                                    tmax=split_m, exclude="adj")
                sens[f"cluster{ci}"] = {
                    "centreClear": float(np.isinf(hits_all[sidx, ci]).mean()),
                    "surfaceClear": float(np.isinf(hs).mean()),
                    "adjacentExcludedClear": float(np.isinf(ha).mean()),
                }
            region["sensitivity"] = sens
            # --- cases at eval fragments
            Ue = U[eval_idx]; ne = near[eval_idx]; fe = far[eval_idx]
            case_vals = {
                "V0": np.einsum("nk,nkc->nc", np.exp(-ne - fe), Ue),
                "Vnear": np.einsum("nk,nkc->nc", clear * np.exp(-fe), Ue),
                "Vclear": np.einsum("nk,nkc->nc", np.exp(-fe), Ue),
                "Vnone": Ue.sum(axis=1),
            }
            sec_eval = sec_pass[eval_idx]
            cfirstY = float(cfirst_mean @ LUMW)
            if full:
                # reconstruct native images through gauss15 (halo included)
                iy, ix = np.nonzero(occ)
                imgs = {}
                for cname, vals in case_vals.items():
                    hi_img = np.zeros((Hh, Wh, 3))
                    sub = hi_img[sl]
                    sub[iy, ix] = vals
                    hi_img[sl] = sub
                    nat = meas.gauss15_downsample(hi_img, 4)[HALO:-HALO, HALO:-HALO]
                    imgs[cname] = nat
                    np.save(work_cases / f"{label}-{cname}.npy", nat.astype(np.float32))
                sec_hi = np.zeros((Hh, Wh, 3)); ssub = sec_hi[sl]; ssub[iy, ix] = sec_eval; sec_hi[sl] = ssub
                sec_nat = meas.gauss15_downsample(sec_hi, 4)[HALO:-HALO, HALO:-HALO]
                np.save(work_cases / f"{label}-secondary.npy", sec_nat.astype(np.float32))
                comb = {c: imgs[c] + sec_nat for c in ("V0", "Vnear")}
                case_means = {}
                for cname, img in imgs.items():
                    m = dmean(img)
                    case_means[cname] = {"RGB": m.tolist(), "Y": float(m @ LUMW)}
                comb_means = {}
                for cname, img in comb.items():
                    m = dmean(img)
                    comb_means[cname] = {"RGB": m.tolist(), "Y": float(m @ LUMW),
                                         "ratioVsCfullY": float((m @ LUMW) / (cfull_mean @ LUMW))}
                R = meas.recovery(case_means["Vnear"]["Y"], case_means["V0"]["Y"], cfirstY)
                boot = meas.block_bootstrap_recovery(
                    {"V0": imgs["V0"], "Vnear": imgs["Vnear"]}, dense, refs_first,
                    n_boot=2000, block=8, seed=39)
                # block_bootstrap_recovery expects images keys V0/Vnear images and computes recovery(vals Vnear...)
                region["fullEvaluation"] = {
                    "caseMeansDense": case_means, "combinedMeansDense": comb_means,
                    "recoveryR": R, "blockBootstrap": boot,
                    "estimator": "full occupied-fragment reconstruction, gauss15, mutual-dense mean",
                }
            else:
                # alpha-weighted sampled estimator
                iy, ix = np.nonzero(occ)
                hx = (x0 - HALO) * 4 + HALO * 4 + ix[eval_idx]
                hy = (y0 - HALO) * 4 + HALO * 4 + iy[eval_idx]
                dense_global = (cycles_cov[slug] >= 0.98) & (harness_mask_native[slug] >= 0.98)
                alpha = meas.alpha_weights(hx, hy, dense_global, box)
                p_incl = len(eval_idx) / Nocc
                case_means = {}
                for cname, vals in case_vals.items():
                    m = (alpha[:, None] * vals).sum(axis=0) / p_incl / n_dense
                    case_means[cname] = {"RGB": m.tolist(), "Y": float(m @ LUMW)}
                comb_vals = case_vals["Vnear"] + sec_eval
                comb_means = {}
                for cname, vals in (("V0", case_vals["V0"] + sec_eval), ("Vnear", comb_vals)):
                    m = (alpha[:, None] * vals).sum(axis=0) / p_incl / n_dense
                    comb_means[cname] = {"RGB": m.tolist(), "Y": float(m @ LUMW),
                                         "ratioVsCfullY": float((m @ LUMW) / (cfull_mean @ LUMW))}
                R = meas.recovery(case_means["Vnear"]["Y"], case_means["V0"]["Y"], cfirstY)
                # block bootstrap over native-pixel blocks (fragment -> its native block)
                boot = sampled_bootstrap(alpha, case_vals, hx, hy, box, dense, refs_first, p_incl, n_dense, n_boot=2000, seed=39)
                region["sampledEvaluation"] = {
                    "caseMeansDenseEst": case_means, "combinedMeansDenseEst": comb_means,
                    "recoveryR": R, "blockBootstrap": boot,
                    "estimator": "alpha-weighted (gauss15 transpose) systematic sample, inclusion p=n/Nocc",
                    "nSample": int(len(eval_idx)), "inclusionP": float(p_incl),
                    "alphaSumCheck": float(alpha.sum() / p_incl / n_dense),
                }
            result["regions"][label] = region
            out = E / "measure-a39.json"
            out.write_text(json.dumps(result, indent=1) + "\n")
            print(f"WROTE partial {out} after {label}", flush=True)
    print("MEASURE_DONE")


def sampled_bootstrap(alpha, case_vals, hx, hy, box, dense, cfirst_img, p_incl, n_dense, n_boot=2000, block=8, seed=39):
    x0, x1, y0, y1 = box
    H, W = dense.shape
    # native blocks over region crop
    bx = ((hx // 4) - x0) // block
    by = ((hy // 4) - y0) // block
    nb_x = int(np.ceil(W / block)); nb_y = int(np.ceil(H / block))
    bid = by * nb_x + bx
    nb = nb_y * nb_x
    # per-block alpha-weighted case sums (luminance) and dense counts
    valsY = {k: v @ LUMW for k, v in case_vals.items()}
    block_case = {}
    for k, vy in valsY.items():
        s = np.zeros(nb)
        np.add.at(s, bid, alpha * vy)
        block_case[k] = s / p_incl
    cf_lum = cfirst_img @ LUMW
    cf_block = np.zeros(nb); cnt_block = np.zeros(nb)
    for byy in range(nb_y):
        for bxx in range(nb_x):
            m = dense[byy * block:(byy + 1) * block, bxx * block:(bxx + 1) * block]
            cf_block[byy * nb_x + bxx] = cf_lum[byy * block:(byy + 1) * block, bxx * block:(bxx + 1) * block][m].sum() if m.any() else 0.0
            cnt_block[byy * nb_x + bxx] = m.sum()
    rng = np.random.default_rng(seed)
    Rs = []
    Ys = {"V0": [], "Vnear": [], "Cfirst": []}
    for _ in range(n_boot):
        pick = rng.integers(0, nb, size=nb)
        n = cnt_block[pick].sum()
        if n <= 0:
            continue
        cf = cf_block[pick].sum() / n
        v0 = block_case["V0"][pick].sum() / n
        vn = block_case["Vnear"][pick].sum() / n
        Ys["V0"].append(float(v0)); Ys["Vnear"].append(float(vn)); Ys["Cfirst"].append(float(cf))
        den = cf - v0
        if den:
            Rs.append((vn - v0) / den)
    def pct(a):
        a = np.asarray(a, float)
        return {"p025": float(np.percentile(a, 2.5)), "p50": float(np.percentile(a, 50)),
                "p975": float(np.percentile(a, 97.5)), "mean": float(a.mean()), "std": float(a.std()), "n": int(len(a))}
    return {"recovery": pct(Rs), "Y": {k: pct(v) for k, v in Ys.items()}}


if __name__ == "__main__":
    main()
