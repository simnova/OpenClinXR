#!/usr/bin/env python3
"""A39 measurement/mask tests (spine format, no pytest):
- recovery arithmetic against hand-computed values
- gauss15 kernel preserves constant images and tap weights sum to 1
- alpha_weights (gauss15 transpose) sums to the dense-pixel count
- runtime-mask validator REJECTS the preserved defective A38 nurse mask
  (a colour beauty frame in the mask slot) and ACCEPTS the good r35
  runtime masks; synthetic black/white frames behave as expected
- block bootstrap is deterministic at fixed seed
Store root defaults to the hair-astra evidence store (A39_STORE env override).
"""
import glob
import importlib.util
import os
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).parent
STORE = pathlib.Path(os.environ.get("A39_STORE", "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17"))


def load(name, fname):
    spec = importlib.util.spec_from_file_location(name, HERE / fname)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def test_recovery_arithmetic():
    m = load("a39meas", "a39-measure.py")
    assert abs(m.recovery(0.02258, 0.008727, 0.039829) - 0.4454) < 1e-3
    assert m.recovery(0.01, 0.01, 0.05) == 0.0
    assert m.recovery(0.05, 0.01, 0.01) is None


def test_gauss15_constant_preserved():
    m = load("a39meas", "a39-measure.py")
    hi = np.full((16, 20, 3), 0.37)
    out = m.gauss15_downsample(hi, 4)
    assert out.shape == (4, 5, 3)
    assert np.allclose(out, 0.37, atol=1e-12)


def test_alpha_weights_sum_to_dense_count():
    m = load("a39meas", "a39-measure.py")
    dense = np.ones((24, 24), dtype=bool)
    box = (4, 12, 4, 12)  # 8x8 native block fully dense
    # all hires texels in an expanded window around the box
    hx, hy = [], []
    for yy in range(2 * 4, 14 * 4):
        for xx in range(2 * 4, 14 * 4):
            hx.append(xx); hy.append(yy)
    alpha = m.alpha_weights(np.array(hx), np.array(hy), dense, box)
    # sum over a generous window must equal the dense count (64) because
    # every dense native pixel's kernel weights sum to 1 over all texels
    assert abs(alpha.sum() - 64.0) < 1e-9, alpha.sum()
    assert (alpha >= 0).all()


def test_mask_validator_synthetic():
    m = load("a39meas", "a39-measure.py")
    good = np.zeros((20, 20, 3)); good[5:10, 5:10] = 1.0
    assert m.validate_runtime_mask(good)["ok"]
    black = np.zeros((20, 20, 3))
    assert not m.validate_runtime_mask(black)["ok"]
    coloured = np.zeros((20, 20, 3)); coloured[5:10, 5:10] = [1.0, 0.2, 0.05]
    assert not m.validate_runtime_mask(coloured)["ok"]


def _load_halfbin_native(path):
    a32 = load("a32m", "a32-measure.py")
    fs = sorted(glob.glob(str(path)))
    assert fs, f"missing halfbin {path}"
    arr, _ = a32.load_halfbin(fs[0])
    return a32.to_native1280(arr)[:, :, :3].astype(np.float64)


def test_mask_validator_rejects_defective_a38():
    m = load("a39meas", "a39-measure.py")
    bad = STORE / "r38/cap-appmask-env1024-nurse-a28-clinicreplay-a38proj4-profile_p-DEFECTIVE-backup/linear-*.halfbin"
    rep = m.validate_runtime_mask(_load_halfbin_native(bad))
    assert not rep["ok"], rep
    assert rep["colouredFrac"] > 0.005, rep


def test_mask_validator_accepts_good_r35():
    m = load("a39meas", "a39-measure.py")
    for slug, view in (("nurse", "profile_p"), ("robert", "rear34")):
        good = STORE / f"r35/cap-appmask-env1024-{slug}-a28-clinicreplay-a35final-{view}/linear-*.halfbin"
        rep = m.validate_runtime_mask(_load_halfbin_native(good))
        assert rep["ok"], (slug, rep)


def test_bootstrap_deterministic():
    m = load("a39meas", "a39-measure.py")
    rng = np.random.default_rng(3)
    dense = rng.random((32, 40)) > 0.3
    imgs = {"V0": rng.random((32, 40, 3)) * 0.03, "Vnear": rng.random((32, 40, 3)) * 0.05}
    cf = rng.random((32, 40, 3)) * 0.08
    b1 = m.block_bootstrap_recovery(imgs, dense, cf, n_boot=50, block=8, seed=39)
    b2 = m.block_bootstrap_recovery(imgs, dense, cf, n_boot=50, block=8, seed=39)
    assert b1["recovery"]["p50"] == b2["recovery"]["p50"]
    assert np.isfinite(b1["recovery"]["p025"])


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
