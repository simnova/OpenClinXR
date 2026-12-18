#!/usr/bin/env python3
"""A37 phase8 packed-reconstruction unit tests (synthetic fields, no dumps):
packed == independent eight-field mean on the common support (float64),
and each negative control (missing phase, duplicate phase, wrong origin,
display-space averaging) is DETECTED with error far above the gates."""
import importlib.util
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location("a37rep", HERE / "a37-reproduce.py")
REP = importlib.util.module_from_spec(spec)
spec.loader.exec_module(REP)


def synthetic():
    fine_grid = {"min": [-0.02, 0.01, -0.03], "cell": 0.005, "nx": 9, "ny": 7, "nz": 11}
    rng = np.random.default_rng(7)
    phases = []
    for m in range(8):
        shift = [-0.005 if (m & 1) else 0.0, -0.005 if (m & 2) else 0.0, -0.005 if (m & 4) else 0.0]
        mn = [fine_grid["min"][a] + shift[a] for a in range(3)]
        dims = [5, 4, 6]
        grid = {"min": mn, "cell": 0.01, "nx": dims[0], "ny": dims[1], "nz": dims[2]}
        field = (rng.random((dims[2], dims[1], dims[0], 3)) * 0.8 + 0.05).reshape(-1)
        phases.append((grid, field))
    pts = np.array(fine_grid["min"]) + rng.random((4000, 3)) * (
        np.array([fine_grid["nx"] * 0.005, fine_grid["ny"] * 0.005, fine_grid["nz"] * 0.005]))
    return fine_grid, phases, pts


def test_packed_equals_direct_float64():
    fine_grid, phases, pts = synthetic()
    packed, rec_grid = REP.build_packed(phases, fine_grid)
    assert rec_grid["nx"] == fine_grid["nx"] + 1 and rec_grid["ny"] == fine_grid["ny"] + 1
    assert rec_grid["nz"] == fine_grid["nz"] + 1 and rec_grid["cell"] == 0.005
    for a in range(3):
        assert abs(rec_grid["min"][a] - (fine_grid["min"][a] - 0.0025)) < 1e-15
    pred = REP.sample_field(packed, rec_grid, pts)
    ref = REP.direct_average(phases, pts)
    assert max(REP.l1_rel(pred, ref)) < 1e-12, REP.l1_rel(pred, ref)
    assert float(np.abs(pred - ref).max()) < 1e-12


def test_missing_and_duplicate_phase_detected():
    fine_grid, phases, pts = synthetic()
    ref = REP.direct_average(phases, pts)
    packed7, rec_grid = REP.build_packed(phases[:7], fine_grid)
    err_missing = max(REP.l1_rel(REP.sample_field(packed7, rec_grid, pts), ref))
    assert err_missing > 0.02, err_missing
    packed_dup, _ = REP.build_packed(phases[:7] + [phases[0]], fine_grid)
    err_dup = max(REP.l1_rel(REP.sample_field(packed_dup, rec_grid, pts), ref))
    assert err_dup > 0.01, err_dup


def test_wrong_origin_detected():
    fine_grid, phases, pts = synthetic()
    packed, rec_grid = REP.build_packed(phases, fine_grid)
    ref = REP.direct_average(phases, pts)
    wrong = dict(rec_grid)
    wrong["min"] = [rec_grid["min"][0] + 0.005, rec_grid["min"][1], rec_grid["min"][2]]
    err = max(REP.l1_rel(REP.sample_field(packed, wrong, pts), ref))
    assert err > 0.02, err


def test_display_space_averaging_detected():
    fine_grid, phases, pts = synthetic()
    ref = REP.direct_average(phases, pts)
    enc_avg = np.zeros_like(ref)
    for grid, field in phases:
        enc_avg += REP.srgb_encode(REP.sample_field(field, grid, pts)) / 8.0
    err = max(REP.l1_rel(enc_avg, REP.srgb_encode(ref)))
    assert err > 0.005, err


def test_uniform_field_preserved():
    fine_grid = {"min": [0.0, 0.0, 0.0], "cell": 0.005, "nx": 8, "ny": 8, "nz": 8}
    phases = []
    for m in range(8):
        shift = [-0.005 if (m & 1) else 0.0, -0.005 if (m & 2) else 0.0, -0.005 if (m & 4) else 0.0]
        grid = {"min": shift, "cell": 0.01, "nx": 5, "ny": 5, "nz": 5}
        field = np.tile(np.array([0.3, 0.2, 0.1]), 125)
        phases.append((grid, field))
    packed, rec_grid = REP.build_packed(phases, fine_grid)
    pts = np.random.default_rng(1).random((500, 3)) * 0.04
    pred = REP.sample_field(packed, rec_grid, pts)
    assert np.abs(pred - np.array([0.3, 0.2, 0.1])).max() < 1e-12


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
