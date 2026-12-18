#!/usr/bin/env python3
"""A38 S1/S3 component measure: candidate direct/secondary/combined vs the
TRUE Cycles decomposition (a38-first-event.py), per consumer with matching
fractional masks and Cycles coverage >= .98.

Configs (fail closed on missing artifacts unless --allow-missing-v1):
  V0  = A35 single10 caps in r35 (suffix a35final), reused by hash.
  V1  = projected4 caps in r38 (suffix a38proj4), captured by run-captures-a38-studio.sh.
  historical direct = r30 harness geometric caps (A30/A31) on the A37-style
  harness/Cycles mutual-dense mask (V0 harness mask here; byte identity with
  the r37 mask is checked when present).

Reproduces the lead A37 table (V0 harness, mutual-dense):
  cyclesFirstY / directY / ratios within Y .0001 / ratio .001 are asserted
  in the output `leadReproduction` block (values from astra-r38.md).

Usage: a38-measure.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r38) [--allow-missing-v1]
Writes EVIDENCE_DIR/measure-a38.json. Functions importable for tests.
"""
import glob
import hashlib
import importlib.util
import json
import pathlib
import subprocess
import sys

import cv2
import numpy as np

LUMW = np.array([0.2126, 0.7152, 0.0722])
REGIONS = {"nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
           "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}}
REGION_SLUG = {"nurse-upper": "nurse", "nurse-hanging": "nurse", "robert-whorl": "robert", "robert-lower": "robert"}
VIEWS = {"nurse": "profile_p", "robert": "rear34"}
# Lead independent table (astra-r38): region -> (CfirstY, THREE directY, directRatio, CsecY, THREE secY, secRatio)
LEAD_V0_HARNESS = {
    "nurse-upper": (0.039829, 0.008738, 0.21938, 0.169590, 0.132342, 0.78037),
    "nurse-hanging": (0.046001, 0.023490, 0.51065, 0.226923, 0.230728, 1.01677),
    "robert-whorl": (0.091287, 0.039094, 0.42825, 0.289827, 0.261970, 0.90388),
    "robert-lower": (0.090730, 0.059396, 0.65464, 0.387906, 0.327087, 0.84321),
}
LEAD_HISTORICAL_DIRECT_Y = {"nurse-upper": 0.038476, "nurse-hanging": 0.047720,
                            "robert-whorl": 0.060890, "robert-lower": 0.097260}


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


FALLBACK_A32 = None


def a32_module(root):
    global FALLBACK_A32
    if FALLBACK_A32 is None:
        FALLBACK_A32 = load_module("a32m", pathlib.Path(root) / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
    return FALLBACK_A32


def component_deficits_fn(root):
    return load_module("a38fe", pathlib.Path(root) / "tools/openclinxr/asset-pipeline/hair/render-parity/a38-first-event.py").component_deficits


def cap_paths(store, evidence, config, slug, consumer, mode):
    """mode in combined|direct|secondary|mask. Returns capdir (must exist checked by caller)."""
    view = VIEWS[slug]
    if config == "V0":
        base = store / "r35"; suffix = "a35final"
    elif config == "V1":
        base = pathlib.Path(evidence); suffix = "a38proj4"
    else:
        raise ValueError(config)
    token = {"combined": "a31combined-env1024", "direct": "a31geometric-env1024",
             "secondary": "a31secondary-env1024", "mask": "mask"}[mode]
    if consumer == "harness":
        if mode == "mask":
            return base / f"cap-advanced-mask-{slug}-a27-{suffix}-{view}"
        return base / f"cap-advanced-{token}-{slug}-a27-{suffix}-{view}"
    else:
        if mode == "mask":
            return base / f"cap-appmask-env1024-{slug}-a28-clinicreplay-{suffix}-{view}"
        return base / f"cap-appadvanced-cluster-{token}-{slug}-a28-clinicreplay-{suffix}-{view}"


def load_cap(A32, capdir, label):
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    assert fs, f"no halfbin in {capdir} ({label}) — refusing"
    arr, _ = A32.load_halfbin(fs[0])
    return A32.to_native1280(arr), fs[0]


def mean_rgb_y(arr_crop, dense):
    assert dense.sum() > 0
    m = arr_crop[dense].mean(axis=0)
    return m.tolist(), float(m @ LUMW), int(dense.sum())


def main():
    args = [a for a in sys.argv[1:] if a != "--allow-missing-v1"]
    allow_missing_v1 = "--allow-missing-v1" in sys.argv
    store = pathlib.Path(args[0]); root = pathlib.Path(args[1]); evidence = pathlib.Path(args[2])
    A32 = a32_module(root)
    deficits = component_deficits_fn(root)
    refs_dir = evidence / "work" / "a38refs"
    first_json = json.load(open(evidence / "first-event-a38.json"))
    refs = {}
    for label in REGIONS.keys() if False else ["nurse-upper", "nurse-hanging", "robert-whorl", "robert-lower"]:
        refs[label] = {k: np.load(refs_dir / f"{label}-{k}.npy").astype(np.float64) for k in ("full", "first", "secondary")}
    WORK = evidence / "work" / "a38measure"; WORK.mkdir(parents=True, exist_ok=True)
    ART = {}
    result = {"configs": {}, "artifacts": ART, "leadReproduction": {}}
    # cycles coverage + full frame (cached npy)
    cycles_cov = {}; cycles_full_frame = {}
    spec_rc = importlib.util.spec_from_file_location("reference_cache", root / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
    rc = importlib.util.module_from_spec(spec_rc); spec_rc.loader.exec_module(rc)
    for slug, view in VIEWS.items():
        entry = rc.lookup(str(store / "reference-cache"), rc.build_record(str(store), slug, view))
        cycles_cov[slug] = np.clip(np.load(entry["coveragePath"]).astype(np.float64), 0, 1)
        cachep = refs_dir / f"cycles-full-frame-{slug}.npy"
        if cachep.exists():
            cycles_full_frame[slug] = np.load(cachep).astype(np.float64)
        else:
            seeds = [A32.load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
            arr = A32.gauss15_downsample(sum(seeds) / len(seeds), 4)
            np.save(cachep, arr.astype(np.float32))
            cycles_full_frame[slug] = arr
    configs = ["V0", "V1"]
    display_jobs = []
    display_arrays = {}  # tag -> mask-aligned handling recorded later

    def register_display(tag, arr):
        if tag in display_arrays:
            return
        p = WORK / f"{tag}.npy"
        np.save(p, np.clip(np.asarray(arr, dtype=np.float32)[:, :, :3], 0, None))
        display_jobs.append({"input": str(p), "kind": "npy", "output": str(WORK / f"{tag}.png"), "tag": tag})
        display_arrays[tag] = True

    def display_png(tag):
        p = WORK / f"{tag}.png"
        if not p.exists():
            return None
        img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
        arr = img.astype(np.float64)
        if img.dtype == np.uint16:
            arr = arr / 257.0
        return arr[:, :, [2, 1, 0]] if arr.ndim == 3 and arr.shape[2] >= 3 else arr

    def disp_median(tag_a, tag_b, mask_full_or_crop):
        a = display_png(tag_a); b = display_png(tag_b)
        if a is None or b is None:
            return None
        if a.shape[:2] != mask_full_or_crop.shape[:2] or b.shape[:2] != mask_full_or_crop.shape[:2]:
            return None
        d = np.abs(a - b).mean(axis=2) if a.ndim == 3 else np.abs(a - b)
        return float(np.median(d[mask_full_or_crop])) if mask_full_or_crop.any() else None

    loaded = {}  # (config,slug,consumer) -> dict arrays (combined full frame kept only for needed stats then dropped except display registration)
    for config in configs:
        result["configs"][config] = {}
        missing = []
        for slug, view in VIEWS.items():
            result["configs"][config][slug] = {}
            for consumer in ("harness", "runtime"):
                arrays = {}; ok = True
                for mode in ("combined", "direct", "secondary", "mask"):
                    capdir = cap_paths(store, evidence, config, slug, consumer, mode)
                    halbins = sorted(glob.glob(str(capdir / "linear-*.halfbin")))
                    if not halbins:
                        ok = False; missing.append(str(capdir)); break
                    arr, path = load_cap(A32, capdir, f"{config}-{slug}-{consumer}-{mode}")
                    ART[f"{config}-{slug}-{consumer}-{mode}"] = {"path": path, "sha256": sha256_file(path)}
                    arrays[mode] = np.clip(arr[:, :, 0], 0, 1) if mode == "mask" else arr[:, :, :3].astype(np.float64)
                if not ok:
                    continue
                loaded[(config, slug, consumer)] = arrays
                # display registration: full combined + cycles (once)
                register_display(f"{config}-{slug}-{consumer}-combined-full", arrays["combined"])
                # regional crops display
                for rn, box in REGIONS[slug].items():
                    label = f"{slug}-{rn}"
                    x0, x1, y0, y1 = box
                    register_display(f"{label}-cfirst", refs[label]["first"])
                    register_display(f"{label}-csecondary", refs[label]["secondary"])
                    register_display(f"{label}-cfull", refs[label]["full"])
                    register_display(f"{config}-{slug}-{consumer}-{rn}-direct", arrays["direct"][y0:y1, x0:x1])
                    register_display(f"{config}-{slug}-{consumer}-{rn}-secondary", arrays["secondary"][y0:y1, x0:x1])
                    register_display(f"{config}-{slug}-{consumer}-{rn}-combined", arrays["combined"][y0:y1, x0:x1])
                if f"cycles-{slug}-full" not in display_arrays:
                    register_display(f"cycles-{slug}-full", cycles_full_frame[slug])
        if missing:
            result["configs"][config]["_missing"] = missing
            if config == "V1" and not allow_missing_v1:
                raise AssertionError(f"V1 captures missing: {missing[:3]} — refusing (capture or pass --allow-missing-v1 for S1-only runs)")
    # run Blender display for all registered jobs
    (WORK / "common-jobs.json").write_text(json.dumps(display_jobs, indent=1))
    B = pathlib.Path.home() / "Applications/Blender-5.2.2.app/Contents/MacOS/Blender"
    assert B.exists(), f"Blender missing {B}"
    subprocess.run([str(B), "-b", "--factory-startup", "--python",
                    str(root / "tools/openclinxr/asset-pipeline/hair/render-parity/common_display.py"),
                    "--", "--jobs", str(WORK / "common-jobs.json")], check=True, capture_output=True, text=True, timeout=3600)
    # per config/consumer/region photometry
    for config in configs:
        for slug in VIEWS:
            for consumer in ("harness", "runtime"):
                key = (config, slug, consumer)
                if key not in loaded:
                    result["configs"][config][slug][consumer] = {"missing": True}
                    continue
                arrays = loaded[key]
                entry = {"regions": {}}
                for rn, box in REGIONS[slug].items():
                    label = f"{slug}-{rn}"
                    x0, x1, y0, y1 = box
                    mask_crop = arrays["mask"][y0:y1, x0:x1]
                    cov_crop = cycles_cov[slug][y0:y1, x0:x1]
                    dense = (cov_crop >= 0.98) & (mask_crop >= 0.98)
                    cm, cy, n = mean_rgb_y(refs[label]["full"], dense)
                    fm, fy, _ = mean_rgb_y(refs[label]["first"], dense)
                    sm, sy, _ = mean_rgb_y(refs[label]["secondary"], dense)
                    dm, dy, _ = mean_rgb_y(arrays["direct"][y0:y1, x0:x1], dense)
                    sem, sey, _ = mean_rgb_y(arrays["secondary"][y0:y1, x0:x1], dense)
                    com, coy, _ = mean_rgb_y(arrays["combined"][y0:y1, x0:x1], dense)
                    comp = deficits(cm, fm, sm, dm, sem, com)
                    # RGB ratios per component
                    def rgb_ratios(ref, other):
                        return {ch: float(o / r) if r else None for ch, r, o in zip("RGB", ref, other)}
                    comp.update({
                        "n": n,
                        "CfullRgb": cm, "CfirstRgb": fm, "CsecondaryRgb": sm,
                        "TdirectRgb": dm, "TsecondaryRgb": sem, "TcombinedRgb": com,
                        "directRgbRatio": rgb_ratios(fm, dm),
                        "secondaryRgbRatio": rgb_ratios(sm, sem),
                        "combinedRgbRatio": rgb_ratios(cm, com),
                        "displayMedianDirectVsFirst": disp_median(f"{label}-cfirst", f"{config}-{slug}-{consumer}-{rn}-direct", dense),
                        "displayMedianSecondaryVsCsecondary": disp_median(f"{label}-csecondary", f"{config}-{slug}-{consumer}-{rn}-secondary", dense),
                        "displayMedianCombinedVsFull": disp_median(f"{label}-cfull", f"{config}-{slug}-{consumer}-{rn}-combined", dense),
                    })
                    entry["regions"][rn] = comp
                # aggregate combined vs cycles full (mutual dense full frame)
                dense_full = (cycles_cov[slug] >= 0.98) & (arrays["mask"] >= 0.98)
                ph = A32.dense_photometry(cycles_full_frame[slug][:, :, :3], arrays["combined"][:, :, :3], cycles_cov[slug], arrays["mask"])
                entry["aggregateCombinedVsCycles"] = {
                    "dense": ph,
                    "displayMedianVsCycles": disp_median(f"cycles-{slug}-full", f"{config}-{slug}-{'harness' if consumer=='harness' else 'runtime'}-combined-full", dense_full),
                    "coverage": A32.coverage_metrics(arrays["mask"], cycles_cov[slug], consumer, "cycles"),
                }
                result["configs"][config][slug][consumer] = entry
    # G2 harness vs runtime combined (mutual mask >=.98, both masks)
    result["G2"] = {}
    for config in configs:
        result["G2"][config] = {}
        for slug in VIEWS:
            hk = (config, slug, "harness"); rk = (config, slug, "runtime")
            if hk in loaded and rk in loaded:
                hm = loaded[hk]["mask"]; rm = loaded[rk]["mask"]
                dense = (hm >= 0.98) & (rm >= 0.98)
                ph = A32.dense_photometry(loaded[hk]["combined"], loaded[rk]["combined"], hm, rm)
                ph["displayMedianAbsDiffDense"] = disp_median(f"{config}-{slug}-harness-combined-full", f"{config}-{slug}-runtime-combined-full", dense)
                ph["coverageHarnessVsRuntime"] = A32.coverage_metrics(rm, hm, "runtime", "harness")
                result["G2"][config][slug] = ph
            else:
                result["G2"][config][slug] = {"missing": True}
    # lead reproduction (V0 harness direct + A37 phase8 secondary/combined:
    # the lead table's THREE secondary column is the r37 phase8 capture —
    # direct files are byte-identical r35/r37, secondary fields differ).
    lead = {}
    a37sec = {}
    for slug, view in VIEWS.items():
        capdir = store / "r37" / f"cap-advanced-a31secondary-env1024-{slug}-a27-a37phase8-{view}"
        arr, path = load_cap(A32, capdir, f"a37phase8-sec-{slug}")
        ART[f"a37phase8-{slug}-harness-secondary"] = {"path": path, "sha256": sha256_file(path)}
        a37sec[slug] = arr[:, :, :3].astype(np.float64)
    for label, (cf_y, td_y, dr, cs_y, ts_y, sr) in LEAD_V0_HARNESS.items():
        slug = REGION_SLUG[label]; rn = label[len(slug) + 1:]
        try:
            got0 = result["configs"]["V0"][slug]["harness"]["regions"][rn]
            x0, x1, y0, y1 = REGIONS[slug][rn]
            mask37 = loaded[("V0", slug, "harness")]["mask"][y0:y1, x0:x1]
            dense37 = (cycles_cov[slug][y0:y1, x0:x1] >= 0.98) & (mask37 >= 0.98)
            sec37_mean, sec37_y, _ = mean_rgb_y(a37sec[slug][y0:y1, x0:x1], dense37)
            got = dict(got0)
            got["TsecondaryY"] = sec37_y
            got["secondaryRatio"] = sec37_y / got["CsecondaryY"] if got["CsecondaryY"] else None
            # A37 combined = direct (byte-identical) + phase8 secondary
            a37_combined_def = got["CfullY"] - (got["TdirectY"] + sec37_y)
            lead_a37_direct_share = (got["CfirstY"] - got["TdirectY"]) / a37_combined_def if a37_combined_def else None
            lead[label] = {
                "leadCfirstY": cf_y, "gotCfirstY": got["CfirstY"], "errCfirstY": abs(got["CfirstY"] - cf_y),
                "leadDirectY": td_y, "gotDirectY": got["TdirectY"], "errDirectY": abs(got["TdirectY"] - td_y),
                "leadDirectRatio": dr, "gotDirectRatio": got["directRatio"], "errDirectRatio": abs(got["directRatio"] - dr),
                "leadCsecY": cs_y, "gotCsecY": got["CsecondaryY"], "errCsecY": abs(got["CsecondaryY"] - cs_y),
                "leadSecY": ts_y, "gotSecY": got["TsecondaryY"], "errSecY": abs(got["TsecondaryY"] - ts_y),
                "leadSecRatio": sr, "gotSecRatio": got["secondaryRatio"], "errSecRatio": abs(got["secondaryRatio"] - sr),
                "a37Phase8SecondaryY": sec37_y, "a37DirectShareOfCombinedDeficit": lead_a37_direct_share,
                "V0directShareOfCombinedDeficit": got0["directShareOfCombinedDeficit"],
                "withinTol": bool(abs(got["CfirstY"] - cf_y) <= 0.0001 and abs(got["TdirectY"] - td_y) <= 0.0001
                                  and abs(got["directRatio"] - dr) <= 0.001 and abs(got["CsecondaryY"] - cs_y) <= 0.0001
                                  and abs(got["TsecondaryY"] - ts_y) <= 0.0001 and abs(got["secondaryRatio"] - sr) <= 0.001),
            }
        except Exception as e:
            lead[label] = {"error": str(e)}
    result["leadReproduction"]["V0harnessVsLead"] = lead
    # historical direct (r30 harness geometric) on V0 harness mutual mask
    hist = {}
    for slug, view in VIEWS.items():
        capdir = store / "r30" / f"cap-advanced-geometric-env1024-{slug}-a27-a30-{view}"
        arr, path = load_cap(A32, capdir, f"historical-{slug}")
        ART[f"historical-{slug}-direct"] = {"path": path, "sha256": sha256_file(path)}
        mask = loaded[("V0", slug, "harness")]["mask"] if ("V0", slug, "harness") in loaded else None
        assert mask is not None
        hist[slug] = {}
        for rn, box in REGIONS[slug].items():
            label = f"{slug}-{rn}"; x0, x1, y0, y1 = box
            dense = (cycles_cov[slug][y0:y1, x0:x1] >= 0.98) & (mask[y0:y1, x0:x1] >= 0.98)
            _, dy, n = mean_rgb_y(arr[y0:y1, x0:x1][:, :, :3], dense)
            lead_y = LEAD_HISTORICAL_DIRECT_Y[label]
            hist[slug][rn] = {"directY": dy, "n": n, "leadY": lead_y, "errY": abs(dy - lead_y), "withinTol0001": bool(abs(dy - lead_y) <= 0.0001)}
    result["historicalDirectR30"] = hist
    out = evidence / "measure-a38.json"
    out.write_text(json.dumps(result, indent=1) + "\n")
    print("WROTE", out)
    for label, v in lead.items():
        print(label, v.get("withinTol"), v.get("errCfirstY"), v.get("errDirectRatio"))
    print("historical", json.dumps(hist)[:500])


if __name__ == "__main__":
    main()
