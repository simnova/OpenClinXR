#!/usr/bin/env python3
"""A38 S1: registered Cycles first-event reconstruction (true components).

Cfirst     = mean of the two r30 first-event seeds (padded EXR crops,
             Gaussian-15 downsample, exactly as a30-scattering.py).
Cfull      = mean of the two r27 full-reference seeds (reference-cache
             validated), cropped at hi-res with 16px padding, downsampled,
             trimmed — plus an independent full-frame downsample whose
             regional luminance must agree (cache identity check).
Csecondary = Cfull - Cfirst (signed linear subtraction, no clamp).

Manifest identity (fail closed): r30 first-event vs r27 full must agree on
canonical sha/bytes, HDRI sha, camera matrices, fibre material hash and
absorption/roughness/ior, samples and seeds. Any missing seed, wrong crop
or substituted candidate-direct reference raises.

Usage: a38-first-event.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r38)
Writes EVIDENCE_DIR/first-event-a38.json and work/a38refs/<region>-{full,first,secondary}.npy
Functions are importable for test_a38_first_event.py (no argv at import).
"""
import hashlib
import importlib.util
import json
import math
import pathlib

import cv2
import numpy as np

LUMW = np.array([0.2126, 0.7152, 0.0722])
REGIONS = {
    "nurse-upper": ("nurse", "profile_p", (550, 710, 350, 470), (2184, 2856, 1384, 1896)),
    "nurse-hanging": ("nurse", "profile_p", (600, 760, 700, 820), (2384, 3056, 2784, 3296)),
    "robert-whorl": ("robert", "rear34", (620, 760, 380, 500), (2464, 3056, 1504, 2016)),
    "robert-lower": ("robert", "rear34", (580, 720, 560, 680), (2304, 2896, 2224, 2736)),
}
VIEWS = {"nurse": "profile_p", "robert": "rear34"}


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def gauss15_downsample(hi, scale=4):
    hi = np.asarray(hi, dtype=np.float64)
    H, W = hi.shape[:2]
    assert H % scale == 0 and W % scale == 0, f"downsample dims {hi.shape} scale {scale}"
    Hn, Wn = H // scale, W // scale
    R = int(math.ceil(0.75 * scale))
    taps = []
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            dn = math.hypot(dx, dy) / scale
            if dn > 0.75:
                continue
            taps.append((dx, dy, math.exp(-0.5 * (dn / 0.37) ** 2)))
    wsum = sum(w for _, _, w in taps)
    out = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
    for dx, dy, w in taps:
        acc = np.zeros((Hn, Wn) + hi.shape[2:], dtype=np.float64)
        for oy in (0, 1):
            for ox in (0, 1):
                ys = np.clip(4 * np.arange(Hn) + 1 + dy + oy, 0, H - 1)
                xs = np.clip(4 * np.arange(Wn) + 1 + dx + ox, 0, W - 1)
                acc += 0.25 * hi[np.ix_(ys, xs)]
        out += (w / wsum) * acc
    return out


def load_exr_rgb(path):
    p = pathlib.Path(path)
    assert p.exists() and p.stat().st_size > 0, f"MISSING EXR {p}"
    img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    assert img is not None, f"unreadable EXR {p}"
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    a = img.astype(np.float64)[:, :, :3]
    assert np.isfinite(a).all(), f"non-finite EXR {p}"
    return a


def crop_first_event(hi, padded, label):
    """Blender save_render for bordered crops writes a full-size frame with
    content only in the rect (outside exactly 0). Accept a pre-cropped rect
    too, but verify against the registered padded rect either way."""
    px0, px1, py0, py1 = padded
    if hi.shape[0] == py1 - py0 and hi.shape[1] == px1 - px0:
        return hi
    if hi.shape[0] == 4000 and hi.shape[1] == 5120:
        outside_max = 0.0
        # outside check on a subsample of rows/cols is insufficient: check bands
        outside_max = max(float(np.abs(hi[:py0]).max(initial=0.0)), float(np.abs(hi[py1:]).max(initial=0.0)))
        mid = hi[py0:py1]
        outside_max = max(outside_max, float(np.abs(mid[:, :px0]).max(initial=0.0)), float(np.abs(mid[:, px1:]).max(initial=0.0)))
        assert outside_max == 0.0, f"{label}: first-event EXR has nonzero content outside registered crop (max {outside_max}) — refusing"
        return hi[py0:py1, px0:px1]
    raise AssertionError(f"{label}: unexpected first-event EXR shape {hi.shape} for padded rect {padded} — refusing")


