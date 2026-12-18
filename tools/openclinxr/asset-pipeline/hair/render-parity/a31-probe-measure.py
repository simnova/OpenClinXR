#!/usr/bin/env python3
"""A31 S1 GPU OD probe measurement: harness odview linear halfbin vs runtime
odmap (debug mode 5) linear halfbin. Both encode g = 1-exp(-OD*0.35) along
the view direction (nearest-cluster assignment in both consumers).
OD = -log(1-g)/0.35, clipped to g<=0.999. Dense domain: both r30 masks >=0.98.
Usage: a31-probe-measure.py EVIDENCE_DIR(r31) STORE_ROOT
"""
import glob, json, pathlib, sys
import numpy as np

E = pathlib.Path(sys.argv[1]); STORE = pathlib.Path(sys.argv[2]); R30 = STORE / "r30"

def load(cap):
    f = sorted(glob.glob(str(pathlib.Path(cap) / "linear-*.halfbin")))
    assert f, f"no halfbin in {cap}"
    m = json.load(open(f[0].replace(".halfbin", ".json")))
    return np.fromfile(f[0], dtype="<f2").reshape(m["height"], m["width"], 4).astype(np.float64)

def od_from(g):
    g = np.clip(g, 0, 0.999)
    return -np.log(1.0 - g) / 0.35

out = {}
for slug, view in (("nurse", "profile_p"), ("robert", "rear34")):
    har = load(E / f"cap-advanced-odprobe-env1024-{slug}-a27-a31-{view}")[:, :, 0]
    app = load(E / f"cap-appadvanced-cluster-odprobe-env1024-{slug}-a28-clinicreplay-a31-{view}")[:, :, 0]
    mh = np.clip(load(R30 / f"cap-advanced-mask-{slug}-a27-a30-{view}")[:, :, 0], 0, 1)
    ma = np.clip(load(R30 / f"cap-appmask-env1024-{slug}-a28-clinicreplay-a30-{view}")[:, :, 0], 0, 1)
    dense = (mh >= 0.98) & (ma >= 0.98)
    assert dense.sum() > 1000, slug
    oh = od_from(har)[dense]; oa = od_from(app)[dense]
    err = np.abs(oa - oh); signed = oa - oh
    # restrict to unsaturated probes (both g < 0.95 => OD < ~8.6) for a second stat
    sat = (har[dense] < 0.95) & (app[dense] < 0.95)
    def stats(e, s):
        return {"n": int(e.size), "medianAbsErr": float(np.median(e)), "p95AbsErr": float(np.percentile(e, 95)),
                "meanSigned": float(np.mean(s)), "medianSigned": float(np.median(s))}
    out[slug] = {
        "densePx": int(dense.sum()),
        "all": stats(err, signed),
        "unsaturated": stats(err[sat], signed[sat]) if sat.any() else None,
        "harnessOdMean": float(oh.mean()), "runtimeOdMean": float(oa.mean()),
        "harnessOdP50": float(np.median(oh)), "runtimeOdP50": float(np.median(oa)),
        "gate": {"medianAbsErrMax": 0.05, "p95AbsErrMax": 0.20},
    }
    print(slug, out[slug])
(E / "probe-measure.json").write_text(json.dumps(out, indent=1) + "\n")
print("WROTE", E / "probe-measure.json")
