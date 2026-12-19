#!/usr/bin/env python3
"""A39 fail-closed acceptance: validates measurement completeness and the
pre-registered decision rule. Missing/invalid evidence prevents a positive
verdict. Diagnostic execution success (all measurements complete and
validated) is distinguished from candidate acceptance (decision rule).

Usage: a39-acceptance.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r39)
Writes EVIDENCE_DIR/acceptance-a39.json; exit 0 iff diagnostic execution
succeeded (candidate verdict recorded either way), nonzero otherwise.
"""
import glob
import importlib.util
import json
import pathlib
import sys

import numpy as np

LUMW = np.array([0.2126, 0.7152, 0.0722])
REGIONS = ["nurse-upper", "nurse-hanging", "robert-whorl", "robert-lower"]


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main():
    store = pathlib.Path(sys.argv[1]); root = pathlib.Path(sys.argv[2]); E = pathlib.Path(sys.argv[3])
    meas = load_module("a39meas", root / "tools/openclinxr/asset-pipeline/hair/render-parity/a39-measure.py")
    a32 = load_module("a32m", root / "tools/openclinxr/asset-pipeline/hair/render-parity/a32-measure.py")
    geo_test = load_module("a39geotest", root / "tools/openclinxr/asset-pipeline/hair/render-parity/test_a39_geometry.py")
    measure = json.load(open(E / "measure-a39.json"))
    checks = {}
    failures = []

    def fail(msg):
        failures.append(msg)

    # completeness + S1 gates per region
    for label in REGIONS:
        r = measure["regions"].get(label)
        if r is None:
            fail(f"{label}: missing from measure-a39.json"); continue
        if len(r.get("perDirection", [])) != 4:
            fail(f"{label}: perDirection!=4")
        rec = r["reconstructionVsDirectPass"]
        checks[f"{label}.reconstructionRelL1Y"] = rec["relL1Y"]
        if not rec["passGate1pct"]:
            fail(f"{label}: D0 reconstruction relL1 gate failed {rec}")
        posmax = r["identityPositionAgreement"]["posErrMm"]["max"]
        checks[f"{label}.posErrMaxMm"] = posmax
        if not r["identityPositionAgreement"]["gate0p05mmMax"]:
            fail(f"{label}: position agreement gate failed max={posmax}")
        splitmax = r["tauSplitVsFull"]["absDiff"]["max"]
        checks[f"{label}.tauSplitMaxAbsDiff"] = splitmax
        if splitmax > 1e-3:
            fail(f"{label}: tauNear+tauFar vs full max {splitmax} > 1e-3")
        gv = r["gaussReconVsV0NativeDirect"]["relErrDenseMeanRGB"]
        checks[f"{label}.gaussVsV0RelErr"] = gv
        if any(v is None or v > 0.01 for v in gv.values()):
            fail(f"{label}: gauss recon vs V0 dense-mean rel err >1%: {gv}")
        if "sampledEvaluation" in r:
            ns = r["sampledEvaluation"]["nSample"]
            checks[f"{label}.nSample"] = ns
            if ns < 10000:
                fail(f"{label}: sampled evaluation n={ns} < 10000")
        elif "fullEvaluation" in r:
            checks[f"{label}.nOccupiedHi"] = r["nOccupiedHi"]
            if r["nOccupiedHi"] < 10000:
                fail(f"{label}: full occupied count too small")
        else:
            fail(f"{label}: neither full nor sampled evaluation present")

    # S2 synthetic geometry validation (rerun; tangency is the recorded
    # ambiguous case inside test_tangency_recorded_separately)
    geo_results = {}
    for name in sorted(n for n in dir(geo_test) if n.startswith("test_")):
        try:
            getattr(geo_test, name)()
            geo_results[name] = "PASS"
        except Exception as exc:  # noqa: BLE001
            geo_results[name] = f"FAIL {exc!r}"
            fail(f"geometry synthetic {name}: {exc!r}")
    checks["geometrySynthetic"] = geo_results

    # runtime mask regression + repaired captures
    def load_native(pat):
        fs = sorted(glob.glob(str(pat)))
        assert fs, f"missing {pat}"
        arr, _ = a32.load_halfbin(fs[0])
        return a32.to_native1280(arr)[:, :, :3].astype(np.float64), fs[0]
    mask_checks = {}
    bad_arr, bad_path = load_native(store / "r38/cap-appmask-env1024-nurse-a28-clinicreplay-a38proj4-profile_p-DEFECTIVE-backup/linear-*.halfbin")
    rep_bad = meas.validate_runtime_mask(bad_arr)
    mask_checks["defectiveA38Nurse"] = rep_bad
    if rep_bad["ok"]:
        fail("defective A38 mask unexpectedly ACCEPTED by validator")
    for slug, view in (("nurse", "profile_p"), ("robert", "rear34")):
        arr, p = load_native(E / f"cap-appmask-cluster-env1024-{slug}-a28-a39mask-{view}/linear-*.halfbin")
        rep = meas.validate_runtime_mask(arr)
        mask_checks[f"repaired{slug}"] = rep
        if not rep["ok"]:
            fail(f"repaired {slug} runtime mask rejected: {rep}")
        ev = json.load(open(E / f"cap-appmask-cluster-env1024-{slug}-a28-a39mask-{view}/appmask-cluster-env1024-{slug}-a28-a39mask-{view}-evidence.json"))
        diag = ev.get("appAdvancedHairDraw", {}).get("strandDiagnostics", {})
        mask_checks[f"repaired{slug}Draw"] = {"clusterVisibility": diag.get("clusterVisibility"),
                                             "lodForcedFullDetail": diag.get("lodForcedFullDetail"),
                                             "drawnChildCount": diag.get("drawnChildCount")}
        if diag.get("clusterVisibility") is not True or diag.get("lodForcedFullDetail") is not True or diag.get("drawnChildCount") != 40000:
            fail(f"repaired {slug} draw diagnostics unexpected: {mask_checks[f'repaired{slug}Draw']}")
    checks["runtimeMasks"] = mask_checks

    # density spot-check presence (nurse/robert first regions)
    for label in ("nurse-upper", "robert-whorl"):
        r = measure["regions"].get(label, {})
        if "densitySpotCheckPythonVsGPU" not in r:
            fail(f"{label}: python density spot-check missing")

    diagnostic_ok = not failures

    # --- decision rule (candidate acceptance) ---
    def ev_of(label):
        r = measure["regions"][label]
        ev = r.get("fullEvaluation") or r.get("sampledEvaluation")
        cm = ev.get("caseMeansDense") or ev.get("caseMeansDenseEst")
        cb = ev.get("combinedMeansDense") or ev.get("combinedMeansDenseEst")
        return r, ev, cm, cb
    decision = {}
    nu_r, nu_ev, nu_cm, nu_cb = ev_of("nurse-upper")
    decision["nurseUpperRecovery"] = nu_ev["recoveryR"]
    decision["nurseUpperRecoveryBootCI"] = [nu_ev["blockBootstrap"]["recovery"]["p025"], nu_ev["blockBootstrap"]["recovery"]["p975"]]
    decision["nurseUpperGate50pct"] = bool(nu_ev["recoveryR"] >= 0.50 and nu_ev["blockBootstrap"]["recovery"]["p025"] > 0.25)
    rw_r, rw_ev, rw_cm, rw_cb = ev_of("robert-whorl")
    decision["robertWhorlDirectImproves"] = bool(rw_cm["Vnear"]["Y"] > rw_cm["V0"]["Y"])
    decision["robertWhorlRecovery"] = rw_ev["recoveryR"]
    for label in ("nurse-hanging", "robert-lower"):
        _, ev, cm, _ = ev_of(label)
        decision[f"{label}NoMaterialRegression"] = bool(cm["Vnear"]["Y"] >= cm["V0"]["Y"])
        decision[f"{label}Recovery"] = ev["recoveryR"]
    # combined preservation on regional Y-ratio passing set (V0 in [0.80,1.25])
    preservation = {}
    for label in REGIONS:
        _, _, cm, cb = ev_of(label)
        v0pass = 0.80 <= cb["V0"]["ratioVsCfullY"] <= 1.25
        vnpass = 0.80 <= cb["Vnear"]["ratioVsCfullY"] <= 1.25
        preservation[label] = {"v0CombinedRatio": cb["V0"]["ratioVsCfullY"], "vnearCombinedRatio": cb["Vnear"]["ratioVsCfullY"],
                               "v0Passing": bool(v0pass), "vnearPassing": bool(vnpass),
                               "preserved": bool((not v0pass) or vnpass)}
    decision["combinedPreservation"] = preservation
    decision["combinedPreservationGate"] = bool(all(v["preserved"] for v in preservation.values()))
    # origin/adjacency uncertainty vs effect (nurse-upper energy-weighted)
    sens_spread = {}
    for label in REGIONS:
        r = measure["regions"][label]
        spreads = []
        for ci in range(4):
            s = r["sensitivity"][f"cluster{ci}"]
            vals = [s["centreClear"], s["surfaceClear"], s["adjacentExcludedClear"]]
            w = r["perDirection"][ci]["energyFracOfUnattenuatedDirectY"] or 0.0
            spreads.append((max(vals) - min(vals)) * w)
        sens_spread[label] = float(sum(spreads))
    # energy-weighted clear-vs-grid gap for nurse-upper
    r = measure["regions"]["nurse-upper"]
    gap = sum((pd["energyFracOfUnattenuatedDirectY"] or 0) * (pd["clearFracRadianceWeighted"] - pd["gridMeanTransNearRadianceWeighted"])
              for pd in r["perDirection"])
    decision["nurseUpperSensitivitySpreadEnergyWeighted"] = sens_spread["nurse-upper"]
    decision["nurseUpperClearMinusGridEnergyWeighted"] = float(gap)
    decision["effectExceedsOriginAdjacencyUncertainty"] = bool(abs(gap) > sens_spread["nurse-upper"])
    decision["sensitivitySpreadByRegion"] = sens_spread

    candidate_ok = bool(diagnostic_ok and decision["nurseUpperGate50pct"] and decision["robertWhorlDirectImproves"]
                        and decision["nurse-hangingNoMaterialRegression"] and decision["robert-lowerNoMaterialRegression"]
                        and decision["combinedPreservationGate"] and decision["effectExceedsOriginAdjacencyUncertainty"])
    result = {
        "diagnosticExecutionSuccess": diagnostic_ok,
        "measurementFailures": failures,
        "candidateAcceptance": candidate_ok,
        "verdict": ("ACCEPT near-field replacement for a subsequent implementation round" if candidate_ok
                    else "REJECT near-field replacement as the principal general correction (diagnostic complete)"
                    if diagnostic_ok else "INCOMPLETE evidence — no verdict"),
        "decisionRule": decision,
        "checks": checks,
        "casesY": {label: {k: v["Y"] for k, v in (ev_of(label)[2]).items()} for label in REGIONS},
        "cyclesFirstY": {label: measure["regions"][label]["cyclesDenseMean"]["CfirstY"] for label in REGIONS},
    }
    out = E / "acceptance-a39.json"
    out.write_text(json.dumps(result, indent=1) + "\n")
    print(f"diagnosticExecutionSuccess={diagnostic_ok} candidateAcceptance={candidate_ok}")
    print(result["verdict"])
    for f in failures:
        print("FAIL", f)
    print("WROTE", out)
    return 0 if diagnostic_ok else 1


if __name__ == "__main__":
    sys.exit(main())