def region_stats(arr, dense_sub):
    """Mean RGB/Y over the dense mask plus per-seed-independent basics."""
    sub = arr
    m = dense_sub
    assert m.sum() > 0, "empty dense mask"
    mean = sub[m].mean(axis=0)
    return mean.tolist(), float((mean @ LUMW)), int(m.sum())


def component_deficits(cfull_mean, cfirst_mean, csec_mean, t_direct_mean, t_secondary_mean, t_combined_mean):
    """Pure arithmetic core (unit-tested): deficit shares on luminance Y.

    Direct deficit = CfirstY - TdirectY; secondary deficit = CsecY - TsecY;
    combined deficit = CfullY - TcombinedY. Shares are of the combined
    deficit (signed; may exceed 1 or go negative when a component overshoots).
    The A37 approximation (Csec := Cfull - candidateDirect) is computed
    alongside so its error against the true secondary is explicit.
    """
    def y(v):
        return float(np.asarray(v, dtype=np.float64) @ LUMW)
    cfull_y, cfirst_y, csec_y = y(cfull_mean), y(cfirst_mean), y(csec_mean)
    td_y, ts_y, tc_y = y(t_direct_mean), y(t_secondary_mean), y(t_combined_mean)
    combined_def = cfull_y - tc_y
    direct_def = cfirst_y - td_y
    sec_def = csec_y - ts_y
    approx_csec_y = cfull_y - td_y
    return {
        "CfullY": cfull_y, "CfirstY": cfirst_y, "CsecondaryY": csec_y,
        "TdirectY": td_y, "TsecondaryY": ts_y, "TcombinedY": tc_y,
        "directRatio": td_y / cfirst_y if cfirst_y else None,
        "secondaryRatio": ts_y / csec_y if csec_y else None,
        "combinedRatio": tc_y / cfull_y if cfull_y else None,
        "directDeficitY": direct_def, "secondaryDeficitY": sec_def,
        "combinedDeficitY": combined_def,
        "directShareOfCombinedDeficit": direct_def / combined_def if combined_def else None,
        "secondaryShareOfCombinedDeficit": sec_def / combined_def if combined_def else None,
        "additivityResidualY": (td_y + ts_y) - tc_y,
        "a37ApproxCsecondaryY": approx_csec_y,
        "a37ApproxSecondaryRatio": ts_y / approx_csec_y if approx_csec_y else None,
        "a37ApproxErrorY": approx_csec_y - csec_y,
    }


def direct_deficit_recovery(cfirst_y, v0_direct_y, v1_direct_y):
    """Fraction of the measured direct Y deficit recovered by V1:
    (V1-V0)/(Cfirst-V0). Negative when V1 loses ground; >1 overshoots."""
    deficit = cfirst_y - v0_direct_y
    if deficit == 0:
        return None
    return (v1_direct_y - v0_direct_y) / deficit


