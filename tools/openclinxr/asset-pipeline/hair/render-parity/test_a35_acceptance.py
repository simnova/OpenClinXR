#!/usr/bin/env python3
"""A35 acceptance tests (pure python, no pytest): synthetic artifacts
exercise evaluate() — production B2 angle/OD/sample/truncation gates, the
A34 double-conversion negative (broken probe must fail nurse production B2
while fixed passes; robert uniform control invisible), crown flipping the
required verdict, complete-G3 leakage/black inclusion, and fail-closed
missing evidence."""
import copy
import importlib.util
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent


def load_acceptance():
    spec = importlib.util.spec_from_file_location("a35acc", HERE / "a35-acceptance.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _stat(med=0.01, p95=0.05):
    return {"medianAbsErr": med, "p95AbsErr": p95}


def _perdir(broken=False):
    out = {}
    for i in range(4):
        out[f"cluster{i}"] = {
            "harnessGpuVsRef": _stat(),
            "runtimeProductionVsRef": _stat(0.12, 1.8) if broken else _stat(),
            "harnessGpuVsRuntimeProduction": _stat(0.10, 1.5) if broken else _stat(),
            "finite": True, "n": 12800,
            "finalDirAngularErrDeg": {"harnessFrameEntryMax": 0.0,
                                      "runtimeProductionMax": 1.1 if broken else 0.0},
            "truncatedRays": {"harness": 0, "runtime": 0},
        }
    return out


def minimal_artifacts():
    measure = {
        "G2GatePass": {"nurse": True, "robert": True},
        "G2": {s: {"combined": {"displayMedianAbsDiffDense": 0.0}} for s in ("nurse", "robert")},
        "registration": {s: {"gatePass": True, "landmarksIndependent": {}, "coverageHarnessVsRuntime": {}}
                         for s in ("nurse", "robert")},
        "stageARegistrationPass": True,
        "crownGate": {"original": {"pass": True}, "dark": {"pass": True}},
        "modePhotometry": {s: {"additiveReconstruction": {
            "harness": {"Y": {"relDiff": 0.0}}, "runtime": {"Y": {"relDiff": 0.0}}}}
            for s in ("nurse", "robert")},
        "transportEnergy": {s: {"consumerComparison": {"injectedRelDiffPerChannel": [0.0, 0.0, 0.0]}}
                            for s in ("nurse", "robert")},
        "G3": {}, "G3GatePass": {}, "clinicVariants": {}, "clinicInvarianceVsA34": {},
    }
    for slug in ("nurse", "robert"):
        for who in ("harness", "runtime"):
            key = f"{slug}-{who}VsCyclesStudio"
            measure["G3"][key] = {
                "denseVsCycles": {"otherMeanY": 1.0, "refMeanY": 1.0},
                "displayMedianAbsDiffDense": 0.0,
                "regions": {"upper": {"ratioY": 1.0}},
                "regionalGates": {"upper": {"pass": True}},
                "aggregatePass": True,
                "denseBlackFracBelow2": 0.0,
                "denseReferenceLeakage": 0.0,
                "denseDomainDisagreement98": 0.0,
            }
            measure["G3GatePass"][key] = True
        measure["clinicVariants"][slug] = {
            "final": {"medianY": 100.0, "fracBelow2": 0.0, "fracAbove205": 0.0},
            "finalDark": {"medianY": 40.0, "fracBelow2": 0.0, "fracAbove205": 0.0}}
    od = {"fixtures": {"constant": {"pass": True}, "linearGradient": {"pass": True},
                       "singleCellAndBoundary": {"throughSingleCell": {"pass": True}}}}
    sec = {}
    for slug in ("nurse", "robert"):
        od[slug] = {
            "canonical": {"depositedWeight": 1.0, "intendedIntegralM2": 1.0, "escapedWeight": 0},
            "runtimeFrameBake": {"integralRelDiffVsCanonicalDeposited": 0.0,
                                 "densityRawStats": {"escapedWeight": 0}},
            "voxelwise": {"sameDims": True, "sameCell": True, "minDeltaM": [0.0, 0.0, 0.0], "relL1": 0.0},
            "perDir": {f"cluster{i}": {
                "truncated": {"harness": 0, "runtime": 0},
                "maxStepsRequired": {"harness": 300, "runtime": 300},
                "glsl512Ok": True} for i in range(4)},
            "negatives": {"cluster0": {n: {"medianAbsErr": 1.0} for n in (
                "rotatedAxesXY", "displacedOriginHalfCell", "incorrectScaleKappaX1p5",
                "mismatchedChildIds", "truncatedMaxSteps8")}},
        }
        sec[slug] = {
            "injected": {"maxRelDiff": 0.0},
            "energyImbalanceRel": {"maxHarness": 0.0, "maxRuntime": 0.0},
            "boundary": {"perAxis": {f"axis{i}": {"harness": [1.0, 1.0, 1.0]} for i in range(6)},
                         "maxAbsDiff": 0.0},
            "cpuVoxelwise": {"indirectRelL1": 0.0, "uncollidedRelL1": 0.0},
            "clusterAssignmentIdentity": {"identical": True, "count": 1024, "agree": 1024, "disagree": 0,
                                          "frameSignatureHarnessReadbackMatches": True,
                                          "frameSignatureRuntimeMatches": True},
        }
    probe = {s: {"perDir": _perdir(False), "negativeDisplacedOriginGpuCluster0": {"medianAbsErr": 2.0}}
             for s in ("nurse", "robert")}
    # Broken probe: nurse fails (double conversion), robert control invisible.
    probe_broken = {"nurse": {"perDir": _perdir(True), "negativeDisplacedOriginGpuCluster0": {"medianAbsErr": 2.0}},
                    "robert": {"perDir": _perdir(False), "negativeDisplacedOriginGpuCluster0": {"medianAbsErr": 0.5}}}
    return measure, probe, probe_broken, od, sec


def test_all_pass_and_negative_detected():
    acc = load_acceptance()
    m, p, pb, o, s = minimal_artifacts()
    out = acc.evaluate(m, p, pb, o, s)
    assert out["requiredPass"] is True, [n for n, v in out["gates"].items() if not v["pass"]]
    assert out["verdicts"]["productionB2"]["pass"] is True
    assert out["verdicts"]["productionB2"]["negativeControl"]["a34DoubleConversionFailsOd"] is True
    assert out["verdicts"]["productionB2"]["negativeControl"]["a34DoubleConversionFailsAngle"] is True
    assert out["gates"]["prodB2.negative.robertUniformControlInvisible"]["pass"] is True


def test_broken_probe_passing_nurse_fails_required():
    # If the "broken" probe unexpectedly passed production B2 on the nurse,
    # the negative control itself is broken -> required must fail.
    acc = load_acceptance()
    m, p, pb, o, s = minimal_artifacts()
    pb["nurse"]["perDir"] = _perdir(False)
    out = acc.evaluate(m, p, pb, o, s)
    assert out["requiredPass"] is False
    assert out["gates"]["prodB2.negative.a34DoubleConversionFailsOd"]["pass"] is False


def test_angle_and_truncation_gates():
    acc = load_acceptance()
    m, p, pb, o, s = minimal_artifacts()
    p["nurse"]["perDir"]["cluster2"]["finalDirAngularErrDeg"]["runtimeProductionMax"] = 0.011
    out = acc.evaluate(m, p, pb, o, s)
    assert out["gates"]["prodB2.nurse.cluster2.angleRuntime"]["pass"] is False
    assert out["requiredPass"] is False
    m, p, pb, o, s = minimal_artifacts()
    p["robert"]["perDir"]["cluster1"]["truncatedRays"]["runtime"] = 3
    out = acc.evaluate(m, p, pb, o, s)
    assert out["gates"]["prodB2.robert.cluster1.noTruncated"]["pass"] is False


def test_crown_failure_flips_required():
    acc = load_acceptance()
    m, p, pb, o, s = minimal_artifacts()
    m["crownGate"]["original"]["pass"] = False
    out = acc.evaluate(m, p, pb, o, s)
    assert out["requiredPass"] is False
    assert out["verdicts"]["crown"]["pass"] is False
    assert out["verdicts"]["productionB2"]["pass"] is True


def test_g3_complete_verdict_separate():
    acc = load_acceptance()
    m, p, pb, o, s = minimal_artifacts()
    m["G3GatePass"]["nurse-harnessVsCyclesStudio"] = False
    m["G3"]["nurse-harnessVsCyclesStudio"]["denseReferenceLeakage"] = 0.02
    out = acc.evaluate(m, p, pb, o, s)
    assert out["requiredPass"] is True
    assert out["verdicts"]["G3"]["perConsumer"]["nurse-harnessVsCyclesStudio"]["completePass"] is False
    assert out["verdicts"]["G3"]["pass"] is False


def test_missing_evidence_exits_nonzero():
    r = subprocess.run([sys.executable, str(HERE / "a35-acceptance.py"),
                        "/nonexistent/a35-evidence"], capture_output=True, text=True)
    assert r.returncode != 0


if __name__ == "__main__":
    _fns = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    _failed = 0
    for _n, _f in _fns:
        try:
            _f()
            print("PASS", _n)
        except Exception as _e:  # noqa: BLE001 - test runner must report and continue
            _failed += 1
            print("FAIL", _n, repr(_e))
    sys.exit(1 if _failed else 0)
