#!/usr/bin/env python3
"""A26 measurements: native clinic columns, controls, motion probe, registration.
All photometry on display PNGs over the harness flat mask (primary views) unless stated.
"""
import json, pathlib
import numpy as np
from PIL import Image

E = pathlib.Path("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r26")
P = pathlib.Path("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17")
out = {}

def load_rgb(p):
    return np.asarray(Image.open(p).convert("RGB")).astype(np.float64)

def mask_of(slug, view):
    cap = E / f"cap-advanced-mask-{slug}-clinicworld-{view}"
    pngs = sorted(cap.glob("*.png"))
    img = np.asarray(Image.open(pngs[0]).convert("L")).astype(np.float64)
    return img > 128

def stats_over(img, mask):
    vals = img[mask]
    lum = vals @ np.array([0.2126, 0.7152, 0.0722])
    return {
        "median_rgb": [float(np.median(vals[:, c])) for c in range(3)],
        "mean_rgb": [float(vals[:, c].mean()) for c in range(3)],
        "mean_lum_display": float(lum.mean()),
        "median_lum_display": float(np.median(lum)),
        "black_clip_frac": float((lum < 2).mean()),
        "n_px": int(mask.sum()),
    }

# --- native columns (primary views with harness masks) ---
native = {}
for slug, view in [("nurse", "profile_p"), ("robert", "rear34")]:
    m = mask_of(slug, view)
    native[f"{slug}-{view}"] = {"mask_px": int(m.sum()), "columns": {}}
    for mode in ["legacy", "advanced", "advanced-pigment"]:
        p = E / f"clinic-{slug}-{mode}" / f"d0.75-{view}-strand.png"
        native[f"{slug}-{view}"]["columns"][mode] = stats_over(load_rgb(p), m)
    cols = native[f"{slug}-{view}"]["columns"]
    native[f"{slug}-{view}"]["advanced_minus_legacy_median_lum"] = cols["advanced"]["median_lum_display"] - cols["legacy"]["median_lum_display"]
    native[f"{slug}-{view}"]["pigment_minus_advanced_median_lum"] = cols["advanced-pigment"]["median_lum_display"] - cols["advanced"]["median_lum_display"]
out["native_primary"] = native

# --- controls (advanced in-session uniform toggles, primary views) ---
controls = {}
for slug, view in [("nurse", "profile_p"), ("robert", "rear34")]:
    m = mask_of(slug, view)
    base_dir = E / f"clinic-{slug}-advanced"
    full = stats_over(load_rgb(base_dir / f"d0.75-{view}-strand.png"), m)
    ns = stats_over(load_rgb(base_dir / f"d0.75-{view}-strand-noshadow.png"), m)
    nt = stats_over(load_rgb(base_dir / f"d0.75-{view}-strand-notrans.png"), m)
    controls[f"{slug}-{view}"] = {
        "full_mean_lum": full["mean_lum_display"],
        "noshadow_mean_lum": ns["mean_lum_display"],
        "notrans_mean_lum": nt["mean_lum_display"],
        "noshadow_over_full": ns["mean_lum_display"] / max(full["mean_lum_display"], 1e-9),
        "notrans_over_full": nt["mean_lum_display"] / max(full["mean_lum_display"], 1e-9),
        "mask_px": int(m.sum()),
    }
out["controls"] = controls

# --- motion probe (neutral vs flex -12deg, advanced) ---
motion = {}
for slug in ["nurse", "robert"]:
    neutral_bench = json.loads((E / f"clinic-{slug}-advanced/bench.json").read_text())
    flex_bench = json.loads((E / f"clinic-{slug}-advanced-flexm12/bench.json").read_text())
    def strand_entry(bench):
        return next(r for r in bench if r.get("kind") == "strand")
    n, f = strand_entry(neutral_bench), strand_entry(flex_bench)
    n_guides = json.loads((E / f"clinic-{slug}-advanced/guides-clinic.json").read_text())
    f_guides = json.loads((E / f"clinic-{slug}-advanced-flexm12/guides-clinic.json").read_text())
    def matdiff(a, b):
        return float(np.linalg.norm(np.array(a) - np.array(b)))
    motion[slug] = {
        "neutral_guide_sha1": n_guides.get("sha1"),
        "flex_guide_sha1": f_guides.get("sha1"),
        "guide_changed": n_guides.get("sha1") != f_guides.get("sha1"),
        "neutral_guideRevision": (n.get("diagnostics") or {}).get("guideRevision"),
        "flex_guideRevision": (f.get("diagnostics") or {}).get("guideRevision"),
        "bone_matrix_diff": matdiff(n["bone_matrix"], f["bone_matrix"]),
        "strand_matrix_diff": matdiff(n["strand_matrix"], f["strand_matrix"]),
        "neutral_drawn": (n.get("diagnostics") or {}).get("drawnChildCount"),
        "flex_drawn": (f.get("diagnostics") or {}).get("drawnChildCount"),
        "flex_view": f.get("view"),
    }
out["motion"] = motion

# --- diagnostics summary from benches ---
diag_summary = {}
for slug in ["nurse", "robert"]:
    for mode in ["legacy", "advanced", "advanced-pigment"]:
        bench = json.loads((E / f"clinic-{slug}-{mode}/bench.json").read_text())
        entry = next(r for r in bench if r.get("kind") == "strand")
        diag_summary[f"{slug}-{mode}"] = {
            "diagnostics": entry.get("diagnostics"),
            "advancedFailed": entry.get("advancedFailed"),
            "lodMeshes": entry.get("lodMeshes"),
            "views": [r["view"] for r in bench if r.get("kind") == "strand"],
        }
hdri_bench_path = E / "clinic-nurse-advanced-hdri/bench.json"
if hdri_bench_path.exists():
    bench = json.loads(hdri_bench_path.read_text())
    entry = next((r for r in bench if r.get("kind") == "strand"), None)
    diag_summary["nurse-advanced-hdri-attempt"] = {
        "diagnostics": entry.get("diagnostics") if entry else None,
        "advancedFailed": entry.get("advancedFailed") if entry else None,
    }
out["diagnostics"] = diag_summary

# --- harness evidence identity (material hash + counts at clinic cameras) ---
harness = {}
for slug, view in [("nurse", "profile_p"), ("robert", "rear34")]:
    cap = E / f"cap-advanced-env1024-{slug}-clinicworld-{view}"
    evs = sorted(cap.glob("*-evidence.json"))
    ev = json.loads(evs[0].read_text())
    ah = ev["parity"]["advancedHair"]
    harness[f"{slug}-{view}"] = {
        "materialHash": ah.get("materialHash"),
        "childCount": ah.get("childCount"),
        "directionalSamples": ah.get("directionalSamples"),
        "envSamples": ah.get("envSamples"),
        "odPerCluster": (ah.get("visibilityClusters") or {}).get("odPerCluster"),
        "pipeline": ev["parity"].get("pipeline"),
    }
out["harness_clinic"] = harness

(E / "measure-a26.json").write_text(json.dumps(out, indent=1) + "\n")
print(json.dumps(out, indent=1)[:6000])