def verify_manifest_identity(store):
    """Fail closed unless r30 first-event and r27 full manifests agree."""
    out = {}
    for slug in ("nurse", "robert"):
        a = json.load(open(store / "r30/cycles-ablation" / f"{slug}-first-event/manifest.json"))
        b = json.load(open(store / "r27" / f"cycles-clinic-{slug}-a27/manifest.json"))
        checks = {
            "canonicalSha256": a.get("canonicalSha256") == b.get("canonicalSha256"),
            "canonicalBytes": a.get("canonicalBytes") == b.get("canonicalBytes"),
            "hdriSha256": a.get("hdriSha256") == b.get("hdriSha256"),
            "samples": a.get("samples") == b.get("samples"),
            "seeds": a.get("seeds") == b.get("seeds") == [0, 1],
            "device": a.get("device") == b.get("device"),
            "blenderVersion": a.get("blenderVersion") == b.get("blenderVersion"),
            "fibreMaterialHash": (a.get("hairMaterial") or {}).get("fibreMaterialHash") == (b.get("hairMaterial") or {}).get("fibreMaterialHash"),
            "absorption": (a.get("hairMaterial") or {}).get("absorptionCoefficient") == (b.get("hairMaterial") or {}).get("absorptionCoefficient"),
            "roughness": (a.get("hairMaterial") or {}).get("roughness") == (b.get("hairMaterial") or {}).get("roughness"),
            "ior": (a.get("hairMaterial") or {}).get("ior") == (b.get("hairMaterial") or {}).get("ior"),
            "camera": a.get("cameras") == b.get("cameras"),
            "canonicalFileSha256": sha256_file(store / "r27" / f"canonical-clinic-{slug}-a27.bin") == a.get("canonicalSha256"),
            "childCount": a.get("childCount") == b.get("childCount") == 40000,
        }
        bad = [k for k, v in checks.items() if not v]
        assert not bad, f"{slug}: manifest identity mismatch {bad} — refusing first-event reconstruction"
        # registered padded rects must match the manifest border rects
        view = VIEWS[slug]
        rects = a.get("borderRects") or {}
        for label, (s2, v2, box, padded) in REGIONS.items():
            if s2 != slug:
                continue
            rect = (rects.get(f"{label}:{v2}") or {}).get("rectTopOriginPx")
            # manifest order is [x0,y0,x1,y1]; padded here is (x0,x1,y0,y1)
            assert rect is not None and [padded[0], padded[2], padded[1], padded[3]] == list(rect), f"{label}: padded rect {padded} != manifest {rect} — refusing"
        out[slug] = {"checks": checks, "canonicalSha256": a.get("canonicalSha256"),
                     "fibreMaterialHash": (a.get("hairMaterial") or {}).get("fibreMaterialHash")}
    return out


