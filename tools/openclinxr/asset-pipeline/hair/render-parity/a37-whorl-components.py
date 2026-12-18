#!/usr/bin/env python3
"""A37 whorl/nurse-upper error decomposition (decision-rule evidence).

For each transport generation (A35 single10 caps in r35, A36 C1 caps in
r36, A37 phase8 caps in r37; harness consumer), per region:
  combined, direct-only (a31geometric), secondary-only (a31secondary)
mean linear Y over dense cycles+mask pixels. The store holds no Cycles
direct/secondary component EXRs (only beauty seeds), so the Cycles
secondary component is approximated as CyclesBeauty - candidateDirect,
which is exact iff candidate direct == Cycles first-event direct (the
A30-established geometric-direct identity, and direct captures are
grid-independent: verified bit-identical C0/C1 in A36). Errors vs that
approximated component decomposition are labelled as such.

Usage: a37-whorl-components.py STORE_ROOT REPO_ROOT outJson
"""
import glob
import importlib.util
import json
import pathlib
import sys

import numpy as np

STORE = pathlib.Path(sys.argv[1])
ROOT = pathlib.Path(sys.argv[2])
OUT = pathlib.Path(sys.argv[3])
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A32)

REGIONS = {"nurse": {"upper": (550, 710, 350, 470), "hanging": (600, 760, 700, 820)},
           "robert": {"whorl": (620, 760, 380, 500), "lower": (580, 720, 560, 680)}}
GENS = {
    "A35-single10": (STORE / "r35", "a35final"),
    "A36-C1-single5": (STORE / "r36", "a36cand"),
    "A37-phase8": (STORE / "r37", "a37phase8"),
}
MODES = {"combined": "advanced-a31combined-env1024", "direct": "advanced-a31geometric-env1024",
         "secondary": "advanced-a31secondary-env1024"}


def load_cap(capdir):
    fs = sorted(glob.glob(str(pathlib.Path(capdir) / "linear-*.halfbin")))
    assert fs, f"no halfbin in {capdir}"
    arr, _ = A32.load_halfbin(fs[0])
    return A32.to_native1280(arr)


def region_mean_y(img, cycles_cov, mask, box):
    x0, x1, y0, y1 = box
    d = (cycles_cov[y0:y1, x0:x1] >= 0.98) & (mask[y0:y1, x0:x1] >= 0.98)
    if d.sum() == 0:
        return None, 0
    return float(A32.lum(img[y0:y1, x0:x1][:, :, :3])[d].mean()), int(d.sum())


result = {"method": "per-region dense mean-Y decomposition; Cycles secondary approximated as CyclesBeauty-candidateDirect (labelled approximation, no Cycles component EXRs in store)", "generations": {}}
# Cycles beauty + coverage per actor via reference cache (same as studio measure).
spec_rc = importlib.util.spec_from_file_location("reference_cache", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/reference-cache.py")
rc = importlib.util.module_from_spec(spec_rc)
spec_rc.loader.exec_module(rc)
cycles = {}
for slug, view in (("nurse", "profile_p"), ("robert", "rear34")):
    record = rc.build_record(str(STORE), slug, view)
    entry = rc.lookup(str(STORE / "reference-cache"), record)
    seeds = [A32.load_exr(x["path"])[:, :, :3] for x in entry["seeds"]]
    beauty = A32.gauss15_downsample(sum(seeds) / len(seeds), 4)
    cov = np.clip(np.load(entry["coveragePath"]).astype(np.float64), 0, 1)
    cycles[slug] = (beauty, cov)

for gen, (edir, suffix) in GENS.items():
    result["generations"][gen] = {}
    for slug, view in (("nurse", "profile_p"), ("robert", "rear34")):
        beauty, cov = cycles[slug]
        entry = {}
        # mask from this generation's mask capture
        mask_dir = edir / f"cap-advanced-mask-{slug}-a27-{suffix}-{view}"
        mask_arr = load_cap(mask_dir)
        mask = np.clip(mask_arr[:, :, 0], 0, 1)
        comp = {}
        for mode_name, mode_token in MODES.items():
            capdir = edir / f"cap-{mode_token}-{slug}-a27-{suffix}-{view}"
            img = load_cap(capdir)
            comp[mode_name] = img
        entry["regions"] = {}
        for rn, box in REGIONS[slug].items():
            cy, n = region_mean_y(beauty, cov, mask, box)
            vals = {}
            for mode_name in MODES:
                vals[mode_name], _ = region_mean_y(comp[mode_name], cov, mask, box)
            # direct/secondary additivity check on the candidate itself
            add_err = vals["direct"] + vals["secondary"] - vals["combined"]
            cyc_sec_approx = cy - vals["direct"]
            entry["regions"][rn] = {
                "n": n, "cyclesBeautyY": cy,
                "candidateCombinedY": vals["combined"], "candidateDirectY": vals["direct"],
                "candidateSecondaryY": vals["secondary"],
                "combinedRatioVsCycles": vals["combined"] / cy if cy else None,
                "directRatioVsCyclesBeauty": vals["direct"] / cy if cy else None,
                "secondaryRatioVsApproxCyclesSecondary": (vals["secondary"] / cyc_sec_approx) if cyc_sec_approx else None,
                "approxCyclesSecondaryY": cyc_sec_approx,
                "additivityResidualY": add_err,
                "secondaryShareOfCombined": vals["secondary"] / vals["combined"] if vals["combined"] else None,
            }
        result["generations"][gen][slug] = entry
        print(gen, slug, {rn: round(v["combinedRatioVsCycles"] or 0, 5) for rn, v in entry["regions"].items()})

OUT.parent.mkdir(parents=True, exist_ok=True)
with open(OUT, "w") as fh:
    json.dump(result, fh, indent=1)
print("WROTE", OUT)
