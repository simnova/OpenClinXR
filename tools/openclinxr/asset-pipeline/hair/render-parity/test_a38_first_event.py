#!/usr/bin/env python3
"""A38 S1 tests: true component arithmetic, A37-approximation negative
control, fail-closed crop/manifest handling, deficit recovery. No pytest."""
import importlib.util
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).parent


def load_mod():
    spec = importlib.util.spec_from_file_location("a38fe", HERE / "a38-first-event.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def test_component_deficits_match_lead_nurse_upper():
    m = load_mod()
    # grey RGB means with the lead A37 numbers (Y == value for grey)
    out = m.component_deficits([0.209419] * 3, [0.039829] * 3, [0.169590] * 3,
                               [0.008738] * 3, [0.132342] * 3, [0.141080] * 3)
    assert abs(out["directRatio"] - 0.21938) < 1e-4
    assert abs(out["secondaryRatio"] - 0.78037) < 1e-4
    assert abs(out["directShareOfCombinedDeficit"] - 0.455) < 0.002
    assert abs(out["additivityResidualY"]) < 1e-9


def test_a37_approximation_fails_against_true_secondary():
    m = load_mod()
    # A37 approximation: Csec := Cfull - candidateDirect. With the true
    # direct deficit large, the approximation inflates the secondary
    # reference (0.209419-0.008738=0.200681 vs true 0.169590) and the
    # secondary ratio is badly wrong: this is the discarded attribution.
    out = m.component_deficits([0.209419] * 3, [0.039829] * 3, [0.169590] * 3,
                               [0.008738] * 3, [0.132342] * 3, [0.141080] * 3)
    assert out["a37ApproxErrorY"] > 0.03
    assert abs(out["a37ApproxSecondaryRatio"] - out["secondaryRatio"]) > 0.1


def test_direct_deficit_recovery_arithmetic():
    m = load_mod()
    assert abs(m.direct_deficit_recovery(0.039829, 0.008738, 0.039829) - 1.0) < 1e-12
    assert abs(m.direct_deficit_recovery(0.039829, 0.008738, 0.008738)) < 1e-12
    r = m.direct_deficit_recovery(0.091287, 0.039094, 0.052190)
    assert 0.24 < r < 0.26
    assert m.direct_deficit_recovery(0.05, 0.05, 0.06) is None


def test_crop_first_event_fail_closed():
    m = load_mod()
    padded = (2184, 2856, 1384, 1896)
    # wrong shape refuses
    try:
        m.crop_first_event(np.zeros((10, 10, 3)), padded, "bad")
        raise AssertionError("wrong-shape crop accepted")
    except AssertionError as e:
        assert "unexpected" in str(e)
    # full frame with content outside the rect refuses
    hi = np.zeros((4000, 5120, 3))
    hi[0, 0, 0] = 1.0
    try:
        m.crop_first_event(hi, padded, "bad-outside")
        raise AssertionError("outside-content crop accepted")
    except AssertionError as e:
        assert "outside registered crop" in str(e)
    # clean full frame crops correctly
    hi2 = np.zeros((4000, 5120, 3)); hi2[1384:1896, 2184:2856] = 0.25
    crop = m.crop_first_event(hi2, padded, "ok")
    assert crop.shape == (512, 672, 3) and float(crop.max()) == 0.25


def test_gauss_downsample_constant_and_manifest_fail_closed():
    m = load_mod()
    out = m.gauss15_downsample(np.full((16, 16, 3), 0.37), 4)
    assert out.shape == (4, 4, 3)
    assert np.allclose(out, 0.37)
    try:
        m.verify_manifest_identity(pathlib.Path("/nonexistent-store-a38-test"))
        raise AssertionError("missing store accepted")
    except (AssertionError, FileNotFoundError, OSError):
        pass


if __name__ == "__main__":
    failures = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as exc:  # noqa: BLE001 - runner reports and exits nonzero
                failures += 1
                print(f"FAIL {name}: {exc!r}")
    print(f"{failures} failure(s)")
    sys.exit(1 if failures else 0)
