#!/usr/bin/env python3
"""A32 negative tests: shifted coverage/landmarks, wrong guide identity and
missing masks must fail the Stage A gate (measure exits nonzero via gate)."""
import importlib.util
from pathlib import Path
import re
from contextlib import contextmanager
import numpy as np

HERE = Path(__file__).parent


@contextmanager
def raises(exc, match=None):
    try:
        yield
    except exc as e:
        if match is not None and not re.search(match, str(e)):
            raise AssertionError(f"{exc.__name__} raised but {match!r} not in {e}")
        return
    raise AssertionError(f"{exc.__name__} not raised")
spec = importlib.util.spec_from_file_location("a32_measure", HERE / "a32-measure.py")
M = importlib.util.module_from_spec(spec); spec.loader.exec_module(M)


def blob_mask(shift=0):
    m = np.zeros((1000, 1280))
    m[300:700, 400:900] = 0.97
    m[250:300, 400:900] = 0.6
    if shift:
        m = np.roll(m, shift, axis=1)
    return m


def good_reg():
    return {"landmarksIndependent": {"rmsPx": 0.2},
            "phaseHarnessVsRuntime": {"dx": 0.1, "dy": -0.1},
            "coverageHarnessVsRuntime": {"iou05": 0.995, "mae": 0.005},
            "identity": {"pass": True}}


def test_gate_passes_on_good_metrics():
    ok, reasons = M.gate_evaluate(good_reg())
    assert ok and reasons == []


def test_shifted_coverage_fails_phase_and_iou():
    a = blob_mask(0); b = blob_mask(3)
    ph = M.phase_correlation(a, b)
    assert abs(ph["dx"]) > 1.0
    cov = M.coverage_metrics(a, b)
    reg = good_reg(); reg["phaseHarnessVsRuntime"] = ph; reg["coverageHarnessVsRuntime"] = cov
    ok, reasons = M.gate_evaluate(reg)
    assert not ok and any("phase" in r for r in reasons)


def test_shifted_landmarks_fail_rms():
    rng = np.random.default_rng(0)
    can = rng.uniform(0, 1280, (50, 2))
    app = can + np.array([2.0, 0.0])
    lm = M.landmark_rms(app, can)
    assert lm["rmsPx"] > 1.0
    reg = good_reg(); reg["landmarksIndependent"] = lm
    ok, reasons = M.gate_evaluate(reg)
    assert not ok and any("landmark" in r for r in reasons)


def test_wrong_guide_identity_fails():
    ident = {"guidesShaMatch": False, "densityProvenanceMatch": True, "groomMaxAbsDiff": 0.0,
             "capsuleCount": 6, "bodyProjection": 1, "expectedProjection": 1, "capsulesMaxAbsDiff": 0.0}
    assert M.identity_pass(ident) is False
    reg = good_reg(); reg["identity"] = {"pass": M.identity_pass(ident)}
    ok, reasons = M.gate_evaluate(reg)
    assert not ok


def test_missing_mask_fails_closed(tmp_path):
    with raises(AssertionError, match="MISSING"):
        M.need(tmp_path / "nope.npy", "test-mask")


def test_nonfinite_coverage_rejected():
    a = blob_mask(0); b = blob_mask(0); b[10, 10] = np.nan
    with raises(AssertionError):
        M.coverage_metrics(a, b)


if __name__ == "__main__":
    import inspect, sys, tempfile
    failed = 0
    for name, fn in sorted((n, f) for n, f in globals().items() if n.startswith("test_") and callable(f)):
        try:
            if "tmp_path" in inspect.signature(fn).parameters:
                with tempfile.TemporaryDirectory() as d:
                    fn(Path(d))
            else:
                fn()
            print(f"PASS {name}")
        except Exception as e:
            failed += 1
            print(f"FAIL {name}: {type(e).__name__}: {e}")
    sys.exit(1 if failed else 0)