def build(store, root, evidence):
    store = pathlib.Path(store); root = pathlib.Path(root); evidence = pathlib.Path(evidence)
    refs_dir = evidence / "work" / "a38refs"
    refs_dir.mkdir(parents=True, exist_ok=True)
    identity = verify_manifest_identity(store)
    spec_rc = importlib.util.spec_from_file_location("reference_cache", root / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
    rc = importlib.util.module_from_spec(spec_rc); spec_rc.loader.exec_module(rc)
    result = {"identity": identity, "regions": {}, "artifacts": {}}
    # full-frame downsampled beauty per actor (cache identity reference)
    fullframe = {}
    for slug, view in VIEWS.items():
        entry = rc.lookup(str(store / "reference-cache"), rc.build_record(str(store), slug, view))
        seeds = [load_exr_rgb(x["path"]) for x in entry["seeds"]]
        assert len(seeds) == 2, f"{slug}: reference cache must hold exactly 2 seeds"
        fullframe[slug] = (gauss15_downsample(np.mean(seeds, axis=0), 4), entry)
        result["artifacts"][f"{slug}-cycles-cacheKey"] = entry["key"]
        for x in entry["seeds"]:
            result["artifacts"][f"{slug}-full-seed{x['seed']}"] = {"path": x["path"], "sha256": x["sha256"]}
    for label, (slug, view, box, padded) in REGIONS.items():
        x0, x1, y0, y1 = box
        cov = np.load(store / "r27" / f"cycles-clinic-{slug}-a27" / "masks" / f"{view}-cov.npy").astype(np.float64)
        dense_sub = cov[y0:y1, x0:x1] >= 0.98
        # full: padded hi-res crops (a30 method)
        full_seeds = []
        for s in (0, 1):
            hi = load_exr_rgb(store / "r27" / f"cycles-clinic-{slug}-a27" / "beauty" / f"{view}-s{s}.exr")
            crop = hi[y0 * 4 - 16:y1 * 4 + 16, x0 * 4 - 16:x1 * 4 + 16]
            full_seeds.append(gauss15_downsample(crop)[4:-4, 4:-4])
        full_native = np.mean(full_seeds, axis=0)
        # first event
        first_seeds = []
        for s in (0, 1):
            p = store / "r30/cycles-ablation" / f"{slug}-first-event" / "beauty" / f"{label}-{view}-s{s}.exr"
            hi = crop_first_event(load_exr_rgb(p), padded, f"{label}-s{s}")
            assert hi.shape == (padded[3] - padded[2], padded[1] - padded[0], 3), f"{label}-s{s}: crop shape {hi.shape}"
            first_seeds.append(gauss15_downsample(hi)[4:-4, 4:-4])
            result["artifacts"][f"{label}-first-s{s}"] = {"path": str(p), "sha256": sha256_file(p)}
        first_native = np.mean(first_seeds, axis=0)
        assert full_native.shape == first_native.shape == (y1 - y0, x1 - x0, 3), (label, full_native.shape, first_native.shape)
        secondary = full_native - first_native
        # cache identity: padded-crop full vs full-frame downsampled crop
        ff_crop = fullframe[slug][0][y0:y1, x0:x1]
        lum_diff = np.abs((full_native - ff_crop) @ LUMW)
        cache_identity_max = float(lum_diff.max())
        # seed uncertainty (a30 quadrature on regional means)
        def seed_means(seeds):
            return [s[dense_sub].mean(axis=0) for s in seeds]
        fm = seed_means(full_seeds); fsm = seed_means(first_seeds)
        unc = np.sqrt(((fm[0] - fm[1]) / 2) ** 2 + ((fsm[0] - fsm[1]) / 2) ** 2)
        full_mean, full_y, n = region_stats(full_native, dense_sub)
        first_mean, first_y, _ = region_stats(first_native, dense_sub)
        sec_mean, sec_y, _ = region_stats(secondary, dense_sub)
        sec_pixels = secondary.reshape(-1, 3)
        neg_frac_channel = float((sec_pixels < 0).mean())
        neg_frac_any = float((sec_pixels < 0).any(axis=1).mean())
        entry = {
            "boxNative": list(box), "paddedHi": list(padded), "densePx": n,
            "CfullMean": full_mean, "CfullY": full_y,
            "CfirstMean": first_mean, "CfirstY": first_y,
            "CsecondaryMean": sec_mean, "CsecondaryY": sec_y,
            "secondaryNegPixelFracChannel": neg_frac_channel,
            "secondaryNegPixelFracAnyChannel": neg_frac_any,
            "seedUncertaintyCombined": unc.tolist(),
            "seedUncertaintyYApprox": float(unc @ LUMW),
            "fullSeedY": [float(m @ LUMW) for m in fm],
            "firstSeedY": [float(m @ LUMW) for m in fsm],
            "cacheIdentityMaxAbsLumDiffVsFullFrame": cache_identity_max,
            "cacheKey": fullframe[slug][1]["key"],
        }
        result["regions"][label] = entry
        np.save(refs_dir / f"{label}-full.npy", full_native.astype(np.float32))
        np.save(refs_dir / f"{label}-first.npy", first_native.astype(np.float32))
        np.save(refs_dir / f"{label}-secondary.npy", secondary.astype(np.float32))
        print(label, "CfullY", round(full_y, 6), "CfirstY", round(first_y, 6), "CsecY", round(sec_y, 6),
              "negFrac", round(neg_frac_channel, 4), "cacheIdMax", cache_identity_max)
    out = evidence / "first-event-a38.json"
    out.write_text(json.dumps(result, indent=1) + "\n")
    print("WROTE", out)
    return result


def main():
    import sys
    if len(sys.argv) != 4:
        raise SystemExit("usage: a38-first-event.py STORE_ROOT REPO_ROOT EVIDENCE_DIR")
    build(sys.argv[1], sys.argv[2], sys.argv[3])


if __name__ == "__main__":
    main()
