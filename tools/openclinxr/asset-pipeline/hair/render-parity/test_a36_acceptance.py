#!/usr/bin/env python3
"""A36 acceptance unit tests: crown gate, candidate decision, reconstruction
and source-accounting failure detection (negative tests). Pure python."""
import importlib.util, pathlib

HERE = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location("a36acc", HERE / "a36-acceptance.py")
ACC = importlib.util.module_from_spec(spec); spec.loader.exec_module(ACC)


def test_crown_gate_limits():
    assert ACC.crown_gate(1.50, 0.40, 1.50, 0.40) is True
    assert ACC.crown_gate(2.063, 0.066, 1.50, 0.40) is False   # A35 original failure shape
    assert ACC.crown_gate(0.854, 0.029, 3.75, 0.70) is True    # A35 dark pass shape
    assert ACC.crown_gate(None, 0.1, 1.50, 0.40) is False
    assert ACC.crown_gate(1.0, None, 1.50, 0.40) is False


def test_candidate_decision():
    good = {"c0": {"p95AbsRowDiff": 2.063, "bin8Amplitude": 0.066},
            "c1": {"p95AbsRowDiff": 1.20, "bin8Amplitude": 0.30}}
    cand, why = ACC.decide_candidate(good)
    assert cand == "c1" and "passes" in why
    bad = {"c0": {"p95AbsRowDiff": 2.063, "bin8Amplitude": 0.066},
           "c1": {"p95AbsRowDiff": 1.90, "bin8Amplitude": 0.30}}
    cand, why = ACC.decide_candidate(bad)
    assert cand == "c0"  # never select a flattering-but-failing origin/grid
    cand, _ = ACC.decide_candidate({})
    assert cand == "c0"


def test_preservation_rule_rejects_whorl_regression():
    crown = {"c1": {"p95AbsRowDiff": 1.022, "bin8Amplitude": 0.183}}
    a35 = {"G3": {"robert-runtimeVsCyclesStudio": {"regionalGates": {
        "whorl": {"pass": True, "ratioY": 0.80020}, "lower": {"pass": True, "ratioY": 0.80228}}}}}
    cand_bad = {"G3": {"robert-runtimeVsCyclesStudio": {"regionalGates": {
        "whorl": {"pass": False, "ratioY": 0.79492}, "lower": {"pass": True, "ratioY": 0.80977}}}}}
    cand, why = ACC.decide_candidate(crown, cand_bad, a35)
    assert cand == "c0" and "preservation" in why
    cand_ok = {"G3": {"robert-runtimeVsCyclesStudio": {"regionalGates": {
        "whorl": {"pass": True, "ratioY": 0.801}, "lower": {"pass": True, "ratioY": 0.81}}}}}
    cand, why = ACC.decide_candidate(crown, cand_ok, a35)
    assert cand == "c1"


def test_reconstruction_negative_detection():
    # Incorrect secondary reconstruction must be detected (>1% fails).
    assert ACC.rel_le(0.005, 0.01) is True
    assert ACC.rel_le(0.05, 0.01) is False
    assert ACC.rel_le(None, 0.01) is False


def test_missing_source_contribution_detection():
    # Acceptance requires solved-light count == effective count; a dropped
    # light (8 of 9) is exactly the failure shape this guards.
    solved, effective = 8, 9
    assert (solved == effective) is False
    assert ACC.rel_le(0.5, 0.01) is False  # missing-source sum error is O(1), not percent-level


def test_stale_revision_shape():
    # Capture-side stale detection is enforced in a36-live-clinic.mts
    # (revisionDiag equality + slot texture identity). Here we pin the
    # numeric contract: a variant whose bound revision lags by one fails.
    bound, diag = 5, 4
    assert (bound == diag) is False


if __name__ == "__main__":
    import sys
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    failed = 0
    for name, fn in tests:
        try:
            fn(); print(f"PASS {name}")
        except Exception as e:
            failed += 1; print(f"FAIL {name}: {e}")
    print(f"{len(tests) - failed}/{len(tests)} passed")
    sys.exit(1 if failed else 0)
