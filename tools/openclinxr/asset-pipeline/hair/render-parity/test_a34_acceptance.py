#!/usr/bin/env python3
"""A34 acceptance-gate tests (pure python, no pytest): synthetic artifacts
exercise evaluate() gate logic — boundary pass/fail at the exact limits,
zero-valued agreement fields count as passing (never as missing), a single
failing required gate (e.g. crown) flips requiredPass, and G3 failures do
not affect the required verdict."""
import copy
import importlib.util
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent


def load_acceptance():
    spec = importlib.util.spec_from_file_location("a34acc", HERE / "a34-acceptance.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _stat(med=0.01, p95=0.05):
    return {"medianAbsErr": med, "p95AbsErr": p95}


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
        "G3": {}, "G3GatePass": {}, "clinicVariants": {},
    }
    for slug in ("nurse", "robert"):
        for who in ("harness", "runtime"):
            key = f"{slug}-{who}VsCyclesStudio"
            measure["G3"][key] = {
                "denseVsCycles": {"otherMeanY": 1.0, "refMeanY": 1.0},
                "displayMedianAbsDiffDense": 0.0,
                "regions": {"upper": {"ratioY": 1.0}},
                "regionalHarnessVsRuntimeDisplayMedian": {"upper": 0.0},
                "denseBlackFracBelow2": 0.0,
                "denseReferenceLeakage": 0.0,
            }
            measure["G3GatePass"][key] = True
        measure["clinicVariants"][slug] = {
            "final": {"medianY": 100.0, "fracBelow2": 0.0, "fracAbove205": 0.0}}
    od = {
        "fixtures": {
            "constant": {"pass": True},
            "linearGradient": {"pass": True},
            "singleCellAndBoundary": {"throughSingleCell": {"pass": True}},
        }
    }
    gpu = {}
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
        gpu[slug] = {
            "perDir": {f"cluster{i}": {
                "harnessGpuVsRef": _stat(), "runtimeGpuVsRef": _stat(),
                "harnessGpuVsRuntimeGpu": _stat(), "finite": True} for i in range(4)},
            "negativeDisplacedOriginGpuCluster0": {"medianAbsErr": 2.0},
        }
        sec[slug] = {
            "injected": {"maxRelDiff": 0.0},
            "energyImbalanceRel": {"maxHarness": 0.0, "maxRuntime": 0.0},
            "boundary": {
                "perAxis": {f"axis{i}": {"harness": [1.0, 1.0, 1.0]} for i in range(6)},
                "maxAbsDiff": 0.0},
            "cpuVoxelwise": {"indirectRelL1": 0.0, "uncollidedRelL1": 0.0},
            "clusterAssignmentIdentity": {
                "identical": True, "count": 1024, "agree": 1024, "disagree": 0,
                "frameSignatureHarnessReadbackMatches": True,
                "frameSignatureRuntimeMatches": True},
        }
    return measure, od, gpu, sec


def test_all_pass_with_zero_agreement_fields():
    acc = load_acceptance()
    m, o, g, s = minimal_artifacts()
    out = acc.evaluate(m, o, g, s)
    assert out["requiredPass"] is True, [n for n, v in out["gates"].items() if not v["pass"]]
    # A zero display median is a real zero, not a missing value.
    assert m["G2"]["nurse"]["combined"]["displayMedianAbsDiffDense"] == 0.0


def test_crown_failure_flips_required():
    acc = load_acceptance()
    m, o, g, s = minimal_artifacts()
    m["crownGate"]["original"]["pass"] = False
    out = acc.evaluate(m, o, g, s)
    assert out["requiredPass"] is False
    assert out["gates"]["crown.original"]["pass"] is False
    assert out["gates"]["crown.dark"]["pass"] is True


def test_gpu_median_boundary():
    acc = load_acceptance()
    m, o, g, s = minimal_artifacts()
    g["nurse"]["perDir"]["cluster2"]["runtimeGpuVsRef"] = _stat(med=0.05, p95=0.20)
    assert acc.evaluate(m, o, g, s)["requiredPass"] is True
    g["nurse"]["perDir"]["cluster2"]["runtimeGpuVsRef"] = _stat(med=0.0501, p95=0.20)
    out = acc.evaluate(m, o, g, s)
    assert out["requiredPass"] is False
    assert out["gates"]["b2gpu.nurse.cluster2.runtimeVsRef"]["pass"] is False


def test_injected_and_negative_detection():
    acc = load_acceptance()
    m, o, g, s = minimal_artifacts()
    s["robert"]["injected"]["maxRelDiff"] = 0.011
    out = acc.evaluate(m, o, g, s)
    assert out["gates"]["secondary.robert.injectedPowerWithin1pct"]["pass"] is False
    m, o, g, s = minimal_artifacts()
    o["nurse"]["negatives"]["cluster0"]["truncatedMaxSteps8"] = {"medianAbsErr": 0.0}
    out = acc.evaluate(m, o, g, s)
    assert out["gates"]["b2negative.nurse.truncatedMaxSteps8Detected"]["pass"] is False


def test_g3_failure_does_not_block_required():
    acc = load_acceptance()
    m, o, g, s = minimal_artifacts()
    m["G3GatePass"]["nurse-harnessVsCyclesStudio"] = False
    out = acc.evaluate(m, o, g, s)
    assert out["requiredPass"] is True
    assert out["g3ReportedSeparately"]["nurse-harnessVsCyclesStudio"]["aggregatePass"] is False


def test_missing_evidence_exits_nonzero():
    r = subprocess.run([sys.executable, str(HERE / "a34-acceptance.py"),
                        "/nonexistent/a34-evidence"], capture_output=True, text=True)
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
