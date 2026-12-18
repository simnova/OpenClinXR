#!/usr/bin/env python3
"""A37 acceptance logic tests: preservation regressions at full precision,
retention decision fail-closed on missing evidence. Runs without pytest."""
import importlib.util
import pathlib
import sys

HERE = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location("a37acc", HERE / "a37-acceptance.py")
ACC = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ACC)


def _studio(regions):
    return {"G3": {k: {"regionalGates": v} for k, v in regions.items()}}


def test_preservation_regression_detected_at_full_precision():
    a35 = _studio({"robert-harnessVsCyclesStudio": {"whorl": {"pass": True, "ratioY": 0.8002}}})
    cand_bad = _studio({"robert-harnessVsCyclesStudio": {"whorl": {"pass": False, "ratioY": 0.7949}}})
    regs = ACC.preservation_regressions(cand_bad, a35)
    assert len(regs) == 1 and "whorl" in regs[0], regs
    cand_ok = _studio({"robert-harnessVsCyclesStudio": {"whorl": {"pass": True, "ratioY": 0.8010}}})
    assert ACC.preservation_regressions(cand_ok, a35) == []
    # A region already failing in A35 does not count as a regression.
    a35_fail = _studio({"nurse-harnessVsCyclesStudio": {"upper": {"pass": False, "ratioY": 0.6997}}})
    cand_still = _studio({"nurse-harnessVsCyclesStudio": {"upper": {"pass": False, "ratioY": 0.69}}})
    assert ACC.preservation_regressions(cand_still, a35_fail) == []


def test_retention_decision_fail_closed():
    gates = [{"gate": n, "pass": True} for n in ACC.RETENTION_GATES]
    retained, _ = ACC.retention_decision(gates)
    assert retained == "phase8"
    missing = gates[:-1]
    retained2, why = ACC.retention_decision(missing)
    assert retained2 == "single10" and "missing" in why, why
    failed = [dict(g) for g in gates]
    failed[3]["pass"] = False
    retained3, why3 = ACC.retention_decision(failed)
    assert retained3 == "single10" and "fails retention" in why3, why3


def test_nurse_upper_delta_sign():
    a35 = {"G3": {"nurse-harnessVsCyclesStudio": {"regionalGates": {"upper": {"ratioY": 0.69974}}},
                  "nurse-runtimeVsCyclesStudio": {"regionalGates": {"upper": {"ratioY": 0.69974}}}}}
    cand = {"G3": {"nurse-harnessVsCyclesStudio": {"regionalGates": {"upper": {"ratioY": 0.74}}},
                   "nurse-runtimeVsCyclesStudio": {"regionalGates": {"upper": {"ratioY": 0.695}}}}}
    deltas = ACC.nurse_upper_delta(cand, a35)
    assert len(deltas) == 2 and deltas[0][1] > 0 and deltas[1][1] < 0, deltas


if __name__ == "__main__":
    failures = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as exc:  # noqa: BLE001
                failures += 1
                print(f"FAIL {name}: {exc!r}")
    print(f"{failures} failure(s)")
    sys.exit(1 if failures else 0)
