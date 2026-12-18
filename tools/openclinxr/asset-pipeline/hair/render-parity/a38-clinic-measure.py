#!/usr/bin/env python3
"""A38 clinic integration controls: ordinary frozen clinic original/dark
captures must remain on the scalar native path. Crown P95/bin8 (A37
estimators), encounter black/above-205 fractions on depth-dense masks,
Robert nape band (x650:735,y660:665), and PNG identity vs A35 controls.

Usage: a38-clinic-measure.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r38)
"""
import hashlib
import importlib.util
import json
import pathlib
import sys

import numpy as np

STORE = pathlib.Path(sys.argv[1]); ROOT = pathlib.Path(sys.argv[2]); E = pathlib.Path(sys.argv[3])
spec = importlib.util.spec_from_file_location("a32m", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
A32 = importlib.util.module_from_spec(spec); spec.loader.exec_module(A32)


def sha(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()


def profile_metrics(reg, y0):
    rowmean = reg.mean(axis=1)
    n = len(rowmean); d = np.diff(rowmean); nd = len(d)
    F = np.fft.rfft(d)
    return {"nRows": int(n), "p95AbsRowDiff": float(np.percentile(np.abs(d), 95)),
            "bin8Amplitude": float(2 * np.abs(F[8]) / nd) if nd > 8 else None,
            "minRowMean": float(rowmean.min()), "minRow": int(int(np.argmin(rowmean)) + y0)}


def crown_png(path):
    p = pathlib.Path(path)
    assert p.exists() and p.stat().st_size > 0, f"MISSING crown png {p}"
    L, _ = A32.load_png_lum(p)
    box = profile_metrics(L[327:423, 540:700], 327)
    strips = {f"strip{si}_x{x0}": profile_metrics(L[327:423, x0:x0 + 40], 327) for si, x0 in enumerate((540, 580, 620, 660))}
    return {"path": str(p), "sha256": sha(p), "box": box, "strips": strips,
            "p95AbsRowDiff": box["p95AbsRowDiff"], "bin8Amplitude": box["bin8Amplitude"],
            "maxStripP95": max(s["p95AbsRowDiff"] for s in strips.values()),
            "maxStripBin8": max(s["bin8Amplitude"] or 0 for s in strips.values())}


def depth_dense(capdir, view, label):
    p = pathlib.Path(capdir) / f"matched-{view}-5120.halfbin"
    assert p.exists(), f"MISSING depthmask {p} ({label})"
    dh, meta = A32.load_halfbin(p, flipud=True)
    assert meta.get("depthMask") is True, f"{label}: depth meta not depthMask"
    return np.clip(A32.to_native1280(dh)[:, :, 0], 0, 1)


def encounter_stats(png, dense):
    L, _ = A32.load_png_lum(png)
    v = L[dense]
    return {"medianY": float(np.median(v)), "fracBelow2": float((v < 2).mean()),
            "fracAbove205": float((v > 205).mean()), "nDense": int(dense.sum()),
            "sha256": sha(png)}


result = {"artifacts": {}}
# ---- nurse crown ----
crown_specs = {
    "A35-original": STORE / "r35/clinic-nurse-a35final/d0.75-profile_p-strand.png",
    "A38scalar-original": E / "clinic-nurse-a38scalar/d0.75-profile_p-strand.png",
    "A37phase8-original": STORE / "r37/clinic-nurse-a37phase8/d0.75-profile_p-strand.png",
    "A35-dark": STORE / "r35/clinic-nurse-a35final-dark/d0.75-profile_p-strand.png",
    "A38scalar-dark": E / "clinic-nurse-a38scalar-dark/d0.75-profile_p-strand.png",
}
result["nurseCrown"] = {}
for label, p in crown_specs.items():
    if p.exists():
        result["nurseCrown"][label] = crown_png(p)
    else:
        result["nurseCrown"][label] = {"missing": str(p)}
    print("crown", label, result["nurseCrown"][label].get("p95AbsRowDiff"), result["nurseCrown"][label].get("maxStripP95"))
# ---- encounters (depth-dense) ----
result["encounters"] = {}
for slug, view in (("nurse", "profile_p"), ("robert", "rear34")):
    entry = {}
    for gen, base in (("A35", STORE / "r35"), ("A38scalar", E)):
        suffix = "a35final" if gen == "A35" else "a38scalar"
        dm = depth_dense(base / f"clinic-{slug}-{suffix}-depthmask", view, f"{gen}-{slug}")
        dense = dm >= 0.98
        entry[gen] = {
            "depthCoverageMean": float(dm.mean()),
            "original": encounter_stats(base / f"clinic-{slug}-{suffix}/d0.75-{view}-strand.png", dense),
            "dark": encounter_stats(base / f"clinic-{slug}-{suffix}-dark/d0.75-{view}-strand.png", dense),
        }
    result["encounters"][slug] = entry
    print("encounter", slug, {g: (round(v["original"]["fracBelow2"], 4), round(v["dark"]["fracBelow2"], 4), round(v["original"]["fracAbove205"], 4)) for g, v in entry.items()})
# ---- Robert nape band y660:665 x650:735 (lead band definition) ----
dm38 = depth_dense(E / "clinic-robert-a38scalar-depthmask", "rear34", "a38-robert")
band = dm38[660:665, 650:735]
Lorig, _ = A32.load_png_lum(E / "clinic-robert-a38scalar/d0.75-rear34-strand.png")
Lhid, _ = A32.load_png_lum(E / "clinic-robert-a38scalar-scalphidden/d0.75-rear34-strand.png")
result["robertNapeBand"] = {
    "box": [650, 735, 660, 665],
    "meanDepthCoverage": float(band.mean()),
    "medianYOriginal": float(np.median(Lorig[660:665, 650:735])),
    "medianYScalpHidden": float(np.median(Lhid[660:665, 650:735])),
    "leadReference": {"meanDepthCoverage": 0.674814, "medianYOriginal": 155.106, "medianYScalpHidden": 192.685},
}
print("nape", result["robertNapeBand"])
out = E / "clinic-measure-a38.json"
out.write_text(json.dumps(result, indent=1) + "\n")
print("WROTE", out)
